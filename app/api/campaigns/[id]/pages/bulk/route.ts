import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { canManageCampaign, deleteSearchDocument, getCampaign } from "@/lib/db";
import { getStorageAdapter } from "@/lib/storage";
import { parsePage, serializePage } from "@/lib/markdown";
import { slugify } from "@/lib/slug";
import { editPages } from "@/lib/page-edits";
import { listDirtySlugs } from "@/lib/sync-queue";
import type { WikiPage, WikiPageFrontmatter } from "@/lib/types";
import { removePageFromCache, upsertPageInCache } from "@/lib/page-cache";
import { rebuildSearchIndex } from "@/lib/search";
import {
  manifestPageFromWikiPage,
  readRepositoryManifestText,
  repositoryManifestPath,
  serializeRepositoryManifest,
  upsertManifestPage
} from "@/lib/repository-manifest";

export const dynamic = "force-dynamic";

const schema = z.object({
  slugs: z.array(z.string().min(1)).min(1),
  set: z
    .object({
      category: z.string().min(1).max(40).regex(/^[a-z0-9_/-]+$/).optional(),
      visibility: z.enum(["gm", "players"]).optional(),
      approvalStatus: z.enum(["approved", "unapproved", "rejected"]).optional(),
      parent: z.string().optional()
    })
    .optional(),
  addTags: z.array(z.string().min(1)).optional(),
  removeTags: z.array(z.string().min(1)).optional()
}).refine(
  (d) => (d.set && Object.values(d.set).some((v) => v !== undefined)) || (d.addTags?.length ?? 0) > 0 || (d.removeTags?.length ?? 0) > 0,
  { message: "Provide at least one field to change." }
);

/** Find a page by slug, name or alias, in that order of preference. */
function findPageSlug(pages: WikiPage[], wanted: string) {
  const keys = [wanted.toLowerCase(), slugify(wanted)].filter(Boolean);
  const matches = (value: string) => keys.includes(value.toLowerCase()) || keys.includes(slugify(value));
  return (pages.find((page) => matches(page.slug))
    || pages.find((page) => matches(page.frontmatter.name))
    || pages.find((page) => (page.frontmatter.aliases || []).some((alias) => matches(String(alias)))))?.slug;
}

function changedFrontmatter(frontmatter: WikiPageFrontmatter, input: z.infer<typeof schema>, editor: string, parentSlug?: string): WikiPageFrontmatter {
  const fm = { ...frontmatter, lastEditedBy: `${editor} via bulk edit` };
  if (input.set?.category) { fm.category = input.set.category; fm.type = input.set.category; }
  if (input.set?.visibility) { fm.visibility = input.set.visibility; fm.knownToPlayers = input.set.visibility === "players"; }
  if (input.set?.approvalStatus) fm.approvalStatus = input.set.approvalStatus;
  if (input.set?.parent !== undefined) {
    if (input.set.parent === "") delete fm.parent;
    else fm.parent = parentSlug || input.set.parent.trim();
  }
  if (input.addTags?.length || input.removeTags?.length) {
    const tags = new Set(fm.tags || []);
    for (const tag of input.addTags ?? []) tags.add(tag);
    for (const tag of input.removeTags ?? []) tags.delete(tag);
    fm.tags = [...tags].sort();
  }
  return fm;
}

