import { beforeEach, describe, expect, it, vi } from "vitest";
import { parsePage } from "@/lib/markdown";

const state = vi.hoisted(() => ({ role: "player", pages: [] as unknown[], working: [] as unknown[] }));
vi.mock("@/lib/auth", () => ({ requireUser: async () => ({ id: 7 }) }));
vi.mock("@/lib/db", async importOriginal => ({ ...(await importOriginal()), getCampaign: () => ({ id: 11, role: state.role }) }));
vi.mock("@/lib/storage", () => ({ getStorageAdapter: () => ({ listDirectoryTextFiles: async () => [{ name: "private.json", text: JSON.stringify({ name: "SECRET FAMILY", nodes: [{ id: "secret", name: "SECRET PERSON" }] }) }] }) }));
vi.mock("@/lib/page-cache", async importOriginal => ({
  ...(await importOriginal()),
  readSearchIndexPageSnapshot: async () => ({ pages: state.pages }),
  readPageCache: () => ({ pages: state.working })
}));
import { GET } from "@/app/api/campaigns/[id]/graph/route";

beforeEach(() => {
  state.role = "player";
  state.working = [];
  state.pages = [
    { ...parsePage("Published", "---\nname: Published\nvisibility: players\napprovalStatus: approved\ncategory: game\n---\n"), raw: "", content: "", playerOutgoingLinks: [{ target: "Other", label: "Other" }] },
    { ...parsePage("Other", "---\nname: Other\nvisibility: players\napprovalStatus: approved\n---\n"), raw: "", content: "" },
    parsePage("Private", "---\nname: SECRET PRIVATE PAGE\nvisibility: gm\n---\n"),
    parsePage("Draft", "---\nname: DRAFT PAGE\nvisibility: players\napprovalStatus: unapproved\n---\n")
  ];
});

describe("regular-player reading", () => {
  it("retains published metadata and public links when the index contains no raw body", async () => {
    const response = await GET(new Request("http://localhost"), { params: Promise.resolve({ id: "11" }) });
    const data = await response.json();
    expect(data.nodes.map((node: { slug: string }) => node.slug)).toEqual(["Published", "Other"]);
    expect(data.edges).toContainEqual({ source: "Published", target: "Other", label: "Other", missing: false });
    expect(JSON.stringify(data)).not.toContain("SECRET");
    expect(JSON.stringify(data)).not.toContain("DRAFT PAGE");
    expect(data.familyTrees).toEqual([]);
  });

  it("does not remove GM visibility for actual GMs", async () => {
    state.role = "gm";
    const data = await (await GET(new Request("http://localhost"), { params: Promise.resolve({ id: "11" }) })).json();
    expect(data.nodes).toHaveLength(4);
    expect(data.familyTrees[0].name).toBe("SECRET FAMILY");
  });
  it("honors a working-copy revocation before the portable graph index rebuilds", async () => {
    state.working = [parsePage("Published", "---\nname: Now private\nvisibility: gm\n---\nHidden now.")];
    const data = await (await GET(new Request("http://localhost"), { params: Promise.resolve({ id: "11" }) })).json();
    expect(data.nodes.map((node: { slug: string }) => node.slug)).toEqual(["Other"]);
  });
});
