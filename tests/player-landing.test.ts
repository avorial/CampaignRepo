import { beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ role: "player", member: true, theme: vi.fn(async () => ({})), categories: vi.fn(async () => []) }));
vi.mock("@/lib/auth", () => ({ currentUser: async () => ({ id: 7, githubToken: null }) }));
vi.mock("@/lib/db", () => ({ getCampaign: () => state.member ? { id: 11, name: "Golden Ruin", gameType: "Custom", role: state.role } : null }));
vi.mock("@/lib/public-site", () => ({ loadCampaignTheme: state.theme }));
vi.mock("@/lib/categories", () => ({ loadCampaignCategories: state.categories }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`REDIRECT:${path}`); } }));
vi.mock("@/app/campaigns/[id]/workspace-client", () => ({ default: () => null }));
vi.mock("@/app/components/notification-bell", () => ({ default: () => null }));
import CampaignPage from "@/app/campaigns/[id]/page";
beforeEach(() => { state.role = "player"; state.member = true; vi.clearAllMocks(); });
it("opens the player portal from the normal campaign URL without requiring GitHub credentials", async () => {
  await expect(CampaignPage({ params: Promise.resolve({ id: "11" }) })).rejects.toThrow("REDIRECT:/campaigns/11/player");
  expect(state.theme).not.toHaveBeenCalled();
  expect(state.categories).not.toHaveBeenCalled();
});
it("retains the normal workspace for GMs", async () => {
  state.role = "gm";
  await expect(CampaignPage({ params: Promise.resolve({ id: "11" }) })).resolves.toBeTruthy();
  expect(state.theme).toHaveBeenCalled();
});
it("does not grant campaign membership just because its pages are public", async () => {
  state.member = false;
  await expect(CampaignPage({ params: Promise.resolve({ id: "11" }) })).rejects.toThrow("REDIRECT:/dashboard");
});
