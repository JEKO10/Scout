import "server-only";

import { randomUUID } from "node:crypto";

import { getProfileById } from "@/db/queries/profiles";
import {
  claimNextJob,
  countAutoRunsLast24h,
  enqueueDueJobs,
  finishJob,
  reapExpiredJobs,
  retryJobLater,
  scheduleNextScan,
} from "@/db/queries/scanJobs";
import { getXUsageToday } from "@/db/queries/xApiUsage";
import type { Profile, ScanJob } from "@/db/schema";
import { isMissingSchemaError } from "@/db/schemaErrors";
import { PLANS } from "@/lib/billing/plans";
import { safeErrorMessage } from "@/lib/logging/safeError";
import { getScoutLimits } from "@/lib/scout/testLimits";
import { type AutomationTickResult, runAutomations } from "@/services/automations/engine";
import { blockedUntilTomorrow, currentPeriodStart } from "@/services/billing/budget";
import { runComplianceJobs } from "@/services/compliance/xCompliance";
import { type AutoCollectionOutcome, runDueGrowthCollections } from "@/services/growth/collect";
import { runInboxPreparation } from "@/services/inbox/inbox";
import { deliverPendingNotifications, type DeliveryTickResult } from "@/services/notifications/deliver";
import { queueRunNotifications } from "@/services/notifications/queue";
import { runScout } from "@/services/scout/runScout";
import { type PublishingTickResult, runPublishing } from "@/services/x/publishing";

import { runCleanup } from "./cleanup";

/**
 * Automatic Scout (Day 18). A planner (Vercel Cron, GitHub Actions…) calls
 * the scheduler endpoint every few minutes; each call is one bounded tick:
 * queue the users whose next scan is due, then claim and run jobs until the
 * time budget or the job cap is reached. Unfinished work waits for the next
 * tick, so no request runs unbounded. All state lives in Postgres, so any
 * number of instances can tick at once.
 */
export const SCHEDULER = {
  /** Stop claiming new jobs after this; a Vercel function may run 300 s */
  timeBudgetMs: 200_000,
  maxJobsPerTick: 10,
  /** Users queued per tick */
  enqueuePerTick: 50,
  /** A claimed job is reaped after this (the worker died) */
  jobLockMinutes: 10,
  maxAttempts: 3,
  /** Retry delay: 5, 10, 20… minutes, at most 60 */
  backoffBaseMinutes: 5,
  backoffMaxMinutes: 60,
  /** A manual run is active: look again shortly */
  scanRunningRetryMinutes: 5,
};

export type JobOutcome = {
  jobId: string;
  profileId: string;
  status: "completed" | "skipped" | "failed" | "retry";
  reason?: string;
  /** Completed scans: notifications created, or why queueing them failed */
  notified?: number;
  notifyError?: string;
};

export type TickResult = {
  workerId: string;
  reaped: number;
  enqueued: number;
  outcomes: JobOutcome[];
  stoppedBy: "no_jobs" | "max_jobs" | "time_budget";
  /** Day 19: Slack alerts sent (or retried) after the scans */
  deliveries?: DeliveryTickResult;
  cleanup?: Awaited<ReturnType<typeof runCleanup>>;
  /** X connected: automatic Growth collections (off unless X_ANALYTICS_AUTO_ENABLED) */
  growth?: AutoCollectionOutcome[];
  /** Day 36 Automation Scout (stored data only, no X calls) */
  automations?: AutomationTickResult;
  /** Day 38: opt-in Inbox preparation (off unless INBOX_AUTO_PREPARE_ENABLED; no X calls) */
  inbox?: Awaited<ReturnType<typeof runInboxPreparation>>;
  /** Day 40: scheduled X publishing (off unless X_PUBLISHING_ENABLED) */
  publishing?: PublishingTickResult;
  /** Day 40.1: X Batch Compliance jobs (off unless X_COMPLIANCE_JOBS_ENABLED) */
  compliance?: Record<string, string>;
  /** Day 66: optional steps that threw (names only); the rest of the tick still ran */
  failedSteps?: string[];
};

