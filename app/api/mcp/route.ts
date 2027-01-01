import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { canManageCampaign, getCampaign, listCampaigns, searchDocs } from "@/lib/db";
import { parsePage, serializePage, stripGmBlocks } from "@/lib/markdown";
import { sanitizePlayerPage, visibleForRole } from "@/lib/player-view";
import { gameTypeFromTemplateDirName, templateDirName, categoryIds, defaultFrontmatter, gameTypes, starterBody } from "@/lib/templates";
import { slugify } from "@/lib/slug";
import { aliasMapFromPages, resolveTarget } from "@/lib/links";
import { scheduleSearchIndexRebuild } from "@/lib/search";
import { refreshPageCache, upsertPageInCache } from "@/lib/page-cache";
import { editPage, editPages } from "@/lib/page-edits";
import { readListedText } from "@/lib/directory-text";
import { pagesHeldFromPlayers, readCurrentPage, withWorkingPages } from "@/lib/working-pages";
import { optimizeImageUpload } from "@/lib/media-optimize";
import { getStorageAdapter, isNotFoundError, type StorageAdapter } from "@/lib/storage";
import type { Campaign, CampaignGraphEdge, CampaignGraphNode, CampaignMedia, CampaignTimelineItem, Category, GameType, WikiPage, WikiTemplate } from "@/lib/types";

export const dynamic = "force-dynamic";

type RpcRequest = {
  jsonrpc?: "2.0";
  id?: string | number;
  method: string;
  params?: any;
};

function rpc(id: RpcRequest["id"], result: unknown) {
  return NextResponse.json({ jsonrpc: "2.0", id, result });
}

function rpcError(id: RpcRequest["id"], code: number, message: string, status = 400) {
  return NextResponse.json({ jsonrpc: "2.0", id, error: { code, message } }, { status });
}

// tools/call results must be MCP content blocks, not raw data.
function toolResult(id: RpcRequest["id"], data: unknown) {
  const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  return NextResponse.json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
}

function requireManage(userId: number, campaign: Campaign) {
  if (!canManageCampaign(userId, campaign.id)) throw new Error("Forbidden");
}

function mediaType(name: string): CampaignMedia["mediaType"] {
  const lower = name.toLowerCase();
  if (/\.(png|jpe?g|gif|webp|svg)$/.test(lower)) return "image";
  if (lower.endsWith(".pdf")) return "pdf";
  if (/\.(mp3|wav|ogg|m4a|flac)$/.test(lower)) return "audio";
  return "other";
}

async function readMediaMetadata(storage: StorageAdapter) {
  try {
    const file = await storage.getTextFile("wiki/media/media.json");
    return JSON.parse(file.text || "{}") as Record<string, { alt?: string; caption?: string; tags?: string[] }>;
  } catch (error) {
    if (isNotFoundError(error)) return {};
    throw error;
  }
}

// Keep the exact basename (only stripping directories and unsafe chars) so the
// stored path matches the /wiki/media/<file> links already inside page bodies.
function safeMediaName(fileName: string) {
  const base = String(fileName).replace(/^.*[\\/]/, "").trim();
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "");
  return cleaned || "upload";
}

async function listMcpTemplates(storage: StorageAdapter, campaign: Campaign): Promise<WikiTemplate[]> {
  const rootEntries = await storage.listDirectory("wiki/templates");
  const templates: WikiTemplate[] = [];
  for (const dir of rootEntries.filter((entry) => entry.type === "dir")) {
    const entries = await storage.listDirectory(dir.path);
    for (const entry of entries.filter((item) => item.type === "file" && item.name.endsWith(".md"))) {
      const file = await storage.getTextFile(entry.path);
      const slug = entry.name.replace(/\.md$/, "");
      const page = parsePage(slug, file.text, file.sha);
      templates.push({ slug, path: entry.path, sha: file.sha, gameType: gameTypeFromTemplateDirName(dir.name) as GameType, category: page.frontmatter.category, name: page.frontmatter.name, summary: page.frontmatter.summary, content: page.content });
    }
  }
  return templates.sort((a, b) => `${a.gameType}:${a.category}:${a.name}`.localeCompare(`${b.gameType}:${b.category}:${b.name}`));
}

