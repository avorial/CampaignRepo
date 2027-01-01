import { NextResponse } from "next/server";
import { campaignRequest } from "@/lib/campaign-request";
import { getCampaignRepositoryToken } from "@/lib/db";
import { mapWithConcurrency } from "@/lib/concurrency";
import { readDirectoryTexts, readListedText } from "@/lib/directory-text";
import { getStorageAdapter, type StorageAdapter } from "@/lib/storage";
import type { WikiPage } from "@/lib/types";
import { parsePage } from "@/lib/markdown";
import { playerSecretRisks } from "@/lib/page-privacy";
import { aliasMapFromPages, resolveTarget } from "@/lib/links";
import { REL_TYPE_MAP } from "@/lib/relationships";
import { readPageCache, readRemoteCheckState } from "@/lib/page-cache";
import { readWorkingPages, type WorkingPage } from "@/lib/working-pages";
import { countDirtyPages, listPageConflicts } from "@/lib/sync-queue";
import { listCampaignPendingJobs } from "@/lib/pending-jobs";
import { getGitHubRateLimit } from "@/lib/github";
import { readRepositoryManifestText, repositoryManifestPath } from "@/lib/repository-manifest";

export const dynamic = "force-dynamic";

type Severity = "error" | "warn" | "info";
type Finding = { type: string; severity: Severity; slug?: string; title: string; detail: string };