const deleteSchema = z.object({
  slugs: z.array(z.string().min(1)).min(1)
});

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const campaign = getCampaign(user.id, Number(id));
  if (!campaign) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!canManageCampaign(user.id, campaign.id)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const storage = getStorageAdapter(campaign, user.githubToken);
  if (!storage) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const activeStorage = storage;

  const input = schema.parse(await req.json());
  const wanted = new Set(input.slugs);

  if (campaign.storageBackend === "github") {
    try {
      const result = await editPages(storage, campaign, (page, all) => {
        if (!wanted.has(page.slug)) return null;
        const parent = input.set?.parent?.trim();
        return { frontmatter: changedFrontmatter(page.frontmatter, input, user.name, parent && findPageSlug(all, parent)), content: page.content };
      });
      return NextResponse.json({ ok: true, updated: result.updated.length, conflicts: result.conflicts, syncPending: result.syncPending });
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load the pages." }, { status: 503 });
    }
  }

  const files = await storage.listDirectoryTextFiles("wiki/pages");
  const fullFileCache = new Map<string, { text: string; sha: string }>();
  async function getFullFile(file: (typeof files)[number]) {
    const cached = fullFileCache.get(file.path);
    if (cached) return cached;
    const fullFile = file.text === null ? await activeStorage.getTextFile(file.path) : { text: file.text, sha: file.sha };
    fullFileCache.set(file.path, fullFile);
    return fullFile;
  }
  const parentByInput = new Map<string, string>();
  // slugify() yields "" for input with no usable characters. An empty key would
  // let an unusable requested parent match an arbitrary page, so never store or
  // look one up.
  const rememberParent = (key: string, slug: string) => { if (key) parentByInput.set(key, slug); };
  const findParent = (key: string) => (key ? parentByInput.get(key) : undefined);
  for (const file of files) {
    const slug = file.name.replace(/\.md$/, "");
    rememberParent(slug.toLowerCase(), slug);
    rememberParent(slugify(slug), slug);
    if (file.text) {
      const page = parsePage(slug, file.text, file.sha);
      rememberParent(page.frontmatter.name.toLowerCase(), slug);
      rememberParent(slugify(page.frontmatter.name), slug);
      for (const alias of page.frontmatter.aliases || []) {
        rememberParent(String(alias).toLowerCase(), slug);
        rememberParent(slugify(String(alias)), slug);
      }
    }
  }
  const requestedParent = input.set?.parent?.trim();
  if (requestedParent && requestedParent !== "__clear__" && !findParent(requestedParent.toLowerCase()) && !findParent(slugify(requestedParent))) {
    for (const file of files) {
      const slug = file.name.replace(/\.md$/, "");
      const fullFile = await getFullFile(file);
      const page = parsePage(slug, fullFile.text, fullFile.sha);
      rememberParent(page.frontmatter.name.toLowerCase(), slug);
      rememberParent(slugify(page.frontmatter.name), slug);
      for (const alias of page.frontmatter.aliases || []) {
        rememberParent(String(alias).toLowerCase(), slug);
        rememberParent(slugify(String(alias)), slug);
      }
      if (findParent(requestedParent.toLowerCase()) || findParent(slugify(requestedParent))) break;
    }
  }
  const updates: { path: string; content: string }[] = [];
  const updatedPages: ReturnType<typeof parsePage>[] = [];
  for (const file of files) {
    const slug = file.name.replace(/\.md$/, "");
    if (!wanted.has(slug)) continue;
    const fullFile = await getFullFile(file);
    const page = parsePage(slug, fullFile.text, fullFile.sha);
    rememberParent(page.frontmatter.name.toLowerCase(), slug);
    rememberParent(slugify(page.frontmatter.name), slug);
    const parent = input.set?.parent?.trim();
    const fm = changedFrontmatter(page.frontmatter, input, user.name, parent && (findParent(parent.toLowerCase()) || findParent(slugify(parent))));
    const path = `wiki/pages/${slug}.md`;
    const content = serializePage(fm, page.content);
    updates.push({ path, content });
    updatedPages.push(parsePage(slug, content, fullFile.sha));
  }

  if (updates.length) {
    const updatedCount = updates.length;
    try {
      const existingManifest = await storage.getTextFile(repositoryManifestPath);
      const manifest = readRepositoryManifestText(existingManifest.text);
      const nextManifest = updatedPages.reduce(
        (current, page) => upsertManifestPage(current, manifestPageFromWikiPage(page.slug, `wiki/pages/${page.slug}.md`, page)),
        manifest
      );
      updates.push({ path: repositoryManifestPath, content: serializeRepositoryManifest(nextManifest) });
    } catch {
      // Older campaign repos may not have a manifest yet. The search rebuild
      // below will create one, but repos with a manifest get an immediate list update.
    }
    await storage.commitFiles(updates, `CampaignRepo: bulk edit ${updatedCount} pages`);
    for (const page of updatedPages) upsertPageInCache(campaign.id, page);
    // The page writes above are the source of truth and have already landed.
    // A failed snapshot rebuild must not turn a successful edit into an error —
    // report the stale indexes instead; health/Repair reconciles them.
    try {
      await rebuildSearchIndex(storage, campaign);
    } catch (error) {
      return NextResponse.json({
        ok: true,
        updated: updatedCount,
        indexesStale: true,
        staleReason: error instanceof Error ? error.message : "Search/manifest rebuild failed."
      });
    }
    return NextResponse.json({ ok: true, updated: updatedCount });
  }
  return NextResponse.json({ ok: true, updated: 0 });
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const campaign = getCampaign(user.id, Number(id));
  if (!campaign) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!canManageCampaign(user.id, campaign.id)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const storage = getStorageAdapter(campaign, user.githubToken);
  if (!storage) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const input = deleteSchema.parse(await req.json());
  const wanted = new Set(input.slugs);
  const pending = campaign.storageBackend === "github" ? listDirtySlugs(campaign.id).filter((slug) => wanted.has(slug)) : [];
  if (pending.length) {
    return NextResponse.json({ error: `Sync pending edits before deleting: ${pending.join(", ")}.`, pending }, { status: 409 });
  }
  const files = await storage.listDirectoryTextFiles("wiki/pages");
  const deletes = files
    .map((file) => file.name.replace(/\.md$/, ""))
    .filter((slug) => wanted.has(slug))
    .map((slug) => ({ path: `wiki/pages/${slug}.md`, delete: true as const }));

  if (deletes.length) {
    const commitFiles: ({ path: string; content: string } | { path: string; delete: true })[] = [...deletes];
    try {
      const existingManifest = await storage.getTextFile(repositoryManifestPath);
      const manifest = readRepositoryManifestText(existingManifest.text);
      const removedSlugs = new Set(
        deletes.map((file) => file.path.replace(/^wiki\/pages\//, "").replace(/\.md$/, ""))
      );
      const removedIds = new Set(
        manifest.pages
          .filter((page) => {
            const slug = page.path.replace(/^wiki\/pages\//, "").replace(/\.md$/, "");
            return removedSlugs.has(slug) || removedSlugs.has(page.id);
          })
          .map((page) => page.id.toLowerCase())
      );
      const pages = manifest.pages
        .filter((page) => !removedIds.has(page.id.toLowerCase()))
        .map((page) => ({
          ...page,
          links: page.links.map((link) => (removedIds.has(String(link).toLowerCase()) ? `unresolved:${String(link)}` : link)),
          playerLinks: page.playerLinks?.map((link) => (removedIds.has(String(link).toLowerCase()) ? `unresolved:${String(link)}` : link))
        }));
      commitFiles.push({
        path: repositoryManifestPath,
        content: serializeRepositoryManifest({ ...manifest, generatedAt: new Date().toISOString(), pages })
      });
    } catch {
      // Missing or stale manifests are reconciled by the rebuild below.
    }
    await storage.commitFiles(commitFiles, `CampaignRepo: bulk delete ${deletes.length} pages`);
    for (const slug of deletes.map((file) => file.path.replace(/^wiki\/pages\//, "").replace(/\.md$/, ""))) {
      removePageFromCache(campaign.id, slug);
      deleteSearchDocument(campaign.id, slug);
    }
    // Deletes have landed; a failed snapshot rebuild is stale indexes, not a
    // failed delete.
    try {
      await rebuildSearchIndex(storage, campaign);
    } catch (error) {
      return NextResponse.json({
        ok: true,
        deleted: deletes.length,
        missing: input.slugs.length - deletes.length,
        indexesStale: true,
        staleReason: error instanceof Error ? error.message : "Search/manifest rebuild failed."
      });
    }
  }

  return NextResponse.json({ ok: true, deleted: deletes.length, missing: input.slugs.length - deletes.length });
}
