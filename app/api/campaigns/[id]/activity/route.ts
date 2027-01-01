import { NextResponse } from "next/server";
import { campaignRequest } from "@/lib/campaign-request";
import { getStorageAdapter } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const context = await campaignRequest(params, "manager");
  if (context.error) return context.error;
  const { campaign } = context;
  const storage = getStorageAdapter(campaign);
  if (!storage) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const commits = await storage.listRecentCommits(30);
  return NextResponse.json(commits);
}
