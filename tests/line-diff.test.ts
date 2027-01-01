import { describe, expect, it } from "vitest";
import { collapseUnchanged, diffLines } from "@/lib/line-diff";

const side = (rows: ReturnType<typeof diffLines>, key: "left" | "right") => rows.flatMap(row => row[key] ?? []).join("\n");

describe("line comparison", () => {
  it("pairs changed lines and keeps unchanged ones together", () => {
    expect(diffLines("a\nb\nc", "a\nx\nc")).toEqual([
      { left: "a", right: "a", same: true },
      { left: "b", right: "x", same: false },
      { left: "c", right: "c", same: true }
    ]);
  });

  it("never drops or reorders a line on either side", () => {
    let seed = 7;
    const random = (limit: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % limit;
    for (let round = 0; round < 200; round++) {
      const text = () => Array.from({ length: 1 + random(12) }, () => "abcd"[random(4)]).join("\n");
      const [left, right] = [text(), text()];
      const rows = diffLines(left, right);
      expect(side(rows, "left")).toBe(left);
      expect(side(rows, "right")).toBe(right);
      expect(rows.every(row => row.same === (row.left === row.right))).toBe(true);
    }
  });

  it("still shows both texts when they are too long to align", () => {
    const long = (word: string) => Array.from({ length: 2100 }, (_, i) => `${word} ${i}`).join("\n");
    const rows = diffLines(long("left"), long("right"));
    expect(side(rows, "left")).toBe(long("left"));
    expect(side(rows, "right")).toBe(long("right"));
  });

  it("ignores line-ending differences and counts skipped lines", () => {
    expect(diffLines("a\r\nb", "a\nb").every(row => row.same)).toBe(true);
    const text = Array.from({ length: 20 }, (_, i) => `line ${i}`);
    const blocks = collapseUnchanged(diffLines(text.join("\n"), text.join("\n").replace("line 10", "changed")));
    expect(blocks[0]).toEqual({ skipped: 7 });
    expect(blocks.at(-1)).toEqual({ skipped: 6 });
    expect(blocks).toHaveLength(9);
  });
});
