import { beforeEach, describe, expect, it } from "vitest";
import { getDb, searchDocs, upsertSearchDocuments } from "@/lib/db";
import type { SearchDocument } from "@/lib/types";
import { parsePage } from "@/lib/markdown";
import { upsertPageInCache } from "@/lib/page-cache";

let userId: number;
let campaignId: number;
let otherCampaignId: number;
function doc(slug: string, visibility: "players" | "gm" = "players"): SearchDocument {
  return { id: `${campaignId}:${slug}`, campaignId, campaignName: "Reading Test", slug, title: slug, category: "character", summary: "Public summary :::gmPRIVATE SUMMARY:::", tags: [], aliases: [], visibility, approvalStatus: "approved", text: "Visible public material. SECRETUNIQUE [[Secret person]]", playerText: "Visible public material. [[Known person]]", links: ["Secret person"], backlinks: ["PRIVATE BACKLINK"], keyLinks: ["PRIVATE KEYLINK"] };
}
beforeEach(() => {
  const db = getDb();
  userId = Number(db.prepare("INSERT INTO users(email,name,passwordHash) VALUES (?,'Player','x')").run(`${Math.random()}@test`).lastInsertRowid);
  campaignId = Number(db.prepare("INSERT INTO campaigns(userId,name,owner,repo,gameType) VALUES (?,'Reading Test','owner',?,'Custom')").run(userId, `reading-${Math.random()}`).lastInsertRowid);
  otherCampaignId = Number(db.prepare("INSERT INTO campaigns(userId,name,owner,repo,gameType) VALUES (?,'Other Campaign','owner',?,'Custom')").run(userId, `other-${Math.random()}`).lastInsertRowid);
  db.prepare("INSERT INTO campaign_memberships(campaignId,userId,role) VALUES (?,?,'player')").run(campaignId, userId);
  const docs = Array.from({ length: 55 }, (_, i) => doc(`Private${i}`, "gm"));
  docs.push(doc("Published"));
  docs.push({ ...doc("Unapproved"), approvalStatus: "unapproved" });
  upsertSearchDocuments(campaignId, docs);
  upsertSearchDocuments(otherCampaignId, [{ ...doc("OTHER CAMPAIGN SECRET"), campaignId: otherCampaignId }]);
});

describe("player-safe full-text search", () => {
  it("filters visibility before limiting results so private rows cannot hide published pages", () => {
    expect(searchDocs(userId, "", campaignId).map(row => row.slug)).toEqual(["Published"]);
  });
  it("matches public text or titles without searching GM-only text", () => {
    expect(searchDocs(userId, "public", campaignId).map(row => row.slug)).toEqual(["Published"]);
    expect(searchDocs(userId, "Published", campaignId).map(row => row.slug)).toEqual(["Published"]);
    expect(searchDocs(userId, "SECRETUNIQUE", campaignId)).toEqual([]);
    expect(searchDocs(userId, "text:SECRETUNIQUE", campaignId)).toEqual([]);
    expect(searchDocs(userId, "absent OR text:SECRETUNIQUE", campaignId)).toEqual([]);
  });
  it("does not serialize GM text or private links into player search results", () => {
    const rows = searchDocs(userId, "public", campaignId);
    expect(JSON.stringify(rows)).not.toContain("SECRET");
    expect(JSON.stringify(rows)).not.toContain("PRIVATE");
    expect(rows[0].links).toBe("Known person");
    expect(searchDocs(userId, "", otherCampaignId)).toEqual([]);
  });
  it("retains full search for GMs while respecting player-preview mode", () => {
    getDb().prepare("UPDATE campaign_memberships SET role='gm' WHERE campaignId=? AND userId=?").run(campaignId, userId);
    expect(searchDocs(userId, "SECRETUNIQUE", campaignId).length).toBeGreaterThan(0);
    expect(searchDocs(userId, "SECRETUNIQUE", campaignId, "player")).toEqual([]);
  });
  it("respects approval and visibility changes before the delayed search rebuild", () => {
    upsertPageInCache(campaignId, parsePage("Published", "---\nname: Published\nvisibility: gm\napprovalStatus: approved\n---\nPrivate now."));
    expect(searchDocs(userId, "", campaignId)).toEqual([]);
  });
  it("returns current player-safe prose when a stale search document still holds older text", () => {
    upsertPageInCache(campaignId, parsePage("Published", "---\nname: Published\nvisibility: players\napprovalStatus: approved\n---\nCurrent public text. :::gmHidden current secret:::"));
    const results = searchDocs(userId, "public", campaignId);
    expect(results[0].text).toBe("Current public text. ");
    expect(JSON.stringify(results)).not.toContain("SECRETUNIQUE");
    expect(JSON.stringify(results)).not.toContain("Hidden current secret");
  });
});
