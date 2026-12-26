import "server-only";

import { and, asc, count, desc, eq, getTableColumns, gt, gte, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";

import db from "@/db";
import {
  type AiOperation,
  aiUsageTable,
  automationItemsTable,
  contentDraftsTable,
  discoveryTopicsTable,
  growthExperimentsTable,
  inboxAutoBudgetsTable,
  type InboxDecisionRow,
  inboxDecisionsTable,
  type InboxPreparation,
  inboxPreparationsTable,
  type InboxRevision,
  inboxRevisionsTable,
  leadsTable,
  opportunitiesTable,
  profilesTable,
  repliesTable,
  replyIntentsTable,
  xPublicationsTable,
} from "@/db/schema";
import { leadScoutEnabled } from "@/lib/features";
import { type BeforeDecision, decidedStatus } from "@/lib/inbox/speed";
import type { DeclineReason, InboxDecision, InboxItemType, RevisionKind } from "@/lib/inbox/types";
import { liveScore, rankOpportunities } from "@/lib/opportunities/radar";
import { MAX_LEARNING_PAUSES } from "@/lib/personalization/pauses";

import { hasAccessSql } from "./betaGrants";
import { actionableLeadSql, noDismissedAuthorSql } from "./leads";
import { readableExperimentSql } from "./strategy";

// Day 38 Approval Inbox. Every query is scoped by profileId; sources only
// read what Scout modules already stored (nothing here calls X or AI).

const HOUR = 3_600_000;

// ---- Sources ------------------------------------------------------------------------

/** Pages read at most to find the best `limit` by live score (see freshOpportunities) */
const FRESH_MAX_PAGES = 5;

/**
 * Open opportunities found in the last `hours`: the best `limit` by the
 * Radar's live score (Day 58), best first. The database orders by the stored
 * score, which is the live score's upper bound, so pages are read until the
 * last one's stored score can't beat what's already selected: one page
 * almost always, at most FRESH_MAX_PAGES (Day 58.1).
 *
 * Known limitation: at most FRESH_MAX_PAGES × limit (200) candidates are
 * read. With more than 200 open conversations from the window, a fresh one
 * whose stored score ranks below the 200th can be missed; the selection is
 * then the best of those 200 (bounded on purpose: no unbounded scan).
 */
export async function freshOpportunities(profileId: string, now: Date, hours: number, limit = 40) {
  const where = and(
    eq(opportunitiesTable.profileId, profileId),
    eq(opportunitiesTable.status, "new"),
    isNull(opportunitiesTable.contentRemovedAt),
    gte(sql`coalesce(${opportunitiesTable.postedAt}, ${opportunitiesTable.createdAt})`, new Date(now.getTime() - hours * HOUR)),
  );
  const rows: (typeof opportunitiesTable.$inferSelect)[] = [];
  for (let page = 0; page < FRESH_MAX_PAGES; page++) {
    const batch = await db
      .select()
      .from(opportunitiesTable)
      .where(where)
      .orderBy(sql`${opportunitiesTable.score} desc nulls last`, desc(opportunitiesTable.createdAt), asc(opportunitiesTable.id))
      .limit(limit)
      .offset(page * limit);
    rows.push(...batch);
    if (batch.length < limit) break;
    // Nothing unread can rank above the selection's last place: done
    const lastPlace = liveScore(rankOpportunities(rows, now)[limit - 1], now);
    if (lastPlace >= (batch[batch.length - 1].score ?? 0)) break;
  }
  return rankOpportunities(rows, now).slice(0, limit);
}

/** Day 50: a lead's segment name (the user's own Discovery topic) */
export async function discoveryTopicName(profileId: string, id: string): Promise<string | null> {
  const [row] = await db
    .select({ name: discoveryTopicsTable.name })
    .from(discoveryTopicsTable)
    .where(and(eq(discoveryTopicsTable.id, id), eq(discoveryTopicsTable.profileId, profileId)));
  return row?.name ?? null;
}

/**
 * New high-intent leads not in the CRM yet. Day 62: only actionable ones (a
 * post young enough to answer, not solved, worth reaching out to), and none
 * from someone whose earlier lead the user dismissed.
 */
export async function freshLeads(profileId: string, now: Date, hours: number, limit = 10) {
  // Day 66b1: the one read behind lead cards on Home and the Convert lane
  if (!leadScoutEnabled()) return [];
  return db
    // Day 50: with the Discovery topic it came from (its segment), for learned lead preferences
    .select({ ...getTableColumns(leadsTable), segment: discoveryTopicsTable.name })
    .from(leadsTable)
    .leftJoin(discoveryTopicsTable, and(eq(discoveryTopicsTable.id, leadsTable.discoveryTopicId), eq(discoveryTopicsTable.profileId, profileId)))
    .where(
      and(
        eq(leadsTable.profileId, profileId),
        eq(leadsTable.status, "new"),
        eq(leadsTable.saved, false),
        actionableLeadSql(now),
        noDismissedAuthorSql(profileId, now),
        gte(leadsTable.createdAt, new Date(now.getTime() - hours * HOUR)),
      ),
    )
    .orderBy(desc(leadsTable.score), desc(leadsTable.createdAt))
    .limit(limit);
}

/** Single posts Scout prepared that nobody reviewed yet, newest first */
export async function preparedDrafts(profileId: string, now: Date, hours: number, limit = 5) {
  return db
    .select()
    .from(contentDraftsTable)
    .where(
      and(
        eq(contentDraftsTable.profileId, profileId),
        eq(contentDraftsTable.origin, "scout"),
        eq(contentDraftsTable.status, "draft"),
        eq(contentDraftsTable.format, "post"),
        isNull(contentDraftsTable.archivedAt),
        isNull(contentDraftsTable.publishedConfirmedAt),
        gte(contentDraftsTable.createdAt, new Date(now.getTime() - hours * HOUR)),
      ),
    )
    .orderBy(desc(contentDraftsTable.createdAt))
    .limit(limit);
}

/** Expiry: Scout-prepared drafts left unreviewed this long are archived (kept, hidden) */
export async function archiveStalePreparedDrafts(profileId: string, now: Date, hours: number): Promise<number> {
  const rows = await db
    .update(contentDraftsTable)
    .set({ archivedAt: now })
    .where(
      and(
        eq(contentDraftsTable.profileId, profileId),
        eq(contentDraftsTable.origin, "scout"),
        eq(contentDraftsTable.status, "draft"),
        isNull(contentDraftsTable.archivedAt),
        isNull(contentDraftsTable.publishedConfirmedAt),
        lt(contentDraftsTable.createdAt, new Date(now.getTime() - hours * HOUR)),
      ),
    )
    .returning({ id: contentDraftsTable.id });
  return rows.length;
}

/** Automation reminders and review items that are due, from the last `hours` */
export async function dueAutomationItems(profileId: string, now: Date, hours: number, limit = 20) {
  const from = new Date(now.getTime() - hours * HOUR);
  return db
    .select()
    .from(automationItemsTable)
    .where(
      and(
        eq(automationItemsTable.profileId, profileId),
        inArray(automationItemsTable.kind, ["reminder", "review"]),
        eq(automationItemsTable.status, "open"),
        // Day 66b1: an item about a lead isn't offered on Home while Lead Scout is off
        ...(leadScoutEnabled() ? [] : [ne(automationItemsTable.entityType, "lead")]),
        or(
          and(lte(automationItemsTable.dueAt, now), gte(automationItemsTable.dueAt, from)),
          and(isNull(automationItemsTable.dueAt), gte(automationItemsTable.createdAt, from)),
        ),
      ),
    )
    .orderBy(sql`${automationItemsTable.dueAt} asc nulls last`, desc(automationItemsTable.createdAt))
    .limit(limit);
}

/** CRM follow-ups that are due (saved leads) */
export async function dueFollowUps(profileId: string, now: Date, hours: number, limit = 10) {
  if (!leadScoutEnabled()) return [];
  return db
    .select()
    .from(leadsTable)
    .where(
      and(
        eq(leadsTable.profileId, profileId),
        eq(leadsTable.saved, true),
        isNull(leadsTable.followUpDoneAt),
        lte(leadsTable.followUpAt, now),
        gte(leadsTable.followUpAt, new Date(now.getTime() - hours * HOUR)),
      ),
    )
    .orderBy(asc(leadsTable.followUpAt))
    .limit(limit);
}

/** The newest experiment a strategy proposed */
export async function proposedExperiments(profileId: string, limit = 1) {
  return db
    .select()
    .from(growthExperimentsTable)
    .where(and(eq(growthExperimentsTable.profileId, profileId), eq(growthExperimentsTable.status, "proposed"), readableExperimentSql()))
    .orderBy(desc(growthExperimentsTable.createdAt))
    .limit(limit);
}

/** Closes the automation review items and reminders about an entity (the Inbox card handled it) */
export async function closeAutomationItemsFor(profileId: string, entityIds: string[], status: "reviewed" | "dismissed" | "done", now = new Date()): Promise<void> {
  if (entityIds.length === 0) return;
  await db
    .update(automationItemsTable)
    .set({ status, readAt: now })
    .where(
      and(
        eq(automationItemsTable.profileId, profileId),
        inArray(automationItemsTable.entityId, entityIds),
        inArray(automationItemsTable.kind, ["review", "reminder"]),
        eq(automationItemsTable.status, "open"),
      ),
    );
  // Their notifications are read too: the two never disagree
  await db
    .update(automationItemsTable)
    .set({ readAt: now })
    .where(
      and(
        eq(automationItemsTable.profileId, profileId),
        inArray(automationItemsTable.entityId, entityIds),
        eq(automationItemsTable.kind, "notification"),
        isNull(automationItemsTable.readAt),
      ),
    );
}

// ---- Decisions ----------------------------------------------------------------------

export async function getDecisions(profileId: string, keys: string[]): Promise<InboxDecisionRow[]> {
  if (keys.length === 0) return [];
  return db
    .select()
    .from(inboxDecisionsTable)
    .where(and(eq(inboxDecisionsTable.profileId, profileId), inArray(inboxDecisionsTable.itemKey, keys)));
}

export async function getDecision(profileId: string, key: string): Promise<InboxDecisionRow | undefined> {
  const [row] = await getDecisions(profileId, [key]);
  return row;
}

/**
 * Records a decision once. A key already decided (anything but a snooze)
 * returns null: the caller doesn't execute anything again. A snooze can be
 * replaced by a final decision or a later snooze.
 */
export async function claimDecision(values: {
  profileId: string;
  itemKey: string;
  itemType: InboxItemType;
  decision: InboxDecision;
  snoozedUntil?: Date | null;
  meta?: InboxDecisionRow["meta"];
}): Promise<InboxDecisionRow | null> {
  const [row] = await db
    .insert(inboxDecisionsTable)
    .values({ ...values, snoozedUntil: values.snoozedUntil ?? null, meta: values.meta ?? null })
    .onConflictDoUpdate({
      target: [inboxDecisionsTable.profileId, inboxDecisionsTable.itemKey],
      set: { decision: values.decision, snoozedUntil: values.snoozedUntil ?? null, meta: values.meta ?? null, updatedAt: new Date() },
      setWhere: sql`${inboxDecisionsTable.decision} = 'snoozed'`,
    })
    .returning();
  return row ?? null;
}

/** Undoes a claim whose action failed, so the user can try again */
export async function releaseDecision(profileId: string, id: string): Promise<void> {
  await db.delete(inboxDecisionsTable).where(and(eq(inboxDecisionsTable.profileId, profileId), eq(inboxDecisionsTable.id, id)));
}

/**
 * Day 71: takes back an approved or declined post draft, in one statement:
 * the decision is deleted (so it teaches nothing) and the draft gets its
 * state back, or neither. False when the draft moved on since: published or
 * approved for publishing, marked as posted, or changed in Content. Day 79:
 * the draft is locked in a statement before it, so an approval for
 * publishing that was just being stored (insertPublication) is seen.
 */
export async function undoDraftDecision(profileId: string, decision: InboxDecisionRow, draftId: string, before: BeforeDecision): Promise<boolean> {
  const d = contentDraftsTable;
  const asDecided = decision.decision === "approved" ? sql`"status" = 'ready' and "archivedAt" is null` : sql`"status" = ${before.status} and "archivedAt" is not null`;
  const lock = db.select({ id: d.id }).from(d).where(and(eq(d.id, draftId), eq(d.profileId, profileId))).for("update");
  const takeBack = db.execute(sql`
    with unchanged as (
      select "id" from ${d}
      where "id" = ${draftId}::uuid and "profileId" = ${profileId}::uuid and "publishedConfirmedAt" is null and ${asDecided}
    ), undone as (
      delete from ${inboxDecisionsTable}
      where "id" = ${decision.id}::uuid and "profileId" = ${profileId}::uuid and "decision" = ${decision.decision}
        and exists (select 1 from unchanged)
        and not exists (select 1 from ${xPublicationsTable} where "profileId" = ${profileId}::uuid and "draftId" = ${draftId}::uuid and "status" <> 'cancelled')
      returning "id"
    ), draft as (
      update ${d} set "status" = ${before.status}::draft_status, "archivedAt" = ${before.archivedAt ?? null}::timestamptz, "updatedAt" = now()
      where "id" = ${draftId}::uuid and "profileId" = ${profileId}::uuid and exists (select 1 from undone)
    )
    select "id" from undone
  `);
  const [, result] = await db.batch([lock, takeBack]);
  return result.rows.length > 0;
}

/**
 * Day 71: the same for a conversation: its status, the reply drafts the
 * decision approved or discarded, and the reminders it closed. False when it
 * moved on since (the reply was opened on X or copied, or its status changed).
 */
export async function undoOpportunityDecision(profileId: string, decision: InboxDecisionRow, opportunityId: string, before: BeforeDecision): Promise<boolean> {
  const status = decidedStatus(decision.decision, before.status);
  const replyIds = before.replyIds ?? [];
  const replyStatus = decision.decision === "approved" ? "approved" : "discarded";
  const result = await db.execute(sql`
    with unchanged as (
      select "id" from ${opportunitiesTable}
      where "id" = ${opportunityId}::uuid and "profileId" = ${profileId}::uuid and "status" = ${status}::opportunity_status
      for update
    ), undone as (
      delete from ${inboxDecisionsTable}
      where "id" = ${decision.id}::uuid and "profileId" = ${profileId}::uuid and "decision" = ${decision.decision}
        and exists (select 1 from unchanged)
        and not exists (select 1 from ${replyIntentsTable} where "opportunityId" = ${opportunityId}::uuid and "openedAt" >= ${before.at}::timestamptz)
      returning "id"
    ), conversation as (
      update ${opportunitiesTable} set "status" = ${before.status}::opportunity_status, "updatedAt" = now()
      where "id" = ${opportunityId}::uuid and "profileId" = ${profileId}::uuid and exists (select 1 from undone)
    ), drafts as (
      update ${repliesTable} set "status" = 'draft', "updatedAt" = now()
      where "opportunityId" = ${opportunityId}::uuid and "status" = ${replyStatus}::reply_status and exists (select 1 from undone)
        and "id" in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(replyIds)}::jsonb))
    ), reminders as (
      update ${automationItemsTable} set "status" = 'open', "readAt" = null, "updatedAt" = now()
      where "profileId" = ${profileId}::uuid and "entityId" = ${opportunityId} and "kind" in ('review', 'reminder')
        and "status" in ('reviewed', 'dismissed') and "readAt" = ${before.at}::timestamptz and exists (select 1 from undone)
    )
    select "id" from undone
  `);
  return result.rows.length > 0;
}

/** The optional reason, on a decline that already happened */
export async function setDeclineReason(profileId: string, key: string, reason: DeclineReason): Promise<boolean> {
  const rows = await db
    .update(inboxDecisionsTable)
    .set({ reason })
    .where(
      and(
        eq(inboxDecisionsTable.profileId, profileId),
        eq(inboxDecisionsTable.itemKey, key),
        inArray(inboxDecisionsTable.decision, ["declined", "dismissed"]),
      ),
    )
    .returning({ id: inboxDecisionsTable.id });
  return rows.length > 0;
}

// ---- Revisions ----------------------------------------------------------------------

export async function insertRevision(values: { profileId: string; itemKey: string; kind: RevisionKind; instruction?: string | null; text: string; outcome?: InboxRevision["outcome"] }) {
  const [row] = await db
    .insert(inboxRevisionsTable)
    .values({ ...values, instruction: values.instruction ?? null, outcome: values.outcome ?? null })
    .returning();
  return row;
}

export async function getRevision(profileId: string, id: string): Promise<InboxRevision | undefined> {
  const [row] = await db
    .select()
    .from(inboxRevisionsTable)
    .where(and(eq(inboxRevisionsTable.profileId, profileId), eq(inboxRevisionsTable.id, id)))
    .limit(1);
  return row;
}

/** pending → accepted / rejected, once */
export async function resolveRevision(profileId: string, id: string, outcome: "accepted" | "rejected"): Promise<InboxRevision | null> {
  const [row] = await db
    .update(inboxRevisionsTable)
    .set({ outcome })
    .where(and(eq(inboxRevisionsTable.profileId, profileId), eq(inboxRevisionsTable.id, id), eq(inboxRevisionsTable.outcome, "pending")))
    .returning();
  return row ?? null;
}

export async function hasOriginal(profileId: string, itemKey: string): Promise<boolean> {
  const [row] = await db
    .select({ id: inboxRevisionsTable.id })
    .from(inboxRevisionsTable)
    .where(and(eq(inboxRevisionsTable.profileId, profileId), eq(inboxRevisionsTable.itemKey, itemKey), eq(inboxRevisionsTable.kind, "original")))
    .limit(1);
  return Boolean(row);
}

export async function getOriginal(profileId: string, itemKey: string): Promise<string | null> {
  const [row] = await db
    .select({ text: inboxRevisionsTable.text })
    .from(inboxRevisionsTable)
    .where(and(eq(inboxRevisionsTable.profileId, profileId), eq(inboxRevisionsTable.itemKey, itemKey), eq(inboxRevisionsTable.kind, "original")))
    .orderBy(asc(inboxRevisionsTable.createdAt))
    .limit(1);
  return row?.text ?? null;
}

/** Day 70: the last AI version the user took ("Use this"), created after `since`: what they edit from there is theirs */
export async function lastAcceptedText(profileId: string, itemKey: string, since: Date): Promise<string | null> {
  const [row] = await db
    .select({ text: inboxRevisionsTable.text })
    .from(inboxRevisionsTable)
    .where(
      and(
        eq(inboxRevisionsTable.profileId, profileId),
        eq(inboxRevisionsTable.itemKey, itemKey),
        eq(inboxRevisionsTable.outcome, "accepted"),
        gt(inboxRevisionsTable.createdAt, since),
      ),
    )
    .orderBy(desc(inboxRevisionsTable.createdAt))
    .limit(1);
  return row?.text ?? null;
}

/** AI revisions: of one item, since a moment, and the newest one's time */
export async function revisionStats(profileId: string, itemKey: string, since: Date) {
  const ai = inArray(inboxRevisionsTable.kind, ["ai_edit", "regenerate"]);
  const [[item], [today]] = await Promise.all([
    db.select({ n: count() }).from(inboxRevisionsTable).where(and(eq(inboxRevisionsTable.profileId, profileId), eq(inboxRevisionsTable.itemKey, itemKey), ai)),
    db
      .select({ n: count(), last: sql<Date | null>`max(${inboxRevisionsTable.createdAt})` })
      .from(inboxRevisionsTable)
      .where(and(eq(inboxRevisionsTable.profileId, profileId), ai, gte(inboxRevisionsTable.createdAt, since))),
  ]);
  return { forItem: item?.n ?? 0, today: today?.n ?? 0, lastAt: today?.last ? new Date(today.last) : null };
}

// ---- Learning signals ---------------------------------------------------------------

export async function learningSignals(profileId: string, since: Date | null, limit = 500) {
  const [decisions, revisions] = await Promise.all([
    db
      .select()
      .from(inboxDecisionsTable)
      .where(and(eq(inboxDecisionsTable.profileId, profileId), since ? gte(inboxDecisionsTable.createdAt, since) : undefined))
      .orderBy(desc(inboxDecisionsTable.createdAt))
      .limit(limit),
    db
      .select({ instruction: inboxRevisionsTable.instruction, outcome: inboxRevisionsTable.outcome, createdAt: inboxRevisionsTable.createdAt })
      .from(inboxRevisionsTable)
      .where(
        and(
          eq(inboxRevisionsTable.profileId, profileId),
          eq(inboxRevisionsTable.kind, "ai_edit"),
          since ? gte(inboxRevisionsTable.createdAt, since) : undefined,
        ),
      )
      .orderBy(desc(inboxRevisionsTable.createdAt))
      .limit(limit),
  ]);
  return { decisions, revisions };
}

// ---- Preparation (paid, opt-in) -----------------------------------------------------

/**
 * Takes the next free slot of today's cap for this kind. The unique slot
 * makes the cap hold with concurrent workers: null when the cap is reached.
 */
export async function claimPreparationSlot(profileId: string, day: string, kind: "post" | "reply", cap: number): Promise<InboxPreparation | null> {
  for (let slot = 0; slot < cap; slot++) {
    const [row] = await db
      .insert(inboxPreparationsTable)
      .values({ profileId, day, kind, slot, status: "running" })
      .onConflictDoNothing()
      .returning();
    if (row) return row;
  }
  return null;
}

export async function finishPreparation(id: string, patch: Pick<InboxPreparation, "status"> & Partial<Pick<InboxPreparation, "entityId" | "note" | "costUsd">>): Promise<void> {
  await db.update(inboxPreparationsTable).set(patch).where(eq(inboxPreparationsTable.id, id));
}

export async function preparationsOn(profileId: string, day: string) {
  return db
    .select()
    .from(inboxPreparationsTable)
    .where(and(eq(inboxPreparationsTable.profileId, profileId), eq(inboxPreparationsTable.day, day)));
}

/** Profiles that opted in and weren't prepared for in the last `spacingHours` */
export async function profilesToPrepare(now: Date, spacingHours: number, limit: number) {
  return db
    .select({ id: profilesTable.id })
    .from(profilesTable)
    .where(
      and(
        eq(profilesTable.autoPrepareEnabled, true),
        eq(profilesTable.onboardingCompleted, true),
        hasAccessSql(sql`${profilesTable.id}`),
        or(isNull(profilesTable.inboxPreparedAt), lt(profilesTable.inboxPreparedAt, new Date(now.getTime() - spacingHours * HOUR))),
      ),
    )
    .orderBy(sql`${profilesTable.inboxPreparedAt} asc nulls first`)
    .limit(limit);
}

/** One worker per profile: the conditional update is the lock */
export async function claimProfilePreparation(profileId: string, now: Date, spacingHours: number): Promise<boolean> {
  const rows = await db
    .update(profilesTable)
    .set({ inboxPreparedAt: now })
    .where(
      and(
        eq(profilesTable.id, profileId),
        eq(profilesTable.autoPrepareEnabled, true),
        or(isNull(profilesTable.inboxPreparedAt), lt(profilesTable.inboxPreparedAt, new Date(now.getTime() - spacingHours * HOUR))),
      ),
    )
    .returning({ id: profilesTable.id });
  return rows.length > 0;
}

export async function setAutoPrepare(profileId: string, enabled: boolean): Promise<void> {
  await db.update(profilesTable).set({ autoPrepareEnabled: enabled }).where(eq(profilesTable.id, profileId));
}

/**
 * Day 50: forgets everything learned from behavior (Inbox and replies):
 * learning restarts from now. The user's own rules, preferences, Brain and
 * content are untouched; conclusions they removed stay removed.
 */
export async function resetInboxLearning(profileId: string, now = new Date()): Promise<void> {
  await db.update(profilesTable).set({ inboxLearningResetAt: now, learningProfile: null }).where(eq(profilesTable.id, profileId));
}

/**
 * Day 50: personalization on or off (explicit rules apply either way). Off
 * opens a pause period, on closes it; one statement each, and a repeated
 * switch to the same state changes nothing.
 */
export async function setPersonalization(profileId: string, enabled: boolean, now = new Date()): Promise<void> {
  const at = now.toISOString();
  if (!enabled) {
    await db
      .update(profilesTable)
      .set({
        personalizationEnabled: false,
        // Newest MAX_LEARNING_PAUSES kept
        learningPauses: sql`(select coalesce(jsonb_agg(p order by ord), '[]'::jsonb) from jsonb_array_elements(${profilesTable.learningPauses} || jsonb_build_array(jsonb_build_object('from', ${at}::text, 'to', null))) with ordinality as t(p, ord) where ord > jsonb_array_length(${profilesTable.learningPauses}) + 1 - ${MAX_LEARNING_PAUSES})`,
      })
      .where(and(eq(profilesTable.id, profileId), eq(profilesTable.personalizationEnabled, true)));
    return;
  }
  await db
    .update(profilesTable)
    .set({
      personalizationEnabled: true,
      learningPauses: sql`(select coalesce(jsonb_agg(case when p->'to' = 'null'::jsonb then jsonb_set(p, '{to}', to_jsonb(${at}::text)) else p end order by ord), '[]'::jsonb) from jsonb_array_elements(${profilesTable.learningPauses}) with ordinality as t(p, ord))`,
    })
    .where(and(eq(profilesTable.id, profileId), eq(profilesTable.personalizationEnabled, false)));
}

/** Day 50: a learned conclusion the user removed; one statement, so concurrent removals all stick */
export async function rejectLearnedKey(profileId: string, key: string): Promise<void> {
  await db
    .update(profilesTable)
    .set({ learnedRejectedKeys: sql`array_append(array_remove(${profilesTable.learnedRejectedKeys}, ${key}), ${key})` })
    .where(eq(profilesTable.id, profileId));
}

/** Drafts written since a moment, archived (declined) ones included: what not to repeat */
export async function recentDraftSources(profileId: string, since: Date) {
  return db
    .select({ topic: contentDraftsTable.topic, sourceTrendId: contentDraftsTable.sourceTrendId })
    .from(contentDraftsTable)
    .where(and(eq(contentDraftsTable.profileId, profileId), gte(contentDraftsTable.createdAt, since)))
    .limit(100);
}

/** AI spend on these operations since a moment (a preparation's own cost) */
export async function aiCostForOperationsSince(profileId: string, since: Date, operations: AiOperation[]): Promise<number> {
  const [row] = await db
    .select({ usd: sql<number>`(coalesce(sum(coalesce(${aiUsageTable.costMicros}, round((${aiUsageTable.costUsd} * 1000000)::numeric)::bigint)), 0) / 1000000.0)::float8` })
    .from(aiUsageTable)
    .where(and(eq(aiUsageTable.profileId, profileId), gte(aiUsageTable.createdAt, since), inArray(aiUsageTable.operation, operations)));
  return Number(row?.usd ?? 0);
}

/** A preparation slot that didn't spend anything is given back (the next tick may use it) */
export async function releasePreparationSlot(id: string): Promise<void> {
  await db.delete(inboxPreparationsTable).where(eq(inboxPreparationsTable.id, id));
}

/**
 * Reserves `usd` of the month's automatic allowance, atomically: one
 * statement that only succeeds while the total stays within `capUsd`.
 * False: the reservation would pass the cap, so nothing may be spent.
 */
export async function reserveAutoSpend(profileId: string, month: string, usd: number, capUsd: number): Promise<boolean> {
  // Day 47.1: decided in integer micro-USD (the reservation rounded up, the cap down); committedUsd follows for rollback
  const amount = Math.ceil(usd * 1_000_000 - 1e-6);
  const cap = Math.floor(capUsd * 1_000_000 + 1e-6);
  const t = inboxAutoBudgetsTable;
  const result = await db.execute(sql`
    insert into ${t} ("profileId", "month", "committedMicros", "committedUsd")
    select ${profileId}::uuid, ${month}::date, ${amount}::bigint, ${amount}::bigint / 1000000.0
    where ${amount}::bigint <= ${cap}::bigint
    on conflict ("profileId", "month") do update
      set "committedMicros" = ${t}."committedMicros" + excluded."committedMicros",
          "committedUsd" = (${t}."committedMicros" + excluded."committedMicros") / 1000000.0,
          "updatedAt" = now()
      where ${t}."committedMicros" + excluded."committedMicros" <= ${cap}::bigint
    returning "id"
  `);
  return result.rows.length > 0;
}

/** Replaces a reservation with what the call actually cost (recorded usage) */
export async function settleAutoSpend(profileId: string, month: string, deltaUsd: number): Promise<void> {
  const delta = Math.round(deltaUsd * 1_000_000);
  const t = inboxAutoBudgetsTable;
  await db
    .update(t)
    .set({
      committedMicros: sql`greatest(0, ${t.committedMicros} + ${delta}::bigint)`,
      committedUsd: sql`greatest(0, ${t.committedMicros} + ${delta}::bigint) / 1000000.0`,
    })
    .where(and(eq(t.profileId, profileId), eq(t.month, month)));
}

/** What automatic preparation committed this month, USD */
export async function autoSpend(profileId: string, month: string): Promise<number> {
  const t = inboxAutoBudgetsTable;
  const [row] = await db
    .select({ micros: t.committedMicros })
    .from(t)
    .where(and(eq(t.profileId, profileId), eq(t.month, month)))
    .limit(1);
  return (row?.micros ?? 0) / 1_000_000;
}

/** Kinds of prepared work the user approved since a moment (their local midnight) */
export async function approvedTypesSince(profileId: string, since: Date): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ type: inboxDecisionsTable.itemType })
    .from(inboxDecisionsTable)
    .where(and(eq(inboxDecisionsTable.profileId, profileId), eq(inboxDecisionsTable.decision, "approved"), gte(inboxDecisionsTable.updatedAt, since)));
  return new Set(rows.map((r) => r.type));
}
