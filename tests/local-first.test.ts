import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import { parsePage } from "@/lib/markdown";
import { readPageCache, upsertPageInCache } from "@/lib/page-cache";
import { listCampaignPendingJobs } from "@/lib/pending-jobs";
import { flushCampaignSync, listDirtyPages, listPageConflicts } from "@/lib/sync-queue";
import { sheetEditVersion } from "@/lib/sheet-editing";
import { StorageError } from "@/lib/storage";
import type { Campaign } from "@/lib/types";
import { PUT as edit } from "@/app/api/campaigns/[id]/pages/[slug]/route";
import { PUT as editSheet } from "@/app/api/campaigns/[id]/pages/[slug]/sheet/route";

const state = vi.hoisted(() => ({
  user: { id: 0, name: "GM" },
  storage: { isLocal: false, getTextFile: vi.fn(), putFile: vi.fn(), commitFiles: vi.fn(), snapshot: vi.fn(), listDirectoryTextFiles: vi.fn() }
}));
vi.mock("@/lib/auth", () => ({ requireUser: async () => state.user }));
vi.mock("@/lib/storage", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/storage")>(), getStorageAdapter: () => state.storage
}));
vi.mock("@/lib/search", () => ({ scheduleSearchIndexRebuild: vi.fn(), buildIndexUpdate: async () => ({ docs: [], changes: [] }) }));
vi.mock("@/lib/page-cache", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/page-cache")>(), refreshPageCacheInBackground: vi.fn()
}));

let campaign: Campaign;
const raw = "---\nname: Hero\ncategory: character\nvisibility: players\napprovalStatus: approved\n---\nOriginal";
const context = () => ({ params: Promise.resolve({ id: String(campaign.id), slug: "Hero" }) });
const request = (body: unknown) => new Request("http://localhost", { method: "PUT", body: JSON.stringify(body) });
const save = (content: string, sha = "base") => edit(request({ content, sha, frontmatter: { name: "Hero" } }), context());
const flush = () => flushCampaignSync(state.storage as unknown as Parameters<typeof flushCampaignSync>[0], campaign);
const remote = (file: { sha: string; text: string } | null) => {
  state.storage.listDirectoryTextFiles.mockResolvedValue(file ? [{ name: "Hero.md", path: "wiki/pages/Hero.md", sha: file.sha, text: null }] : []);
  if (file) state.storage.getTextFile.mockResolvedValue(file);
  else state.storage.getTextFile.mockRejectedValue(new StorageError("Gone", 404));
};
const current = () => readPageCache(campaign.id).pages[0];

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  const db = getDb();
  state.user.id = Number(db.prepare("INSERT INTO users (email, name, passwordHash) VALUES (?, 'GM', 'x')").run(Math.random() + "@test").lastInsertRowid);
  const id = Number(db.prepare("INSERT INTO campaigns (userId, name, owner, repo, gameType) VALUES (?, 'Test', 'o', ?, 'Custom')").run(state.user.id, String(state.user.id)).lastInsertRowid);
  db.prepare("INSERT INTO campaign_memberships (campaignId, userId, role) VALUES (?, ?, 'owner')").run(id, state.user.id);
  campaign = db.prepare("SELECT * FROM campaigns WHERE id = ?").get(id) as Campaign;
  upsertPageInCache(id, parsePage("Hero", raw, "base"));
  state.storage.snapshot.mockImplementation(async () => ({ head: "head", files: state.storage }));
  remote({ sha: "base", text: raw });
  state.storage.commitFiles.mockResolvedValue({ commit: "done", files: 1 });
});
afterEach(() => { vi.useRealTimers(); });

