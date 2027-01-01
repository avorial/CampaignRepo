import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { canManageCampaign, createNotifications, getCampaign, getCampaignGmUserIds } from "@/lib/db";
import { getStorageAdapter, isConflictError } from "@/lib/storage";
import { parsePage, serializePage } from "@/lib/markdown";
import { readPageCache, upsertPageInCache } from "@/lib/page-cache";
import { queuePageEdit, listDirtySlugs, markPageDirty, scheduleCampaignSync } from "@/lib/sync-queue";
import { scheduleSearchIndexRebuild } from "@/lib/search";
import { canEditCharacterSheet, mergeSheetContent, sheetEditVersion, splitSheetContent } from "@/lib/sheet-editing";
import type { Campaign, WikiPage, WikiPageFrontmatter } from "@/lib/types";
import type { StorageAdapter } from "@/lib/storage";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string; slug: string }> };
const propertiesSchema = z.object({
  sheet: z.record(z.unknown()).optional(),
  inventory: z.array(z.record(z.unknown())).optional(),
  abilities: z.array(z.record(z.unknown())).optional(),
  resources: z.array(z.record(z.unknown())).optional(),
  customProps: z.record(z.unknown()).optional()
}).strict();
const inputSchema = z.object({ version: z.string().length(64), segments: z.array(z.string()).min(1).max(200), properties: propertiesSchema.optional() }).strict();

async function currentSheet(storage: StorageAdapter, campaign: Campaign, slug: string, manager: boolean) {
  if (manager && campaign.storageBackend === "github") {
    const cached = readPageCache(campaign.id).pages.find(page => page.slug === slug);
    if (cached?.raw && cached.sha) return { page: cached, authority: cached };
  }
  const file = await storage.getTextFile(`wiki/pages/${slug}.md`);
  const authority = parsePage(slug, file.text, file.sha);
  if (listDirtySlugs(campaign.id).includes(slug)) {
    const cached = readPageCache(campaign.id).pages.find(page => page.slug === slug);
    if (cached?.raw) return { page: cached, authority };
  }
  return { page: authority, authority };
}

export async function GET(_req: Request, { params }: Context) {
  const user = await requireUser();
  const { id, slug } = await params;
  if (slug.includes("/") || slug.includes("\\") || slug === "." || slug === "..") return NextResponse.json({ error: "Invalid sheet path" }, { status: 400 });
  const campaign = getCampaign(user.id, Number(id));
  if (!campaign) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const storage = getStorageAdapter(campaign);
  if (!storage) return NextResponse.json({ error: "Storage unavailable" }, { status: 503 });
  try {
    const { page, authority } = await currentSheet(storage, campaign, slug, canManageCampaign(user.id, campaign.id));
    if (!(canEditCharacterSheet(page) && canEditCharacterSheet(authority)) && !canManageCampaign(user.id, campaign.id)) return NextResponse.json({ error: "Players can edit only approved, player-visible character sheets." }, { status: 403 });
    if (page.frontmatter.category !== "character") return NextResponse.json({ error: "Not a character sheet" }, { status: 403 });
    const { sheet, inventory, abilities, resources, customProps } = page.frontmatter;
    return NextResponse.json({ name: page.frontmatter.name, version: sheetEditVersion(page), segments: splitSheetContent(page.content).segments, properties: { sheet, inventory, abilities, resources, customProps } });
  } catch {
    return NextResponse.json({ error: "Could not load the editable sheet. Ask a GM to check the page." }, { status: 503 });
  }
}

export async function PUT(req: Request, { params }: Context) {
  const user = await requireUser();
  const { id, slug } = await params;
  if (slug.includes("/") || slug.includes("\\") || slug === "." || slug === "..") return NextResponse.json({ error: "Invalid sheet path" }, { status: 400 });
  const campaign = getCampaign(user.id, Number(id));
  if (!campaign) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const parsed = inputSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid sheet update." }, { status: 400 });
  const storage = getStorageAdapter(campaign);
  if (!storage) return NextResponse.json({ error: "Storage unavailable" }, { status: 503 });
  let page: WikiPage;
  let authority: WikiPage;
  try { ({ page, authority } = await currentSheet(storage, campaign, slug, canManageCampaign(user.id, campaign.id))); }
  catch { return NextResponse.json({ error: "Could not load the current sheet. Your draft has not been saved." }, { status: 503 }); }
  if (!(canEditCharacterSheet(page) && canEditCharacterSheet(authority)) && !canManageCampaign(user.id, campaign.id)) return NextResponse.json({ error: "Players can edit only approved, player-visible character sheets." }, { status: 403 });
  if (page.frontmatter.category !== "character") return NextResponse.json({ error: "Not a character sheet" }, { status: 403 });
  if (sheetEditVersion(page) !== parsed.data.version) return NextResponse.json({ error: "This sheet changed after you opened it. Reload it before saving; your draft is still available." }, { status: 409 });
  let content: string;
  try { content = mergeSheetContent(page.content, parsed.data.segments); }
  catch { return NextResponse.json({ error: "Invalid sheet sections. Protected directives may only be edited by a GM." }, { status: 400 }); }
  const frontmatter = { ...page.frontmatter, ...parsed.data.properties, lastEditedBy: user.name } as WikiPageFrontmatter;
  const raw = serializePage(frontmatter, content);
  if (campaign.storageBackend === "github") {
    const queued = queuePageEdit(campaign, slug, raw, page.sha);
    if (!queued) return NextResponse.json({ error: "Reload the sheet and check for sync conflicts before saving." }, { status: 409 });
    if (!queued.unchanged) notifyGms(campaign, user, slug, page);
    return NextResponse.json({ ok: true, syncPending: queued.pending, version: sheetEditVersion(queued.page) });
  }
  let sha: string | undefined;
  try {
    const saved = await storage.putFile(`wiki/pages/${slug}.md`, raw, `CampaignRepo: ${user.name} updated character sheet ${page.frontmatter.name}`, page.sha);
    sha = saved.sha;
  } catch (error) {
    if (isConflictError(error)) return NextResponse.json({ error: "The sheet changed remotely. Reload before saving; your draft is still available." }, { status: 409 });
    markPageDirty(campaign.id, parsePage(slug, raw, page.sha), page.sha);
    scheduleCampaignSync(campaign);
    return NextResponse.json({ ok: true, syncPending: true, version: sheetEditVersion(parsePage(slug, raw, page.sha)) });
  }
  const updated = parsePage(slug, raw, sha);
  upsertPageInCache(campaign.id, updated, true);
  scheduleSearchIndexRebuild(campaign);
  notifyGms(campaign, user, slug, page);
  return NextResponse.json({ ok: true, version: sheetEditVersion(updated) });
}

function notifyGms(campaign: Campaign, user: { id: number; name: string }, slug: string, page: WikiPage) {
  const recipients = getCampaignGmUserIds(campaign.id).filter(id => id !== user.id);
  if (recipients.length) createNotifications(recipients, campaign.id, "page_changed", `Character sheet updated: ${page.frontmatter.name}`, `${user.name} updated ${page.frontmatter.name} in ${campaign.name}.`, `/campaigns/${campaign.id}/pages/${slug}`);
}