async function listMcpMedia(storage: StorageAdapter): Promise<CampaignMedia[]> {
  const [entries, metadata] = await Promise.all([storage.listDirectory("wiki/media"), readMediaMetadata(storage)]);
  return entries
    .filter((entry) => entry.type === "file" && entry.name !== ".gitkeep" && entry.path !== "wiki/media/media.json")
    .map((entry) => {
      const type = mediaType(entry.name);
      const itemMetadata = metadata[entry.path] || {};
      return {
        name: entry.name,
        path: entry.path,
        sha: entry.sha,
        size: entry.size,
        downloadUrl: entry.downloadUrl,
        mediaType: type,
        alt: itemMetadata.alt,
        caption: itemMetadata.caption,
        tags: itemMetadata.tags || [],
        markdown: type === "image" ? `![${itemMetadata.alt || entry.name}](/wiki/media/${entry.name})` : `[${itemMetadata.alt || entry.name}](/wiki/media/${entry.name})`
      };
    });
}

async function buildMcpGraph(storage: StorageAdapter, campaign: Campaign) {
  const current = (await refreshPageCache(storage, campaign)).pages;
  const allPages = campaign.role === "player" ? withWorkingPages(campaign.id, current, "player").map((page) => sanitizePlayerPage(page)) : current;
  const pages = allPages.filter((page) => visibleForRole(page, campaign.role));
  const aliases = aliasMapFromPages(pages);
  const visibleSlugs = new Set(pages.map((page) => page.slug));
  const backlinks = new Map<string, string[]>();
  const edges: CampaignGraphEdge[] = [];
  for (const page of pages) {
    for (const link of page.outgoingLinks) {
      const target = resolveTarget(aliases, link.target);
      const missing = !visibleSlugs.has(target);
      if (!missing) backlinks.set(target, [...(backlinks.get(target) || []), page.slug]);
      if (campaign.role !== "player" || !missing) edges.push({ source: page.slug, target, label: link.label, missing });
    }
  }
  const nodes: CampaignGraphNode[] = pages.map((page) => ({
    slug: page.slug,
    name: page.frontmatter.name,
    category: page.frontmatter.category,
    summary: page.frontmatter.summary,
    tags: page.frontmatter.tags,
    visibility: page.frontmatter.visibility,
    approvalStatus: page.frontmatter.approvalStatus,
    keyLinks: page.frontmatter.keyLinks,
    outgoingLinks: page.outgoingLinks.map((link) => resolveTarget(aliases, link.target)).filter((target) => campaign.role !== "player" || visibleSlugs.has(target)),
    backlinks: backlinks.get(page.slug) || []
  }));
  const timeline: CampaignTimelineItem[] = pages
    .filter((page) => page.frontmatter.category === "event")
    .map((page) => ({
      slug: page.slug,
      name: page.frontmatter.name,
      summary: page.frontmatter.summary,
      eventDate: page.frontmatter.eventDate || page.frontmatter.timelineDate,
      era: page.frontmatter.era,
      track: page.frontmatter.track,
      tags: page.frontmatter.tags,
      visibility: page.frontmatter.visibility,
      approvalStatus: page.frontmatter.approvalStatus
    }))
    .sort((a, b) => (a.eventDate || "9999").localeCompare(b.eventDate || "9999") || a.name.localeCompare(b.name));
  return { nodes, edges, timeline };
}

