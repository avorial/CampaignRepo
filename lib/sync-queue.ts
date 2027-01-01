import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Campaign, WikiPage } from "@/lib/types";
import { deleteSearchDocument, getDb, upsertSearchDocument } from "@/lib/db";
import { getStorageAdapter, isConflictError, StorageError, type StorageAdapter, type StorageSnapshot } from "@/lib/storage";
import { parsePage } from "@/lib/markdown";
import { buildIndexUpdate, scheduleSearchIndexRebuild } from "@/lib/search";
import { pageSearchDocument } from "@/lib/search-documents";
import { stampRemoteCheck } from "@/lib/page-cache";
import { clearPendingJob, executePendingJob, listCampaignPendingJobs, persistPendingJob, retryError } from "@/lib/pending-jobs";
import { leaseHeld, withLease } from "@/lib/leases";
import { readListedText } from "@/lib/directory-text";
import { gitBlobSha } from "@/lib/git-blob";

export type PageConflict = {
  id: number;
  campaignId: number;
  slug: string;
  baseSha: string | null;
  localRaw: string;
  /** Both empty when the file was deleted on GitHub. */
  remoteText: string;
  remoteSha: string;
  createdAt: string;
};

export type SyncResult = {
  ok: boolean;
  committed: number;
  conflicts: string[];
  error?: string;
  /** When a retry makes sense, if GitHub said so. */
  retryAt?: number;
};

const uploadLease = (campaignId: number) => `upload:${campaignId}`;

function versionOf(storage: StorageAdapter, raw: string) {
  return storage.isLocal ? createHash("sha1").update(raw).digest("hex") : gitBlobSha(raw);
}

function sameEdit(a: WikiPage, b: WikiPage) {
  return a.content === b.content && isDeepStrictEqual(
    { ...a.frontmatter, lastEditedBy: undefined },
    { ...b.frontmatter, lastEditedBy: undefined }
  );
}

export function queuePageEdit(campaign: Campaign, slug: string, raw: string, expected?: string) {
  const db = getDb();
  return db.transaction(() => {
    const row = db.prepare("SELECT sha, dirty, lastSyncedSha, syncBaseRaw, uploadSha, json_extract(pageJson, '$.raw') AS raw FROM campaign_page_cache WHERE campaignId = ? AND slug = ?")
      .get(campaign.id, slug) as { sha: string; dirty: number; lastSyncedSha: string | null; syncBaseRaw: string | null; uploadSha: string | null; raw: string } | undefined;
    if (db.prepare("SELECT 1 FROM page_conflicts WHERE campaignId = ? AND slug = ?").get(campaign.id, slug)) return null;
    if (row?.sha && expected && row.sha !== expected) return null;
    const base = row?.dirty ? row.lastSyncedSha : row?.sha || expected;
    if (!base || (row?.dirty && !expected)) return null;
    const page = parsePage(slug, raw, gitBlobSha(raw));
    if (row?.raw) {
      const current = parsePage(slug, row.raw, row.sha);
      if (sameEdit(page, current)) return { page: current, pending: Boolean(row.dirty), unchanged: true };
    }
    // Preserve the exact original YAML when undoing a change. Once an edit has
    // been sent, GitHub may hold it even if no reply came, so queue that undo.
    const original = row?.dirty ? row.syncBaseRaw : row?.raw;
    if (original && !row?.uploadSha) {
      const restored = parsePage(slug, original, base);
      if (sameEdit(page, restored)) {
        db.prepare(`UPDATE campaign_page_cache SET sha = ?, pageJson = ?, dirty = 0,
          syncBaseRaw = NULL, lastSyncError = NULL, updatedAt = CURRENT_TIMESTAMP
          WHERE campaignId = ? AND slug = ?`).run(base, JSON.stringify(restored), campaign.id, slug);
        upsertSearchDocument(pageSearchDocument(campaign, restored));
        if (!countDirtyPages(campaign.id)) stopSync(campaign.id);
        return { page: restored, pending: false, unchanged: false };
      }
    }
    markPageDirty(campaign.id, page, base);
    db.prepare("UPDATE campaign_page_cache SET syncBaseRaw = ? WHERE campaignId = ? AND slug = ?")
      .run(original ?? null, campaign.id, slug);
    upsertSearchDocument(pageSearchDocument(campaign, page));
    scheduleCampaignSync(campaign);
    return { page, pending: true, unchanged: false };
  }).immediate();
}

