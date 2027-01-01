import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { demoKitFor } from "@/lib/demo-data";
import { gameTypes } from "@/lib/templates";

const page = readFileSync("docs/game-systems.md", "utf8");

// System name -> the rest of its row, from the table under "Systems and their sheets".
const rows = new Map(
  [...(page.split("## Systems and their sheets")[1] ?? "").matchAll(/^\| `([^`]+)` \|(.*)$/gm)]
    .map((row) => [row[1], row[2]] as const)
);

const fences = (text: string) => [...text.matchAll(/```([a-z0-9-]+)/g)].map((m) => m[1]);

describe("docs/game-systems.md", () => {
  it("lists every game system", () => {
    expect(gameTypes.length).toBeGreaterThan(0);
    expect(gameTypes.filter((game) => !rows.has(game)), "systems missing from the table").toEqual([]);
    expect([...rows.keys()].filter((name) => !(gameTypes as string[]).includes(name)), "table rows that are not game systems").toEqual([]);
  });

  it("names each system's sheet block", () => {
    const used = gameTypes.flatMap((game) =>
      fences(JSON.stringify(demoKitFor(game)))
        .filter((block) => block.endsWith("-sheet"))
        .map((block) => ({ game, block }))
    );
    expect(used.length).toBeGreaterThan(0);
    const missing = used
      .filter(({ game, block }) => !rows.get(game)?.includes(`\`${block}\``))
      .map(({ game, block }) => `${game}: ${block}`);
    expect(missing, "rows that don't name their sheet block").toEqual([]);
  });

  it("mentions every block the renderer knows", () => {
    const renderer = readFileSync("lib/markdown.ts", "utf8");
    const blocks = [...renderer.matchAll(/\.replace\(\/```([a-z0-9-]+)/g)].map((m) => m[1]);
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks.filter((block) => !page.includes(`\`${block}\``)), "blocks missing from the page").toEqual([]);
  });
});
