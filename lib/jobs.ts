import { getCampaignRowById, getDb } from "@/lib/db";
import { getStorageAdapter } from "@/lib/storage";
import { rebuildSearchIndex } from "@/lib/search";
import { flushCampaignSync } from "@/lib/sync-queue";

import { clearPendingJob, executePendingJob, listOverduePendingJobs, persistPendingJob, retryError, type PendingJob } from "@/lib/pending-jobs";
export { clearPendingJob, persistPendingJob, listOverduePendingJobs } from "@/lib/pending-jobs";
export type { PendingJob, PendingJobKind } from "@/lib/pending-jobs";

let lastSweepAt = 0;
const SWEEP_INTERVAL_MS = 60_000;

/** Run one overdue job. Exported for tests; the sweep calls it per row. */
export async function runPendingJob(job: PendingJob): Promise<boolean> {
  const campaign = getCampaignRowById(job.campaignId);
  if (!campaign) {
    clearPendingJob(job.campaignId, job.kind);
    return false;
  }
  return executePendingJob(job, async () => {
    const storage = getStorageAdapter(campaign);
    if (!storage) throw new Error("Campaign storage is unavailable.");
    if (job.kind === "rebuild") await rebuildSearchIndex(storage, campaign);
    else {
      const result = await flushCampaignSync(storage, campaign);
      if (result.error) throw retryError(result.error, result.retryAt);
      // Conflicts require an explicit choice; retrying them cannot resolve them.
    }
  });
}

/**
 * Throttled recovery sweep, called every minute and from hot request paths.
 * Runs at most once a minute per process and never blocks the caller.
 */
export function sweepPendingJobs() {
  const now = Date.now();
  if (now - lastSweepAt < SWEEP_INTERVAL_MS) return;
  lastSweepAt = now;
  void (async () => {
    for (const job of listOverduePendingJobs(now)) {
      try {
        await runPendingJob(job);
      } catch (error) {
        console.error(`Pending ${job.kind} for campaign ${job.campaignId} failed; will retry on a later sweep.`, error);
      }
    }
  })();
}

/** Queue an upload for saved edits that have no job and are not waiting for a conflict choice. */
export function requeueOrphanedEdits() {
  const orphans = getDb().prepare(`
    SELECT DISTINCT campaignId FROM campaign_page_cache cached
    WHERE dirty = 1
      AND NOT EXISTS (SELECT 1 FROM page_conflicts c WHERE c.campaignId = cached.campaignId AND c.slug = cached.slug)
      AND NOT EXISTS (SELECT 1 FROM pending_jobs j WHERE j.campaignId = cached.campaignId AND j.kind = 'sync')
  `).all() as Array<{ campaignId: number }>;
  for (const { campaignId } of orphans) persistPendingJob(campaignId, "sync", Date.now());
}

let recovery: ReturnType<typeof setInterval> | undefined;

/**
 * Called once when the server starts. A restart drops every in-memory timer, so
 * from here on a sweep each minute runs whatever the database says is due. Work
 * that is not due yet keeps its original time.
 */
export function startJobRecovery() {
  if (recovery) return;
  requeueOrphanedEdits();
  sweepPendingJobs();
  recovery = setInterval(sweepPendingJobs, SWEEP_INTERVAL_MS + 1_000);
  recovery.unref?.();
}

export function stopJobRecoveryForTests() {
  clearInterval(recovery);
  recovery = undefined;
  lastSweepAt = 0;
}
