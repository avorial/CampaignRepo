import { beforeEach, describe, expect, it, vi } from "vitest";
import { parsePage } from "@/lib/markdown";
import { sheetEditVersion, splitSheetContent } from "@/lib/sheet-editing";

const mocks = vi.hoisted(() => ({ raw: "", email: "kate@example.com", member: true, manager: false, dirty: [] as string[], cached: [] as unknown[], fail: null as null | Error, put: vi.fn(), mark: vi.fn(), sync: vi.fn(), rebuild: vi.fn(), cache: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireUser: async () => ({ id: 7, name: "Kate", email: mocks.email }) }));
vi.mock("@/lib/db", () => ({ getCampaign: () => mocks.member ? { id: 11 } : null, canManageCampaign: () => mocks.manager, getCampaignGmUserIds: () => [1], createNotifications: vi.fn() }));
vi.mock("@/lib/storage", () => ({
  getStorageAdapter: () => ({
    getTextFile: async () => ({ text: mocks.raw, sha: "source-sha" }),
    putFile: async (...args: unknown[]) => { mocks.put(...args); if (mocks.fail) throw mocks.fail; mocks.raw = args[1] as string; return { sha: "saved-sha" }; }
  }),
  isConflictError: (error: Error & { status?: number }) => error.status === 409
}));
vi.mock("@/lib/page-cache", () => ({ readPageCache: () => ({ pages: mocks.cached }), upsertPageInCache: mocks.cache }));
vi.mock("@/lib/sync-queue", () => ({ listDirtySlugs: () => mocks.dirty, markPageDirty: mocks.mark, scheduleCampaignSync: mocks.sync }));
vi.mock("@/lib/search", () => ({ scheduleSearchIndexRebuild: mocks.rebuild }));
import { GET, PUT } from "@/app/api/campaigns/[id]/pages/[slug]/sheet/route";

const context = { params: Promise.resolve({ id: "11", slug: "Bernard" }) };
const request = (body: unknown) => new Request("http://localhost/api/campaigns/11/pages/Bernard/sheet", { method: "PUT", body: JSON.stringify(body) });
const payload = () => { const page = parsePage("Bernard", mocks.raw); return { version: sheetEditVersion(page), segments: splitSheetContent(page.content).segments }; };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.email = "kate@example.com"; mocks.member = true; mocks.manager = false; mocks.dirty = []; mocks.cached = []; mocks.fail = null;
  mocks.raw = '---\nname: Bernard\ncategory: character\nvisibility: players\napprovalStatus: approved\nsheetEditors: [kate@example.com]\nsourceImport: private-import\nsheet:\n  system: traveller\n  notes: Public sheet notes\n---\nPublic stats.\n:::gm\nGM secret.\n:::\nPlayer notes.';
});
describe("campaign-player sheet editor API", () => {
  it("returns public edit sections without raw GM content or assignment metadata", async () => {
    const response = await GET(new Request("http://localhost"), context);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain("Public stats");
    for (const secret of ["GM secret", "private-import", "kate@example.com", "sheetEditors"]) expect(text).not.toContain(secret);
  });

  it("saves character sheets while preserving GM content, imports, legacy metadata, and approval", async () => {
    const input = payload(); input.segments[0] = "Updated stats.\n";
    const response = await PUT(request({ ...input, properties: { sheet: { system: "traveller", notes: "Updated notes" } } }), context);
    expect(response.status).toBe(200);
    const saved = parsePage("Bernard", mocks.raw);
    expect(saved.content).toContain("Updated stats");
    expect(saved.content).toContain(":::gm\nGM secret.\n:::");
    expect(saved.frontmatter.sheetEditors).toEqual(["kate@example.com"]);
    expect(saved.frontmatter.approvalStatus).toBe("approved");
    expect(saved.frontmatter.sourceImport).toBe("private-import");
    expect(saved.frontmatter.sheet?.notes).toBe("Updated notes");
  });

  it("lets another campaign player edit regardless of legacy assignment metadata", async () => {
    mocks.email = "another@example.com";
    expect((await GET(new Request("http://localhost"), context)).status).toBe(200);
    expect((await PUT(request(payload()), context)).status).toBe(200);
    mocks.put.mockClear();
    mocks.member = false;
    expect((await GET(new Request("http://localhost"), context)).status).toBe(404);
    expect((await PUT(request(payload()), context)).status).toBe(404);
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it("rechecks visibility on every save rather than trusting the editor's open state", async () => {
    const input = payload();
    mocks.raw = mocks.raw.replace("visibility: players", "visibility: gm");
    expect((await PUT(request(input), context)).status).toBe(403);
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it("does not let an older dirty working copy override a now-private source", async () => {
    const input = payload();
    mocks.cached = [parsePage("Bernard", mocks.raw, "source-sha")];
    mocks.dirty = ["Bernard"];
    mocks.raw = mocks.raw.replace("visibility: players", "visibility: gm");
    expect((await GET(new Request("http://localhost"), context)).status).toBe(403);
    expect((await PUT(request(input), context)).status).toBe(403);
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it.each([
    ["category: character", "category: npc"],
    ["category: character", "category: lore"],
    ["approvalStatus: approved", "approvalStatus: unapproved"],
    ["approvalStatus: approved", "approvalStatus: rejected"]
  ])("denies player editing when %s becomes %s", async (from, to) => {
    mocks.raw = mocks.raw.replace(from, to);
    expect((await GET(new Request("http://localhost"), context)).status).toBe(403);
    expect((await PUT(request(payload()), context)).status).toBe(403);
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it("prevents metadata escalation, protected-block injection, and stale saves", async () => {
    expect((await PUT(request({ ...payload(), frontmatter: { visibility: "gm" } }), context)).status).toBe(400);
    expect((await PUT(request({ ...payload(), properties: { sheetEditors: ["other@example.com"] } }), context)).status).toBe(400);
    const input = payload(); input.segments[0] += ":::";
    expect((await PUT(request(input), context)).status).toBe(400);
    const stale = payload(); mocks.raw += "\nGM changed the page.";
    const response = await PUT(request(stale), context);
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain("GM secret");
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it("keeps failed writes in the existing durable sync path without dropping GM blocks", async () => {
    mocks.fail = new Error("Git offline");
    const response = await PUT(request(payload()), context);
    expect(await response.json()).toMatchObject({ ok: true, syncPending: true });
    expect(mocks.mark.mock.calls[0][1].content).toContain("GM secret");
    expect(mocks.sync).toHaveBeenCalled();
  });

  it("does not expose raw content on an upstream conflict", async () => {
    mocks.fail = Object.assign(new Error("Conflict"), { status: 409 });
    const response = await PUT(request(payload()), context);
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain("GM secret");
    expect(mocks.mark).not.toHaveBeenCalled();
  });
});
