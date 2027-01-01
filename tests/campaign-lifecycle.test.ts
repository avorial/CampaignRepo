import { expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDb, getCampaignRole, getCampaign } from "@/lib/db";
import { parsePage } from "@/lib/markdown";
import { upsertPageInCache } from "@/lib/page-cache";
import * as campaigns from "@/app/api/campaigns/route";
import * as members from "@/app/api/campaigns/[id]/admin/members/route";
import { GET as detail } from "@/app/api/campaigns/[id]/pages/[slug]/route";

const viewer = vi.hoisted(() => ({ id: 0, name: "Reed", isAdmin: false }));
vi.mock("@/lib/auth", () => ({ requireUser: async () => viewer }));
vi.mock("@/lib/storage", async original => ({
  ...await original<typeof import("@/lib/storage")>(),
  getStorageAdapter: () => ({ initializeRepo: async () => {} })
}));

const request = (body: unknown) => new Request("http://localhost", { method: "POST", body: JSON.stringify(body) });
function account(email: string) {
  return Number(getDb().prepare("INSERT INTO users (email, name, passwordHash) VALUES (?, 'Reed', 'x')").run(email).lastInsertRowid);
}

it("creates a campaign, changes membership and disconnects only for its owner", async () => {
  const localPath = await mkdtemp(join(tmpdir(), "campaign-test-"));
  try {
    const owner = viewer.id = account("owner@example.test");
    const player = account("player@example.test");
    const options = { mode: "local", name: "Example", gameType: "Custom", localPath };
    const { campaign } = await (await campaigns.POST(request(options))).json();
    const id = campaign.id;
    const ctx = { params: Promise.resolve({ id: String(id) }) };
    expect(getCampaignRole(owner, id)).toBe("owner");
    expect((await campaigns.POST(request(options))).status).toBe(409);
    expect((await members.POST(request({ email: "player@example.test", role: "player" }), ctx)).ok).toBe(true);
    expect(getCampaignRole(player, id)).toBe("player");
    viewer.id = player;
    expect((await campaigns.DELETE(request({ id }))).ok).toBe(false);
    expect((await members.GET(new Request("http://localhost"), ctx)).status).toBe(403);
    viewer.id = owner;
    expect((await members.PATCH(request({ userId: player, role: "gm" }), ctx)).ok).toBe(true);
    expect(getCampaignRole(player, id)).toBe("gm");
    expect((await members.DELETE(request({ userId: player }), ctx)).ok).toBe(true);
    expect(getCampaign(player, id)).toBeNull();
    expect((await campaigns.DELETE(request({ id }))).ok).toBe(true);
    expect(getCampaign(owner, id)).toBeNull();
  } finally {
    await rm(localPath, { recursive: true, force: true });
  }
});

it("shows the same campaign to a GM and player with distinct content and approvals", async () => {
  const gm = account("gm@example.test"), player = account("reader@example.test");
  const db = getDb();
  const id = Number(db.prepare("INSERT INTO campaigns (userId,name,owner,repo,gameType) VALUES (?, 'View','o','view','Custom')").run(gm).lastInsertRowid);
  const joinCampaign = db.prepare("INSERT INTO campaign_memberships (campaignId,userId,role) VALUES (?,?,?)");
  joinCampaign.run(id, gm, "gm");
  joinCampaign.run(id, player, "player");
  const read = (slug: string) => detail(new Request("http://localhost"), { params: Promise.resolve({ id: String(id), slug }) });
  for (const [slug, visibility, status] of [["Open","players","approved"],["Private","gm","approved"],["Draft","players","unapproved"]]) {
    upsertPageInCache(id, parsePage(slug, `---\nname: ${slug}\nvisibility: ${visibility}\napprovalStatus: ${status}\n---\nVisible\n:::gm\nHidden clue\n:::`));
    viewer.id = gm;
    expect(await (await read(slug)).text()).toContain("Hidden clue");
    viewer.id = player;
    const response = await read(slug);
    expect(response.status).toBe(slug === "Open" ? 200 : 403);
    const body = await response.text();
    expect(body).not.toContain("Hidden clue");
    if (slug === "Open") expect(body).toContain("Visible");
  }
});
