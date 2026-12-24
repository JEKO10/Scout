import "server-only";

import { getLastTick, getOpsCounts, type OpsCounts, recordTick } from "@/db/queries/monitoring";
import { dailyAiCapMicros } from "@/lib/billing/spend";
import { type AlertFacts, type OpsAlertKind, SCHEDULER_LATE_MINUTES } from "@/lib/monitoring/alerts";
import { getScoutLimits } from "@/lib/scout/testLimits";
import { complianceJobsEnabled } from "@/services/compliance/xCompliance";
import { runSchedulerTick, type TickResult } from "@/services/scheduler/tick";

import { opsAlert } from "./alerts";

type Alert = { kind: OpsAlertKind; facts: AlertFacts };

/** Which counts are worth a message. Pure, so the thresholds are tested without a database. */
export function alertsFor(
  c: OpsCounts,
  caps: { aiDailyMicros: number | null; xRequests: number | null; xPosts: number | null; compliance: boolean },
): Alert[] {
  const alerts: Alert[] = [];
  const add = (when: boolean, kind: OpsAlertKind, facts: AlertFacts) => {
    if (when) alerts.push({ kind, facts });
  };
  add(c.scansFailed + c.runsFailed > 0, "scans_failed", { automatic: c.scansFailed, runs: c.runsFailed });
  add(c.stuckJobs + c.stuckRuns + c.stuckTasks + c.stuckLeases + c.stuckPreparations > 0, "stuck_work", {
    jobs: c.stuckJobs,
    runs: c.stuckRuns,
    tasks: c.stuckTasks,
    ai_requests: c.stuckLeases,
    preparations: c.stuckPreparations,
  });
  add(c.preparationsFailed + c.automationsFailed > 0, "preparation_failed", { preparations: c.preparationsFailed, automations: c.automationsFailed });
  add(c.deliveriesFailed > 0, "delivery_failed", { deliveries: c.deliveriesFailed });
  add(c.unknownPublications > 0, "outcome_unknown", { posts: c.unknownPublications });
  add(c.deletionsStuck > 0, "deletion_stuck", { deletions: c.deletionsStuck });
  add(c.usersRefused > 0, "user_budget", { users: c.usersRefused });
  add(c.complianceFailed > 0, "compliance_failed", { jobs: c.complianceFailed });
  add(caps.compliance && c.complianceAppliedHoursAgo !== null && c.complianceAppliedHoursAgo >= 48, "compliance_late", { hours: c.complianceAppliedHoursAgo });
  if (c.aiRefusedToday > 0) add(true, "openai_daily_limit", { refused: c.aiRefusedToday });
  else if (caps.aiDailyMicros) {
    const share = c.aiMicrosToday / caps.aiDailyMicros;
    add(share >= 0.8, "openai_daily_near", { percent: Math.round(share * 100) });
  }
  add((caps.xRequests !== null && c.xRequestsToday >= caps.xRequests) || (caps.xPosts !== null && c.xPostsToday >= caps.xPosts), "x_daily_limit", {
    requests: c.xRequestsToday,
    post_reads: c.xPostsToday,
  });
  return alerts;
}

/** After every scheduler run: the recent failures that nobody else would report */
export async function runOpsChecks(now = new Date()): Promise<void> {
  try {
    const { maxXRequestsPerDay, maxXPostReadsPerDay } = getScoutLimits();
    const alerts = alertsFor(await getOpsCounts(), {
      aiDailyMicros: dailyAiCapMicros(),
      xRequests: maxXRequestsPerDay,
      xPosts: maxXPostReadsPerDay,
      compliance: complianceJobsEnabled(),
    });
    for (const { kind, facts } of alerts) await opsAlert(kind, facts, now);
  } catch (error) {
    console.error("[ops-alert] checks failed", error instanceof Error ? error.name : "error");
  }
}

/**
 * The scheduler endpoint's whole job: one tick, watched. Reports missed runs
 * before it and failed steps after it, and leaves the heartbeat only once
 * the run finished, so a run that was cut off counts as missed.
 */
export async function runMonitoredTick(tick: () => Promise<TickResult> = runSchedulerTick): Promise<TickResult> {
  const last = await getLastTick().catch(() => null);
  const late = last ? Math.floor((Date.now() - last.getTime()) / 60_000) : 0;
  if (late > SCHEDULER_LATE_MINUTES) await opsAlert("scheduler_gap", { minutes: late });

  let result: TickResult;
  try {
    result = await tick();
  } catch (error) {
    await opsAlert("scheduler_failed", { error: error instanceof Error ? error.name : "unknown" });
    throw error;
  }
  if (result.failedSteps?.length) await opsAlert("scheduler_step_failed", { steps: result.failedSteps.join("/") });
  await runOpsChecks();
  await recordTick(new Date()).catch(() => console.error("[ops-alert] couldn't record the scheduler heartbeat"));
  return result;
}
