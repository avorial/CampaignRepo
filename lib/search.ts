import type { Campaign, SearchDocument, WikiPage } from "@/lib/types";
import { deleteSearchDocument, upsertSearchDocuments } from "@/lib/db";
import { getStorageAdapter, isConflictError, type StorageAdapter } from "@/lib/storage";
import { readPageCache, readRepositoryPages, refreshPageCacheFrom } from "@/lib/page-cache";
import { buildRepositoryManifestFromSearchDocuments, repositoryManifestPath, serializeRepositoryManifest } from "@/lib/repository-manifest";
import { executePendingJob, persistPendingJob } from "@/lib/pending-jobs";
import { pageSearchDocuments } from "@/lib/search-documents";
import { readListedText } from "@/lib/directory-text";
import { gitBlobSha } from "@/lib/git-blob";

type MediaMetadata = {
  alt?: string;
  caption?: string;
  tags?: string[];
};

async function buildMediaSearchDocuments(storage: StorageAdapter, campaign: Campaign): Promise<SearchDocument[]> {
  const [entries, metadata] = await Promise.all([
    storage.listDirectory("wiki/media"),
    (async () => {
      try {
        const entry = (await storage.listDirectoryTextFiles("wiki/media", ".json")).find((item) => item.name === "media.json");
        const file = entry && await readListedText(storage, entry);
        return JSON.parse(file?.text || "{}") as Record<string, MediaMetadata>;
      } catch {
        return {} as Record<string, MediaMetadata>;
      }
    })()
  ]);

  return entries
    .filter((entry) => entry.type === "file" && entry.name !== ".gitkeep" && entry.path !== "wiki/media/media.json")
    .map((entry) => {
      const item = metadata[entry.path] || {};
      const tags = item.tags || [];
      const title = item.alt || entry.name;
      const text = [entry.name, entry.path, item.alt, item.caption, ...tags].filter(Boolean).join("\n");
      return {
        id: `${campaign.id}:media:${entry.path}`,
        campaignId: campaign.id,
        campaignName: campaign.name,
        slug: `media/${entry.name}`,
        title,
        category: "media",
        summary: item.caption || entry.path,
        tags,
        aliases: [entry.name],
        visibility: "gm" as const,
        approvalStatus: "approved" as const,
        text,
        playerText: "",
        links: [],
        backlinks: [],
        keyLinks: []
      };
    });
}

const SNAPSHOT_EXCERPT_LENGTH = 300;

/**
 * The committed snapshot is a navigation/search index, not a content store.
 * Full page bodies live in the Markdown files (canonical) and the SQLite FTS
 * table (live search); committing them here doubled every page body into a
 * multi-megabyte JSON blob that was rewritten wholesale on every rebuild,
 * bloating repo history and blowing past GitHub's 1 MB contents responses.
 * A short player-safe excerpt is kept for review lists and previews.
 */
export function leanSnapshotDocs(docs: SearchDocument[]): SearchDocument[] {
  return docs.map((doc) => ({
    ...doc,
    excerpt: (doc.playerText || "").replace(/\s+/g, " ").trim().slice(0, SNAPSHOT_EXCERPT_LENGTH),
    text: "",
    playerText: ""
  }));
}

const searchIndexPath = "wiki/search/index.json";

async function sameSearchIndex(files: StorageAdapter, text: string) {
  const entry = (await files.listDirectory("wiki/search")).find((item) => item.name === "index.json");
  if (!entry) return false;
  return files.isLocal ? (await files.getTextFile(searchIndexPath)).text === text : entry.sha === gitBlobSha(text);
}

async function sameManifest(files: StorageAdapter, manifest: ReturnType<typeof buildRepositoryManifestFromSearchDocuments>) {
  try {
    const existing = JSON.parse((await files.getTextFile(repositoryManifestPath)).text);
    return JSON.stringify({ ...existing, generatedAt: "" }) === JSON.stringify({ ...manifest, generatedAt: "" });
  } catch {
    return false;
  }
}

