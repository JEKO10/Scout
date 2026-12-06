import "server-only";

import { and, count, desc, eq, gte, inArray, max, sql } from "drizzle-orm";

import db from "@/db";
import {
  accountMetricSnapshotsTable,
  type AutopilotPlan,
  autopilotPlansTable,
  contentDraftsTable,
  growthExperimentsTable,
  growthPeersTable,
  leadsTable,
  opportunitiesTable,
  repliesTable,
} from "@/db/schema";
import type { AutopilotGoal, AutopilotPlanStatus, AutopilotStep, AutopilotTemplate } from "@/lib/autopilot/types";
import { HISTORY_LIMIT } from "@/lib/autopilot/types";

// Day 52 Autopilot. Every query is scoped by the user's profile. Plan rows
// hold pointers only; the sources are read here for their current state.

const t = autopilotPlansTable;
const open = sql`${t.status} in ('draft', 'active', 'paused')`;

/** The user's one open plan (draft, active or paused), if any */
export async function getOpenPlan(profileId: string): Promise<AutopilotPlan | undefined> {
  const [row] = await db.select().from(t).where(and(eq(t.profileId, profileId), open)).limit(1);
  return row;
}

export async function getPlan(profileId: string, id: string): Promise<AutopilotPlan | undefined> {
  const [row] = await db.select().from(t).where(and(eq(t.profileId, profileId), eq(t.id, id)));
  return row;
}

/** Completed and archived plans, newest first */
export async function getPlanHistory(profileId: string, limit = HISTORY_LIMIT): Promise<AutopilotPlan[]> {
  return db
    .select()
    .from(t)
    .where(and(eq(t.profileId, profileId), inArray(t.status, ["completed", "archived"])))
    .orderBy(desc(t.updatedAt))
    .limit(limit);
}

type NewPlan = { goal: AutopilotGoal; customGoal: string | null; template: AutopilotTemplate; steps: AutopilotStep[]; focusTopics: string[] };

/**
 * A new draft plan, or nothing when the user already has an open plan: the
 * partial unique index lets exactly one of two concurrent inserts through.
 */
export async function insertDraftPlan(profileId: string, plan: NewPlan): Promise<AutopilotPlan | null> {
  const [row] = await db
    .insert(t)
    .values({ profileId, ...plan, status: "draft" })
    .onConflictDoNothing()
    .returning();
  return row ?? null;
}

/**
 * Compare-and-set: changes the plan only if it's still at this version and
 * in one of these states. Null when another tab changed it first.
 */
export async function updatePlan(
  profileId: string,
  id: string,
  expect: { version: number; statuses: readonly AutopilotPlanStatus[] },
  set: Partial<Pick<AutopilotPlan, "status" | "steps" | "goal" | "customGoal" | "template" | "focusTopics" | "activatedAt" | "completedAt" | "archivedAt">>,
): Promise<AutopilotPlan | null> {
  const [row] = await db
    .update(t)
    .set({ ...set, version: sql`${t.version} + 1`, updatedAt: new Date() })
    .where(and(eq(t.profileId, profileId), eq(t.id, id), eq(t.version, expect.version), inArray(t.status, [...expect.statuses])))
    .returning();
  return row ?? null;
}

// ---- Sources -------------------------------------------------------------------------

/** The current state of the records a plan points at, in one query per kind */
export async function stepSources(profileId: string, ids: { leads: string[]; conversations: string[]; drafts: string[]; experiments: string[] }) {
  const [leads, conversations, replies, drafts, experiments] = await Promise.all([
    ids.leads.length
      ? db
          .select({ id: leadsTable.id, saved: leadsTable.saved, status: leadsTable.status, contentRemovedAt: leadsTable.contentRemovedAt, authorHandle: leadsTable.authorHandle })
          .from(leadsTable)
          .where(and(eq(leadsTable.profileId, profileId), inArray(leadsTable.id, ids.leads)))
      : [],
    ids.conversations.length
      ? db
          .select({
            id: opportunitiesTable.id,
            status: opportunitiesTable.status,
            contentRemovedAt: opportunitiesTable.contentRemovedAt,
            authorHandle: opportunitiesTable.authorHandle,
          })
          .from(opportunitiesTable)
          .where(and(eq(opportunitiesTable.profileId, profileId), inArray(opportunitiesTable.id, ids.conversations)))
      : [],
    ids.conversations.length
      ? db
          .select({ opportunityId: repliesTable.opportunityId, status: repliesTable.status })
          .from(repliesTable)
          .innerJoin(opportunitiesTable, eq(opportunitiesTable.id, repliesTable.opportunityId))
          .where(and(eq(opportunitiesTable.profileId, profileId), inArray(repliesTable.opportunityId, ids.conversations)))
      : [],
    ids.drafts.length
      ? db
          .select({
            id: contentDraftsTable.id,
            title: contentDraftsTable.title,
            status: contentDraftsTable.status,
            archivedAt: contentDraftsTable.archivedAt,
            publishedConfirmedAt: contentDraftsTable.publishedConfirmedAt,
            format: contentDraftsTable.format,
          })
          .from(contentDraftsTable)
          .where(and(eq(contentDraftsTable.profileId, profileId), inArray(contentDraftsTable.id, ids.drafts)))
      : [],
    ids.experiments.length
      ? db
          .select({ id: growthExperimentsTable.id, title: growthExperimentsTable.title, status: growthExperimentsTable.status })
          .from(growthExperimentsTable)
          .where(and(eq(growthExperimentsTable.profileId, profileId), inArray(growthExperimentsTable.id, ids.experiments)))
      : [],
  ]);
  return { leads, conversations, replies, drafts, experiments };
}

/** Drafts the user created since then (any source), for "you created a post" */
export async function draftsCreatedSince(profileId: string, since: Date) {
  return db
    .select({ id: contentDraftsTable.id, topic: contentDraftsTable.topic, format: contentDraftsTable.format, createdAt: contentDraftsTable.createdAt })
    .from(contentDraftsTable)
    .where(and(eq(contentDraftsTable.profileId, profileId), eq(contentDraftsTable.origin, "studio"), gte(contentDraftsTable.createdAt, since)))
    .orderBy(desc(contentDraftsTable.createdAt))
    .limit(100);
}

/** How many leads Scout ever stored for the user, and when the latest arrived */
export async function leadTotals(profileId: string): Promise<{ total: number; latestAt: Date | null }> {
  const [row] = await db.select({ total: count(), latestAt: max(leadsTable.createdAt) }).from(leadsTable).where(eq(leadsTable.profileId, profileId));
  return { total: row?.total ?? 0, latestAt: row?.latestAt ?? null };
}

export async function countPeers(profileId: string): Promise<number> {
  const [row] = await db.select({ value: count() }).from(growthPeersTable).where(eq(growthPeersTable.profileId, profileId));
  return row?.value ?? 0;
}

/** Day 53: when Growth Intelligence last read the user's public account numbers (null: never) */
export async function latestSnapshotAt(profileId: string): Promise<Date | null> {
  const [row] = await db
    .select({ at: max(accountMetricSnapshotsTable.capturedAt) })
    .from(accountMetricSnapshotsTable)
    .where(eq(accountMetricSnapshotsTable.profileId, profileId));
  return row?.at ? new Date(row.at) : null;
}
