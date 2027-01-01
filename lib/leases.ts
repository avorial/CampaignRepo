import { randomUUID } from "node:crypto";
import { getDb } from "@/lib/db";

// Server bundles and separate processes each load their own copy of this module.
// A row in SQLite is the one thing they all share.
const LEASE_MS = 60_000;
const RENEW_MS = 20_000;

export function leaseHeld(name: string) {
  return Boolean(getDb().prepare("SELECT 1 FROM work_leases WHERE name = ? AND expiresAt > ?").get(name, Date.now()));
}

/**
 * Run `work` while holding a named lease. Returns null without running it when
 * somebody else holds the lease. A crashed owner's lease expires within a minute.
 */
export async function withLease<T>(name: string, work: () => Promise<T>): Promise<{ value: T } | null> {
  const db = getDb();
  const owner = randomUUID();
  const claimed = db.prepare(`
    INSERT INTO work_leases (name, owner, expiresAt) VALUES (?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET owner = excluded.owner, expiresAt = excluded.expiresAt
    WHERE work_leases.expiresAt <= ?
  `).run(name, owner, Date.now() + LEASE_MS, Date.now());
  if (!claimed.changes) return null;
  const renew = setInterval(() => {
    try { db.prepare("UPDATE work_leases SET expiresAt = ? WHERE name = ? AND owner = ?").run(Date.now() + LEASE_MS, name, owner); }
    catch (error) { console.error(`Could not renew the ${name} lease.`, error); }
  }, RENEW_MS);
  renew.unref?.();
  try {
    return { value: await work() };
  } finally {
    clearInterval(renew);
    db.prepare("DELETE FROM work_leases WHERE name = ? AND owner = ?").run(name, owner);
  }
}
