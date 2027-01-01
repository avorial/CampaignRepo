import YAML from "yaml";
import type { Campaign, WikiPage } from "@/lib/types";
import { themePresetForGame, categoryPresetForGame } from "@/lib/game-pack-branding";
import { getStorageAdapter, type StorageAdapter } from "@/lib/storage";
import { parsePage, stripGmBlocks } from "@/lib/markdown";
import { parseQuest, type Quest } from "@/lib/quests";
import { sanitizeTheme, type CampaignTheme } from "@/lib/theme";
import { readManifestPageSnapshot, readSearchIndexPageSnapshot } from "@/lib/page-cache";
import { mapWithConcurrency } from "@/lib/concurrency";
import { readDirectoryTexts } from "@/lib/directory-text";
import { pagesHeldFromPlayers, readCurrentPage, withWorkingPages } from "@/lib/working-pages";
import { playerView } from "@/lib/player-view";
export { sanitizePlayerPage } from "@/lib/player-view";

/** Every page the repository knows about, without bodies when an index can list them. */
async function listRepositoryPages(storage: StorageAdapter): Promise<WikiPage[]> {
  const indexed = (await readManifestPageSnapshot(storage)) || (await readSearchIndexPageSnapshot(storage));
  if (indexed) return indexed.pages;
  const files = await readDirectoryTexts(storage, "wiki/pages");
  return files.map((file) => parsePage(file.name.replace(/\.md$/, ""), file.text, file.sha));
}

/**
 * Load the player-safe pages for a campaign: only pages that are player-visible
 * AND approved, with GM blocks stripped. Saved edits count at once, so hiding a
 * page removes it here before the next upload. Most entries carry no body; use
 * `loadPublicPagesWithText` when the text matters.
 */
export async function loadPublicPages(campaign: Campaign, userToken?: string | null): Promise<WikiPage[]> {
  const storage = getStorageAdapter(campaign, userToken);
  if (!storage) return [];
  return withWorkingPages(campaign.id, await listRepositoryPages(storage), "player")
    .flatMap((page) => playerView(page) ?? [])
    .sort((a, b) => a.frontmatter.name.localeCompare(b.frontmatter.name));
}

/** One public page with its text, or null if players may not read it now. */
export async function loadPublicPage(campaign: Campaign, slug: string): Promise<WikiPage | null> {
  const storage = getStorageAdapter(campaign, null);
  if (!storage || pagesHeldFromPlayers(campaign.id).has(slug)) return null;
  return playerView(await readCurrentPage(storage, campaign.id, slug));
}

/** The public pages with their full player-safe text. Fails rather than return a page without its body. */
export async function loadPublicPagesWithText(campaign: Campaign): Promise<WikiPage[]> {
  const pages = await mapWithConcurrency(await loadPublicPages(campaign), 6, (page) => loadPublicPage(campaign, page.slug));
  return pages.flatMap((page) => page ?? []);
}

/** Load public-safe quests for a published world. GM-only quest descriptions are never exposed. */
export async function loadPublicQuests(campaign: Campaign, userToken?: string | null): Promise<Quest[]> {
  const storage = getStorageAdapter(campaign, userToken);
  if (!storage) return [];
  try {
    const files = await readDirectoryTexts(storage, "wiki/quests");
    return files
      .map((file) => parseQuest(file.name.replace(/\.md$/, ""), file.text, file.sha))
      .filter((quest) => quest.frontmatter.visibility === "players")
      .map((quest) => ({ ...quest, description: stripGmBlocks(quest.description) }))
      .sort((a, b) => a.frontmatter.title.localeCompare(b.frontmatter.title));
  } catch {
    return [];
  }
}

const campaignConfigPath = "wiki/campaign.yaml";

/** Read the campaign's theme block from wiki/campaign.yaml. Returns {} on any problem. */
export async function loadCampaignTheme(campaign: Campaign, userToken?: string | null): Promise<CampaignTheme> {
  const fallbackPreset = themePresetForGame(campaign.gameType);
  const storage = getStorageAdapter(campaign, userToken);
  if (!storage) return { preset: fallbackPreset };
  try {
    const file = await storage.getTextFile(campaignConfigPath);
    const parsed = YAML.parse(file.text || "") as Record<string, unknown> | null;
    const theme = sanitizeTheme(parsed?.theme);
    // Upgrade campaigns whose saved preset is just the old auto-assigned category
    // default — e.g. "fantasy" for Dark Ages: Vampire, which now has a flagship theme.
    // A GM who deliberately picked a non-category preset keeps their choice.
    const isStaleDefault = !theme.preset || theme.preset === categoryPresetForGame(campaign.gameType);
    return isStaleDefault ? { ...theme, preset: fallbackPreset } : theme;
  } catch {
    return { preset: fallbackPreset };
  }
}

/** Merge a sanitized theme into wiki/campaign.yaml, preserving other keys. */
export async function saveCampaignTheme(campaign: Campaign, theme: CampaignTheme, userToken?: string | null): Promise<CampaignTheme> {
  const storage = getStorageAdapter(campaign, userToken);
  if (!storage) throw new Error("No storage configured for this campaign.");
  let config: Record<string, unknown> = {};
  let sha: string | undefined;
  try {
    const file = await storage.getTextFile(campaignConfigPath);
    sha = file.sha;
    const parsed = YAML.parse(file.text || "") as Record<string, unknown> | null;
    if (parsed && typeof parsed === "object") config = parsed;
  } catch { /* file not found yet */ }
  const clean = sanitizeTheme(theme);
  config.theme = clean;
  await storage.putFile(campaignConfigPath, YAML.stringify(config), "CampaignRepo: update theme", sha);
  return clean;
}
