import { NextResponse } from "next/server";
import { campaignRequest } from "@/lib/campaign-request";
import { z } from "zod";
import { loadCampaignCategories, sanitizeCampaignCategories, saveCampaignCategories } from "@/lib/categories";

export const dynamic = "force-dynamic";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const context = await campaignRequest(params, "manager");
  if (context.error) return context.error;
  const { campaign, user } = context;
  return NextResponse.json({ categories: await loadCampaignCategories(campaign, user.githubToken) });
}

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const context = await campaignRequest(params, "manager", { request: req, schema: z.object({ categories: z.array(z.unknown()) }) });
  if (context.error) return context.error;
  const { campaign, user } = context;
  try {
    const body = context.input!;
    const categories = await saveCampaignCategories(campaign, sanitizeCampaignCategories(body.categories), user.githubToken);
    return NextResponse.json({ categories });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not save categories.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
