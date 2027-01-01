import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");
const markdownIn = (dir: string) =>
  readdirSync(path.join(root, dir)).filter((name) => name.endsWith(".md")).map((name) => path.join(dir, name));

/** Relative link and image targets in a Markdown file, resolved from the repository root. */
function linksIn(file: string) {
  // Links inside fenced blocks are examples, not links.
  const text = readFileSync(path.join(root, file), "utf8").replace(/^(`{3,})[\s\S]*?^\1[ \t]*$/gm, "");
  return [...text.matchAll(/\]\((<[^>\n]+>|[^()\s]+)(?:\s+"[^"\n]*")?\)/g)]
    .map((match) => match[1].replace(/^<|>$/g, ""))
    .filter((link) => !link.startsWith("#") && !/^[a-z][a-z0-9+.-]*:/i.test(link))
    .map((link) => ({ link, target: path.join(path.dirname(file), decodeURI(link.split("#")[0])) }));
}

describe("documentation links", () => {
  it("every relative link points at a file that exists", () => {
    const links = [".", "docs", "foundry/campaignrepo-bridge"]
      .flatMap(markdownIn)
      .flatMap((file) => linksIn(file).map((link) => ({ file, ...link })));
    expect(links.length, "no relative links found").toBeGreaterThan(0);
    const broken = links
      .filter(({ target }) => !existsSync(path.join(root, target)))
      .map(({ file, link }) => `${file} -> ${link}`);
    expect(broken, "broken links").toEqual([]);
  });

  it("the index lists every page", () => {
    const pages = markdownIn("docs").filter((file) => file !== path.join("docs", "README.md"));
    expect(pages.length, "no pages found in docs/").toBeGreaterThan(0);
    const listed = new Set(linksIn(path.join("docs", "README.md")).map(({ target }) => target));
    expect(pages.filter((page) => !listed.has(page)), "pages missing from docs/README.md").toEqual([]);
  });
});
