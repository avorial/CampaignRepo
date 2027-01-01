import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { canManageCampaign, createNotifications, getCampaign, getCampaignGmUserIds, getCampaignMemberUsers, getMemberGroups, getPageWatcherUserIds, getUserIdByEmail } from "@/lib/db";
import { getStorageAdapter, isConflictError, isNotFoundError } from "@/lib/storage";
import { parsePage, serializePage, stripGmBlocks } from "@/lib/markdown";
import { playerView } from "@/lib/player-view";
import { pagesHeldFromPlayers } from "@/lib/working-pages";
import { removePageFromSearchIndex, scheduleSearchIndexRebuild } from "@/lib/search";
import { readPageCache, refreshPageCache, removePageFromCache, upsertPageInCache } from "@/lib/page-cache";
import { findRepositoryManifestPage, removePageFromRepositoryManifest } from "@/lib/repository-manifest";
import { queuePageEdit, listDirtySlugs, markPageDirty, scheduleCampaignSync } from "@/lib/sync-queue";
import { canEditCharacterSheet } from "@/lib/sheet-editing";

export const dynamic = "force-dynamic";

const schema = z.object({
  frontmatter: z.any(),
  content: z.string(),
  sha: z.string().optional(),
  ai: z.boolean().default(false)
});

export async function GET(req: Request, { params }: { params: Promise<{ id: string; slug: string }> }) {
  const user = await requireUser();
  const { id, slug } = await params;
  const campaign = getCampaign(user.id, Number(id));
  if (!campaign) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const storage = getStorageAdapter(campaign);
  if (!storage) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const refreshMode = new URL(req.url).searchParams.get("refresh");
  let page = refreshMode === "wait"
    ? (await refreshPageCache(storage, campaign)).pages.find((candidate) => candidate.slug === slug)
    : readPageCache(campaign.id).pages.find((candidate) => candidate.slug === slug);

  const cachedPageWasEmpty = Boolean(page && !page.content.trim() && !page.raw.trim());
  if (!page || cachedPageWasEmpty) {
    try {
      const manifestPage = await findRepositoryManifestPage(storage, slug);
      const candidatePaths = [
        manifestPage?.path,
        `wiki/pages/${slug}.md`
      ].filter(Boolean) as string[];
      let freshPage: typeof page | undefined;
      for (const path of candidatePaths) {
        try {
          const file = await storage.getTextFile(path);
          freshPage = parsePage(slug, file.text, file.sha);
          break;
        } catch {
          // Try the next known path before falling back to an index refresh.
        }
      }
      if (freshPage && (!cachedPageWasEmpty || freshPage.content.trim() || freshPage.raw.trim())) {
        page = freshPage;
        upsertPageInCache(campaign.id, freshPage);
      }
      if (!page) {
        page = (await refreshPageCache(storage, campaign)).pages.find((candidate) => candidate.slug === slug);
      }
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "Could not refresh campaign pages." },
        { status: 503 }
      );
    }
  }
  if (!page) return NextResponse.json({ error: "Page not found.", missing: true }, { status: 404 });
  const mode = new URL(req.url).searchParams.get("mode");
  const playerSafeMode = campaign.role === "player" || mode === "player";
  if (playerSafeMode) {
    const groups = getMemberGroups(campaign.id, user.id);
    const visibleGroups = groups.length ? new Set(groups) : undefined;
    const visible = pagesHeldFromPlayers(campaign.id).has(slug) ? null : playerView(page, visibleGroups);
    if (!visible) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    return NextResponse.json({ page: visible, canEditSheet: canEditCharacterSheet(page) });
  }
  return NextResponse.json({ page });
}

