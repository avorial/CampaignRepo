import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");

function settingsRead() {
  const names = new Set<string>();
  for (const folder of ["app", "lib"]) {
    for (const file of readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" })) {
      if (!/\.tsx?$/.test(file)) continue;
      const source = readFileSync(path.join(root, folder, file), "utf8");
      for (const [, name] of source.matchAll(/process\.env(?:\?\.|\.|(?:\?\.)?\[\s*["'`])([A-Za-z_][A-Za-z0-9_]*)/g)) names.add(name);
    }
  }
  return [...names].sort();
}

describe("README settings table", () => {
  it("lists every setting the code reads", () => {
    const readme = readFileSync(path.join(root, "README.md"), "utf8");
    const section = readme.split("### Configuration")[1]?.split(/\n#{1,3} /)[0] ?? "";
    const rows = section.split("\n").filter((line) => line.startsWith("|"));
    const listed = rows.flatMap((row) => [...row.split("|")[1].matchAll(/`([A-Za-z0-9_]+)`/g)].map((match) => match[1]));

    const read = settingsRead();
    expect(read.length, "found no process.env names in app/ and lib/").toBeGreaterThan(0);
    expect(
      read.filter((name) => !listed.includes(name)),
      "settings missing from the Configuration table in README.md"
    ).toEqual([]);
  });
});
