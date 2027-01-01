import { chromium, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import next from "next";
import Database from "better-sqlite3";
import bcrypt from "bcryptjs";
import { FakeGitHub } from "../tests/helpers/fake-github.mts";

const heroPath = "wiki/pages/Hero.md";
const heroText = body => `---\nname: Hero\ncategory: character\nvisibility: players\napprovalStatus: approved\n---\n\n${body}\n`;
const github = new FakeGitHub({ [heroPath]: heroText("First line.\n\nSecond line."), "wiki/media/media.json": "{}\n" });

// The app holds its SQLite connection until process exit on Windows.
if (process.argv[2] !== "--worker") {
  const scratch = await mkdtemp(join(tmpdir(), "campaign-verify-"));
  try {
    const run = async step => {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--worker", scratch, step], { stdio: "inherit" });
      const [status] = await once(child, "exit");
      return status ?? 1;
    };
    let status = await run("views");
    if (!status) {
      // The first server is gone with an edit still queued. Let its window run out.
      const db = new Database(join(scratch, "test.sqlite"), { fileMustExist: true });
      const { changes } = db.prepare("UPDATE pending_jobs SET dueAt = 0 WHERE kind = 'sync'").run();
      db.close();
      if (changes !== 1) throw new Error("The queued edit did not survive the restart.");
      status = await run("recover");
    }
    process.exitCode = status;
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
} else {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => String(input?.url ?? input).startsWith("https://api.github.com/") ? github.fetch(input?.url ?? input, init) : realFetch(input, init);
  await (process.argv[4] === "recover" ? recover : verify)(process.argv[3]).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}

/** Start the server, open nothing, and expect the queued edit to reach GitHub. */
async function recover(folder) {
  process.env.CAMPAIGNREPO_DB = join(folder, "test.sqlite");
  const app = next({ dev: false, hostname: "127.0.0.1" });
  try {
    await app.prepare();
    await expect.poll(() => github.read(heroPath), { timeout: 30000 }).toContain("Saved before the restart.");
    console.log("restart recovery verified");
  } finally { await app.close(); }
}

/** Edit a page here and on GitHub, then settle the conflict on the Health screen. */
async function verifyConflicts(page, base, id) {
  const api = `${base}/api/campaigns/${id}`;
  const conflict = async (mine, theirs) => {
    const current = (await (await page.request.get(`${api}/pages/Hero`)).json()).page;
    const saved = await page.request.put(`${api}/pages/Hero`, { data: { content: mine, sha: current.sha, frontmatter: current.frontmatter } });
    expect(saved.status(), await saved.text()).toBe(200);
    if (theirs === undefined) return;
    github.write({ [heroPath]: theirs });
    expect(await (await page.request.post(`${api}/sync`)).json()).toMatchObject({ conflicts: ["Hero"] });
    await page.goto(`${base}/campaigns/${id}/health`);
    await expect(page.getByRole("button", { name: /Keep my edit|Use GitHub's version|Restore on GitHub|Accept deletion/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Compare versions" }).click();
  };

  await conflict("First line.\n\nMy second line.", heroText("First line.\n\nTheir second line."));
  const table = page.getByRole("region", { name: "Versions of Hero" });
  await expect(table).toContainText("My second line.");
  await expect(table).toContainText("Their second line.");
  await page.screenshot({ path: "verification/conflict.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: "verification/conflict-narrow.png" });
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.getByRole("button", { name: "Keep my edit" }).click();
  await expect(page.getByText("Kept your edit of Hero.")).toBeVisible();
  expect(github.read(heroPath)).toContain("My second line.");

  await conflict("Edited after the deletion.", null);
  await expect(page.getByLabel("Your edit of Hero")).toContainText("Edited after the deletion.");
  await page.screenshot({ path: "verification/conflict-deleted.png" });
  await page.getByRole("button", { name: "Restore on GitHub" }).click();
  await expect(page.getByText("Restored Hero on GitHub.")).toBeVisible();
  expect(github.read(heroPath)).toContain("Edited after the deletion.");
  console.log("conflict review verified");

  // The next process starts from the original repository, so bring this one back to it.
  await conflict("Theirs wins.", heroText("First line.\n\nSecond line."));
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Use GitHub's version" }).click();
  await expect(page.getByText("Now using GitHub's version of Hero.")).toBeVisible();
  await conflict("Saved before the restart.");
}

async function verify(folder) {
process.env.CAMPAIGNREPO_DB = join(folder, "test.sqlite");
process.env.SECURE_COOKIES = "false";
const app = next({ dev: false, hostname: "127.0.0.1" });
const server = createServer(app.getRequestHandler());
let browser;
try {
  await app.prepare();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  await fetch(base + "/dashboard");
  const password = randomUUID();
  let gitHubCampaign;
  const db = new Database(process.env.CAMPAIGNREPO_DB, { fileMustExist: true });
  try {
    const hash = bcrypt.hashSync(password, 10);
    const campaignPath = join(folder, "campaign");
    await mkdir(join(campaignPath, "wiki", "pages"), { recursive: true });
    const user = db.prepare("INSERT INTO users(email,name,passwordHash) VALUES (?,?,?)");
    const gm = user.run("gm@example.test", "Game Master", hash).lastInsertRowid;
    const player = user.run("player@example.test", "Player", hash).lastInsertRowid;
    const id = db.prepare("INSERT INTO campaigns(userId,name,owner,repo,gameType,storageBackend,localPath) VALUES (?, 'Test Voyage','local','sample','Custom','local',?)").run(gm, campaignPath).lastInsertRowid;
    const member = db.prepare("INSERT INTO campaign_memberships(campaignId,userId,role) VALUES (?,?,?)");
    member.run(id, gm, "gm");
    member.run(id, player, "player");
    db.prepare("UPDATE users SET githubToken = 'test' WHERE id = ?").run(gm);
    gitHubCampaign = db.prepare("INSERT INTO campaigns(userId,name,owner,repo,gameType) VALUES (?, 'Test Archive','example','sample','Custom')").run(gm).lastInsertRowid;
    member.run(gitHubCampaign, gm, "owner");
  } finally { db.close(); }

  await mkdir("verification", { recursive: true });
  browser = await chromium.launch(process.env.VERIFY_CHROME ? { channel: "chrome" } : {});
  for (const role of ["gm", "player"]) {
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
    page.setDefaultTimeout(15000);
    await page.goto(base + "/login");
    await page.getByLabel("Email or username").fill(role + "@example.test");
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.locator("a.campaign-card-link").filter({ hasText: "Test Voyage" }).first().click();
    const player = role === "player";
    await expect(page).toHaveURL(player ? /\/campaigns\/\d+\/player$/ : /\/campaigns\/\d+$/);
    await expect(page.getByRole("heading", { name: player ? "Player Portal" : "Test Voyage", exact: true }).first()).toBeVisible();
    await page.screenshot({ path: "verification/" + role + ".png" });
    console.log(role + " view verified");
    if (!player) await verifyConflicts(page, base, gitHubCampaign);
    await page.close();
  }
} finally {
  await browser?.close();
  server.close();
  server.closeAllConnections();
  await app.close();
}
}