describe("GitHub editor saves", () => {
  it("persists the edit and job before any network call and rejects a stale tab", async () => {
    const result = await (await save("First")).json();
    expect(result).toMatchObject({ ok: true, syncPending: true, sha: current().sha });
    expect(current().content).toContain("First");
    expect(listCampaignPendingJobs(campaign.id).map(job => job.kind)).toEqual(["sync"]);
    expect((await save("Stale")).status).toBe(409);
    expect(state.storage.getTextFile).not.toHaveBeenCalled();
    expect(state.storage.putFile).not.toHaveBeenCalled();
    expect(state.storage.commitFiles).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(14 * 60_000);
    expect((await save("Second", result.sha)).status).toBe(200);
    expect(state.storage.snapshot).not.toHaveBeenCalled();
    expect(listDirtyPages(campaign.id)[0].baseSha).toBe("base");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.storage.commitFiles).toHaveBeenCalledWith([{ path: "wiki/pages/Hero.md", content: current().raw }], expect.any(String), "head");
    expect(listDirtyPages(campaign.id)).toEqual([]);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(state.storage.snapshot).toHaveBeenCalledTimes(1);
    expect(state.storage.commitFiles).toHaveBeenCalledTimes(1);
  });

  it("skips unchanged saves, cancels a reverted batch and stays idle until the next edit", async () => {
    const frontmatter = current().frontmatter;
    const original = (sha: string) => edit(request({ frontmatter, content: "Original", sha }), context());
    expect(await (await original("base")).json()).toMatchObject({ syncPending: false });
    expect(listCampaignPendingJobs(campaign.id)).toEqual([]);
    const first = await (await save("Changed")).json();
    expect(await (await original(first.sha)).json()).toMatchObject({ syncPending: false, sha: "base" });
    expect(current().raw).toBe(raw);
    expect(listCampaignPendingJobs(campaign.id)).toEqual([]);
    expect((await flush()).committed).toBe(0);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(state.storage.snapshot).not.toHaveBeenCalled();
    expect(state.storage.getTextFile).not.toHaveBeenCalled();
    await save("Next");
    await vi.advanceTimersByTimeAsync(900_000);
    expect(state.storage.commitFiles).toHaveBeenCalledOnce();
  });

  it("does not commit again if GitHub already has the edit", async () => {
    await save("Already uploaded");
    remote({ sha: current().sha!, text: current().raw });
    expect((await flush()).committed).toBe(0);
    expect(listDirtyPages(campaign.id)).toEqual([]);
    expect(listCampaignPendingJobs(campaign.id)).toEqual([]);
    expect(state.storage.commitFiles).not.toHaveBeenCalled();
  });

  it("keeps a metadata-only update and uploads it immediately on Sync Now", async () => {
    const frontmatter = { ...current().frontmatter, visibility: "gm" };
    await edit(request({ frontmatter, content: "Original", sha: "base" }), context());
    expect((await flush()).committed).toBe(1);
    expect(listCampaignPendingJobs(campaign.id)).toEqual([]);
    await vi.advanceTimersByTimeAsync(900_000);
    expect(state.storage.snapshot).toHaveBeenCalledOnce();
  });

  it("keeps a newer edit pending during an older upload and rebases it", async () => {
    const first = await (await save("First")).json();
    state.storage.commitFiles.mockImplementationOnce(async () => {
      expect((await save("Second", first.sha)).status).toBe(200);
      return { commit: "first", files: 1 };
    });
    expect((await flush()).ok).toBe(true);
    upsertPageInCache(campaign.id, parsePage("Hero", raw, "old"));
    expect(current().content).toContain("Second");
    expect(listDirtyPages(campaign.id)[0].baseSha).toBe(first.sha);
    remote({ sha: first.sha, text: "First" });
    expect((await flush()).committed).toBe(1);
    expect(listDirtyPages(campaign.id)).toEqual([]);
  });

  it("keeps the latest draft through an outage, missing file and remote conflict", async () => {
    await save("Local");
    state.storage.snapshot.mockRejectedValueOnce(new Error("offline"));
    expect((await flush()).error).toBe("offline");
    remote(null);
    expect(await flush()).toMatchObject({ ok: false, conflicts: ["Hero"] });
    expect(listPageConflicts(campaign.id)[0]).toMatchObject({ remoteSha: "", remoteText: "" });
    remote({ sha: "changed", text: "Remote" });
    expect((await flush()).conflicts).toEqual(["Hero"]);
    expect(listPageConflicts(campaign.id)[0].localRaw).toContain("Local");
    expect(state.storage.commitFiles).not.toHaveBeenCalled();
  });

  it("queues a cached GM sheet offline and rejects stale versions", async () => {
    const body = { version: sheetEditVersion(current()), segments: ["Revised"] };
    const result = await editSheet(request(body), context());
    expect(await result.json()).toMatchObject({ syncPending: true, version: sheetEditVersion(current()) });
    expect(current().content).toContain("Revised");
    expect((await editSheet(request(body), context())).status).toBe(409);
    expect(state.storage.getTextFile).not.toHaveBeenCalled();
    expect(state.storage.putFile).not.toHaveBeenCalled();
  });

  it("continues to write local-folder edits directly and retries disk failures", async () => {
    getDb().prepare("UPDATE campaigns SET storageBackend = 'local' WHERE id = ?").run(campaign.id);
    state.storage.putFile.mockResolvedValueOnce({ sha: "disk" }).mockRejectedValueOnce(new Error("Disk full"));
    expect(await (await save("First")).json()).toEqual({ ok: true, sha: "disk" });
    expect(listCampaignPendingJobs(campaign.id)).toEqual([]);
    expect(await (await save("Second", "disk")).json()).toMatchObject({ syncPending: true });
    expect(current().content).toContain("Second");
    state.storage.putFile.mockResolvedValueOnce({ sha: "recovered" });
    expect((await save("Third", "disk")).status).toBe(200);
    expect(listDirtyPages(campaign.id)).toEqual([]);
  });

  it("checks the live player permission before queuing a sheet", async () => {
    getDb().prepare("UPDATE campaign_memberships SET role = 'player' WHERE campaignId = ?").run(campaign.id);
    const body = { version: sheetEditVersion(current()), segments: ["Revised"] };
    state.storage.getTextFile.mockResolvedValueOnce({ sha: "private", text: raw.replace("players", "gm") });
    expect((await editSheet(request(body), context())).status).toBe(403);
    expect(listDirtyPages(campaign.id)).toEqual([]);
    expect(await (await editSheet(request(body), context())).json()).toMatchObject({ syncPending: true });
    expect(state.storage.putFile).not.toHaveBeenCalled();
  });
});
