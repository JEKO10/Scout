import "server-only";

import { and, eq, max, sql } from "drizzle-orm";

import db from "@/db";
import { publicRateLimitsTable } from "@/db/schema";
import { STALE_RUNNING_SECONDS } from "@/lib/autopilot/tasks";

import { hitRateLimit } from "./betaRequests";

/** The scheduler's heartbeat: one counter row per finished minute, kept 48 hours like every counter */
const TICK_KEY = "ops:tick";

export async function recordTick(now: Date): Promise<void> {
  await hitRateLimit(TICK_KEY, new Date(Math.floor(now.getTime() / 60_000) * 60_000));
}

/** When the scheduler last finished a run; null: not in the last 48 hours */
export async function getLastTick(): Promise<Date | null> {
  const [row] = await db
    .select({ at: max(publicRateLimitsTable.windowStart) })
    .from(publicRateLimitsTable)
    .where(and(eq(publicRateLimitsTable.key, TICK_KEY)));
  return row?.at ?? null;
}

export type OpsCounts = {
  scansFailed: number;
  runsFailed: number;
  stuckJobs: number;
  stuckRuns: number;
  stuckTasks: number;
  stuckLeases: number;
  stuckPreparations: number;
  preparationsFailed: number;
  automationsFailed: number;
  deliveriesFailed: number;
  unknownPublications: number;
  complianceFailed: number;
  /** Null: no compliance job was ever created */
  complianceAppliedHoursAgo: number | null;
  deletionsStuck: number;
  usersRefused: number;
  aiMicrosToday: number;
  aiRefusedToday: number;
  xRequestsToday: number;
  xPostsToday: number;
};

/**
 * What went wrong recently, as counts only: one read, every row with a time
 * window, so a problem stops counting by itself once it's old. "Stuck" means
 * past its own time limit, with enough slack that a slow one isn't reported.
 */
export async function getOpsCounts(): Promise<OpsCounts> {
  const hour = sql`now() - interval '1 hour'`;
  const result = await db.execute<Record<keyof OpsCounts, string | number | null>>(sql`select
    (select count(*) from scan_jobs where status = 'failed' and "finishedAt" > ${hour}) as "scansFailed",
    (select count(*) from scout_runs where status = 'failed' and "updatedAt" > ${hour}) as "runsFailed",
    (select count(*) from scan_jobs where status = 'running' and "lockedUntil" < now() - interval '10 minutes' and "lockedUntil" > now() - interval '3 hours') as "stuckJobs",
    (select count(*) from scout_runs where status in ('pending', 'running') and "createdAt" < now() - interval '30 minutes' and "createdAt" > now() - interval '3 hours') as "stuckRuns",
    (select count(*) from agent_tasks where status = 'running' and "startedAt" < now() - make_interval(secs => ${STALE_RUNNING_SECONDS}) and "startedAt" > now() - interval '3 hours') as "stuckTasks",
    (select count(*) from ai_generation_leases where "lockedUntil" < now() - interval '5 minutes' and "lockedUntil" > now() - interval '3 hours') as "stuckLeases",
    (select count(*) from inbox_preparations where status = 'running' and "updatedAt" < now() - interval '30 minutes' and "updatedAt" > now() - interval '3 hours') as "stuckPreparations",
    (select count(*) from inbox_preparations where status = 'failed' and "updatedAt" > ${hour}) as "preparationsFailed",
    (select count(*) from automation_runs where status = 'failed' and "updatedAt" > ${hour}) as "automationsFailed",
    (select count(*) from notification_deliveries where status = 'failed' and "updatedAt" > ${hour}) as "deliveriesFailed",
    (select count(*) from x_publications where status = 'unknown' and "updatedAt" > now() - interval '1 day') as "unknownPublications",
    (select count(*) from x_compliance_jobs where status = 'failed' and "updatedAt" > now() - interval '1 day') as "complianceFailed",
    (select extract(epoch from now() - coalesce(max("completedAt") filter (where status = 'applied'), min("createdAt"))) / 3600 from x_compliance_jobs) as "complianceAppliedHoursAgo",
    (select count(*) from account_deletions where status = 'needs_attention' or (status = 'in_progress' and "updatedAt" < now() - interval '3 hours')) as "deletionsStuck",
    (select count(*) from api_spend_months where refused > 0 and "updatedAt" > ${hour} and month = date_trunc('month', now() at time zone 'utc')::date) as "usersRefused",
    (select "committedMicros" from ai_daily_spend where day = (now() at time zone 'utc')::date) as "aiMicrosToday",
    (select refused from ai_daily_spend where day = (now() at time zone 'utc')::date) as "aiRefusedToday",
    (select requests from x_api_usage where day = (now() at time zone 'utc')::date) as "xRequestsToday",
    (select "postsReturned" from x_api_usage where day = (now() at time zone 'utc')::date) as "xPostsToday"`);
  const row = result.rows[0];
  const n = (key: keyof OpsCounts) => Number(row[key] ?? 0);
  return {
    scansFailed: n("scansFailed"),
    runsFailed: n("runsFailed"),
    stuckJobs: n("stuckJobs"),
    stuckRuns: n("stuckRuns"),
    stuckTasks: n("stuckTasks"),
    stuckLeases: n("stuckLeases"),
    stuckPreparations: n("stuckPreparations"),
    preparationsFailed: n("preparationsFailed"),
    automationsFailed: n("automationsFailed"),
    deliveriesFailed: n("deliveriesFailed"),
    unknownPublications: n("unknownPublications"),
    complianceFailed: n("complianceFailed"),
    complianceAppliedHoursAgo: row.complianceAppliedHoursAgo === null ? null : Math.floor(Number(row.complianceAppliedHoursAgo)),
    deletionsStuck: n("deletionsStuck"),
    usersRefused: n("usersRefused"),
    aiMicrosToday: n("aiMicrosToday"),
    aiRefusedToday: n("aiRefusedToday"),
    xRequestsToday: n("xRequestsToday"),
    xPostsToday: n("xPostsToday"),
  };
}
