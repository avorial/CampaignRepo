import { getDb } from "@/lib/db";
import { parsePage, serializePage } from "@/lib/markdown";
import { readPageCache, refreshPageCache, upsertPageInCache } from "@/lib/page-cache";
import { readWorkingPages } from "@/lib/working-pages";
import { scheduleSearchIndexRebuild } from "@/lib/search";
import { isNotFoundError, StorageError, type StorageAdapter } from "@/lib/storage";
import { queuePageEdit } from "@/lib/sync-queue";
import type { Campaign, WikiPage } from "@/lib/types";

export type PageChange = Pick<WikiPage, "frontmatter" | "content">;

/**
 * Change one existing page, starting from its newest version: a pending edit if
 * there is one, otherwise the stored file. GitHub campaigns join the upload
 * queue and work from the saved copy during an outage. Local folders are
 * written at once. Throws a 409 if the page is waiting for a conflict choice.
 */
export async function editPage(storage: StorageAdapter, campaign: Campaign, slug: string, change: (page: WikiPage) => PageChange, message: string) {
  const path = `wiki/pages/${slug}.md`;
  const saved = readWorkingPages(campaign.id).get(slug);
  if (campaign.storageBackend !== "github") {
    const file = await storage.getTextFile(path);
    const page = saved?.dirty ? saved.page : parsePage(slug, file.text, file.sha);
    const next = change(page);
    const raw = serializePage(next.frontmatter, next.content);
    const written = await storage.putFile(path, raw, message, file.sha);
    const updated = parsePage(slug, raw, written?.sha);
    upsertPageInCache(campaign.id, updated, true);
    scheduleSearchIndexRebuild(campaign);
    return { page: updated, syncPending: false };
  }
  let page = saved?.page;
  if (!saved?.dirty) {
    try {
      const file = await storage.getTextFile(path);
      page = parsePage(slug, file.text, file.sha);
      upsertPageInCache(campaign.id, page);
    } catch (error) {
      if (isNotFoundError(error) || !page?.raw) throw error;
    }
  }
  const next = change(page!);
  const queued = queuePageEdit(campaign, slug, serializePage(next.frontmatter, next.content), page!.sha);
  if (!queued) throw new StorageError(`"${slug}" changed while it was being edited, or has a sync conflict to resolve in Health.`, 409);
  return { page: queued.page, syncPending: queued.pending };
}

/**
 * Change many existing pages of a GitHub campaign through the upload queue.
 * `change` returns null to leave a page alone. Pages waiting for a conflict
 * choice are skipped and reported; the rest are saved together.
 */
export async function editPages(storage: StorageAdapter, campaign: Campaign, change: (page: WikiPage, all: WikiPage[]) => PageChange | null) {
  const pages = await refreshPageCache(storage, campaign).catch((error) => {
    const saved = readPageCache(campaign.id);
    if (!saved.pages.length) throw error;
    return saved;
  }).then((snapshot) => snapshot.pages);
  const updated: string[] = [];
  const conflicts: string[] = [];
  let syncPending = false;
  getDb().transaction(() => {
    for (const page of pages) {
      // Without the original text there is nothing safe to write back.
      const next = page.raw ? change(page, pages) : null;
      if (!next) continue;
      const queued = queuePageEdit(campaign, page.slug, serializePage(next.frontmatter, next.content), page.sha);
      if (!queued) { conflicts.push(page.slug); continue; }
      updated.push(page.slug);
      syncPending ||= queued.pending;
    }
  }).immediate();
  return { updated, conflicts, syncPending };
}