/**
 * Bring live search up to date and return the index files that need writing.
 *
 * Live search covers the working copy, pending edits included. The committed
 * files describe only what the repository will hold: its own pages plus any in
 * `uploading`. Otherwise an edit that is later undone would stay in the index.
 * Files that would not change are left out.
 */
export async function buildIndexUpdate(files: StorageAdapter, campaign: Campaign, uploading = new Map<string, WikiPage>()) {
  await refreshPageCacheFrom(files, campaign);
  const [media, listing] = await Promise.all([buildMediaSearchDocuments(files, campaign), files.listDirectoryTextFiles("wiki/pages")]);
  // No awaits from here to the database write: a save in between would be lost.
  const docs = [...pageSearchDocuments(campaign, readPageCache(campaign.id).pages), ...media];
  upsertSearchDocuments(campaign.id, docs);
  const inRepository = new Set(listing.map((entry) => entry.name.replace(/\.md$/, "")));
  const portable = [...pageSearchDocuments(campaign, readRepositoryPages(campaign.id, inRepository, uploading)), ...media];

  const searchText = JSON.stringify(leanSnapshotDocs(portable), null, 2) + "\n";
  const manifest = buildRepositoryManifestFromSearchDocuments(portable);
  const changes: { path: string; content: string }[] = [];
  if (!(await sameSearchIndex(files, searchText))) changes.push({ path: searchIndexPath, content: searchText });
  // Both files describe the same pages, so a changed search index settles it.
  if ((changes.length && !files.isLocal) || !(await sameManifest(files, manifest))) {
    changes.push({ path: repositoryManifestPath, content: serializeRepositoryManifest(manifest) });
  }
  return { docs, changes };
}

export async function rebuildSearchIndex(storage: StorageAdapter, campaign: Campaign) {
  for (let attempt = 0; ; attempt++) {
    const { head, files } = await storage.snapshot();
    const { docs, changes } = await buildIndexUpdate(files, campaign);
    try {
      if (changes.length) await storage.commitFiles(changes, "CampaignRepo: update repository index", head);
      return docs;
    } catch (error) {
      // Somebody else committed meanwhile. Index the newer commit instead.
      if (!isConflictError(error) || attempt >= 2) throw error;
    }
  }
}

export async function removePageFromSearchIndex(storage: StorageAdapter, campaign: Campaign, slug: string) {
  deleteSearchDocument(campaign.id, slug);
  try {
    const existing = await storage.getTextFile("wiki/search/index.json");
    const docs = JSON.parse(existing.text) as SearchDocument[];
    const next = docs.filter((doc) => doc.slug !== slug || doc.category === "media");
    if (next.length === docs.length) return;
    await storage.putFile(
      "wiki/search/index.json",
      JSON.stringify(next, null, 2) + "\n",
      `CampaignRepo: remove ${slug} from search snapshot`,
      existing.sha
    );
  } catch (error) {
    console.error(`Could not remove ${slug} from search snapshot for campaign ${campaign.id}.`, error);
  }
}

const scheduledRebuilds = new Map<number, ReturnType<typeof setTimeout>>();

export function scheduleSearchIndexRebuild(campaign: Campaign, delayMs = 15_000) {
  const existing = scheduledRebuilds.get(campaign.id);
  if (existing) clearTimeout(existing);
  persistPendingJob(campaign.id, "rebuild", Date.now() + delayMs);
  const timer = setTimeout(() => {
    scheduledRebuilds.delete(campaign.id);
    void executePendingJob({ campaignId: campaign.id, kind: "rebuild", dueAt: Date.now() }, async () => {
      const storage = getStorageAdapter(campaign);
      if (!storage) throw new Error("Campaign storage is unavailable.");
      await rebuildSearchIndex(storage, campaign);
    });
  }, delayMs);
  timer.unref?.(); // The job is saved, so it must not hold up a shutdown.
  scheduledRebuilds.set(campaign.id, timer);
}
