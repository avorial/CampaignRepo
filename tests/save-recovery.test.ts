import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeGitHub, gitBlobSha } from "./helpers/fake-github.mjs";

const state = vi.hoisted(() => ({ user: { id: 0, name: "GM", githubToken: "token" as string | null } }));
vi.mock("@/lib/auth", () => ({ requireUser: async () => state.user, requireApiUser: async () => state.user, currentUser: async () => state.user }));
// getStorageAdapter loads its adapter with require(), which vitest cannot follow.
// The adapter, the GitHub client, the queue and the routes below are all real.
vi.mock("@/lib/storage", async importOriginal => {
  const holder = { make: null as null | ((campaign: unknown) => unknown) };
  return { ...await importOriginal<typeof import("@/lib/storage")>(), adapterHolder: holder, getStorageAdapter: (campaign: unknown) => holder.make!(campaign) };
});

import * as storageModule from "@/lib/storage";
import { GitHubAdapter } from "@/lib/storage-github";
import { clearGitHubRateLimitsForTests, clearRepositoryTreeCacheForTests, getGitHubRateLimit } from "@/lib/github";
import { getDb, searchDocs } from "@/lib/db";
import { requeueOrphanedEdits, startJobRecovery, stopJobRecoveryForTests } from "@/lib/jobs";
import { clearPendingJob, listCampaignPendingJobs } from "@/lib/pending-jobs";
import { readPageCache, refreshPageCache } from "@/lib/page-cache";
import { flushCampaignSync, listDirtySlugs, listPageConflicts } from "@/lib/sync-queue";
import { rebuildSearchIndex } from "@/lib/search";
import { readRepositoryManifestText } from "@/lib/repository-manifest";
import { sheetEditVersion } from "@/lib/sheet-editing";
import { loadPublicPage, loadPublicPages, loadPublicPagesWithText } from "@/lib/public-site";
import { listReviewPages } from "@/lib/reviews";
import { listSessions } from "@/lib/sessions";
import { listQuests } from "@/lib/quests";
import type { Campaign } from "@/lib/types";
import { DELETE as deletePage, GET as getPage, PUT as editPage } from "@/app/api/campaigns/[id]/pages/[slug]/route";
import { GET as listPages } from "@/app/api/campaigns/[id]/pages/route";
import { DELETE as bulkDelete, PATCH as bulkEdit } from "@/app/api/campaigns/[id]/pages/bulk/route";
import { PUT as editSheet } from "@/app/api/campaigns/[id]/pages/[slug]/sheet/route";
import { POST as addRelationship } from "@/app/api/campaigns/[id]/pages/[slug]/relationships/route";
import { PATCH as review } from "@/app/api/campaigns/[id]/admin/reviews/route";
import { GET as graph } from "@/app/api/campaigns/[id]/graph/route";
import { GET as health } from "@/app/api/campaigns/[id]/health/route";
import { GET as syncState, PATCH as resolve, POST as syncNow } from "@/app/api/campaigns/[id]/sync/route";
import { POST as mcp } from "@/app/api/mcp/route";

const WINDOW = 15 * 60_000;
const heroPath = "wiki/pages/Hero.md";
const text = (name: string, body: string, extra = "") => `---\nname: ${name}\ncategory: character\ntype: character\nvisibility: players\napprovalStatus: approved\n${extra}---\n\n${body}\n`;
const hero = text("Hero", "Original hero.\n\n:::gm\nThe hero is a traitor.\n:::");

let github: FakeGitHub;
let campaign: Campaign;
let storage: GitHubAdapter;
let gm: number;
let player: number;