export async function runSchedulerTick({
  workerId = randomUUID(),
  maxJobs = SCHEDULER.maxJobsPerTick,
  timeBudgetMs = SCHEDULER.timeBudgetMs,
  cleanup = true,
  automationProfileIds,
}: {
  workerId?: string;
  maxJobs?: number;
  timeBudgetMs?: number;
  cleanup?: boolean;
  /** Day 56, tests: the automations step runs only these profiles' automations (production passes nothing) */
  automationProfileIds?: readonly string[];
} = {}): Promise<TickResult> {
  const started = Date.now();
  const reaped = await reapExpiredJobs(SCHEDULER.maxAttempts);
  const enqueued = await enqueueDueJobs(SCHEDULER.enqueuePerTick);

  const outcomes: JobOutcome[] = [];
  let stoppedBy: TickResult["stoppedBy"] = "no_jobs";
  while (true) {
    if (outcomes.length >= maxJobs) {
      stoppedBy = "max_jobs";
      break;
    }
    if (Date.now() - started > timeBudgetMs) {
      stoppedBy = "time_budget";
      break;
    }
    const job = await claimNextJob(workerId, {
      maxRunning: getScoutLimits().maxConcurrentScans,
      lockMinutes: SCHEDULER.jobLockMinutes,
    });
    if (!job) break;
    outcomes.push(await processJob(job, workerId));
  }

  const result: TickResult = { workerId, reaped, enqueued, outcomes, stoppedBy };
  const stepFailed = (step: string, caught: unknown) => {
    (result.failedSteps ??= []).push(step);
    // Day 66b3: publishing and inbox steps write drafts; never the text a failed query carries
    console.error(`Scheduler step failed: ${step}`, safeErrorMessage(caught));
  };
  // Its own small budget, so alerts from these scans go out in this same tick
  try {
    result.deliveries = await deliverPendingNotifications({ workerId });
  } catch (caught) {
    // Queued deliveries stay in Postgres; the next tick tries again
    stepFailed("notifications", caught);
  }
  if (Date.now() - started < timeBudgetMs) {
    try {
      const growth = await runDueGrowthCollections();
      if (growth.length) result.growth = growth;
    } catch (caught) {
      stepFailed("growth", caught);
    }
  }
  if (Date.now() - started < timeBudgetMs) {
    try {
      result.automations = await runAutomations({
        timeBudgetMs: Math.min(60_000, timeBudgetMs - (Date.now() - started)),
        onlyProfileIds: automationProfileIds,
      });
    } catch (caught) {
      stepFailed("automations", caught);
    }
  }
  // Scheduled posts first among the optional steps: they have a time the user chose
  try {
    const publishing = await runPublishing();
    if (!publishing.disabled) result.publishing = publishing;
  } catch (caught) {
    if (!isMissingSchemaError(caught)) stepFailed("publishing", caught);
    else console.error("X publishing is unavailable: the database is missing migration 'x_publishing'.");
  }
  if (Date.now() - started < timeBudgetMs) {
    try {
      const inbox = await runInboxPreparation({ timeBudgetMs: Math.min(60_000, timeBudgetMs - (Date.now() - started)) });
      if (!("disabled" in inbox)) result.inbox = inbox;
    } catch (caught) {
      stepFailed("inbox_preparation", caught);
    }
  }
  if (Date.now() - started < timeBudgetMs) {
    try {
      const compliance = await runComplianceJobs();
      if (!("disabled" in compliance)) result.compliance = compliance;
    } catch (caught) {
      stepFailed("x_compliance", caught);
    }
  }
  if (cleanup && Date.now() - started < timeBudgetMs) {
    try {
      result.cleanup = await runCleanup();
    } catch (caught) {
      stepFailed("cleanup", caught);
    }
  }
  return result;
}

/** The interval the user picked, if their plan offers it; else the plan's default. */
export function autoScanInterval(profile: Pick<Profile, "plan" | "autoScanIntervalMinutes">): number {
  const { intervalsMinutes } = PLANS[profile.plan].autoScan;
  return profile.autoScanIntervalMinutes && intervalsMinutes.includes(profile.autoScanIntervalMinutes)
    ? profile.autoScanIntervalMinutes
    : intervalsMinutes[0];
}

