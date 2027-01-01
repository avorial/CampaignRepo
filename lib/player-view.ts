import type { WikiPage } from "@/lib/types";
import { parseWikiLinks, serializePage, stripGmBlocks } from "@/lib/markdown";

const sanitized = Symbol("player-page");
export type PlayerPage = WikiPage & { readonly [sanitized]: true };

export function canPlayerRead(page: WikiPage) {
  return page.frontmatter.visibility === "players" && page.frontmatter.approvalStatus === "approved";
}

export function visibleForRole(page: WikiPage, role?: string) {
  return role !== "player" || canPlayerRead(page);
}

export function playerView(page: WikiPage, groups?: Set<string>): PlayerPage | null {
  return canPlayerRead(page) ? sanitizePlayerPage(page, groups) : null;
}

/** Strip GM-only content and internal import metadata from a page before it leaves the server. */
export function sanitizePlayerPage(page: WikiPage, visibleGroups?: Set<string>): PlayerPage {
  const content = stripGmBlocks(page.content, visibleGroups);
  const frontmatter = {
    ...page.frontmatter,
    summary: stripGmBlocks(page.frontmatter.summary || "", visibleGroups),
    sourceImport: undefined,
    sheetEditors: undefined,
    relationships: page.frontmatter.relationships?.filter((relationship) => !relationship.hidden)
  };
  return {
    ...page,
    [sanitized]: true,
    content,
    raw: page.raw ? serializePage(frontmatter, content) : "",
    outgoingLinks: page.content ? parseWikiLinks(content) : page.playerOutgoingLinks || [],
    backlinks: [],
    frontmatter
  };
}
