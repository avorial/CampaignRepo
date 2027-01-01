import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { canManageCampaign, getCampaign } from "@/lib/db";
import { getStorageAdapter, isConflictError, isNotFoundError, StorageError, type StorageAdapter } from "@/lib/storage";
import { editPage } from "@/lib/page-edits";
import type { Campaign, WikiPage } from "@/lib/types";

export const dynamic = "force-dynamic";

const addSchema = z.object({
  type: z.string().min(1).max(60),
  target: z.string().min(1).max(200),
  label: z.string().max(120).optional(),
  notes: z.string().max(500).optional()
});

const removeSchema = z.object({
  type: z.string().min(1),
  target: z.string().min(1)
});

async function changeRelationships(storage: StorageAdapter, campaign: Campaign, slug: string, message: string, change: (page: WikiPage) => WikiPage["frontmatter"]["relationships"]) {
  try {
    await editPage(storage, campaign, slug, (page) => ({ frontmatter: { ...page.frontmatter, relationships: change(page) }, content: page.content }), message);
    return null;
  } catch (error) {
    const status = isNotFoundError(error) ? 404 : isConflictError(error) ? 409 : 503;
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not save the relationship." }, { status });
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string; slug: string }> }) {
  const user = await requireUser();
  const { id, slug } = await params;
  const campaign = getCampaign(user.id, Number(id));
  if (!campaign) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!canManageCampaign(user.id, campaign.id)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const storage = getStorageAdapter(campaign, user.githubToken);
  if (!storage) return NextResponse.json({ error: "No storage" }, { status: 400 });

  const input = addSchema.parse(await req.json());
  const duplicate = (page: WikiPage) => (page.frontmatter.relationships || []).some((r) => r.type === input.type && r.target === input.target);

  const newRel = { type: input.type, target: input.target, ...(input.label ? { label: input.label } : {}), ...(input.notes ? { notes: input.notes } : {}) };
  const failed = await changeRelationships(storage, campaign, slug, `CampaignRepo: add relationship to ${slug}`, (page) => {
    if (duplicate(page)) throw new StorageError("Relationship already exists.", 409);
    return [...(page.frontmatter.relationships || []), newRel];
  });
  if (failed) return failed;
  return NextResponse.json({ ok: true, relationship: newRel });
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string; slug: string }> }) {
  const user = await requireUser();
  const { id, slug } = await params;
  const campaign = getCampaign(user.id, Number(id));
  if (!campaign) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!canManageCampaign(user.id, campaign.id)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const storage = getStorageAdapter(campaign, user.githubToken);
  if (!storage) return NextResponse.json({ error: "No storage" }, { status: 400 });

  const input = removeSchema.parse(await req.json());
  const failed = await changeRelationships(storage, campaign, slug, `CampaignRepo: remove relationship from ${slug}`, (page) => {
    const existing = page.frontmatter.relationships || [];
    const kept = existing.filter((r) => !(r.type === input.type && r.target === input.target));
    if (kept.length === existing.length) throw new StorageError("Relationship not found.", 404);
    return kept;
  });
  if (failed) return failed;
  return NextResponse.json({ ok: true });
}