/**
 * Record an unsynced local edit. The row is the working copy: reads serve it,
 * refresh and repair preserve it, and the sync queue flushes it to Git.
 * `baseSha` is the file sha the edit was made against, used for conflict
 * detection at flush time.
 */
export function markPageDirty(campaignId: number, page: WikiPage, baseSha?: string) {
  getDb().prepare(`
    INSERT INTO campaign_page_cache (campaignId, slug, sha, pageJson, updatedAt, dirty, lastSyncedSha, lastSyncError)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, 1, ?, NULL)
    ON CONFLICT(campaignId, slug) DO UPDATE SET
      sha = excluded.sha,
      pageJson = excluded.pageJson,
      updatedAt = CURRENT_TIMESTAMP,
      dirty = 1,
      lastSyncedSha = excluded.lastSyncedSha,
      lastSyncError = NULL
  `).run(campaignId, page.slug, page.sha || baseSha || "", JSON.stringify(page), baseSha || page.sha || null);
}

export function listDirtyPages(campaignId: number): Array<{ page: WikiPage; baseSha: string | null; uploadSha: string | null }> {
  const rows = getDb()
    .prepare("SELECT slug, pageJson, lastSyncedSha, uploadSha FROM campaign_page_cache WHERE campaignId = ? AND dirty = 1 ORDER BY slug")
    .all(campaignId) as Array<{ slug: string; pageJson: string; lastSyncedSha: string | null; uploadSha: string | null }>;
  return rows.flatMap((row) => {
    try {
      return [{ page: JSON.parse(row.pageJson) as WikiPage, baseSha: row.lastSyncedSha, uploadSha: row.uploadSha }];
    } catch {
      return [];
    }
  });
}

export function listDirtySlugs(campaignId: number): string[] {
  return (getDb().prepare("SELECT slug FROM campaign_page_cache WHERE campaignId = ? AND dirty = 1 ORDER BY slug").all(campaignId) as Array<{ slug: string }>).map((row) => row.slug);
}

export function countDirtyPages(campaignId: number): number {
  const row = getDb().prepare("SELECT COUNT(*) AS n FROM campaign_page_cache WHERE campaignId = ? AND dirty = 1").get(campaignId) as { n: number };
  return row.n;
}

export function listPageConflicts(campaignId: number): PageConflict[] {
  return getDb().prepare("SELECT * FROM page_conflicts WHERE campaignId = ? ORDER BY slug").all(campaignId) as PageConflict[];
}

function recordConflict(campaignId: number, slug: string, baseSha: string | null, localRaw: string, remote: { text: string; sha: string } | null) {
  getDb().prepare(`
    INSERT INTO page_conflicts (campaignId, slug, baseSha, localRaw, remoteText, remoteSha)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(campaignId, slug) DO UPDATE SET
      baseSha = excluded.baseSha,
      localRaw = excluded.localRaw,
      remoteText = excluded.remoteText,
      remoteSha = excluded.remoteSha,
      createdAt = CURRENT_TIMESTAMP
    WHERE page_conflicts.remoteSha <> excluded.remoteSha OR page_conflicts.localRaw <> excluded.localRaw
  `).run(campaignId, slug, baseSha, localRaw, remote?.text ?? "", remote?.sha ?? "");
}

function clearConflict(campaignId: number, slug: string) {
  getDb().prepare("DELETE FROM page_conflicts WHERE campaignId = ? AND slug = ?").run(campaignId, slug);
}

/** Storage now holds `raw`. A newer edit stays pending and is based on it from here on. */
function acknowledgeUpload(campaignId: number, pages: Array<{ slug: string; raw: string; sha: string }>) {
  const db = getDb();
  const clean = db.prepare(`UPDATE campaign_page_cache SET
    dirty = 0, sha = ?, syncBaseRaw = NULL, uploadSha = NULL, lastSyncedSha = ?, lastSyncError = NULL
    WHERE campaignId = ? AND slug = ? AND dirty = 1 AND json_extract(pageJson, '$.raw') = ?`);
  const rebase = db.prepare(`UPDATE campaign_page_cache SET
    syncBaseRaw = ?, uploadSha = NULL, lastSyncedSha = ?, lastSyncError = NULL
    WHERE campaignId = ? AND slug = ? AND dirty = 1`);
  db.transaction(() => {
    for (const { slug, raw, sha } of pages) {
      if (!clean.run(sha, sha, campaignId, slug, raw).changes) rebase.run(raw, sha, campaignId, slug);
      clearConflict(campaignId, slug);
    }
  })();
}

