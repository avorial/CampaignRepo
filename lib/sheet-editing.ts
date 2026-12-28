import { createHash } from "node:crypto";
import type { WikiPage } from "@/lib/types";

export function canEditCharacterSheet(page: WikiPage) {
  return page.frontmatter.category === "character" && page.frontmatter.visibility === "players" &&
    page.frontmatter.approvalStatus === "approved";
}

export function sheetEditVersion(page: WikiPage) {
  return createHash("sha256").update(page.raw).digest("hex");
}

/** Separate editable prose from protected blocks without revealing their contents. */
export function splitSheetContent(content: string) {
  const segments: string[] = [];
  const protectedBlocks: string[] = [];
  const starts = /:::gm|:::secret/g;
  let from = 0;
  for (let match = starts.exec(content); match; match = starts.exec(content)) {
    segments.push(content.slice(from, match.index));
    const close = content.indexOf(":::", match.index + match[0].length);
    if (close >= 0 && /^:::(?:gm|secret)/.test(content.slice(close))) throw new Error("A GM must repair nested protected blocks before this sheet can be edited.");
    const end = close < 0 ? content.length : close + 3;
    const block = content.slice(match.index, end);
    if (/:::gm|:::secret/.test(block.slice(match[0].length))) throw new Error("A GM must repair nested protected blocks before this sheet can be edited.");
    protectedBlocks.push(block);
    from = end;
    starts.lastIndex = end;
  }
  segments.push(content.slice(from));
  return { segments, protectedBlocks };
}

export function mergeSheetContent(content: string, edited: string[]) {
  const original = splitSheetContent(content);
  if (edited.length !== original.segments.length) throw new Error("The protected sections changed. Reload the sheet before saving.");
  for (const [index, segment] of edited.entries()) {
    if (segment !== original.segments[index] && segment.includes(":::")) throw new Error("Only a GM can add or change protected-section directives.");
  }
  return edited.map((segment, index) => segment + (original.protectedBlocks[index] || "")).join("");
}