function slugFromPagePath(path: string) {
  return (path.split("/").pop() || path).replace(/\.md$/i, "");
}

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const context = await campaignRequest(params, "manager");
  if (context.error) return context.error;
  const { campaign } = context;
  const storage = getStorageAdapter(campaign);
  if (!storage) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const findings: Finding[] = [];
  const saved = readWorkingPages(campaign.id);
  const remoteCheck = readRemoteCheckState(campaign.id);
  const cacheState = readPageCache(campaign.id);
  const generated = {
    pageFiles: 0,
    manifestPages: null as number | null,
    searchDocs: null as number | null,
    cacheRows: saved.size,
    cacheRefreshedAt: cacheState.refreshedAt,
    cacheRefreshError: cacheState.refreshError,
    remoteCheckedAt: remoteCheck.remoteCheckedAt,
    remoteHeadSha: remoteCheck.remoteHeadSha,
    dirtyPages: countDirtyPages(campaign.id),
    gitHubRateLimit: null as ReturnType<typeof getGitHubRateLimit>
  };
  const report = (pageCount: number, mediaCount: number) => {
    findings.push(...syncFindings(campaign.id, saved));
    if (campaign.storageBackend === "github") generated.gitHubRateLimit = getGitHubRateLimit(getCampaignRepositoryToken(campaign.id));
    const counts = findings.reduce<Record<string, number>>((acc, f) => {
      acc[f.type] = (acc[f.type] || 0) + 1;
      return acc;
    }, {});
    return NextResponse.json({ pageCount, mediaCount, findings, counts, generated });
  };

  let source: StorageAdapter;
  let media: Awaited<ReturnType<StorageAdapter["listDirectory"]>>;
  let pages: WikiPage[];
  try {
    source = (await storage.snapshot()).files;
    const files = await source.listDirectoryTextFiles("wiki/pages");
    media = await source.listDirectory("wiki/media");
    generated.pageFiles = files.length;
    // Check what the GM sees: the pending edit if there is one, else the file.
    pages = await mapWithConcurrency(files, 6, async (file) => {
      const slug = slugFromPagePath(file.name);
      const own = saved.get(slug);
      if (own?.page.raw.trim() && (own.dirty || own.page.sha === file.sha)) return own.page;
      return parsePage(slug, (await readListedText(source, file)).text, file.sha);
    });
  } catch (error) {
    // Saved edits and conflicts live in SQLite, so an outage must not hide them.
    findings.push({
      type: "source-unavailable",
      severity: "error",
      title: "Campaign files could not be read",
      detail: `${error instanceof Error ? error.message : "Storage is unavailable."} Only saved edits and queued work are listed below.`
    });
    return report(saved.size, 0);
  }
  const bySlug = new Map(pages.map((p) => [p.slug, p]));
  const aliasMap = aliasMapFromPages(pages);
  const mediaNames = new Set(media.filter((e) => e.type === "file").map((e) => e.name));
  // The indexes describe the repository, so a pending edit is not drift.
  const isPending = (slug: string) => Boolean(saved.get(slug)?.dirty);

  const aliasOwners = new Map<string, string[]>();
  for (const page of pages) {
    for (const alias of page.frontmatter.aliases || []) {
      const key = alias.trim().toLowerCase();
      if (key) aliasOwners.set(key, [...(aliasOwners.get(key) || []), page.frontmatter.name || page.slug]);
    }
  }
  for (const [alias, owners] of aliasOwners) {
    if (owners.length > 1) {
      findings.push({ type: "duplicate-alias", severity: "warn", title: `Alias "${alias}"`, detail: `Used by ${owners.length} pages: ${owners.join(", ")}` });
    }
  }

  for (const page of pages) {
    const name = page.frontmatter.name?.trim();
    const secretRisks = playerSecretRisks(page);
    if (secretRisks.length) {
      findings.push({ type: "player-secret-risk", severity: "warn", slug: page.slug, title: name || page.slug,
        detail: `Player-visible content includes private reference labels: ${secretRisks.join(", ")}. Review these sections and move unrevealed material into GM blocks.` });
    }
    if (!name) {
      findings.push({ type: "empty-name", severity: "error", slug: page.slug, title: page.slug, detail: "Page has no name in its frontmatter." });
    }
    if (page.frontmatter.approvalStatus !== "approved") {
      findings.push({ type: "unapproved", severity: "info", slug: page.slug, title: name || page.slug, detail: `approvalStatus: ${page.frontmatter.approvalStatus}` });
    }
    if (page.frontmatter.parent) {
      const parent = bySlug.get(page.frontmatter.parent);
      if (!parent) {
        findings.push({ type: "invalid-parent", severity: "error", slug: page.slug, title: name || page.slug, detail: `Parent "${page.frontmatter.parent}" does not exist.` });
      } else if (parent.frontmatter.category !== page.frontmatter.category) {
        findings.push({ type: "parent-mismatch", severity: "warn", slug: page.slug, title: name || page.slug, detail: `Parent "${parent.frontmatter.name}" is ${parent.frontmatter.category}, not ${page.frontmatter.category} — it won't nest in the sidebar.` });
      }
    }
    for (const link of page.outgoingLinks) {
      if (!bySlug.has(resolveTarget(aliasMap, link.target))) {
        findings.push({ type: "broken-link", severity: "warn", slug: page.slug, title: name || page.slug, detail: `Links to "${link.target}", which has no matching page.` });
      }
    }
    for (const rel of page.frontmatter.relationships || []) {
      const target = resolveTarget(aliasMap, rel.target);
      if (!target || !bySlug.has(target)) {
        findings.push({ type: "broken-relationship", severity: "warn", slug: page.slug, title: name || page.slug, detail: `Relationship "${rel.type}" points at "${rel.target}", which has no matching page.` });
      }
      if (target === page.slug) {
        findings.push({ type: "self-relationship", severity: "info", slug: page.slug, title: name || page.slug, detail: `Relationship "${rel.type}" points back to the same page.` });
      }
      if (rel.type && !REL_TYPE_MAP.has(rel.type)) {
        findings.push({ type: "unknown-relationship-type", severity: "info", slug: page.slug, title: name || page.slug, detail: `Relationship type "${rel.type}" is not in CampaignRepo's relationship type registry.` });
      }
    }
    for (const match of page.content.matchAll(/\/wiki\/media\/([^\s)"'#?]+)/g)) {
      const file = decodeURIComponent(match[1]).split("/").pop();
      if (file && !mediaNames.has(file)) {
        findings.push({ type: "missing-media", severity: "error", slug: page.slug, title: name || page.slug, detail: `References missing media: ${file}` });
      }
    }
  }

  // Orphaned pages: no incoming links and no parent — they exist but can't be discovered.
  const linkedSlugs = new Set<string>();
  for (const page of pages) {
    for (const link of page.outgoingLinks) {
      const resolved = resolveTarget(aliasMap, link.target);
      if (resolved) linkedSlugs.add(resolved);
    }
    for (const key of page.frontmatter.keyLinks || []) {
      const resolved = resolveTarget(aliasMap, key);
      if (resolved) linkedSlugs.add(resolved);
    }
  }
  for (const page of pages) {
    if (!linkedSlugs.has(page.slug) && !page.frontmatter.parent) {
      const name = page.frontmatter.name?.trim() || page.slug;
      findings.push({ type: "orphaned-page", severity: "info", slug: page.slug, title: name, detail: "No other page links here and no parent is set — this page is undiscoverable." });
    }
  }

  // Oversized media files (> 1 MB for images; > 10 MB for any file).
  const WARN_SIZE = 1 * 1024 * 1024;
  const ERROR_SIZE = 10 * 1024 * 1024;
  for (const entry of media) {
    if (entry.type !== "file" || !entry.size || entry.name === ".gitkeep" || entry.name === "media.json") continue;
    if (entry.size >= ERROR_SIZE) {
      findings.push({ type: "oversized-file", severity: "error", title: entry.name, detail: `${(entry.size / 1024 / 1024).toFixed(1)} MB — exceeds 10 MB hard limit for GitHub API uploads.` });
    } else if (entry.size >= WARN_SIZE) {
      findings.push({ type: "oversized-file", severity: "warn", title: entry.name, detail: `${(entry.size / 1024 / 1024).toFixed(1)} MB — consider compressing to keep the repo lean.` });
    }
  }

  // Unused media: files in wiki/media that are not referenced by any page content or cover field.
  const referencedMedia = new Set<string>();
  for (const page of pages) {
    // Content references: /wiki/media/<name> or wiki/media/<name>
    for (const match of page.raw.matchAll(/wiki\/media\/([^\s)"'#?>\]]+)/g)) {
      const file = decodeURIComponent(match[1]).split("/").pop();
      if (file) referencedMedia.add(file);
    }
    // Cover frontmatter
    if (page.frontmatter.cover) {
      const coverFile = page.frontmatter.cover.split("/").pop();
      if (coverFile) referencedMedia.add(coverFile);
    }
  }
  for (const entry of media) {
    if (entry.type !== "file" || entry.name === ".gitkeep" || entry.name === "media.json") continue;
    if (!referencedMedia.has(entry.name)) {
      findings.push({ type: "unused-media", severity: "info", title: entry.name, detail: `Not referenced by any page — safe to delete from the media manager.` });
    }
  }

  // Maps: validate pins pointing at non-existent pages or missing media, and routes with invalid pin indices.
  try {
    const mapFiles = await readDirectoryTexts(source, "wiki/maps", ".json");
    const parsedMaps = mapFiles
      .filter((mf) => mf.name.endsWith(".json"))
      .map((mf) => {
        const slug = mf.name.replace(/\.json$/, "");
        try { return { slug, data: JSON.parse(mf.text || "{}") as Record<string, unknown> }; } catch { return null; }
      })
      .filter((m): m is { slug: string; data: Record<string, unknown> } => m !== null);
    const mapSlugs = new Set(parsedMaps.map((m) => m.slug));

    for (const { slug: mapName, data: mapData } of parsedMaps) {
      const title = mapData.name ? String(mapData.name) : mapName;
      const pins = Array.isArray(mapData.pins) ? mapData.pins as Array<Record<string, unknown>> : [];
      const routes = Array.isArray(mapData.routes) ? mapData.routes as Array<Record<string, unknown>> : [];

      // Base map image
      if (typeof mapData.image === "string" && mapData.image && !mediaNames.has(mapData.image.split("/").pop() || "")) {
        findings.push({ type: "broken-map-image", severity: "error", title, detail: `Map background image "${mapData.image}" is missing from media.` });
      }

      for (const [i, pin] of pins.entries()) {
        if (typeof pin.pageSlug === "string" && pin.pageSlug && !bySlug.has(pin.pageSlug)) {
          findings.push({ type: "broken-map-pin", severity: "warn", title, detail: `Pin ${i + 1} "${pin.label || pin.pageSlug}" links to page "${pin.pageSlug}" which does not exist.` });
        }
        if (typeof pin.mapSlug === "string" && pin.mapSlug && !mapSlugs.has(pin.mapSlug)) {
          findings.push({ type: "broken-map-pin", severity: "warn", title, detail: `Pin ${i + 1} "${pin.label || pin.mapSlug}" links to nested map "${pin.mapSlug}" which does not exist.` });
        }
        if (typeof pin.image === "string" && pin.image && !mediaNames.has(pin.image.split("/").pop() || "")) {
          findings.push({ type: "broken-map-pin", severity: "warn", title, detail: `Pin ${i + 1} "${pin.label || ""}" references missing image "${pin.image}".` });
        }
      }
      for (const [i, route] of routes.entries()) {
        const from = Number(route.fromIndex ?? -1);
        const to = Number(route.toIndex ?? -1);
        if (from < 0 || from >= pins.length || to < 0 || to >= pins.length) {
          findings.push({ type: "broken-map-route", severity: "warn", title, detail: `Route ${i + 1} "${route.label || ""}" references an out-of-bounds pin index.` });
        }
      }
    }
  } catch { /* maps not found */ }

  // Generated state: the manifest, search snapshot, and page cache are
  // disposable outputs rebuilt from page source. When they disagree with the
  // source, the source is right — report the drift and point at Repair.
  try {
    const manifestFile = await source.getTextFile(repositoryManifestPath);
    try {
      const manifest = readRepositoryManifestText(manifestFile.text);
      generated.manifestPages = manifest.pages.length;
      if (generated.manifestPages !== pages.length) {
        findings.push({
          type: "stale-manifest",
          severity: "warn",
          title: "Repository manifest drift",
          detail: `The manifest lists ${generated.manifestPages} pages but the repo has ${pages.length} page files. Run Repair indexes to rebuild it from source.`
        });
      }
      for (const entry of manifest.pages) {
        const slug = slugFromPagePath(entry.path);
        const page = bySlug.get(slug);
        if (!page || isPending(slug)) continue;
        const title = page.frontmatter.name || slug;
        if (entry.type !== page.frontmatter.category) {
          findings.push({
            type: "manifest-source-mismatch",
            severity: "error",
            slug,
            title,
            detail: `Manifest says category "${entry.type}" but page source says "${page.frontmatter.category}". Run Repair indexes after confirming the page source is correct.`
          });
        }
        if ((entry.parent || "") !== (page.frontmatter.parent || "")) {
          findings.push({
            type: "manifest-source-mismatch",
            severity: "warn",
            slug,
            title,
            detail: `Manifest parent "${entry.parent || ""}" differs from page source parent "${page.frontmatter.parent || ""}". Run Repair indexes after confirming the page source is correct.`
          });
        }
        if ((entry.visibility || "gm") !== page.frontmatter.visibility || (entry.approvalStatus || "approved") !== page.frontmatter.approvalStatus) {
          findings.push({
            type: "manifest-source-mismatch",
            severity: "warn",
            slug,
            title,
            detail: `Manifest visibility/approval (${entry.visibility || "gm"}/${entry.approvalStatus || "approved"}) differs from page source (${page.frontmatter.visibility}/${page.frontmatter.approvalStatus}).`
          });
        }
      }
    } catch (error) {
      findings.push({
        type: "invalid-manifest",
        severity: "error",
        title: "Repository manifest invalid",
        detail: `${error instanceof Error ? error.message : "Manifest could not be parsed."} Run Repair indexes to rebuild it from source.`
      });
    }
  } catch {
    findings.push({
      type: "missing-manifest",
      severity: "info",
      title: "Repository manifest missing",
      detail: "This repo has no .campaignrepo/index.json yet; navigation falls back to slower paths. Run Repair indexes to generate it."
    });
  }
  try {
    const searchFile = await source.getTextFile("wiki/search/index.json");
    const docs = JSON.parse(searchFile.text) as Array<{ slug?: string; category?: string; parent?: string; visibility?: string; approvalStatus?: string }>;
    const pageDocs = docs.filter((doc) => doc?.slug && doc.category !== "media" && !String(doc.slug).startsWith("media/"));
    generated.searchDocs = pageDocs.length;
    if (pageDocs.length !== pages.length) {
      findings.push({
        type: "stale-search-index",
        severity: "warn",
        title: "Search snapshot drift",
        detail: `The search snapshot has ${pageDocs.length} page documents but the repo has ${pages.length} page files. Run Repair indexes to rebuild it from source.`
      });
    }
    for (const doc of pageDocs) {
      if (!doc.slug) continue;
      const slug = String(doc.slug);
      const page = bySlug.get(slug);
      if (!page || isPending(slug)) continue;
      const title = page.frontmatter.name || slug;
      if (doc.category !== page.frontmatter.category) {
        findings.push({
          type: "search-source-mismatch",
          severity: "error",
          slug,
          title,
          detail: `Search snapshot says category "${doc.category}" but page source says "${page.frontmatter.category}". Run Repair indexes after confirming the page source is correct.`
        });
      }
      if ((doc.parent || "") !== (page.frontmatter.parent || "")) {
        findings.push({
          type: "search-source-mismatch",
          severity: "warn",
          slug,
          title,
          detail: `Search snapshot parent "${doc.parent || ""}" differs from page source parent "${page.frontmatter.parent || ""}". Run Repair indexes after confirming the page source is correct.`
        });
      }
      if ((doc.visibility || "gm") !== page.frontmatter.visibility || (doc.approvalStatus || "approved") !== page.frontmatter.approvalStatus) {
        findings.push({
          type: "search-source-mismatch",
          severity: "warn",
          slug,
          title,
          detail: `Search snapshot visibility/approval (${doc.visibility || "gm"}/${doc.approvalStatus || "approved"}) differs from page source (${page.frontmatter.visibility}/${page.frontmatter.approvalStatus}).`
        });
      }
    }
  } catch {
    findings.push({
      type: "missing-search-index",
      severity: "info",
      title: "Search snapshot missing",
      detail: "wiki/search/index.json is missing or unreadable. Run Repair indexes to regenerate it."
    });
  }
  const sourceBodies = new Map(pages.map((page) => [page.slug, Boolean(page.content.trim())]));
  for (const { page: row } of saved.values()) {
    if (!row.content.trim() && sourceBodies.get(row.slug)) {
      findings.push({
        type: "empty-cache-body",
        severity: "error",
        slug: row.slug,
        title: row.frontmatter.name || row.slug,
        detail: "The cached copy of this page lost its body while the source still has content. Opening the page or running Repair indexes fixes the cached copy."
      });
    }
  }

  return report(pages.length, media.filter((e) => e.type === "file").length);
}

/** Pending edits, queued work and conflicts. All of it comes from SQLite. */
function syncFindings(campaignId: number, saved: Map<string, WorkingPage>): Finding[] {
  const findings: Finding[] = [];
  const conflicts = listPageConflicts(campaignId);
  for (const job of listCampaignPendingJobs(campaignId)) {
    const label = job.kind === "sync" ? "Git sync" : "Index rebuild";
    findings.push({
      type: "pending-background-job",
      severity: job.lastError ? "warn" : "info",
      title: `${label} ${job.lastError ? "retry queued" : "queued"}`,
      detail: `Scheduled for ${new Date(job.dueAt).toISOString()}.${job.lastError ? ` Failed attempts: ${job.attempts || 0}. Last error: ${job.lastError}` : ""}`
    });
  }
  const waiting = countDirtyPages(campaignId) - conflicts.length;
  if (waiting > 0) {
    findings.push({
      type: "unsynced-local-edits",
      severity: "warn",
      title: `${waiting} unsynced local edit${waiting === 1 ? "" : "s"}`,
      detail: "These pages are saved locally but not yet committed to Git. Run Sync now, or wait for the background retry."
    });
  }
  for (const conflict of conflicts) {
    findings.push({
      type: "page-conflict",
      severity: "error",
      slug: conflict.slug,
      title: saved.get(conflict.slug)?.page.frontmatter.name || conflict.slug,
      detail: conflict.remoteSha
        ? "This page was edited here and on GitHub. Compare the versions, then choose which to keep."
        : "This page has an edit here, but its file was deleted on GitHub. Restore it or accept the deletion."
    });
  }
  const { refreshError } = readPageCache(campaignId);
  if (refreshError) {
    findings.push({
      type: "cache-refresh-error",
      severity: "warn",
      title: "Page cache refresh failed",
      detail: `Last refresh error: ${refreshError}`
    });
  }
  return findings;
}