/** Whether today's global X caps (requests or post reads) are reached. */
async function globalXBudgetReached(): Promise<boolean> {
  const { maxXRequestsPerDay, maxXPostReadsPerDay } = getScoutLimits();
  if (maxXRequestsPerDay === null && maxXPostReadsPerDay === null) return false;
  const today = await getXUsageToday();
  return (
    (maxXRequestsPerDay !== null && (today?.requests ?? 0) >= maxXRequestsPerDay) ||
    (maxXPostReadsPerDay !== null && (today?.postsReturned ?? 0) >= maxXPostReadsPerDay)
  );
}

function nextUtcDay(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

function nextUtcMonth(): Date {
  const start = currentPeriodStart();
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
}

async function processJob(job: ScanJob, workerId: string): Promise<JobOutcome> {
  const outcome = (status: JobOutcome["status"], reason?: string): JobOutcome => ({
    jobId: job.id,
    profileId: job.profileId,
    status,
    reason,
  });
  const skip = async (reason: string, next: { inMinutes?: number; at?: Date } | null, scoutRunId?: string) => {
    await finishJob(job, workerId, { status: "skipped", skipReason: reason, scoutRunId });
    if (next) await scheduleNextScan(job.profileId, next);
    return outcome("skipped", reason);
  };

  const profile = await getProfileById(job.profileId);
  // Access ended after the job was queued (Day 65)
  if (!profile) return skip("no_access", null);
  // Turned off after the job was queued: nothing to schedule
  if (!profile.autoScanEnabled) return skip("disabled", null);
  const interval = autoScanInterval(profile);

  // Checked before anything costs money. Recorded as skips, not silence.
  if (await globalXBudgetReached()) return skip("global_x_budget", { at: nextUtcDay() });
  if ((await countAutoRunsLast24h(profile.id)) >= PLANS[profile.plan].autoScan.maxAutoRunsPerDay) {
    return skip("daily_auto_limit", { inMinutes: interval });
  }

  let error: string;
  let scoutRunId: string | undefined;
  try {
    // lockWaitMs 0: an account another worker is fetching is skipped, not waited on
    const result = await runScout(profile.id, { trigger: "auto", lockWaitMs: 0 });
    switch (result.status) {
      case "completed":
        await finishJob(job, workerId, {
          status: "completed",
          scoutRunId: result.run.id,
          busyAccounts: result.stats.sharedFetch?.busy ?? 0,
        });
        await scheduleNextScan(profile.id, { inMinutes: interval, scanned: true });
        // A notification problem must never fail the scan that already succeeded
        try {
          const queued = await queueRunNotifications(profile.id, result.run.id);
          return { ...outcome("completed"), notified: queued.notified };
        } catch (caught) {
          return { ...outcome("completed"), notifyError: caught instanceof Error ? caught.message : String(caught) };
        }
      case "budget_exhausted":
        // Paced budgets and Free's shared capacity come back tomorrow, monthly budgets next month
        return skip(`budget_${result.reason}`, { at: blockedUntilTomorrow(result.reason) ? nextUtcDay() : nextUtcMonth() });
      case "limited":
        return skip("run_limit", result.gate.nextEligibleAt ? { at: result.gate.nextEligibleAt } : { inMinutes: interval });
      case "already_running":
        return skip("scan_running", { inMinutes: SCHEDULER.scanRunningRetryMinutes });
      case "no_active_accounts":
        return skip("no_active_accounts", { inMinutes: interval });
      case "failed":
        error = result.error;
        scoutRunId = result.run.id;
        break;
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }

  // Bounded exponential backoff, then give up until the next regular scan
  if (job.attempts < SCHEDULER.maxAttempts) {
    const delayMinutes = Math.min(
      SCHEDULER.backoffBaseMinutes * 2 ** (job.attempts - 1),
      SCHEDULER.backoffMaxMinutes,
    );
    await retryJobLater(job, workerId, { error, delayMinutes });
    return outcome("retry", error);
  }
  await finishJob(job, workerId, { status: "failed", error, scoutRunId });
  await scheduleNextScan(profile.id, { inMinutes: interval });
  return outcome("failed", error);
}
