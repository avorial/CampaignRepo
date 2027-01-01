import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Campaign, WikiPage } from "@/lib/types";
import type { StorageAdapter } from "@/lib/storage";
import { getDb } from "@/lib/db";
import { getStorageAdapter, isNotFoundError } from "@/lib/storage";
import { parsePage } from "@/lib/markdown";
import { scheduleSearchIndexRebuild } from "@/lib/search";
import { refreshPageCacheInBackground } from "@/lib/page-cache";
import { clearPendingJob, executePendingJob, listCampaignPendingJobs, persistPendingJob } from "@/lib/pending-jobs";

export type PageConflict = {
  id: number;
  campaignId: number;
  slug: string;
  baseSha: string | null;
  localRaw: string;
  remoteText: string;
  remoteSha: string;
  createdAt: string;
};

export type SyncResult = {
  ok: boolean;
  committed: number;
  conflicts: string[];
  error?: string;
};

// Match the Git blob ID so the editor's version stays valid after upload.
function blobSha(raw: string) {
  return createHash("sha1").update(`blob ${Buffer.byteLength(raw)}\0`).update(raw).digest("hex");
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
    const row = db.prepare("SELECT sha, dirty, lastSyncedSha, syncBaseRaw, json_extract(pageJson, '$.raw') AS raw FROM campaign_page_cache WHERE campaignId = ? AND slug = ?")
      .get(campaign.id, slug) as { sha: string; dirty: number; lastSyncedSha: string | null; syncBaseRaw: string | null; raw: string } | undefined;
    if (db.prepare("SELECT 1 FROM page_conflicts WHERE campaignId = ? AND slug = ?").get(campaign.id, slug)) return null;
    if (row?.sha && expected && row.sha !== expected) return null;
    const base = row?.dirty ? row.lastSyncedSha : row?.sha || expected;
    if (!base || (row?.dirty && !expected)) return null;
    const page = parsePage(slug, raw, blobSha(raw));
    if (row?.raw) {
      const current = parsePage(slug, row.raw, row.sha);
      if (sameEdit(page, current)) return { page: current, pending: Boolean(row.dirty), unchanged: true };
    }
    // Preserve the exact original YAML when undoing a change. An upload
    // already in progress may still advance the base, so keep that undo queued.
    const original = row?.dirty ? row.syncBaseRaw : row?.raw;
    if (original && !uploads.has(campaign.id)) {
      const restored = parsePage(slug, original, base);
      if (sameEdit(page, restored)) {
        db.prepare(`UPDATE campaign_page_cache SET sha = ?, pageJson = ?, dirty = 0,
          syncBaseRaw = NULL, lastSyncError = NULL, updatedAt = CURRENT_TIMESTAMP
          WHERE campaignId = ? AND slug = ?`).run(base, JSON.stringify(restored), campaign.id, slug);
        if (!countDirtyPages(campaign.id)) stopSync(campaign.id);
        return { page: restored, pending: false, unchanged: false };
      }
    }
    markPageDirty(campaign.id, page, base);
    db.prepare("UPDATE campaign_page_cache SET syncBaseRaw = ? WHERE campaignId = ? AND slug = ?")
      .run(original ?? null, campaign.id, slug);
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

export function listDirtyPages(campaignId: number): Array<{ page: WikiPage; baseSha: string | null }> {
  const rows = getDb()
    .prepare("SELECT slug, pageJson, lastSyncedSha FROM campaign_page_cache WHERE campaignId = ? AND dirty = 1 ORDER BY slug")
    .all(campaignId) as Array<{ slug: string; pageJson: string; lastSyncedSha: string | null }>;
  return rows.flatMap((row) => {
    try {
      return [{ page: JSON.parse(row.pageJson) as WikiPage, baseSha: row.lastSyncedSha }];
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

function recordConflict(campaignId: number, slug: string, baseSha: string | null, localRaw: string, remoteText: string, remoteSha: string) {
  getDb().prepare(`
    INSERT INTO page_conflicts (campaignId, slug, baseSha, localRaw, remoteText, remoteSha)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(campaignId, slug) DO UPDATE SET
      baseSha = excluded.baseSha,
      localRaw = excluded.localRaw,
      remoteText = excluded.remoteText,
      remoteSha = excluded.remoteSha,
      createdAt = CURRENT_TIMESTAMP
  `).run(campaignId, slug, baseSha, localRaw, remoteText, remoteSha);
}

function acknowledgeUpload(campaignId: number, pages: Array<{ slug: string; raw: string }>) {
  const db = getDb();
  // A newer edit keeps its own version and is now based on the uploaded blob.
  const update = db.prepare(`UPDATE campaign_page_cache SET
    dirty = CASE WHEN json_extract(pageJson, '$.raw') = ? THEN 0 ELSE 1 END,
    syncBaseRaw = CASE WHEN json_extract(pageJson, '$.raw') = ? THEN NULL ELSE ? END,
    lastSyncedSha = ?, lastSyncError = NULL
    WHERE campaignId = ? AND slug = ? AND dirty = 1`);
  db.transaction(() => {
    for (const { slug, raw } of pages) update.run(raw, raw, raw, blobSha(raw), campaignId, slug);
  })();
}

function setSyncError(campaignId: number, slugs: string[], message: string) {
  const db = getDb();
  const stmt = db.prepare("UPDATE campaign_page_cache SET lastSyncError = ? WHERE campaignId = ? AND slug = ?");
  const tx = db.transaction(() => {
    for (const slug of slugs) stmt.run(message, campaignId, slug);
  });
  tx();
}

// Manual Sync Now and the scheduled job can overlap. Serialize by campaign
// so each flush sees the previous upload's updated base revisions.
const uploads = new Map<number, Promise<SyncResult>>();

export function flushCampaignSync(storage: StorageAdapter, campaign: Campaign): Promise<SyncResult> {
  const previous = uploads.get(campaign.id);
  const run = () => uploadPages(storage, campaign);
  const task = (previous ? previous.then(run, run) : run()).finally(() => {
    if (uploads.get(campaign.id) === task) uploads.delete(campaign.id);
  });
  uploads.set(campaign.id, task);
  return task;
}

/**
 * Flush every dirty page in one commit.
 *
 * Before writing, each dirty page is compared against its remote copy: if the
 * remote moved past the edit's base sha with different content, the page is
 * excluded from the flush and recorded as a conflict — local content is never
 * silently overwritten in either direction. Only unbased GitHub edits can
 * create a file. Commit failure keeps every dirty flag and records the error.
 */
async function uploadPages(storage: StorageAdapter, campaign: Campaign): Promise<SyncResult> {
  const conflicts = listPageConflicts(campaign.id).map(item => item.slug);
  const dirty = listDirtyPages(campaign.id).filter(item => !conflicts.includes(item.page.slug));
  if (!dirty.length) return { ok: !conflicts.length, committed: 0, conflicts };

  let expectedHead: string | undefined;
  if (!storage.isLocal) {
    try {
      expectedHead = (await storage.listRecentCommits(1))[0]?.sha;
      if (!expectedHead) throw new Error("Cannot determine GitHub branch head.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "GitHub unavailable.";
      setSyncError(campaign.id, dirty.map(item => item.page.slug), message);
      return { ok: false, committed: 0, conflicts: [], error: message };
    }
  }
  const toCommit: Array<{ slug: string; raw: string }> = [];
  let missingError: string | undefined;
  for (const { page, baseSha } of dirty) {
    try {
      const remote = await storage.getTextFile(`wiki/pages/${page.slug}.md`);
      if (!storage.isLocal && remote.text === page.raw) {
        acknowledgeUpload(campaign.id, [page]);
        continue;
      }
      const remoteMoved = Boolean(baseSha) && remote.sha !== baseSha;
      if (remoteMoved && remote.text !== page.raw) {
        const latest = listDirtyPages(campaign.id).find(item => item.page.slug === page.slug);
        if (latest) recordConflict(campaign.id, page.slug, baseSha, latest.page.raw, remote.text, remote.sha);
        conflicts.push(page.slug);
        continue;
      }
    } catch (error) {
      if (!isNotFoundError(error)) {
        setSyncError(campaign.id, [page.slug], error instanceof Error ? error.message : "Remote check failed.");
        return { ok: false, committed: 0, conflicts, error: error instanceof Error ? error.message : "Remote check failed." };
      }
      if (baseSha && !storage.isLocal) {
        const message = "Previously synced page missing on GitHub. Check repository history before retrying.";
        missingError = message;
        setSyncError(campaign.id, [page.slug], message);
        continue;
      }
    }
    toCommit.push({ slug: page.slug, raw: page.raw });
  }

  if (toCommit.length) {
    try {
      const committed = await storage.commitFiles(
        toCommit.map((item) => ({ path: `wiki/pages/${item.slug}.md`, content: item.raw })),
        `CampaignRepo: sync ${toCommit.length} page${toCommit.length === 1 ? "" : "s"}`,
        expectedHead
      );
      if (!committed) throw new Error("Storage did not confirm the upload.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Git sync failed.";
      setSyncError(campaign.id, toCommit.map((item) => item.slug), message);
      return { ok: false, committed: 0, conflicts, error: message };
    }
    acknowledgeUpload(campaign.id, toCommit);
    scheduleSearchIndexRebuild(campaign);
    refreshPageCacheInBackground(storage, campaign);
  }

  if (!countDirtyPages(campaign.id)) stopSync(campaign.id);
  return { ok: !missingError && conflicts.length === 0, committed: toCommit.length, conflicts, error: missingError };
}

export type ConflictResolution = "local" | "remote";

/**
 * Resolve a recorded conflict. "local" pushes the local working copy over the
 * remote version (an explicit user choice, written against the remote sha);
 * "remote" adopts the remote version into the working copy and discards the
 * local edit.
 */
export async function resolvePageConflict(storage: StorageAdapter, campaign: Campaign, slug: string, resolution: ConflictResolution): Promise<{ ok: boolean; error?: string }> {
  const db = getDb();
  const conflict = db.prepare("SELECT * FROM page_conflicts WHERE campaignId = ? AND slug = ?").get(campaign.id, slug) as PageConflict | undefined;
  if (!conflict) return { ok: false, error: "No such conflict." };

  if (resolution === "remote") {
    const page = parsePage(slug, conflict.remoteText, conflict.remoteSha);
    db.prepare(`
      INSERT INTO campaign_page_cache (campaignId, slug, sha, pageJson, updatedAt, dirty, lastSyncedSha, lastSyncError)
      VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, 0, ?, NULL)
      ON CONFLICT(campaignId, slug) DO UPDATE SET
        sha = excluded.sha, pageJson = excluded.pageJson, updatedAt = CURRENT_TIMESTAMP,
        dirty = 0, lastSyncedSha = excluded.lastSyncedSha, syncBaseRaw = NULL, lastSyncError = NULL
    `).run(campaign.id, slug, conflict.remoteSha, JSON.stringify(page), conflict.remoteSha);
    db.prepare("DELETE FROM page_conflicts WHERE campaignId = ? AND slug = ?").run(campaign.id, slug);
    return { ok: true };
  }

  try {
    const saved = await storage.putFile(`wiki/pages/${slug}.md`, conflict.localRaw, `CampaignRepo: resolve conflict on ${slug} (keep local)`, conflict.remoteSha);
    const page = parsePage(slug, conflict.localRaw, saved.sha);
    db.prepare(`
      UPDATE campaign_page_cache SET sha = ?, pageJson = ?, updatedAt = CURRENT_TIMESTAMP, dirty = 0, lastSyncedSha = ?, syncBaseRaw = NULL, lastSyncError = NULL
      WHERE campaignId = ? AND slug = ?
    `).run(saved.sha || "", JSON.stringify(page), saved.sha || null, campaign.id, slug);
    db.prepare("DELETE FROM page_conflicts WHERE campaignId = ? AND slug = ?").run(campaign.id, slug);
    scheduleSearchIndexRebuild(campaign);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not write the local version." };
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
    if (pending && !uploads.has(campaign.id)) delayMs = 0;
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
      if (result.error) throw new Error(result.error);
    });
  }, delayMs);
  scheduledSyncs.set(campaign.id, timer);
}
