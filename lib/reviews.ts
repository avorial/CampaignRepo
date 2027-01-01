import type { StorageAdapter } from "@/lib/storage";
import { stripGmBlocks } from "@/lib/markdown";
import { refreshPageCache } from "@/lib/page-cache";
import { readWorkingPages } from "@/lib/working-pages";
import type { ApprovalStatus, Campaign, Category, SearchDocument, Visibility, WikiPage } from "@/lib/types";

export interface ReviewItem {
  slug: string;
  sha?: string;
  name: string;
  category: Category;
  visibility: Visibility;
  approvalStatus: ApprovalStatus;
  summary: string;
  lastEditedBy?: string;
  sourceImport?: string;
  excerpt: string;
}

function reviewItem(page: WikiPage): ReviewItem {
  return {
    slug: page.slug,
    sha: page.sha,
    name: page.frontmatter.name,
    category: page.frontmatter.category,
    visibility: page.frontmatter.visibility,
    approvalStatus: page.frontmatter.approvalStatus,
    summary: page.frontmatter.summary,
    lastEditedBy: page.frontmatter.lastEditedBy,
    sourceImport: page.frontmatter.sourceImport,
    excerpt: stripGmBlocks(page.content).replace(/\s+/g, " ").trim().slice(0, 260)
  };
}

/** List the unapproved/rejected pages in a campaign for GM review, pending decisions included. */
export async function listReviewPages(storage: StorageAdapter, campaign: Campaign): Promise<ReviewItem[]> {
  const waiting = (page: WikiPage) => page.frontmatter.approvalStatus !== "approved";
  if (!storage.isLocal) {
    try {
      const docs = (JSON.parse((await storage.getTextFile("wiki/search/index.json")).text) as SearchDocument[])
        .filter((doc) => doc.slug && doc.category !== "media" && !doc.slug.startsWith("media/"));
      if (docs.length) {
        const pending = new Map([...readWorkingPages(campaign.id)].filter(([, saved]) => saved.dirty).map(([slug, saved]) => [slug, saved.page]));
        return [
          ...docs.filter((doc) => doc.approvalStatus !== "approved" && !pending.has(doc.slug)).map((doc) => ({
            slug: doc.slug,
            name: doc.title,
            category: doc.category as Category,
            visibility: doc.visibility,
            approvalStatus: doc.approvalStatus,
            summary: doc.summary,
            excerpt: (doc.excerpt || doc.playerText || "").replace(/\s+/g, " ").trim().slice(0, 260)
          })),
          ...[...pending.values()].filter(waiting).map(reviewItem)
        ];
      }
    } catch {
      // Fall back to the pages when the portable search snapshot is missing or invalid.
    }
  }
  return (await refreshPageCache(storage, campaign)).pages.filter(waiting).map(reviewItem);
}
