import { describe, expect, it } from "vitest";
import { parsePage, renderMarkdown } from "@/lib/markdown";
import { canEditCharacterSheet, mergeSheetContent, sheetEditVersion, splitSheetContent } from "@/lib/sheet-editing";
import { sanitizePlayerPage } from "@/lib/public-site";

const source = "---\nname: Kate's Character\ncategory: character\nvisibility: players\napprovalStatus: approved\nsheetEditors: [Kate@Example.com]\n---\nPublic stats.\n:::gm\nHidden motive.\n:::\nMore notes.\n:::secret group=\"group\"\nSecret identity.\n:::\nLast notes.";
describe("character sheet editing permissions", () => {
  it("allows editing of approved public characters without requiring an assignment", () => {
    const page = parsePage("kate", source);
    expect(canEditCharacterSheet(page)).toBe(true);
    expect(canEditCharacterSheet({ ...page, frontmatter: { ...page.frontmatter, sheetEditors: undefined } })).toBe(true);
    expect(canEditCharacterSheet({ ...page, frontmatter: { ...page.frontmatter, category: "npc" } })).toBe(false);
    expect(canEditCharacterSheet({ ...page, frontmatter: { ...page.frontmatter, visibility: "gm" } })).toBe(false);
    expect(canEditCharacterSheet({ ...page, frontmatter: { ...page.frontmatter, approvalStatus: "unapproved" } })).toBe(false);
    expect(JSON.stringify(sanitizePlayerPage(page))).not.toContain("kate@example.com");
  });

  it("keeps GM and named-secret blocks byte-for-byte while public sections change", () => {
    const page = parsePage("kate", source);
    const parts = splitSheetContent(page.content);
    expect(parts.segments.join("")).not.toContain("Hidden motive");
    expect(parts.segments.join("")).not.toContain("Secret identity");
    const merged = mergeSheetContent(page.content, parts.segments.map(text => text.replace("notes", "edited notes")));
    expect(splitSheetContent(merged).protectedBlocks).toEqual(parts.protectedBlocks);
    expect(merged).toContain("edited notes");
  });

  it("rejects added delimiters and section-count changes", () => {
    expect(() => mergeSheetContent("Public :::gmhidden::: end", ["New :::", "end"])).toThrow();
    expect(() => mergeSheetContent("Public :::gmhidden::: end", ["New"])).toThrow();
  });

  it("fails closed for unfinished or nested protected content", () => {
    const parts = splitSheetContent("Public :::gm not closed");
    expect(parts.segments.join("")).toBe("Public ");
    expect(parts.protectedBlocks).toEqual([":::gm not closed"]);
    expect(() => splitSheetContent("Public :::gm nested :::secret group=\"x\" hidden ::: :::")).toThrow();
  });

  it("versions all source content, including hidden changes", () => {
    expect(sheetEditVersion(parsePage("kate", source))).not.toBe(sheetEditVersion(parsePage("kate", source.replace("Hidden motive", "Changed motive"))));
  });

  it("does not expose protected text when sheet YAML decodes into directive characters", () => {
    const content = '```yellow-king-paris-sheet\nname: Test\nplayerNotes: "\\x3a\\x3a\\x3agm"\n```\n:::gm\nPRIVATE MEDICAL HISTORY\n:::';
    for (const mode of ["player", "handout"] as const) {
      expect(renderMarkdown(content, mode)).not.toContain("PRIVATE MEDICAL HISTORY");
      expect(renderMarkdown('![[Included]]', mode, undefined, undefined, () => content)).not.toContain("PRIVATE MEDICAL HISTORY");
    }
  });
});
