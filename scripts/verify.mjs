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

// The app holds its SQLite connection until process exit on Windows.
if (process.argv[2] !== "--worker") {
  const scratch = await mkdtemp(join(tmpdir(), "campaign-verify-"));
  try {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--worker", scratch], { stdio: "inherit" });
    const [status] = await once(child, "exit");
    process.exitCode = status ?? 1;
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
} else {
  await verify(process.argv[3]).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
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
    await page.close();
    console.log(role + " view verified");
  }
} finally {
  await browser?.close();
  server.close();
  server.closeAllConnections();
  await app.close();
}
}
