import "server-only";

import { and, count, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";

import db from "@/db";
import {
  type AgentTask,
  agentTasksTable,
  type AutopilotPlan,
  autopilotPlansTable,
  contentDraftsTable,
  leadNotesTable,
  leadsTable,
  opportunitiesTable,
  trendsTable,
} from "@/db/schema";
import type { AgentBrief, AgentTaskStatus, AgentTaskType } from "@/lib/autopilot/tasks";
import { STALE_RUNNING_SECONDS, TASK_HISTORY_LIMIT } from "@/lib/autopilot/tasks";
import type { SpecialistRole } from "@/lib/autopilot/team";
import { leadScoutEnabled } from "@/lib/features";

import { actionableLeadSql, noDismissedAuthorSql } from "./leads";

// Day 54 Agent Execution. Every query is scoped by the user's profile.

const t = agentTasksTable;

export type NewTask = { type: AgentTaskType; role: SpecialistRole; planId: string | null; sourceKey: string; requestId: string; paid: boolean };

/**
 * Claims one run: inserts a running row unless this request already has one
 * (unique requestId), the same task is already running on this source
 * (partial unique index), a paid task is already running for this user (it
 * may still be calling OpenAI) or, without `again`, it already succeeded on
 * this source. Null: not claimed (the caller reads what's there instead).
 */
export async function claimTask(profileId: string, task: NewTask, again: boolean): Promise<AgentTask | null> {
  const blocking = again ? sql`array['running']` : sql`array['running', 'succeeded']`;
  const rows = await db.execute<{ id: string }>(sql`
    insert into ${t} ("profileId", "type", "role", "planId", "sourceKey", "requestId", "paid", "status")
    select ${profileId}, ${task.type}, ${task.role}, ${task.planId}, ${task.sourceKey}, ${task.requestId}, ${task.paid}, 'running'
    where not exists (
      select 1 from ${t}
      where "profileId" = ${profileId} and "type" = ${task.type} and "sourceKey" = ${task.sourceKey}
        and "status" = any(${blocking}::text[])
    )
    and not (${task.paid} and exists (
      select 1 from ${t} where "profileId" = ${profileId} and "paid" and "status" = 'running'
    ))
    on conflict do nothing
    returning "id"`);
  const id = rows.rows[0]?.id;
  return id ? ((await getTask(profileId, id)) ?? null) : null;
}

export async function getTask(profileId: string, id: string): Promise<AgentTask | undefined> {
  const [row] = await db.select().from(t).where(and(eq(t.profileId, profileId), eq(t.id, id)));
  return row;
}

export async function getTaskByRequest(profileId: string, requestId: string): Promise<AgentTask | undefined> {
  const [row] = await db.select().from(t).where(and(eq(t.profileId, profileId), eq(t.requestId, requestId)));
  return row;
}

/** The latest run of this task on this source (running or done), for a second tab */
export async function latestTaskFor(profileId: string, type: AgentTaskType, sourceKey: string): Promise<AgentTask | undefined> {
  const [row] = await db
    .select()
    .from(t)
    .where(and(eq(t.profileId, profileId), eq(t.type, type), eq(t.sourceKey, sourceKey)))
    .orderBy(desc(t.createdAt))
    .limit(1);
  return row;
}

/** The user's latest tasks, newest first (bounded by the caller's limit) */
export async function getTaskHistory(profileId: string, limit = TASK_HISTORY_LIMIT): Promise<AgentTask[]> {
  return db.select().from(t).where(eq(t.profileId, profileId)).orderBy(desc(t.createdAt), desc(t.id)).limit(limit);
}

/**
 * Finishes a running task (only from running: a finished one never changes).
 * One exception, `draftSaved`: the run's own draft, saved after the task was
 * already settled as interrupted with its outcome unknown, makes it
 * succeeded (what really happened), unless the user already resolved it.
 */
export async function finishTask(
  profileId: string,
  id: string,
  set: { status: Exclude<AgentTaskStatus, "running">; draftId?: string | null; result?: AgentBrief | null; error?: string | null },
  { draftSaved = false } = {},
): Promise<AgentTask | null> {
  const from = draftSaved
    ? or(eq(t.status, "running"), and(eq(t.status, "interrupted"), eq(t.type, "prepare_content"), isNull(t.draftId)))
    : eq(t.status, "running");
  const [row] = await db
    .update(t)
    .set({ ...set, finishedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(t.profileId, profileId), eq(t.id, id), from))
    .returning();
  return row ?? null;
}

/**
 * The user checked Content Studio after an unknown outcome and chose to
 * write again: the uncertain run is closed (atomically, once) so it no
 * longer holds its source. Its cost, if any, was already reserved.
 */
export async function resolveUncertain(profileId: string, id: string, error: string): Promise<boolean> {
  const rows = await db
    .update(t)
    .set({ status: "failed", error, updatedAt: new Date() })
    .where(and(eq(t.profileId, profileId), eq(t.id, id), eq(t.type, "prepare_content"), eq(t.status, "interrupted"), isNull(t.draftId)))
    .returning({ id: t.id });
  return rows.length > 0;
}

/** Running tasks whose request died: older than the stale limit */
export async function staleRunning(profileId: string, now: Date): Promise<AgentTask[]> {
  return db
    .select()
    .from(t)
    .where(and(eq(t.profileId, profileId), eq(t.status, "running"), lt(t.startedAt, new Date(now.getTime() - STALE_RUNNING_SECONDS * 1000))));
}

/**
 * A Content Studio draft on this topic created while the task ran: an
 * interrupted Prepare Content may have finished its draft before the
 * request died (found instead of paying for it twice).
 */
export async function draftFromRun(profileId: string, topic: string, from: Date, to: Date): Promise<string | null> {
  const [row] = await db
    .select({ id: contentDraftsTable.id })
    .from(contentDraftsTable)
    .where(
      and(
        eq(contentDraftsTable.profileId, profileId),
        eq(contentDraftsTable.origin, "studio"),
        eq(contentDraftsTable.topic, topic),
        gte(contentDraftsTable.createdAt, from),
        lt(contentDraftsTable.createdAt, to),
      ),
    )
    .orderBy(contentDraftsTable.createdAt)
    .limit(1);
  return row?.id ?? null;
}

// ---- Sources (read only) -----------------------------------------------------------

// Day 66b1: with Lead Scout off, no lead is a source: a lead brief can't start or run, and a stored one shows as unavailable
export async function getLeadForBrief(profileId: string, id: string) {
  if (!leadScoutEnabled()) return undefined;
  const [row] = await db.select().from(leadsTable).where(and(eq(leadsTable.profileId, profileId), eq(leadsTable.id, id)));
  if (!row) return undefined;
  const [[notes], [conversations]] = await Promise.all([
    db.select({ value: count() }).from(leadNotesTable).where(and(eq(leadNotesTable.profileId, profileId), eq(leadNotesTable.leadId, id))),
    db
      .select({ value: count() })
      .from(opportunitiesTable)
      .where(and(eq(opportunitiesTable.profileId, profileId), eq(opportunitiesTable.authorHandle, row.authorHandle), isNull(opportunitiesTable.contentRemovedAt))),
  ]);
  return { lead: row, notes: notes?.value ?? 0, conversations: conversations?.value ?? 0 };
}

/** Topics of the conversations Scout found since then (removed ones left out), most first */
export async function conversationTopics(profileId: string, since: Date, limit = 5) {
  const rows = await db
    .select({ topic: opportunitiesTable.topic, count: count() })
    .from(opportunitiesTable)
    .where(and(eq(opportunitiesTable.profileId, profileId), gte(opportunitiesTable.createdAt, since), isNull(opportunitiesTable.contentRemovedAt)))
    .groupBy(opportunitiesTable.topic)
    .orderBy(desc(count()))
    .limit(limit);
  return rows.filter((r): r is { topic: string; count: number } => Boolean(r.topic));
}

/** Day 62: "high" counts actionable high-intent leads only (lib/leads/intent isActionable), as Home does */
export async function leadIntentTotals(profileId: string, now: Date) {
  if (!leadScoutEnabled()) return { total: 0, high: 0 };
  const [row] = await db
    .select({ total: count(), high: sql<number>`count(*) filter (where ${actionableLeadSql(now)} and ${noDismissedAuthorSql(profileId, now)})::int` })
    .from(leadsTable)
    .where(and(eq(leadsTable.profileId, profileId), isNull(leadsTable.contentRemovedAt)));
  return { total: row?.total ?? 0, high: row?.high ?? 0 };
}

/** Which of these trends still exist for the user */
/** The user's trends that still exist, with their labels */
export async function trendLabels(profileId: string, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({ id: trendsTable.id, label: trendsTable.label })
    .from(trendsTable)
    .where(and(eq(trendsTable.profileId, profileId), inArray(trendsTable.id, ids)));
  return new Map(rows.map((r) => [r.id, r.label]));
}

/** The user's leads that still exist and weren't removed from X, with their handles */
export async function availableLeadHandles(profileId: string, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length || !leadScoutEnabled()) return new Map();
  const rows = await db
    .select({ id: leadsTable.id, handle: leadsTable.authorHandle })
    .from(leadsTable)
    .where(and(eq(leadsTable.profileId, profileId), inArray(leadsTable.id, ids), isNull(leadsTable.contentRemovedAt)));
  return new Map(rows.map((r) => [r.id, r.handle]));
}

/** The user's plans by id: goal and status, for "from plan" links */
export async function planSummaries(profileId: string, ids: string[]) {
  if (!ids.length) return new Map<string, { goal: AutopilotPlan["goal"]; customGoal: string | null; status: AutopilotPlan["status"] }>();
  const p = autopilotPlansTable;
  const rows = await db
    .select({ id: p.id, goal: p.goal, customGoal: p.customGoal, status: p.status })
    .from(p)
    .where(and(eq(p.profileId, profileId), inArray(p.id, ids)));
  return new Map(rows.map(({ id, ...rest }) => [id, rest]));
}

