import { NextResponse } from "next/server";
import { z } from "zod";
import yaml from "yaml";
import { campaignRequest } from "@/lib/campaign-request";
import { getStorageAdapter } from "@/lib/storage";

export const dynamic = "force-dynamic";

const CAMPAIGN_YAML = "wiki/campaign.yaml";

async function readCampaignYaml(storage: Awaited<ReturnType<typeof getStorageAdapter>>) {
  if (!storage) return { data: {}, sha: undefined as string | undefined };
  try {
    const file = await storage.getTextFile(CAMPAIGN_YAML);
    return { data: (yaml.parse(file.text) || {}) as Record<string, unknown>, sha: file.sha };
  } catch { return { data: {} as Record<string, unknown>, sha: undefined as string | undefined }; }
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const context = await campaignRequest(params, "manager");
  if (context.error) return context.error;
  const { campaign, user } = context;
  const storage = getStorageAdapter(campaign, user.githubToken);
  const { data } = await readCampaignYaml(storage);
  const groups = Array.isArray(data.groups) ? data.groups.map(String) : [];
  return NextResponse.json({ groups });
}

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const context = await campaignRequest(params, "manager", { request: req, schema: z.object({ groups: z.array(z.string()) }) });
  if (context.error) return context.error;
  const { campaign, user } = context;
  const storage = getStorageAdapter(campaign, user.githubToken);
  if (!storage) return NextResponse.json({ error: "No storage" }, { status: 400 });

  const input = context.input!;
  const { data, sha } = await readCampaignYaml(storage);
  data.groups = input.groups;
  await storage.putFile(CAMPAIGN_YAML, yaml.stringify(data), "CampaignRepo: update secret groups", sha);
  return NextResponse.json({ groups: input.groups });
}
