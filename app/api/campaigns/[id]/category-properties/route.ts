import { NextResponse } from "next/server";
import { z } from "zod";
import yaml from "yaml";
import { campaignRequest } from "@/lib/campaign-request";
import { getStorageAdapter } from "@/lib/storage";

export const dynamic = "force-dynamic";

const CAMPAIGN_YAML = "wiki/campaign.yaml";

const propSchema = z.object({
  name: z.string().min(1).max(60),
  type: z.enum(["text", "textarea", "number", "select", "choice", "checkbox", "date", "counter", "link", "formula"]).default("text"),
  options: z.array(z.string()).optional(),
  placeholder: z.string().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  formula: z.string().max(240).optional(),
  description: z.string().max(280).optional()
});

const bodySchema = z.object({
  categoryProperties: z.record(z.array(propSchema))
});

async function readYaml(storage: NonNullable<ReturnType<typeof getStorageAdapter>>) {
  try {
    const file = await storage.getTextFile(CAMPAIGN_YAML);
    return { data: (yaml.parse(file.text) || {}) as Record<string, unknown>, sha: file.sha };
  } catch {
    return { data: {} as Record<string, unknown>, sha: undefined as string | undefined };
  }
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const context = await campaignRequest(params, "manager");
  if (context.error) return context.error;
  const { campaign, user } = context;
  const storage = getStorageAdapter(campaign, user.githubToken);
  if (!storage) return NextResponse.json({ categoryProperties: {} });
  const { data } = await readYaml(storage);
  const categoryProperties = (data.categoryProperties as Record<string, unknown[]>) || {};
  return NextResponse.json({ categoryProperties });
}

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const context = await campaignRequest(params, "manager", { request: req, schema: bodySchema });
  if (context.error) return context.error;
  const { campaign, user } = context;
  const storage = getStorageAdapter(campaign, user.githubToken);
  if (!storage) return NextResponse.json({ error: "No storage" }, { status: 400 });

  const input = context.input!;
  const { data, sha } = await readYaml(storage);
  data.categoryProperties = input.categoryProperties;
  await storage.putFile(CAMPAIGN_YAML, yaml.stringify(data), "CampaignRepo: update category properties", sha);
  return NextResponse.json({ categoryProperties: input.categoryProperties });
}
