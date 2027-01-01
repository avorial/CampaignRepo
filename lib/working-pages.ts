import { parsePage } from "@/lib/markdown";
import { readPageCache } from "@/lib/page-cache";
import { canPlayerRead } from "@/lib/player-view";
import { listDirtySlugs, listPageConflicts } from "@/lib/sync-queue";
import type { StorageAdapter } from "@/lib/storage";
import type { WikiPage } from "@/lib/types";

export type WorkingPage = { page: WikiPage; dirty: boolean };

/** The saved copy of each page, and whether it still has edits to upload. */
export function readWorkingPages(campaignId: number): Map<string, WorkingPage> {
  const dirty = new Set(listDirtySlugs(campaignId));
  return new Map(readPageCache(campaignId).pages.map((page) => [page.slug, { page, dirty: dirty.has(page.slug) }]));
}

/**
 * Pages in conflict that players must not see. Until the GM chooses, a page is
 * shown only if the GitHub version allows it too; a deleted file never does.
 */
export function pagesHeldFromPlayers(campaignId: number): Set<string> {
  return new Set(listPageConflicts(campaignId)
    .filter((conflict) => !conflict.remoteSha || !canPlayerRead(parsePage(conflict.slug, conflict.remoteText, conflict.remoteSha)))
    .map((conflict) => conflict.slug));
}

/**
 * Lay saved edits over a page list read from the repository's index, which lags
 * behind every save. Pending edits always win. For players, a page also has to
 * be readable in both the index and the saved copy, so hiding a page takes
 * effect at once. Callers still pass the result through `playerView`.
 */
export function withWorkingPages(campaignId: number, indexed: WikiPage[], audience: "gm" | "player"): WikiPage[] {
  const working = readWorkingPages(campaignId);
  const held = audience === "player" ? pagesHeldFromPlayers(campaignId) : new Set<string>();
  const listed = new Set(indexed.map((page) => page.slug));
  const added = [...working.values()].filter(({ page, dirty }) => dirty && !listed.has(page.slug)).map(({ page }) => page);
  return [...indexed.flatMap((page) => {
    const saved = working.get(page.slug);
    if (!saved?.page.raw) return [page];
    if (saved.dirty) return [saved.page];
    if (audience === "gm") return [page];
    return canPlayerRead(page) && canPlayerRead(saved.page) ? [saved.page] : [];
  }), ...added].filter((page) => !held.has(page.slug));
}

/** One page as it stands now: the pending edit if there is one, else the stored file. */
export async function readCurrentPage(storage: StorageAdapter, campaignId: number, slug: string): Promise<WikiPage> {
  const saved = readWorkingPages(campaignId).get(slug);
  if (saved?.dirty && saved.page.raw) return saved.page;
  const file = await storage.getTextFile(`wiki/pages/${slug}.md`);
  return parsePage(slug, file.text, file.sha);
}