/**
 * Fix what this upload will send. Edits keep arriving while GitHub is being
 * checked, so read each page again and skip any that were undone meanwhile.
 */
function claimUploads(storage: StorageAdapter, campaign: Campaign, slugs: string[]) {
  const db = getDb();
  return db.transaction(() => slugs.flatMap(slug => {
    const row = db.prepare("SELECT pageJson, lastSyncedSha, syncBaseRaw FROM campaign_page_cache WHERE campaignId = ? AND slug = ? AND dirty = 1")
      .get(campaign.id, slug) as { pageJson: string; lastSyncedSha: string | null; syncBaseRaw: string | null } | undefined;
    if (!row) return [];
    // Parse the text again: stored JSON drops empty fields, so it never compares equal.
    const page = parsePage(slug, (JSON.parse(row.pageJson) as WikiPage).raw);
    // GitHub still has the original, and this edit is back to it: nothing to send.
    if (row.syncBaseRaw && row.lastSyncedSha) {
      const original = parsePage(slug, row.syncBaseRaw, row.lastSyncedSha);
      if (sameEdit(page, original)) {
        db.prepare(`UPDATE campaign_page_cache SET sha = ?, pageJson = ?, dirty = 0, syncBaseRaw = NULL, uploadSha = NULL, lastSyncError = NULL
          WHERE campaignId = ? AND slug = ?`).run(row.lastSyncedSha, JSON.stringify(original), campaign.id, slug);
        upsertSearchDocument(pageSearchDocument(campaign, original));
        return [];
      }
    }
    db.prepare("UPDATE campaign_page_cache SET uploadSha = ? WHERE campaignId = ? AND slug = ?").run(versionOf(storage, page.raw), campaign.id, slug);
    return [{ slug, raw: page.raw }];
  })).immediate();
}

function setSyncError(campaignId: number, slugs: string[], message: string) {
  const db = getDb();
  const stmt = db.prepare("UPDATE campaign_page_cache SET lastSyncError = ? WHERE campaignId = ? AND slug = ?");
  const tx = db.transaction(() => {
    for (const slug of slugs) stmt.run(message, campaignId, slug);
  });
  tx();
}

// Sync now, the scheduled job and conflict choices can overlap. Queue them in
// this process, and hold a lease against any other process on the same database.
const queues = new Map<number, Promise<unknown>>();

