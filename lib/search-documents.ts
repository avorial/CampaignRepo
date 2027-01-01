import { aliasMapFromPages, resolveTarget } from "@/lib/links";
import { parseWikiLinks, stripGmBlocks } from "@/lib/markdown";
import type { Campaign, SearchDocument, WikiPage } from "@/lib/types";

export function pageSearchDocument(campaign: Pick<Campaign, "id" | "name">, page: WikiPage): SearchDocument {
  const playerText = stripGmBlocks(page.content);
  return {
    id: `${campaign.id}:${page.slug}`,
    campaignId: campaign.id,
    campaignName: campaign.name,
    slug: page.slug,
    title: page.frontmatter.name,
    category: page.frontmatter.category,
    summary: page.frontmatter.summary,
    tags: page.frontmatter.tags,
    aliases: page.frontmatter.aliases,
    visibility: page.frontmatter.visibility,
    approvalStatus: page.frontmatter.approvalStatus,
    text: page.content,
    playerText,
    links: page.outgoingLinks.map((link) => link.target),
    playerLinks: parseWikiLinks(playerText).map((link) => link.target),
    backlinks: page.backlinks,
    keyLinks: page.frontmatter.keyLinks,
    parent: page.frontmatter.parent,
    cover: page.frontmatter.cover,
    coverDisplay: page.frontmatter.coverDisplay
  };
}

export function pageSearchDocuments(campaign: Pick<Campaign, "id" | "name">, pages: WikiPage[]): SearchDocument[] {
  const aliases = aliasMapFromPages(pages);
  const backlinks = new Map<string, string[]>();
  for (const page of pages) {
    for (const link of page.outgoingLinks) {
      const target = resolveTarget(aliases, link.target);
      backlinks.set(target, [...(backlinks.get(target) || []), page.slug]);
    }
  }
  return pages.map((page) => pageSearchDocument(campaign, { ...page, backlinks: backlinks.get(page.slug) || [] }));
}
