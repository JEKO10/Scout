import "server-only";

import { deleteOldAutomationRecords } from "@/db/queries/automations";
import { deleteEndedGrants } from "@/db/queries/betaGrants";
import { deleteOldBetaRequests, deleteOldRateLimits } from "@/db/queries/betaRequests";
import {
  clearExpiredFetchLocks,
  deleteExpiredCachedPosts,
  deleteOldJobs,
  deleteOldRejectedCandidates,
} from "@/db/queries/cleanup";
import { deleteOldAnalyticsEvents } from "@/db/queries/compliance";
import { deleteOldPeerStats } from "@/db/queries/peers";
import { deleteExpiredTrendSnapshots } from "@/db/queries/trends";
import { deleteOldCachedHandles } from "@/db/queries/xHandleCache";
import { isMissingSchemaError, missingSchemaMessage } from "@/db/schemaErrors";
import {
  ANALYTICS_RETENTION_DAYS,
  BETA_GRANT_RETENTION_DAYS,
  BETA_REQUEST_RETENTION_DAYS,
  HANDLE_CACHE_HOURS,
  RATE_LIMIT_RETENTION_HOURS,
  RETENTION_BATCH,
  THIRD_PARTY_RETENTION_DAYS,
} from "@/lib/compliance/retention";
import { sharedHandleCacheEnabled } from "@/lib/features";
import { TREND_HISTORY } from "@/lib/trends/history";
import { resumeAccountDeletions } from "@/services/account/deleteAccount";
import { applyRetention } from "@/services/compliance/xCompliance";

/**
 * Retention policy (Day 18):
 * - Shared X post cache: 14 days after the post was published, twice the
 *   7-day delivery window. Kept longer while an opportunity references the
 *   post or any user still has it waiting to be scored, but never past 30
 *   days, when the opportunity's own text goes too (Day 90).
 * - Rejected deliveries (replies, reposts… a filter turned down): 14 days.
 *   They only exist so a post isn't delivered twice, which can't happen once
 *   it's past the delivery window and out of the cache.
 * - Scheduler jobs: 30 days after creation, once finished. Open jobs stay.
 * - Expired X fetch locks: cleared on every pass.
 * - Peer post stats (Day 35, numbers only, no text): 90 days after the post.
 * - Automation runs, closed queue items and read notifications (Day 36): 90 days.
 * - Trend snapshots (Day 62.5, daily aggregates, no post IDs or text): 35 days.
 * Scored candidates, opportunities, replies and runs are user data: never
 * deleted by cleanup.
 */
export const RETENTION = {
  cachedPostDays: 14,
  cachedPostMaxDays: THIRD_PARTY_RETENTION_DAYS.opportunities,
  rejectedCandidateDays: 14,
  finishedJobDays: 30,
  /** Rows per table per pass */
  batch: 1_000,
};

export async function runCleanup(now = new Date()) {
  const [cachedPosts, rejectedCandidates, jobs, locks, peerStats, automationRecords, trendSnapshots] = await Promise.all([
    deleteExpiredCachedPosts(RETENTION.cachedPostDays, RETENTION.cachedPostMaxDays, RETENTION.batch),
    deleteOldRejectedCandidates(RETENTION.rejectedCandidateDays, RETENTION.batch),
    deleteOldJobs(RETENTION.finishedJobDays, RETENTION.batch),
    clearExpiredFetchLocks(),
    // Day 35: derived peer post numbers, 90 days (null: the table isn't there yet; logged)
    deleteOldPeerStats().catch((error: unknown) => {
      if (!isMissingSchemaError(error)) throw error;
      console.error(missingSchemaMessage("Peer stats cleanup", "20261118002427_peer_intelligence"));
      return null;
    }),
    // Day 36: automation history and closed queue items, 90 days
    deleteOldAutomationRecords().catch((error: unknown) => {
      if (!isMissingSchemaError(error)) throw error;
      console.error(missingSchemaMessage("Automation cleanup", "20261118195718_automation_scout"));
      return null;
    }),
    // Day 62.5: trend snapshots, 35 days
    deleteExpiredTrendSnapshots(trendSnapshotCutoff(now), TREND_HISTORY.cleanupBatch).catch((error: unknown) => {
      if (!isMissingSchemaError(error)) throw error;
      console.error(missingSchemaMessage("Trend snapshot cleanup", "20261218104839_trend_snapshots"));
      return null;
    }),
  ]);
  return { cachedPosts, rejectedCandidates, jobs, locks, peerStats, automationRecords, trendSnapshots, ...(await runHourlyRetention()) };
}

/**
 * Day 72: X profiles in the shared handle cache, once they're too old to be
 * reused. Runs whether or not the cache is switched on. Separate, so its
 * pending migration never stops the other retention.
 */
async function handleCacheRetention(now: Date) {
  try {
    return { cachedHandles: await deleteOldCachedHandles(new Date(now.getTime() - HANDLE_CACHE_HOURS * 3_600_000), RETENTION_BATCH) };
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    // The cache is optional: only worth a log line when it's meant to work
    if (sharedHandleCacheEnabled()) console.error(missingSchemaMessage("Handle cache retention", "20261225121454_x_handle_cache"));
    return {};
  }
}

/** The first UTC day kept: rows of days before it are deleted */
export function trendSnapshotCutoff(now: Date): string {
  return new Date(now.getTime() - TREND_HISTORY.retentionDays * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Day 40.1: third-party X text past Scout's retention, and old analytics
 * events. Once an hour (the first tick of each hour), bounded batches, no
 * API calls. Skipped, and reported, while the compliance migration is pending.
 */
export async function runHourlyRetention(now = new Date(), { force = false } = {}) {
  if (!force && now.getUTCMinutes() >= 5) return {};
  try {
    const [thirdParty, analyticsEvents, deletions] = await Promise.all([
      applyRetention(now),
      deleteOldAnalyticsEvents(ANALYTICS_RETENTION_DAYS, now, RETENTION_BATCH),
      resumeAccountDeletions(now),
    ]);
    return { thirdParty, analyticsEvents, deletions, ...(await betaRetention(now)), ...(await handleCacheRetention(now)) };
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    console.error(missingSchemaMessage("Content retention", "compliance_hardening"));
    return {};
  }
}

/**
 * Day 48: old beta requests and public rate-limit counters. Separate, so a
 * pending beta_requests migration never stops the retention above.
 */
async function betaRetention(now: Date) {
  try {
    const [betaRequests, rateLimits, betaGrants] = await Promise.all([
      deleteOldBetaRequests(BETA_REQUEST_RETENTION_DAYS, now, RETENTION_BATCH),
      deleteOldRateLimits(new Date(now.getTime() - RATE_LIMIT_RETENTION_HOURS * 60 * 60 * 1000)),
      deleteEndedGrants(BETA_GRANT_RETENTION_DAYS, now, RETENTION_BATCH),
    ]);
    return { betaRequests, rateLimits, betaGrants };
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    console.error(missingSchemaMessage("Beta request retention", "beta_requests"));
    return {};
  }
}
