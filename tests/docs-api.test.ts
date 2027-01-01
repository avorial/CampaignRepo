import { readFileSync } from "node:fs";
import { describe, it, expect, beforeAll, vi } from "vitest";

// The page a player asks for has to be visible to players, or get_page refuses it.
vi.mock("@/lib/storage", () => ({
  getStorageAdapter: vi.fn(() => ({
    getTextFile: vi.fn(async () => ({ sha: "sha", text: "---\nname: Existing\nvisibility: players\napprovalStatus: approved\n---\nbody" })),
    putFile: vi.fn(async () => {}),
    putBase64File: vi.fn(async () => {}),
    listDirectory: vi.fn(async () => []),
    listDirectoryTextFiles: vi.fn(async () => []),
    commitFiles: vi.fn(async () => ({ commit: "commit", files: 0 }))
  })),
  isNotFoundError: vi.fn(() => false)
}));
vi.mock("@/lib/search", () => ({ scheduleSearchIndexRebuild: vi.fn() }));

import { POST } from "@/app/api/mcp/route";
import { getDb, createApiToken } from "@/lib/db";

// Table rows of docs/api.md that start with a tool name in backquotes.
const documented = readFileSync("docs/api.md", "utf8")
  .split("\n")
  .filter((line) => line.startsWith("| `"))
  .map((line) => {
    const cells = line.split("|").map((cell) => cell.trim());
    return { name: cells[1].replace(/`/g, ""), who: cells[4] };
  });

let campaignId: number;
let playerToken: string;
let tools: string[];

function call(method: string, params?: unknown) {
  return POST(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${playerToken}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
    })
  );
}

beforeAll(async () => {
  const db = getDb();
  const playerId = Number(db.prepare("INSERT INTO users (email, name, passwordHash, githubToken) VALUES (?, ?, ?, ?)").run("player@docs", "Player", "x", "ghp_test").lastInsertRowid);
  campaignId = Number(db.prepare("INSERT INTO campaigns (userId, name, owner, repo, gameType) VALUES (?, ?, ?, ?, ?)").run(playerId, "C", "o", "r", "Custom").lastInsertRowid);
  db.prepare("INSERT INTO campaign_memberships (campaignId, userId, role) VALUES (?, ?, ?)").run(campaignId, playerId, "player");
  playerToken = createApiToken(playerId, "player").token;
  const listed = await (await call("tools/list")).json();
  tools = listed.result.tools.map((tool: { name: string }) => tool.name);
});

describe("docs/api.md", () => {
  it("lists every MCP tool", () => {
    const names = documented.map((row) => row.name);
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.filter((name) => !names.includes(name)), "tools missing from docs/api.md").toEqual([]);
    expect(names.filter((name) => !tools.includes(name)), "tools in docs/api.md that the server does not have").toEqual([]);
    expect(names.length, "a tool has two rows in docs/api.md").toBe(tools.length);
  });

  it("says who can use each tool", async () => {
    expect(documented.length).toBeGreaterThan(0);
    for (const { name, who } of documented) {
      expect(["Any member", "GM or owner"], `"Who can use it" for ${name}`).toContain(who);
      const response = call("tools/call", { name, arguments: { campaignId, slug: "Existing", query: "" } });
      if (who === "GM or owner") {
        await expect(response, `${name} is documented as GM or owner`).rejects.toThrow("Forbidden");
      } else {
        const answer = await response.catch((error) => {
          throw new Error(`${name} is documented as Any member, but a player gets: ${error.message}`);
        });
        const json = await answer.json();
        expect(json.result?.content, `${name} is documented as Any member`).toBeDefined();
      }
    }
  });
});