async function listMcpReviewPages(storage: StorageAdapter, campaign: Campaign) {
  const pages = (await refreshPageCache(storage, campaign)).pages;
  return pages.filter((page) => page.frontmatter.approvalStatus !== "approved").map((page) => ({
    slug: page.slug,
    name: page.frontmatter.name,
    category: page.frontmatter.category,
    visibility: page.frontmatter.visibility,
    approvalStatus: page.frontmatter.approvalStatus,
    summary: page.frontmatter.summary,
    lastEditedBy: page.frontmatter.lastEditedBy
  }));
}

export async function GET(req: Request) {
  let user: Awaited<ReturnType<typeof requireApiUser>>;
  try {
    user = await requireApiUser(req);
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return NextResponse.json({
    name: "CampaignRepo MCP",
    resources: [
      "campaignrepo://campaigns",
      "campaignrepo://campaign/{campaignId}/pages",
      "campaignrepo://campaign/{campaignId}/page/{slug}",
      "campaignrepo://campaign/{campaignId}/search",
      "campaignrepo://campaign/{campaignId}/templates",
      "campaignrepo://campaign/{campaignId}/media",
      "campaignrepo://campaign/{campaignId}/graph"
    ],
    tools: [
      "search_campaign",
      "search_all_repos",
      "get_page",
      "create_page",
      "create_pages",
      "propose_page_update",
      "update_pages",
      "list_templates",
      "create_template",
      "list_media",
      "upload_media",
      "get_campaign_graph",
      "list_review_queue",
      "review_page",
      "get_repo_setup_instructions"
    ],
    user: { id: user.id, email: user.email }
  });
}

export async function POST(req: Request) {
  const body = (await req.json()) as RpcRequest;
  const params = body.params || {};

  // MCP lifecycle: initialize advertises capabilities; the initialized
  // notification needs no response. Both run before auth so a client can
  // complete the handshake, but every data method below requires a user.
  if (body.method === "initialize") {
    return rpc(body.id, {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {}, resources: {} },
      serverInfo: { name: "CampaignRepo MCP", version: "1.0.0" }
    });
  }
  if (body.method === "notifications/initialized" || body.method === "notifications/cancelled") {
    return new NextResponse(null, { status: 202 });
  }

  let user: Awaited<ReturnType<typeof requireApiUser>>;
  try {
    user = await requireApiUser(req);
  } catch {
    return rpcError(body.id, -32001, "Unauthorized", 401);
  }

  if (body.method === "resources/list") {
    return rpc(body.id, {
      resources: listCampaigns(user.id).map((campaign) => ({
        uri: `campaignrepo://campaign/${campaign.id}/pages`,
        name: campaign.name,
        description: campaign.storageBackend === "local" ? (campaign.localPath || "local") : `${campaign.owner}/${campaign.repo}`
      }))
    });
  }

  if (body.method === "tools/list") {
    const campaignId = { type: "number", description: "Numeric campaign id (the number in the campaign URL)." };
    const obj = (properties: Record<string, unknown>, required: string[]) => ({ type: "object", properties, required });
    return rpc(body.id, {
      tools: [
        { name: "search_campaign", description: "Search one campaign repo.", inputSchema: obj({ campaignId, query: { type: "string" } }, ["campaignId", "query"]) },
        { name: "search_all_repos", description: "Search all repos authorized for the user.", inputSchema: obj({ query: { type: "string" } }, ["query"]) },
        { name: "get_page", description: "Read a wiki page by slug.", inputSchema: obj({ campaignId, slug: { type: "string" } }, ["campaignId", "slug"]) },
        { name: "create_page", description: "Create a wiki page (lands as unapproved for GM review).", inputSchema: obj({ campaignId, name: { type: "string" }, category: { type: "string", enum: [...categoryIds] }, content: { type: "string", description: "Markdown body. :::gm blocks are GM-only." } }, ["campaignId", "name"]) },
        { name: "create_pages", description: "Create MANY wiki pages in a SINGLE commit (lands unapproved for GM review). Use this for bulk imports/conversions instead of calling create_page in a loop — it avoids GitHub secondary rate limits.", inputSchema: obj({ campaignId, pages: { type: "array", description: "Pages to create.", items: { type: "object", properties: { name: { type: "string" }, category: { type: "string", enum: [...categoryIds] }, content: { type: "string", description: "Markdown body. :::gm blocks are GM-only." } }, required: ["name"] } } }, ["campaignId", "pages"]) },
        { name: "propose_page_update", description: "Update a page (lands as unapproved for GM review).", inputSchema: obj({ campaignId, slug: { type: "string" }, content: { type: "string" }, frontmatter: { type: "object", additionalProperties: true } }, ["campaignId", "slug"]) },
        { name: "update_pages", description: "Update frontmatter on MANY existing pages in a SINGLE commit (e.g. bulk re-categorize). Preserves each page's approval status. Use this instead of propose_page_update in a loop to avoid GitHub secondary rate limits.", inputSchema: obj({ campaignId, updates: { type: "array", description: "Pages to update by slug.", items: { type: "object", properties: { slug: { type: "string" }, category: { type: "string", enum: [...categoryIds], description: "New category (also sets type)." }, frontmatter: { type: "object", additionalProperties: true, description: "Other frontmatter fields to merge." } }, required: ["slug"] } } }, ["campaignId", "updates"]) },
        { name: "list_templates", description: "List campaign templates grouped by game type.", inputSchema: obj({ campaignId }, ["campaignId"]) },
        { name: "create_template", description: "Create a campaign template in the repo.", inputSchema: obj({ campaignId, name: { type: "string" }, gameType: { type: "string" }, category: { type: "string", enum: [...categoryIds] }, summary: { type: "string" }, tags: { type: "array", items: { type: "string" } }, content: { type: "string" } }, ["campaignId", "name"]) },
        { name: "list_media", description: "List uploaded campaign media and Markdown links.", inputSchema: obj({ campaignId }, ["campaignId"]) },
        { name: "upload_media", description: "Upload an image/file to the campaign's media folder so it renders in pages. Provide base64-encoded file bytes. The fileName is kept as-is so it matches /wiki/media/<fileName> links in page bodies.", inputSchema: obj({ campaignId, fileName: { type: "string", description: "File name to store, e.g. house_silverridge.png. Kept verbatim." }, base64: { type: "string", description: "Base64-encoded file contents (no data: prefix)." }, alt: { type: "string", description: "Optional alt text / caption stored in media.json." } }, ["campaignId", "fileName", "base64"]) },
        { name: "get_campaign_graph", description: "Return relationship graph and timeline data.", inputSchema: obj({ campaignId }, ["campaignId"]) },
        { name: "list_review_queue", description: "List unapproved or rejected pages awaiting GM review.", inputSchema: obj({ campaignId }, ["campaignId"]) },
        { name: "review_page", description: "Approve or reject a page from the GM review queue.", inputSchema: obj({ campaignId, slug: { type: "string" }, decision: { type: "string", enum: ["approved", "rejected"] } }, ["campaignId", "slug", "decision"]) },
        { name: "get_repo_setup_instructions", description: "Return instructions for building or repairing a campaign repo.", inputSchema: obj({ campaignId }, ["campaignId"]) }
      ]
    });
  }

  if (body.method === "tools/call") {
    const name = params.name;
    const args = params.arguments || {};
    if (name === "search_campaign" || name === "search_all_repos") {
      return toolResult(body.id, searchDocs(user.id, args.query || "", name === "search_campaign" ? Number(args.campaignId) : undefined, "gm"));
    }
    function storageFor(campaign: Campaign) {
      const s = getStorageAdapter(campaign, user.githubToken);
      if (!s) throw new Error("Campaign not found");
      return s;
    }
    if (name === "get_page") {
      const campaign = getCampaign(user.id, Number(args.campaignId));
      if (!campaign) throw new Error("Campaign not found");
      const storage = storageFor(campaign);
      const page = await readCurrentPage(storage, campaign.id, String(args.slug));
      if (!visibleForRole(page, campaign.role) || (campaign.role === "player" && pagesHeldFromPlayers(campaign.id).has(page.slug))) {
        throw new Error("Forbidden");
      }
      return toolResult(body.id, campaign.role === "player" ? sanitizePlayerPage(page) : page);
    }
    if (name === "create_page") {
      const campaign = getCampaign(user.id, Number(args.campaignId));
      if (!campaign) throw new Error("Campaign not found");
      if (!canManageCampaign(user.id, campaign.id)) throw new Error("Forbidden");
      const storage = storageFor(campaign);
      const title = String(args.name || "AI Draft");
      const slug = slugify(title) || "untitled";
      const fm = { ...defaultFrontmatter(title, args.category || "npc", "gm"), approvalStatus: "unapproved" as const, lastEditedBy: "AI via MCP" };
      const content = args.content || starterBody(title, fm.category, campaign.gameType as any);
      const pageText = serializePage(fm, content);
      const saved = await storage.putFile(`wiki/pages/${slug}.md`, pageText, `CampaignRepo MCP: create unapproved ${title}`);
      upsertPageInCache(campaign.id, parsePage(slug, pageText, saved?.sha));
      scheduleSearchIndexRebuild(campaign);
      return toolResult(body.id, { slug, approvalStatus: "unapproved" });
    }
    if (name === "create_pages") {
      const campaign = getCampaign(user.id, Number(args.campaignId));
      if (!campaign) throw new Error("Campaign not found");
      if (!canManageCampaign(user.id, campaign.id)) throw new Error("Forbidden");
      const storage = storageFor(campaign);
      const input = Array.isArray(args.pages) ? args.pages : [];
      if (!input.length) throw new Error("pages must be a non-empty array");
      const slugs: string[] = [];
      const taken = new Set((await storage.listDirectoryTextFiles("wiki/pages")).map((file) => file.name.toLowerCase()));
      const existing: string[] = [];
      const files = input.flatMap((p: any) => {
        const title = String(p?.name || "AI Draft");
        const slug = slugify(title) || "untitled";
        // Creating must never replace a page, including one made earlier in this call.
        if (taken.has(`${slug}.md`.toLowerCase())) { existing.push(slug); return []; }
        taken.add(`${slug}.md`.toLowerCase());
        slugs.push(slug);
        const fm = { ...defaultFrontmatter(title, p?.category || "npc", "gm"), approvalStatus: "unapproved" as const, lastEditedBy: "AI via MCP" };
        const content = p?.content || starterBody(title, fm.category, campaign.gameType as any);
        return [{ path: `wiki/pages/${slug}.md`, content: serializePage(fm, content) }];
      });
      if (!files.length) throw new Error(`Every page already exists: ${existing.join(", ")}. Use propose_page_update to change them.`);
      const result = await storage.commitFiles(files, `CampaignRepo MCP: create ${files.length} unapproved pages`);
      scheduleSearchIndexRebuild(campaign);
      return toolResult(body.id, { created: files.length, slugs, existing, commit: result?.commit, approvalStatus: "unapproved" });
    }
    if (name === "update_pages") {
      const campaign = getCampaign(user.id, Number(args.campaignId));
      if (!campaign) throw new Error("Campaign not found");
      if (!canManageCampaign(user.id, campaign.id)) throw new Error("Forbidden");
      const storage = storageFor(campaign);
      const updates = Array.isArray(args.updates) ? args.updates : [];
      if (!updates.length) throw new Error("updates must be a non-empty array");
      const bySlug = new Map<string, any>(updates.map((update: any) => [String(update?.slug || ""), update]));
      const changed = (page: WikiPage, update: any) => {
        const patch: Record<string, unknown> = { ...(update?.frontmatter || {}) };
        if (update?.category) { patch.category = update.category; patch.type = update.category; }
        return { frontmatter: { ...page.frontmatter, ...patch, lastEditedBy: "AI via MCP" }, content: page.content };
      };
      if (campaign.storageBackend === "github") {
        const found = new Set<string>();
        const result = await editPages(storage, campaign, (page) => {
          const update = bySlug.get(page.slug);
          if (!update) return null;
          found.add(page.slug);
          return changed(page, update);
        });
        return toolResult(body.id, { updated: result.updated.length, missing: [...bySlug.keys()].filter((slug) => !found.has(slug)), conflicts: result.conflicts, syncPending: result.syncPending });
      }
      const listed = (await storage.listDirectoryTextFiles("wiki/pages")).filter((file) => bySlug.has(file.name.replace(/\.md$/, "")));
      const files = await Promise.all(listed.map(async (entry) => {
        const file = await readListedText(storage, entry);
        const slug = file.name.replace(/\.md$/, "");
        const next = changed(parsePage(slug, file.text, file.sha), bySlug.get(slug));
        return { path: file.path, slug, content: serializePage(next.frontmatter, next.content) };
      }));
      const missing = [...bySlug.keys()].filter((slug) => !files.some((file) => file.slug === slug));
      const result = files.length ? await storage.commitFiles(files.map(({ path, content }) => ({ path, content })), `CampaignRepo MCP: update ${files.length} pages`) : null;
      scheduleSearchIndexRebuild(campaign);
      return toolResult(body.id, { updated: files.length, missing, commit: result?.commit });
    }
    if (name === "propose_page_update") {
      const campaign = getCampaign(user.id, Number(args.campaignId));
      if (!campaign) throw new Error("Campaign not found");
      if (!canManageCampaign(user.id, campaign.id)) throw new Error("Forbidden");
      const storage = storageFor(campaign);
      const { syncPending } = await editPage(storage, campaign, String(args.slug), (page) => ({
        frontmatter: { ...page.frontmatter, ...(args.frontmatter || {}), approvalStatus: "unapproved" as const, lastEditedBy: "AI via MCP" },
        content: args.content || page.content
      }), `CampaignRepo MCP: propose update ${args.slug}`);
      return toolResult(body.id, { ok: true, approvalStatus: "unapproved", syncPending });
    }
    if (name === "list_templates") {
      const campaign = getCampaign(user.id, Number(args.campaignId));
      if (!campaign) throw new Error("Campaign not found");
      requireManage(user.id, campaign);
      return toolResult(body.id, await listMcpTemplates(storageFor(campaign), campaign));
    }
    if (name === "create_template") {
      const campaign = getCampaign(user.id, Number(args.campaignId));
      if (!campaign) throw new Error("Campaign not found");
      requireManage(user.id, campaign);
      const storage = storageFor(campaign);
      const templateName = String(args.name || "AI Template");
      const gameType = gameTypes.includes(args.gameType) ? (args.gameType as GameType) : (campaign.gameType as GameType);
      const category = ((categoryIds as readonly string[]).includes(args.category) ? args.category : "npc") as Category;
      const slug = slugify(templateName) || "template";
      const frontmatter = { ...defaultFrontmatter(templateName, category, "gm"), summary: String(args.summary || ""), tags: Array.isArray(args.tags) ? args.tags.map(String) : ["template", category], approvalStatus: "approved" as const, lastEditedBy: "AI via MCP" };
      const content = String(args.content || starterBody(templateName, category, gameType));
      const path = `wiki/templates/${templateDirName(gameType)}/${slug}.md`;
      await storage.putFile(path, serializePage(frontmatter, content), `CampaignRepo MCP: create template ${templateName}`);
      return toolResult(body.id, { template: { slug, path, gameType, category, name: templateName, summary: frontmatter.summary } });
    }
    if (name === "list_media") {
      const campaign = getCampaign(user.id, Number(args.campaignId));
      if (!campaign) throw new Error("Campaign not found");
      requireManage(user.id, campaign);
      return toolResult(body.id, await listMcpMedia(storageFor(campaign)));
    }
    if (name === "upload_media") {
      const campaign = getCampaign(user.id, Number(args.campaignId));
      if (!campaign) throw new Error("Campaign not found");
      requireManage(user.id, campaign);
      const storage = storageFor(campaign);
      if (!args.base64) throw new Error("base64 file contents are required");
      const raw64 = String(args.base64).replace(/^data:[^;]+;base64,/, "");
      const optimized = await optimizeImageUpload(raw64, safeMediaName(args.fileName || "upload"));
      const fileName = safeMediaName(optimized.fileName);
      const path = `wiki/media/${fileName}`;
      const base64 = optimized.base64;
      let existingSha: string | undefined;
      try {
        const existing = await storage.getTextFile(path);
        existingSha = existing.sha;
      } catch (error) {
        if (!isNotFoundError(error)) throw error;
      }
      await storage.putBase64File(path, base64, `CampaignRepo MCP: upload media ${fileName}`, existingSha);
      if (args.alt) {
        try {
          const meta = await storage.getTextFile("wiki/media/media.json");
          const parsed = JSON.parse(meta.text || "{}") as Record<string, { alt?: string; caption?: string; tags?: string[] }>;
          parsed[path] = { ...parsed[path], alt: String(args.alt) };
          await storage.putFile("wiki/media/media.json", JSON.stringify(parsed, null, 2) + "\n", `CampaignRepo MCP: media metadata ${fileName}`, meta.sha);
        } catch {
          /* metadata is optional */
        }
      }
      const type = mediaType(fileName);
      const markdown = type === "image" ? `![${args.alt || fileName}](/wiki/media/${fileName})` : `[${args.alt || fileName}](/wiki/media/${fileName})`;
      return toolResult(body.id, { name: fileName, path, mediaType: type, markdown });
    }
    if (name === "get_campaign_graph") {
      const campaign = getCampaign(user.id, Number(args.campaignId));
      if (!campaign) throw new Error("Campaign not found");
      return toolResult(body.id, await buildMcpGraph(storageFor(campaign), campaign));
    }
    if (name === "list_review_queue") {
      const campaign = getCampaign(user.id, Number(args.campaignId));
      if (!campaign) throw new Error("Campaign not found");
      requireManage(user.id, campaign);
      return toolResult(body.id, await listMcpReviewPages(storageFor(campaign), campaign));
    }
    if (name === "review_page") {
      const campaign = getCampaign(user.id, Number(args.campaignId));
      if (!campaign) throw new Error("Campaign not found");
      requireManage(user.id, campaign);
      const storage = storageFor(campaign);
      const decision = args.decision === "rejected" ? "rejected" : "approved";
      const { syncPending } = await editPage(storage, campaign, String(args.slug), (page) => ({
        frontmatter: { ...page.frontmatter, approvalStatus: decision as "approved" | "rejected", lastEditedBy: "GM review via MCP" },
        content: page.content
      }), `CampaignRepo MCP: ${decision} ${args.slug}`);
      return toolResult(body.id, { ok: true, approvalStatus: decision, syncPending });
    }
    if (name === "get_repo_setup_instructions") {
      const campaign = getCampaign(user.id, Number(args.campaignId));
      if (!campaign) throw new Error("Campaign not found");
      if (campaign.storageBackend === "local") {
        return toolResult(body.id, `Local folder campaign at ${campaign.localPath}. Required folders: wiki/pages, wiki/media, wiki/templates/${templateDirName(campaign.gameType)}, wiki/imports/characters, wiki/search/index.json, wiki/campaign.yaml.`);
      }
      return toolResult(body.id, `Build or connect https://github.com/${campaign.owner}/${campaign.repo}. Required folders: /wiki/pages, /wiki/media, /wiki/templates/${templateDirName(campaign.gameType)}, /wiki/imports/characters, /wiki/search/index.json, /wiki/campaign.yaml.`);
    }
  }

  return NextResponse.json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } }, { status: 404 });
}