function exclusive<T>(campaign: Campaign, work: () => Promise<T>): Promise<T> {
  const run = async () => {
    for (let waited = 0; ; waited += 500) {
      const result = await withLease(uploadLease(campaign.id), work);
      if (result) return result.value;
      if (waited >= 30_000) throw new StorageError("Another upload is still running for this campaign. Try again in a minute.", 423);
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  };
  const previous = queues.get(campaign.id);
  const task = (previous ? previous.then(run, run) : run()).finally(() => {
    if (queues.get(campaign.id) === task) queues.delete(campaign.id);
  });
  queues.set(campaign.id, task);
  return task;
}

export async function flushCampaignSync(storage: StorageAdapter, campaign: Campaign): Promise<SyncResult> {
  try {
    return await exclusive(campaign, async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await uploadPages(storage, campaign);
        } catch (error) {
          // The branch moved between the check and the write. Check again.
          if (!isConflictError(error) || attempt >= 2) throw error;
        }
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Git sync failed.";
    const conflicts = listPageConflicts(campaign.id).map(item => item.slug);
    setSyncError(campaign.id, listDirtySlugs(campaign.id).filter(slug => !conflicts.includes(slug)), message);
    return { ok: false, committed: 0, conflicts, error: message, retryAt: (error as { retryAt?: number } | null)?.retryAt };
  }
}

/**
 * Write pages and the indexes that describe them in one commit. If the index
 * cannot be built, the pages still go up and the index follows on its own.
 */
async function commitPages(storage: StorageAdapter, campaign: Campaign, { head, files }: StorageSnapshot, pages: Array<{ slug: string; raw: string }>, message: string) {
  const uploads = pages.map(({ slug, raw }) => ({ slug, raw, sha: versionOf(storage, raw) }));
  let index: { path: string; content: string }[] | null = null;
  if (!storage.isLocal) {
    try {
      const uploading = new Map(uploads.map(({ slug, raw, sha }) => [slug, parsePage(slug, raw, sha)]));
      index = (await buildIndexUpdate(files, campaign, uploading)).changes;
    } catch (error) {
      console.error(`Could not prepare the index for campaign ${campaign.id}. Uploading pages without it.`, error);
    }
  }
  const committed = await storage.commitFiles(
    [...uploads.map(({ slug, raw }) => ({ path: `wiki/pages/${slug}.md`, content: raw })), ...(index ?? [])],
    message,
    head
  );
  if (!committed) throw new Error("Storage did not confirm the upload.");
  acknowledgeUpload(campaign.id, uploads);
  if (index) stampRemoteCheck(campaign.id, committed.commit);
  else scheduleSearchIndexRebuild(campaign);
}

/**
 * Upload every pending page in one commit.
 *
 * Each page is first compared with the repository. If the file changed or was
 * deleted since the edit began, the page is held back as a conflict, so neither
 * copy is overwritten. Any failure leaves every edit pending.
 */
async function uploadPages(storage: StorageAdapter, campaign: Campaign): Promise<SyncResult> {
  const pending = listDirtyPages(campaign.id);
  if (!pending.length) return { ok: true, committed: 0, conflicts: [] };

  const snapshot = await storage.snapshot();
  const remote = new Map((await snapshot.files.listDirectoryTextFiles("wiki/pages")).map(entry => [entry.name.replace(/\.md$/, ""), entry]));
  const synced = (getDb().prepare("SELECT COUNT(*) AS n FROM campaign_page_cache WHERE campaignId = ? AND (dirty = 0 OR lastSyncedSha IS NOT NULL)")
    .get(campaign.id) as { n: number }).n;
  // A listing that lost most of its pages is more likely broken than true.
  if (!storage.isLocal && synced >= 10 && remote.size * 2 < synced) {
    throw new Error(`GitHub listed ${remote.size} of ${synced} known pages. Nothing was uploaded. Check the repository, then sync again.`);
  }

  const ready: string[] = [];
  let alreadyThere = false;
  for (const { page, baseSha, uploadSha } of pending) {
    const entry = remote.get(page.slug);
    if (!entry) {
      if (baseSha && !storage.isLocal) {
        recordConflict(campaign.id, page.slug, baseSha, page.raw, null);
        continue;
      }
    } else if (entry.sha !== baseSha) {
      const { text, sha } = await readListedText(snapshot.files, entry);
      // Either GitHub has this exact edit, or it has an earlier one of ours
      // whose confirmation never arrived. Neither is somebody else's change.
      if (text === page.raw || sha === uploadSha) {
        acknowledgeUpload(campaign.id, [{ slug: page.slug, raw: text, sha }]);
        alreadyThere = true;
      } else {
        const latest = listDirtyPages(campaign.id).find(item => item.page.slug === page.slug);
        if (latest) recordConflict(campaign.id, page.slug, baseSha, latest.page.raw, { text, sha });
        continue;
      }
    }
    clearConflict(campaign.id, page.slug);
    ready.push(page.slug);
  }

  const uploads = claimUploads(storage, campaign, ready);
  if (uploads.length) await commitPages(storage, campaign, snapshot, uploads, `CampaignRepo: sync ${uploads.length} page${uploads.length === 1 ? "" : "s"}`);
  else if (alreadyThere) scheduleSearchIndexRebuild(campaign);

  const conflicts = listPageConflicts(campaign.id).map(item => item.slug);
  if (listDirtySlugs(campaign.id).every(slug => conflicts.includes(slug))) stopSync(campaign.id);
  return { ok: !conflicts.length, committed: uploads.length, conflicts };
}

export type ConflictResolution = "local" | "remote";
export type ConflictResult = { ok: boolean; changed?: boolean; error?: string };

/**
 * Apply the GM's choice. "local" writes the saved edit to the repository, which
 * restores the file if it was deleted there. "remote" adopts the repository's
 * version and discards the edit; for a deleted file that removes the page.
 *
 * The choice only applies to the version the GM was shown. If the repository
 * has moved on, record the new version and ask again.
 */
export async function resolvePageConflict(storage: StorageAdapter, campaign: Campaign, slug: string, resolution: ConflictResolution, shownSha?: string): Promise<ConflictResult> {
  const db = getDb();
  try {
    return await exclusive(campaign, async () => {
      const conflict = listPageConflicts(campaign.id).find(item => item.slug === slug);
      if (!conflict) return { ok: false, error: "No such conflict." };
      const snapshot = await storage.snapshot();
      const entry = (await snapshot.files.listDirectoryTextFiles("wiki/pages")).find(item => item.name === `${slug}.md`);
      const remote = entry ? await readListedText(snapshot.files, entry) : null;

      if (remote && remote.text === conflict.localRaw) {
        acknowledgeUpload(campaign.id, [{ slug, raw: remote.text, sha: remote.sha }]);
        scheduleSearchIndexRebuild(campaign);
      } else if ((remote?.sha ?? "") !== conflict.remoteSha || (shownSha !== undefined && shownSha !== conflict.remoteSha)) {
        recordConflict(campaign.id, slug, conflict.baseSha, conflict.localRaw, remote);
        return { ok: false, changed: true, error: "This page changed again on GitHub. Compare the new version before choosing." };
      } else if (resolution === "local") {
        db.prepare("UPDATE campaign_page_cache SET uploadSha = ? WHERE campaignId = ? AND slug = ?").run(versionOf(storage, conflict.localRaw), campaign.id, slug);
        await commitPages(storage, campaign, snapshot, [{ slug, raw: conflict.localRaw }], `CampaignRepo: ${remote ? "resolve conflict on" : "restore"} ${slug} (keep local)`);
        if (storage.isLocal) scheduleSearchIndexRebuild(campaign);
      } else {
        db.transaction(() => {
          if (remote) {
            const page = parsePage(slug, remote.text, remote.sha);
            db.prepare(`
              INSERT INTO campaign_page_cache (campaignId, slug, sha, pageJson, updatedAt, dirty, lastSyncedSha)
              VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, 0, ?)
              ON CONFLICT(campaignId, slug) DO UPDATE SET
                sha = excluded.sha, pageJson = excluded.pageJson, updatedAt = CURRENT_TIMESTAMP,
                dirty = 0, lastSyncedSha = excluded.lastSyncedSha, syncBaseRaw = NULL, uploadSha = NULL, lastSyncError = NULL
            `).run(campaign.id, slug, remote.sha, JSON.stringify(page), remote.sha);
            upsertSearchDocument(pageSearchDocument(campaign, page));
          } else {
            db.prepare("DELETE FROM campaign_page_cache WHERE campaignId = ? AND slug = ?").run(campaign.id, slug);
            deleteSearchDocument(campaign.id, slug);
          }
          clearConflict(campaign.id, slug);
        })();
        scheduleSearchIndexRebuild(campaign);
      }
      if (!countDirtyPages(campaign.id)) stopSync(campaign.id);
      return { ok: true };
    });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not resolve the conflict." };
  }
}

const scheduledSyncs = new Map<number, ReturnType<typeof setTimeout>>();

function stopSync(id: number) {
  clearTimeout(scheduledSyncs.get(id));
  scheduledSyncs.delete(id);
  clearPendingJob(id, "sync");
}

/** Anchor the batch to its first edit, including across server restarts. */
export function scheduleCampaignSync(campaign: Campaign, delayMs = campaign.storageBackend === "github" ? 15 * 60_000 : 60_000) {
  const pending = listCampaignPendingJobs(campaign.id).find(job => job.kind === "sync");
  const now = Date.now();
  if (pending && pending.dueAt > now) {
    if (scheduledSyncs.has(campaign.id)) return;
    delayMs = pending.dueAt - now;
  } else {
    if (pending && !leaseHeld(uploadLease(campaign.id))) delayMs = 0;
    persistPendingJob(campaign.id, "sync", now + delayMs);
  }
  const existing = scheduledSyncs.get(campaign.id);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    scheduledSyncs.delete(campaign.id);
    void executePendingJob({ campaignId: campaign.id, kind: "sync", dueAt: Date.now() }, async () => {
      const storage = getStorageAdapter(campaign);
      if (!storage) throw new Error("Campaign storage is unavailable.");
      const result = await flushCampaignSync(storage, campaign);
      if (result.error) throw retryError(result.error, result.retryAt);
    });
  }, delayMs);
  timer.unref?.(); // The job is saved, so it must not hold up a shutdown.
  scheduledSyncs.set(campaign.id, timer);
}