export async function PUT(req: Request, { params }: { params: Promise<{ id: string; slug: string }> }) {
  const user = await requireUser();
  const { id, slug } = await params;
  const campaign = getCampaign(user.id, Number(id));
  if (!campaign) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!canManageCampaign(user.id, campaign.id)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const storage = getStorageAdapter(campaign, user.githubToken);
  if (!storage) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const input = schema.parse(await req.json());
  const frontmatter = {
    ...input.frontmatter,
    approvalStatus: input.ai ? "unapproved" : input.frontmatter.approvalStatus,
    lastEditedBy: input.ai ? "AI via CampaignRepo" : user.name
  };
  const raw = serializePage(frontmatter, input.content);
  let result;
  if (campaign.storageBackend === "github") {
    const queued = queuePageEdit(campaign, slug, raw, input.sha);
    if (!queued) {
      const latest = readPageCache(campaign.id).pages.find(candidate => candidate.slug === slug);
      return NextResponse.json({ conflict: true, latest, error: "Reload the page and check for sync conflicts before saving." }, { status: 409 });
    }
    result = { ok: true, sha: queued.page.sha, syncPending: queued.pending, message: queued.pending ? "Saved locally. GitHub sync is queued." : "Up to date." };
    if (queued.unchanged) return NextResponse.json(result);
  } else {
    const path = `wiki/pages/${slug}.md`;
    const sha = input.sha || (await storage.getTextFile(path)).sha;
    try {
      const saved = await storage.putFile(path, raw, `CampaignRepo: update ${frontmatter.name || slug}`, sha);
      upsertPageInCache(campaign.id, parsePage(slug, raw, saved.sha), true);
      scheduleSearchIndexRebuild(campaign);
      result = { ok: true, sha: saved.sha };
    } catch (error) {
      if (!isConflictError(error)) {
        markPageDirty(campaign.id, parsePage(slug, raw, sha), sha);
        scheduleCampaignSync(campaign);
        return NextResponse.json({ ok: true, syncPending: true, message: "Saved in the database. The file write will retry." });
      }
      const latest = await storage.getTextFile(path);
      return NextResponse.json({ conflict: true, latest: parsePage(slug, latest.text, latest.sha),
        error: "This page changed after you opened it. Reload before saving." }, { status: 409 });
    }
  }
  try {
    // Notify GMs when a player-visible page is submitted for review
    if (frontmatter.approvalStatus === "unapproved" && frontmatter.visibility === "players") {
      const gmIds = getCampaignGmUserIds(campaign.id).filter((uid) => uid !== user.id);
      if (gmIds.length > 0) {
        createNotifications(
          gmIds,
          campaign.id,
          "review_request",
          `Review requested: ${frontmatter.name || slug}`,
          `${user.name} submitted "${frontmatter.name || slug}" for review in ${campaign.name}.`,
          `/campaigns/${campaign.id}/pages/${slug}`
        );
      }
    }

    // Notify assigned user when a page is assigned to them
    if (frontmatter.assignee) {
      const assigneeId = getUserIdByEmail(frontmatter.assignee);
      if (assigneeId && assigneeId !== user.id) {
        createNotifications(
          [assigneeId],
          campaign.id,
          "assignment",
          `Assigned: ${frontmatter.name || slug}`,
          `${user.name} assigned you to "${frontmatter.name || slug}" in ${campaign.name}.`,
          `/campaigns/${campaign.id}/pages/${slug}`
        );
      }
    }

    // Notify page watchers of the change
    const watcherIds = getPageWatcherUserIds(campaign.id, slug).filter((uid) => uid !== user.id);
    if (watcherIds.length > 0) {
      createNotifications(
        watcherIds,
        campaign.id,
        "page_changed",
        `Page updated: ${frontmatter.name || slug}`,
        `${user.name} updated "${frontmatter.name || slug}" in ${campaign.name}.`,
        `/campaigns/${campaign.id}/pages/${slug}`
      );
    }

    // Detect @mentions and notify matching campaign members
    const mentionMatches = [...input.content.matchAll(/@([A-Za-z0-9][A-Za-z0-9._-]*)/g)];
    if (mentionMatches.length > 0) {
      const members = getCampaignMemberUsers(campaign.id);
      const notified = new Set<number>();
      for (const [, handle] of mentionMatches) {
        const lc = handle.toLowerCase();
        const match = members.find((m) =>
          m.email.split("@")[0].toLowerCase() === lc ||
          m.name.toLowerCase().replace(/\s+/g, "") === lc.replace(/_/g, "") ||
          m.name.split(" ")[0].toLowerCase() === lc
        );
        if (match && match.id !== user.id && !notified.has(match.id)) {
          notified.add(match.id);
        }
      }
      if (notified.size > 0) {
        createNotifications(
          [...notified],
          campaign.id,
          "mention",
          `Mentioned in: ${frontmatter.name || slug}`,
          `${user.name} mentioned you in "${frontmatter.name || slug}" in ${campaign.name}.`,
          `/campaigns/${campaign.id}/pages/${slug}`
        );
      }
    }
  } catch (error) {
    console.error("Page saved but notification delivery failed", error);
  }
  return NextResponse.json(result);
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string; slug: string }> }) {
  const user = await requireUser();
  const { id, slug } = await params;
  const campaign = getCampaign(user.id, Number(id));
  if (!campaign) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!canManageCampaign(user.id, campaign.id)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const storage = getStorageAdapter(campaign, user.githubToken);
  if (!storage) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (campaign.storageBackend === "github" && listDirtySlugs(campaign.id).includes(slug)) {
    return NextResponse.json({ error: "Sync pending edits before deleting this page." }, { status: 409 });
  }
  const path = `wiki/pages/${slug}.md`;
  try {
    const file = await storage.getTextFile(path);
    await storage.deleteFile(path, `CampaignRepo: delete ${slug}`, file.sha);
    removePageFromCache(campaign.id, slug);
    await removePageFromSearchIndex(storage, campaign, slug);
    await removePageFromRepositoryManifest(storage, slug);
    scheduleSearchIndexRebuild(campaign);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (isNotFoundError(error)) {
      removePageFromCache(campaign.id, slug);
      await removePageFromSearchIndex(storage, campaign, slug);
      await removePageFromRepositoryManifest(storage, slug);
      scheduleSearchIndexRebuild(campaign);
      return NextResponse.json({ ok: true, alreadyMissing: true });
    }
    const message = error instanceof Error ? error.message : "Delete failed.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
