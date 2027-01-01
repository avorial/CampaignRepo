import { expect, it, vi } from "vitest";
import { z } from "zod";
import { campaignRequest } from "@/lib/campaign-request";

vi.mock("@/lib/auth", () => ({ requireUser: async () => ({ id: 9 }) }));
vi.mock("@/lib/db", () => ({
  getCampaign: (_: number, id: number) => id ? { id } : null,
  canManageCampaign: (_: number, id: number) => id === 1
}));

it("checks membership and management rights before reading JSON", async () => {
  const params = (id: string) => Promise.resolve({ id });
  const request = new Request("http://localhost", { method: "PUT", body: "bad" });
  const body = { request, schema: z.object({ name: z.string() }) };
  expect((await campaignRequest(params("0"), "manager", body)).error?.status).toBe(404);
  expect((await campaignRequest(params("2"), "manager", body)).error?.status).toBe(403);
  expect(request.bodyUsed).toBe(false);
  expect((await campaignRequest(params("1"), "manager", body)).error?.status).toBe(400);
  expect((await campaignRequest(params("2"), "member")).campaign?.id).toBe(2);
});