const ids = (slug = "Hero") => ({ params: Promise.resolve({ id: String(campaign.id), slug }) });
const request = (method: string, body?: unknown, query = "") => new Request(`http://localhost/${query}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
const cached = (slug = "Hero") => readPageCache(campaign.id).pages.find(page => page.slug === slug)!;
const save = async (content: string, frontmatter: Record<string, unknown> = {}, slug = "Hero") => {
  const page = cached(slug);
  return editPage(request("PUT", { content, sha: page.sha, frontmatter: { ...page.frontmatter, ...frontmatter } }), ids(slug));
};
const syncJob = () => listCampaignPendingJobs(campaign.id).find(job => job.kind === "sync");
const sync = async () => (await syncNow(request("POST"), ids())).json();
const as = (id: number) => { state.user = { id, name: id === gm ? "GM" : "Player", githubToken: "token" }; };
const index = () => JSON.parse(github.read("wiki/search/index.json")!) as Array<{ slug: string; visibility: string; summary: string }>;
const tool = async (name: string, args: Record<string, unknown>) => JSON.parse((await (await mcp(request("POST", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { campaignId: campaign.id, ...args } } }))).json()).result.content[0].text);

/** Drop every timer, as a stopped process would. Only SQLite and GitHub survive. */
function restart() {
  stopJobRecoveryForTests();
  const now = Date.now();
  vi.clearAllTimers(); // Also rewinds the fake clock.
  vi.setSystemTime(now);
  clearRepositoryTreeCacheForTests();
  clearGitHubRateLimitsForTests();
  getDb().prepare("DELETE FROM work_leases").run();
}

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date("2027-01-01T12:00:00Z") });
  vi.spyOn(console, "error").mockImplementation(() => {});
  clearRepositoryTreeCacheForTests();
  clearGitHubRateLimitsForTests();
  const db = getDb();
  const user = db.prepare("INSERT INTO users (email, name, passwordHash) VALUES (?, ?, 'x')");
  gm = Number(user.run(`gm-${Math.random()}@test`, "GM").lastInsertRowid);
  player = Number(user.run(`player-${Math.random()}@test`, "Player").lastInsertRowid);
  const id = Number(db.prepare("INSERT INTO campaigns (userId, name, owner, repo, gameType) VALUES (?, 'Test', 'o', ?, 'Custom')").run(gm, `r${gm}`).lastInsertRowid);
  db.prepare("INSERT INTO campaign_memberships (campaignId, userId, role) VALUES (?, ?, 'owner'), (?, ?, 'player')").run(id, gm, id, player);
  campaign = db.prepare("SELECT * FROM campaigns WHERE id = ?").get(id) as Campaign;
  github = new FakeGitHub({
    [heroPath]: hero,
    "wiki/pages/Friend.md": text("Friend", "Knows [[Hero]]."),
    "wiki/pages/Secret.md": text("Secret", "Hidden.").replace("players", "gm"),
    "wiki/media/media.json": "{}\n"
  });
  vi.stubGlobal("fetch", github.fetch);
  (storageModule as unknown as { adapterHolder: { make: (campaign: Campaign) => unknown } }).adapterHolder.make = item => new GitHubAdapter("token", item);
  storage = new GitHubAdapter("token", campaign);
  as(gm);
  await rebuildSearchIndex(storage, campaign);
  github.requests.length = 0;
});

afterEach(() => {
  stopJobRecoveryForTests();
  clearPendingJob(campaign.id, "sync");
  clearPendingJob(campaign.id, "rebuild");
  // Recovery looks at every campaign, so leave none of this one's edits behind.
  getDb().prepare("DELETE FROM campaign_page_cache").run();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("saves and recovery", () => {
  it("anchors one window across two page edits and a sheet edit, then uploads one commit", async () => {
    await save("First edit.");
    const due = syncJob()!.dueAt;
    expect(due).toBe(Date.now() + WINDOW);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await save("Second edit.");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect((await editSheet(request("PUT", { version: sheetEditVersion(cached()), segments: ["Sheet edit."] }), ids())).status).toBe(200);
    expect(syncJob()!.dueAt).toBe(due);
    expect(github.requests).toEqual([]);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(github.read(heroPath)).toContain("Sheet edit.");
    expect(github.log().filter(message => message.includes("sync"))).toEqual(["CampaignRepo: sync 1 page"]);
    expect(listCampaignPendingJobs(campaign.id)).toEqual([]);
  });

  it("makes no request at all for a batch that was undone", async () => {
    const original = cached();
    await save("Changed.");
    await save(original.content);
    expect(cached().raw).toBe(hero);
    await vi.advanceTimersByTimeAsync(WINDOW * 4);
    expect(await sync()).toMatchObject({ ok: true, committed: 0 });
    expect(github.requests).toEqual([]);
  });

  it("uploads the page and its index together, in few requests", async () => {
    await save("Changed.", { summary: "A new summary" });
    expect(await sync()).toMatchObject({ ok: true, committed: 1 });
    expect(index().find(doc => doc.slug === "Hero")!.summary).toBe("A new summary");
    expect(github.requests.length).toBeLessThanOrEqual(6);
    expect(github.writes()).toHaveLength(3);
    // Nothing is left over to send a second commit later.
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(github.writes()).toHaveLength(3);
  });

  it("does not add requests for each extra page in the batch", async () => {
    const pages = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`wiki/pages/Extra-${i}.md`, text(`Extra ${i}`, "Body.")]));
    github.write(pages);
    await rebuildSearchIndex(storage, campaign);
    for (let i = 0; i < 25; i++) await save("Edited.", {}, `Extra-${i}`);
    github.requests.length = 0;
    expect(await sync()).toMatchObject({ committed: 25 });
    expect(github.requests.length).toBeLessThanOrEqual(6);
  });

  it("commits no index when nothing in it changed", async () => {
    const commits = github.log().length;
    await rebuildSearchIndex(storage, campaign);
    expect(github.log()).toHaveLength(commits);
    expect(github.writes()).toEqual([]);
  });

  it("keeps edits through an outage and sends the newest one afterwards", async () => {
    await save("Before the outage.");
    github.offline = true;
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(syncJob()).toMatchObject({ attempts: 1, lastError: "fetch failed" });
    await save("During the outage.");
    github.offline = false;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(github.read(heroPath)).toContain("During the outage.");
    expect(listDirtySlugs(campaign.id)).toEqual([]);
  });

  it("finishes the batch after a restart without anyone opening a page", async () => {
    await save("Saved before the restart.");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    restart();
    startJobRecovery();
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(github.writes()).toEqual([]);
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(github.read(heroPath)).toContain("Saved before the restart.");
  });

  it("uploads at once when the window ran out while the server was down", async () => {
    await save("Overdue.");
    restart();
    vi.setSystemTime(Date.now() + WINDOW * 2);
    startJobRecovery();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(github.read(heroPath)).toContain("Overdue.");
  });

  it("requeues a saved edit whose job is gone", async () => {
    await save("No job.");
    getDb().prepare("DELETE FROM pending_jobs WHERE campaignId = ?").run(campaign.id);
    restart();
    requeueOrphanedEdits();
    expect(syncJob()).toBeDefined();
  });

  it("waits out the lease of a process that died during an upload", async () => {
    await save("Interrupted.");
    restart();
    vi.setSystemTime(Date.now() + WINDOW);
    getDb().prepare("INSERT INTO work_leases VALUES (?, 'dead process', ?)").run(`job:${campaign.id}:sync`, Date.now() + 60_000);
    startJobRecovery();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(github.writes()).toEqual([]);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(github.read(heroPath)).toContain("Interrupted.");
  });

  it("keeps a second save made during the upload and sends it next", async () => {
    await save("First.");
    github.before = async ({ method, path }) => {
      if (method !== "POST" || path !== "/git/trees") return;
      github.before = undefined;
      expect((await save("Second.")).status).toBe(200);
    };
    expect(await sync()).toMatchObject({ ok: true, committed: 1 });
    expect(github.read(heroPath)).toContain("First.");
    expect(cached().content).toContain("Second.");
    expect(syncJob()).toBeDefined();
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(github.read(heroPath)).toContain("Second.");
    expect(listPageConflicts(campaign.id)).toEqual([]);
  });

  it("recognises its own upload when GitHub's reply was lost, even after another edit", async () => {
    await save("Sent.");
    github.after = ({ method }) => {
      if (method !== "PATCH") return;
      github.after = undefined;
      throw new TypeError("connection reset");
    };
    expect((await sync()).error).toBe("connection reset");
    expect(github.read(heroPath)).toContain("Sent.");
    await save("Edited again.");
    expect(await sync()).toMatchObject({ ok: true, committed: 1, conflicts: [] });
    expect(github.read(heroPath)).toContain("Edited again.");
  });

  it("does not lose an undo after GitHub's reply was lost", async () => {
    const original = cached();
    await save("Sent.");
    github.after = ({ method }) => {
      if (method !== "PATCH") return;
      github.after = undefined;
      throw new TypeError("connection reset");
    };
    await sync();
    await save(original.content);
    expect(listDirtySlugs(campaign.id)).toEqual(["Hero"]);
    await sync();
    await refreshPageCache(storage, campaign);
    expect(github.read(heroPath)).toContain("Original hero.");
    expect(cached().content).toContain("Original hero.");
  });

  it("sends nothing for an undo made after an upload that never arrived", async () => {
    const original = cached();
    await save("Never arrives.");
    github.before = ({ method }) => { if (method === "POST") throw new TypeError("fetch failed"); };
    await sync();
    github.before = undefined;
    await save(original.content);
    github.requests.length = 0;
    expect(await sync()).toMatchObject({ ok: true, committed: 0 });
    expect(github.writes()).toEqual([]);
    expect(cached().raw).toBe(hero);
  });

  it("does not upload an edit that was undone while GitHub was being checked", async () => {
    const original = cached();
    await save("Undone in time.");
    github.before = async ({ path }) => {
      if (!path.startsWith("/branches/")) return;
      github.before = undefined;
      await save(original.content);
    };
    await sync();
    expect(github.read(heroPath)).toBe(hero);
    expect(github.writes()).toEqual([]);
  });

  it("checks again when somebody else commits during the upload", async () => {
    await save("Mine.");
    github.before = ({ method, path }) => {
      if (method !== "PATCH" || !path.startsWith("/git/refs")) return;
      github.before = undefined;
      github.write({ "wiki/pages/Friend.md": text("Friend", "External change.") });
    };
    expect(await sync()).toMatchObject({ ok: true, committed: 1 });
    expect(github.read(heroPath)).toContain("Mine.");
    expect(github.read("wiki/pages/Friend.md")).toContain("External change.");
  });

  it("still uploads the page when the index cannot be built, and retries the index", async () => {
    github.write({ "wiki/pages/Broken.md": text("Broken", "x") });
    await save("Important.");
    github.before = ({ path }) => { if (path.includes("Broken.md")) throw new TypeError("fetch failed"); };
    expect(await sync()).toMatchObject({ ok: true, committed: 1 });
    expect(github.read(heroPath)).toContain("Important.");
    github.before = undefined;
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(index().map(doc => doc.slug)).toContain("Broken");
  });

  it("refuses to treat a broken listing as a mass deletion", async () => {
    const pages = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`wiki/pages/Extra-${i}.md`, text(`Extra ${i}`, "Body.")]));
    github.write(pages);
    await refreshPageCache(storage, campaign);
    await save("Kept.");
    github.write(Object.fromEntries([...Object.keys(pages), heroPath].map(path => [path, null])));
    expect((await sync()).error).toContain("Nothing was uploaded");
    expect(listPageConflicts(campaign.id)).toEqual([]);
    expect(cached().content).toContain("Kept.");
  });

  it("stops asking once the hourly limit is used up and resumes after the reset", async () => {
    await save("Waiting.");
    const reset = Math.floor(Date.now() / 1000) + 1800;
    github.rateLimit = { remaining: 0, reset };
    expect((await sync()).error).toContain("request limit");
    expect(github.requests).toHaveLength(1);
    // Another campaign on the same credential does not ask either.
    await expect(new GitHubAdapter("token", { ...campaign, repo: "other" }).listRecentCommits(1)).rejects.toThrow("request limit");
    expect(github.requests).toHaveLength(1);
    expect(getGitHubRateLimit("token")).toMatchObject({ remaining: "0", blockedUntil: reset * 1000 });
    expect(getGitHubRateLimit("another token")).toBeNull();

    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(syncJob()!.dueAt).toBeGreaterThanOrEqual(reset * 1000);
    expect(github.requests).toHaveLength(1);
    github.rateLimit = null;
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(github.read(heroPath)).toContain("Waiting.");
  });
});

describe("conflict choices", () => {
  const versions = async () => (await syncState(request("GET", undefined, "?slug=Hero"), ids())).json();
  const choose = (body: Record<string, unknown>) => resolve(request("PATCH", { slug: "Hero", ...body }), ids());
  async function conflict(remote: string | null) {
    await save("Mine.", { summary: "My summary" });
    github.write({ [heroPath]: remote });
    expect(await sync()).toMatchObject({ ok: false, conflicts: ["Hero"] });
  }

  it("shows both versions and keeps the local one", async () => {
    await conflict(text("Hero", "Theirs."));
    const shown = await versions();
    expect(shown.local).toContain("Mine.");
    expect(shown.remote).toContain("Theirs.");
    expect((await choose({ resolution: "local", remoteSha: shown.remoteSha })).status).toBe(200);
    expect(github.read(heroPath)).toContain("Mine.");
    expect(index().find(doc => doc.slug === "Hero")!.summary).toBe("My summary");
    expect(listDirtySlugs(campaign.id)).toEqual([]);
    expect((await versions()).error).toContain("already been resolved");
  });

  it("adopts GitHub's version and rebuilds the index", async () => {
    await conflict(text("Hero", "Theirs.", "summary: Their summary\n"));
    expect((await choose({ resolution: "remote" })).status).toBe(200);
    expect(cached().content).toContain("Theirs.");
    expect(searchDocs(gm, "Theirs", campaign.id)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(index().find(doc => doc.slug === "Hero")!.summary).toBe("Their summary");
  });

  it("restores a file that was deleted on GitHub", async () => {
    await conflict(null);
    expect(await versions()).toMatchObject({ remote: null, remoteSha: "" });
    expect(cached().content).toContain("Mine.");
    expect((await choose({ resolution: "local", remoteSha: "" })).status).toBe(200);
    expect(github.read(heroPath)).toContain("Mine.");
    expect(index().map(doc => doc.slug)).toContain("Hero");
  });

  it("accepts a deletion and removes the page from every index", async () => {
    await conflict(null);
    expect((await choose({ resolution: "remote", remoteSha: "" })).status).toBe(200);
    expect(cached()).toBeUndefined();
    expect(searchDocs(gm, "Mine", campaign.id)).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(github.read(heroPath)).toBeNull();
    expect(index().map(doc => doc.slug)).not.toContain("Hero");
    expect(readRepositoryManifestText(github.read(".campaignrepo/index.json")!).pages.map(page => page.path)).not.toContain(heroPath);
    expect(listCampaignPendingJobs(campaign.id)).toEqual([]);
  });

  it.each(["local", "remote"])("asks again when GitHub changed after the GM looked (%s)", async resolution => {
    await conflict(text("Hero", "Theirs."));
    const shown = await versions();
    github.write({ [heroPath]: text("Hero", "Theirs, newer.") });
    const refused = await choose({ resolution, remoteSha: shown.remoteSha });
    expect(refused.status).toBe(409);
    expect(github.read(heroPath)).toContain("Theirs, newer.");
    expect(cached().content).toContain("Mine.");
    const updated = await versions();
    expect(updated.remote).toContain("Theirs, newer.");
    expect((await choose({ resolution, remoteSha: updated.remoteSha })).status).toBe(200);
  });

  it("refuses a choice made against a version that a later sync replaced", async () => {
    await conflict(text("Hero", "Theirs."));
    const shown = await versions();
    github.write({ [heroPath]: text("Hero", "Theirs, newer.") });
    await sync();
    expect((await choose({ resolution: "remote", remoteSha: shown.remoteSha })).status).toBe(409);
    expect(cached().content).toContain("Mine.");
  });

  it("changes nothing when GitHub cannot be reached", async () => {
    await conflict(text("Hero", "Theirs."));
    github.offline = true;
    expect((await choose({ resolution: "remote" })).status).toBe(400);
    expect(cached().content).toContain("Mine.");
    expect(listPageConflicts(campaign.id)).toHaveLength(1);
  });

  it("lifts the conflict if GitHub returns to the version the edit was based on", async () => {
    await conflict(null);
    github.write({ [heroPath]: hero });
    expect(await sync()).toMatchObject({ ok: true, committed: 1 });
    expect(github.read(heroPath)).toContain("Mine.");
  });

  it("leaves the original text untouched by either choice's metadata", async () => {
    const theirs = "---\nname: Hero   # a comment\ncategory: character\n---\n\nOdd   spacing.\n";
    await conflict(theirs);
    await choose({ resolution: "remote" });
    expect(cached().raw).toBe(theirs);
    expect(github.read(heroPath)).toBe(theirs);
  });

  it("lists conflicts and pending edits in Health during an outage", async () => {
    await conflict(text("Hero", "Theirs."));
    await save("Waiting.", {}, "Friend");
    github.offline = true;
    const report = await (await health(request("GET"), ids())).json();
    expect(report.findings.map((finding: { type: string }) => finding.type)).toEqual(expect.arrayContaining(["source-unavailable", "page-conflict", "unsynced-local-edits"]));
  });

  it("keeps players away from conflict text", async () => {
    await conflict(text("Hero", "Theirs."));
    as(player);
    expect((await syncState(request("GET", undefined, "?slug=Hero"), ids())).status).toBe(403);
  });
});

describe("every reader agrees while edits are pending", () => {
  async function playerSees() {
    as(player);
    try {
      const nodes = (await (await graph(request("GET"), ids())).json()).nodes as Array<{ slug: string }>;
      return {
        list: ((await (await listPages(request("GET"), ids())).json()).pages as Array<{ slug: string }>).some(page => page.slug === "Hero"),
        page: (await getPage(request("GET"), ids())).status === 200,
        search: searchDocs(player, "Hero", campaign.id, "player").some(doc => doc.slug === "Hero"),
        graph: nodes.some(node => node.slug === "Hero"),
        publicList: (await loadPublicPages(campaign)).some(page => page.slug === "Hero"),
        publicPage: Boolean(await loadPublicPage(campaign, "Hero")),
        mcp: await tool("get_page", { slug: "Hero" }).then(() => true, () => false),
        mcpGraph: (await tool("get_campaign_graph", {})).nodes.some((node: { slug: string }) => node.slug === "Hero")
      };
    } finally { as(gm); }
  }
  const everywhere = (value: boolean) => ({ list: value, page: value, search: value, graph: value, publicList: value, publicPage: value, mcp: value, mcpGraph: value });

  it.each([["visibility", { visibility: "gm" }], ["approval", { approvalStatus: "unapproved" }]])("hides a page everywhere as soon as its %s is revoked", async (_, change) => {
    expect(await playerSees()).toEqual(everywhere(true));
    await save(cached().content, change);
    expect(await playerSees()).toEqual(everywhere(false));
    await sync();
    expect(await playerSees()).toEqual(everywhere(false));
  });

  it("hides a revoked page even if the index still says it is public", async () => {
    const before = github.read(".campaignrepo/index.json")!;
    const search = github.read("wiki/search/index.json")!;
    await save(cached().content, { visibility: "gm" });
    await sync();
    github.write({ ".campaignrepo/index.json": before, "wiki/search/index.json": search }, "Stale index");
    clearRepositoryTreeCacheForTests();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(await playerSees()).toEqual(everywhere(false));
  });

  it("reveals a page everywhere as soon as it is shared", async () => {
    await save("Hidden hero.", { visibility: "gm" });
    await sync();
    await save("Shown hero.", { visibility: "players" });
    expect(await playerSees()).toEqual(everywhere(true));
  });

  it("never sends GM text to players from a pending edit", async () => {
    await save("Public part.\n\n:::gm\nNewSecretWord\n:::\n", { summary: "Fine :::gm\nNewSecretWord\n:::" });
    as(player);
    const everything = JSON.stringify([
      await (await listPages(request("GET", undefined, "?body=1"), ids())).json(),
      await (await getPage(request("GET"), ids())).json(),
      await (await graph(request("GET"), ids())).json(),
      searchDocs(player, "", campaign.id, "player"),
      await loadPublicPages(campaign),
      await loadPublicPagesWithText(campaign),
      await tool("get_page", { slug: "Hero" }),
      await tool("get_campaign_graph", {})
    ]);
    expect(everything).toContain("Public part.");
    expect(everything).not.toContain("NewSecretWord");
    expect(searchDocs(player, "NewSecretWord", campaign.id, "player")).toEqual([]);
  });

  it("holds a page back from players while a conflict would hide it", async () => {
    await save("Mine.");
    github.write({ [heroPath]: hero.replace("visibility: players", "visibility: gm") });
    await sync();
    expect(await playerSees()).toEqual(everywhere(false));
  });

  it("shows the GM a pending edit in search, the list, the graph and the review queue", async () => {
    await save("Findable xylophone.", { name: "Renamed", approvalStatus: "unapproved" });
    expect(searchDocs(gm, "xylophone", campaign.id).map(doc => doc.title)).toEqual(["Renamed"]);
    const list = (await (await listPages(request("GET"), ids())).json()).pages;
    expect(list.find((page: { slug: string }) => page.slug === "Hero").frontmatter.name).toBe("Renamed");
    expect((await (await graph(request("GET"), ids())).json()).nodes.map((node: { name: string }) => node.name)).toContain("Renamed");
    expect((await listReviewPages(storage, campaign)).map(item => item.slug)).toEqual(["Hero"]);
    expect((await tool("list_review_queue", {})).map((item: { slug: string }) => item.slug)).toEqual(["Hero"]);
  });

  it("drops an undone edit from search", async () => {
    const original = cached();
    await save("Findable xylophone.");
    await save(original.content);
    expect(searchDocs(gm, "xylophone", campaign.id)).toEqual([]);
    expect(searchDocs(gm, "traitor", campaign.id)).toHaveLength(1);
  });

  it("keeps a pending edit out of the committed index until it is uploaded", async () => {
    await save("Mine.", { summary: "Not uploaded yet" });
    github.write({ "wiki/pages/New.md": text("New", "From outside.") });
    await rebuildSearchIndex(storage, campaign);
    expect(index().map(doc => doc.slug)).toContain("New");
    expect(github.read("wiki/search/index.json")).not.toContain("Not uploaded yet");
    expect(searchDocs(gm, "Mine", campaign.id)).toHaveLength(1);
  });
});

describe("other writers respect pending edits", () => {
  it("adds a review decision to the pending edit instead of fighting it", async () => {
    await save("My pending text.", { approvalStatus: "unapproved" });
    const result = await (await review(request("PATCH", { slug: "Hero", decision: "approved" }), ids())).json();
    expect(result).toMatchObject({ ok: true, updated: 1, syncPending: true, reviews: [] });
    expect(await sync()).toMatchObject({ ok: true, committed: 1 });
    expect(github.read(heroPath)).toContain("My pending text.");
    expect(github.read(heroPath)).toContain("approvalStatus: approved");
  });

  it("applies bulk edits on top of pending text, in one commit", async () => {
    await save("My pending text.");
    const result = await (await bulkEdit(request("PATCH", { slugs: ["Hero", "Friend"], set: { parent: "Secret" }, addTags: ["crew"] }), ids())).json();
    expect(result).toMatchObject({ updated: 2, conflicts: [] });
    await sync();
    expect(github.read(heroPath)).toMatch(/parent: Secret[\s\S]*My pending text\./);
    expect(github.read("wiki/pages/Friend.md")).toMatch(/crew[\s\S]*Knows \[\[Hero\]\]/);
    expect(github.log()[0]).toBe("CampaignRepo: sync 2 pages");
  });

  it("skips pages in conflict and says which", async () => {
    await save("Mine.");
    github.write({ [heroPath]: text("Hero", "Theirs.") });
    await sync();
    expect(await (await bulkEdit(request("PATCH", { slugs: ["Hero", "Friend"], addTags: ["crew"] }), ids())).json()).toMatchObject({ updated: 1, conflicts: ["Hero"] });
  });

  it("keeps pending text when a relationship is added", async () => {
    await save("My pending text.");
    expect((await addRelationship(request("POST", { type: "ally-of", target: "Friend" }), ids())).status).toBe(200);
    expect((await addRelationship(request("POST", { type: "ally-of", target: "Friend" }), ids())).status).toBe(409);
    await sync();
    expect(github.read(heroPath)).toMatch(/ally-of[\s\S]*My pending text\./);
  });

  it("will not delete a page that has pending edits", async () => {
    await save("Mine.");
    expect((await deletePage(request("DELETE"), ids())).status).toBe(409);
    expect((await bulkDelete(request("DELETE", { slugs: ["Hero", "Friend"] }), ids())).status).toBe(409);
    expect(github.read("wiki/pages/Friend.md")).not.toBeNull();
  });
});

describe("GitHub listings without text", () => {
  it("never erases a page body through MCP update_pages", async () => {
    expect(await tool("update_pages", { updates: [{ slug: "Hero", category: "npc" }, { slug: "Nobody", category: "npc" }] })).toMatchObject({ updated: 1, missing: ["Nobody"] });
    await sync();
    expect(github.read(heroPath)).toMatch(/category: npc[\s\S]*Original hero\./);
  });

  it("never replaces an existing page through MCP create_pages", async () => {
    expect(await tool("create_pages", { pages: [{ name: "Hero", content: "Oops" }, { name: "Newcomer", content: "Hello" }, { name: "Newcomer", content: "Twice" }] })).toMatchObject({ created: 1, slugs: ["Newcomer"], existing: ["Hero", "Newcomer"] });
    expect(github.read(heroPath)).toBe(hero);
    expect(github.read("wiki/pages/Newcomer.md")).toContain("Hello");
  });

  it("reads sessions and quests, and asks for each version only once", async () => {
    github.write({
      "wiki/sessions/one.md": "---\ntitle: The Heist\ndate: 2027-01-01\nagenda: []\n---\n\nNotes.\n",
      "wiki/quests/find.md": "---\ntitle: Find it\nstatus: completed\nvisibility: players\n---\n\nGo.\n"
    });
    expect((await listSessions(campaign))[0]).toMatchObject({ frontmatter: { title: "The Heist", date: "2027-01-01" }, notes: "Notes.\n" });
    expect((await listQuests(campaign))[0].frontmatter).toMatchObject({ title: "Find it", status: "completed" });
    github.requests.length = 0;
    await listSessions(campaign);
    expect(github.requests.filter(request => request.path.startsWith("/contents"))).toEqual([]);
  });

  it("copies full page text when a published world is cloned", async () => {
    const pages = await loadPublicPagesWithText(campaign);
    expect(pages.map(page => page.slug)).toEqual(["Friend", "Hero"]);
    expect(pages[1].content).toContain("Original hero.");
    expect(JSON.stringify(pages)).not.toContain("traitor");
  });

  it("checks real page text in Health", async () => {
    github.write({ "wiki/pages/Friend.md": text("Friend", "Knows [[Nobody At All]].") });
    const report = await (await health(request("GET"), ids())).json();
    expect(report.findings).toEqual(expect.arrayContaining([expect.objectContaining({ type: "broken-link", slug: "Friend" })]));
    expect(report.findings.filter((finding: { type: string }) => finding.type.includes("mismatch"))).toEqual([]);
  });
});

it("computes the same file IDs as Git", () => {
  expect(gitBlobSha("hello\n")).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
});
