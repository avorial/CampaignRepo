import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db";

const page = readFileSync(path.resolve(__dirname, "../docs/architecture.md"), "utf8");

describe("docs/architecture.md", () => {
  it("names every database table", () => {
    const rows = getDb().prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
    // SQLite makes the sqlite_ and search_index_ tables for itself.
    const tables = rows.map((row) => row.name).filter((name) => !/^(sqlite_|search_index_)/.test(name));
    expect(tables.length, "found no tables to check").toBeGreaterThan(0);
    const missing = tables.filter((name) => !page.includes(`\`${name}\``));
    expect(missing, "tables missing from docs/architecture.md").toEqual([]);
  });
});
