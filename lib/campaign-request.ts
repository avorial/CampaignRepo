import { NextResponse } from "next/server";
import type { ZodType } from "zod";
import { requireUser } from "@/lib/auth";
import { canManageCampaign, getCampaign } from "@/lib/db";

export async function campaignRequest<T = undefined>(
  params: Promise<{ id: string }>,
  access: "member" | "manager",
  body?: { request: Request; schema: ZodType<T> }
) {
  const user = await requireUser();
  const campaign = getCampaign(user.id, Number((await params).id));
  if (!campaign) return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  if (access === "manager" && !canManageCampaign(user.id, campaign.id)) {
    return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  }
  if (!body) return { user, campaign };
  const parsed = body.schema.safeParse(await body.request.json().catch(() => undefined));
  if (!parsed.success) return { error: NextResponse.json({ error: "Invalid request body" }, { status: 400 }) };
  return { user, campaign, input: parsed.data };
}
