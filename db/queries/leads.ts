import "server-only";

import { and, count, desc, eq, gte, inArray, isNotNull, isNull, type SQL, sql } from "drizzle-orm";

import db from "@/db";
import {
  inboxDecisionsTable,
  type Lead,
  leadsTable,
  opportunitiesTable,
  profilesTable,
  type ScoutCandidate,
  scoutCandidatesTable,
} from "@/db/schema";
import { leadScoutEnabled } from "@/lib/features";
import type { ConversationLeadState } from "@/lib/inbox/assemble";
import { type AuthorHistory, DISMISSED_AUTHOR_DAYS, LEAD_TIMING_HOURS } from "@/lib/leads/intent";
import type { LeadIntent, LeadProfile } from "@/lib/leads/types";

// Every read and write is scoped by profileId: a lead is only ever its owner's.

/**
 * Day 62: lib/leads/intent isActionable in SQL, for queries that count or
 * pick leads (Home, Autopilot, Growth Strategy): high intent, a post at
 * most 7 days old at `now`, still held, not solved, and an approach that
 * means reaching out. A lead from before Day 62 has no assessment: only its
 * intent and timing count. Tests check both agree.
 */
export function actionableLeadSql(now: Date): SQL {
  const oldest = new Date(now.getTime() - LEAD_TIMING_HOURS.aging * 3_600_000);
  return sql`(${leadsTable.intent} = 'high'
    and ${leadsTable.contentRemovedAt} is null
    and ${leadsTable.postedAt} >= ${oldest}
    and ${leadsTable.postedAt} <= ${new Date(now.getTime() + 5 * 60_000)}
    and coalesce((${leadsTable.scoreBreakdown} -> 'assessment' ->> 'resolved')::boolean, false) = false
    and coalesce(${leadsTable.scoreBreakdown} -> 'assessment' ->> 'approach', '') not in ('monitor', 'do_not_engage'))`;
}

/**
 * Day 62: for each author on a page, what the user already did with them.
 * One query; matched on X's account id only (never on a handle or a name,
 * which can change or collide).
 */
export async function authorHistory(profileId: string, leads: Pick<Lead, "id" | "authorPlatformUserId">[], now = new Date()): Promise<Map<string, AuthorHistory>> {
  const authors = [...new Set(leads.map((l) => l.authorPlatformUserId).filter((a): a is string => Boolean(a)))];
  const result = new Map<string, AuthorHistory>();
  if (authors.length === 0) return result;
  const rows = await db
    .select({
      id: leadsTable.id,
      author: leadsTable.authorPlatformUserId,
      saved: leadsTable.saved,
      status: leadsTable.status,
      // Qualified by hand: in a select list Drizzle renders columns unqualified, and a bare "id" here would be the decision's
      dismissedAt: sql<string | null>`(select max(d."createdAt") from ${inboxDecisionsTable} as d where d."profileId" = ${profileId} and d."itemKey" = 'lead:' || "leads"."id" and d."decision" = 'dismissed')`,
    })
    .from(leadsTable)
    .where(and(eq(leadsTable.profileId, profileId), inArray(leadsTable.authorPlatformUserId, authors)));
  for (const lead of leads) {
    if (!lead.authorPlatformUserId) continue;
    const same = rows.filter((r) => r.author === lead.authorPlatformUserId);
    const saved = same.find((r) => r.saved);
    const dismissals = same.filter((r) => r.dismissedAt !== null).map((r) => new Date(r.dismissedAt!).getTime());
    result.set(lead.id, {
      otherLeads: same.filter((r) => r.id !== lead.id).length,
      saved: saved ? { id: saved.id, status: saved.status } : null,
      dismissed: dismissals.length > 0,
      dismissedRecently: dismissals.some((at) => at > now.getTime() - DISMISSED_AUTHOR_DAYS * 86_400_000),
    });
  }
  return result;
}

/**
 * No lead from the same author was dismissed by the user on Home in the
 * last DISMISSED_AUTHOR_DAYS (Day 62: a person the user turned down isn't
 * offered again right away; Day 62.1: not forever either). Uncorrelated:
 * the few recent dismissals are read once, then their authors excluded, so
 * the cost doesn't grow with leads x leads. Safe in a select list too.
 * A lead the user dismissed itself never comes back, whatever its age.
 */
export function noDismissedAuthorSql(profileId: string, now: Date): SQL {
  const since = new Date(now.getTime() - DISMISSED_AUTHOR_DAYS * 86_400_000);
  return sql`(${leadsTable.authorPlatformUserId} is null or ${leadsTable.authorPlatformUserId} not in (
    select earlier."authorPlatformUserId" from ${inboxDecisionsTable} as d
    join ${leadsTable} as earlier on earlier."profileId" = ${profileId}
      and earlier.id = (case when substr(d."itemKey", 6) ~ '^[0-9a-f-]{36}$' then substr(d."itemKey", 6)::uuid end)
    where d."profileId" = ${profileId} and d."decision" = 'dismissed' and left(d."itemKey", 5) = 'lead:'
      and d."createdAt" > ${since} and earlier."authorPlatformUserId" is not null))
    and 'lead:' || ${leadsTable.id}::text not in (
      select d."itemKey" from ${inboxDecisionsTable} as d where d."profileId" = ${profileId} and d."decision" = 'dismissed' and left(d."itemKey", 5) = 'lead:')`;
}

/**
 * Day 63 (Day 62.1's "don't engage" check, generalized): what's already
 * concluded about conversations whose own post is also a lead. Matched on
 * the post itself, so other conversations from the same author are
 * unaffected. The user's decision comes before Lead Scout's advice.
 */
export async function conversationLeadStates(profileId: string, opportunityIds: string[]): Promise<Map<string, ConversationLeadState>> {
  const states = new Map<string, ConversationLeadState>();
  if (opportunityIds.length === 0) return states;
  const assessment = sql`${leadsTable.scoreBreakdown} -> 'assessment'`;
  const rows = await db
    .select({
      id: opportunitiesTable.id,
      state: sql<ConversationLeadState | null>`case
        when exists (select 1 from ${inboxDecisionsTable} as d where d."profileId" = ${profileId} and d."decision" = 'dismissed' and d."itemKey" = 'lead:' || ${leadsTable.id}::text) then 'dismissed'
        when ${leadsTable.saved} or ${leadsTable.status} <> 'new' then 'in_crm'
        when ${assessment} ->> 'approach' = 'do_not_engage' or coalesce((${assessment} ->> 'resolved')::boolean, false) then 'leave_alone'
      end`,
    })
    .from(opportunitiesTable)
    .innerJoin(
      leadsTable,
      and(eq(leadsTable.profileId, profileId), eq(leadsTable.platform, opportunitiesTable.platform), eq(leadsTable.platformPostId, opportunitiesTable.platformPostId)),
    )
    .where(and(eq(opportunitiesTable.profileId, profileId), inArray(opportunitiesTable.id, opportunityIds)));
  for (const row of rows) if (row.state) states.set(row.id, row.state);
  return states;
}

export async function saveLeadProfile(profileId: string, leadProfile: LeadProfile): Promise<void> {
  await db.update(profilesTable).set({ leadProfile }).where(eq(profilesTable.id, profileId));
}

/**
 * Candidates worth a buying-intent check: scored, relevant enough, recent,
 * never checked before. Most relevant first, so a small cap checks the best.
 */
export async function getLeadCandidates(
  profileId: string,
  { minScore, postedAfter, limit }: { minScore: number; postedAfter: Date; limit: number },
): Promise<ScoutCandidate[]> {
  if (limit <= 0) return [];
  return db
    .select()
    .from(scoutCandidatesTable)
    .where(
      and(
        eq(scoutCandidatesTable.profileId, profileId),
        isNull(scoutCandidatesTable.leadCheckedAt),
        isNull(scoutCandidatesTable.rejectedReason),
        // Day 40.1: removed content never goes to the AI
        isNull(scoutCandidatesTable.contentRemovedAt),
        isNotNull(scoutCandidatesTable.scoredAt),
        gte(scoutCandidatesTable.score, minScore),
        gte(scoutCandidatesTable.postedAt, postedAfter),
      ),
    )
    .orderBy(desc(scoutCandidatesTable.score))
    .limit(limit);
}

export async function markCandidatesLeadChecked(profileId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(scoutCandidatesTable)
    .set({ leadCheckedAt: new Date() })
    .where(and(eq(scoutCandidatesTable.profileId, profileId), inArray(scoutCandidatesTable.id, ids)));
}

export type NewLead = Omit<typeof leadsTable.$inferInsert, "id" | "createdAt" | "updatedAt" | "saved">;

/** UNIQUE(profileId, platform, platformPostId): a post is one lead per user */
export async function insertLeads(leads: NewLead[]): Promise<number> {
  if (leads.length === 0) return 0;
  const rows = await db.insert(leadsTable).values(leads).onConflictDoNothing().returning({ id: leadsTable.id });
  return rows.length;
}

export type LeadFilters = { intent?: LeadIntent; minScore?: number; topicId?: string; sinceDays?: number; saved?: boolean };

export async function getLeads(profileId: string, filters: LeadFilters, limit = 50): Promise<Lead[]> {
  const conditions = [eq(leadsTable.profileId, profileId)];
  if (filters.intent) conditions.push(eq(leadsTable.intent, filters.intent));
  if (filters.minScore) conditions.push(gte(leadsTable.score, filters.minScore));
  if (filters.topicId) conditions.push(eq(leadsTable.discoveryTopicId, filters.topicId));
  if (filters.saved) conditions.push(eq(leadsTable.saved, true));
  if (filters.sinceDays) conditions.push(gte(leadsTable.createdAt, new Date(Date.now() - filters.sinceDays * 86_400_000)));
  return db
    .select()
    .from(leadsTable)
    .where(and(...conditions))
    .orderBy(filters.sinceDays ? desc(leadsTable.createdAt) : desc(leadsTable.score), desc(leadsTable.createdAt))
    .limit(limit);
}

export async function getLead(profileId: string, id: string): Promise<Lead | undefined> {
  const [row] = await db
    .select()
    .from(leadsTable)
    .where(and(eq(leadsTable.id, id), eq(leadsTable.profileId, profileId)));
  return row;
}

/** The lead an opportunity came from, if any (for lead-aware reply drafts) */
export async function getLeadByOpportunity(profileId: string, opportunityId: string): Promise<Lead | undefined> {
  // Day 66b1: a reply is written as for any conversation while Lead Scout is off (no lead context in the prompt)
  if (!leadScoutEnabled()) return undefined;
  const [row] = await db
    .select()
    .from(leadsTable)
    .where(and(eq(leadsTable.profileId, profileId), eq(leadsTable.opportunityId, opportunityId)));
  return row;
}

export async function setLeadSaved(profileId: string, id: string, saved: boolean): Promise<boolean> {
  const rows = await db
    .update(leadsTable)
    .set({ saved })
    .where(and(eq(leadsTable.id, id), eq(leadsTable.profileId, profileId)))
    .returning({ id: leadsTable.id });
  return rows.length > 0;
}

/**
 * The opportunity a lead's reply goes through: the existing one for the same
 * post, or a new one built from the lead (the reply flow needs one).
 */
export async function ensureLeadOpportunity(profileId: string, lead: Lead): Promise<string | null> {
  // Day 40.1: no reply to a post Scout no longer holds
  if (lead.contentRemovedAt) return null;
  if (lead.opportunityId) return lead.opportunityId;
  const [existing] = await db
    .select({ id: opportunitiesTable.id })
    .from(opportunitiesTable)
    .where(
      and(
        eq(opportunitiesTable.profileId, profileId),
        eq(opportunitiesTable.platform, lead.platform),
        eq(opportunitiesTable.platformPostId, lead.platformPostId),
      ),
    );
  let opportunityId = existing?.id ?? null;
  if (!opportunityId) {
    const candidate = lead.candidateId
      ? (await db.select().from(scoutCandidatesTable).where(eq(scoutCandidatesTable.id, lead.candidateId)))[0]
      : undefined;
    if (!candidate) return null;
    const [created] = await db
      .insert(opportunitiesTable)
      .values({
        scoutRunId: candidate.runId,
        profileId,
        platform: lead.platform,
        platformPostId: lead.platformPostId,
        postUrl: lead.postUrl,
        authorPlatformUserId: lead.authorPlatformUserId,
        authorHandle: lead.authorHandle,
        content: lead.content,
        score: candidate.score,
        scoreBreakdown: candidate.scoreBreakdown,
        reason: lead.reason,
        suggestedAngle: lead.suggestedAction,
        topic: candidate.topic,
        discoveryTopicId: lead.discoveryTopicId,
        status: "saved",
        postedAt: lead.postedAt,
      })
      .onConflictDoNothing()
      .returning({ id: opportunitiesTable.id });
    opportunityId = created?.id ?? null;
  }
  if (opportunityId) {
    await db
      .update(leadsTable)
      .set({ opportunityId })
      .where(and(eq(leadsTable.id, lead.id), eq(leadsTable.profileId, profileId)));
  }
  return opportunityId;
}

/** The user's lead counts, for the page header */
export async function getLeadCounts(profileId: string) {
  const [row] = await db
    .select({
      total: count(),
      high: sql<number>`count(*) filter (where ${leadsTable.intent} = 'high')::int`,
      saved: sql<number>`count(*) filter (where ${leadsTable.saved})::int`,
    })
    .from(leadsTable)
    .where(eq(leadsTable.profileId, profileId));
  return { total: row?.total ?? 0, high: row?.high ?? 0, saved: row?.saved ?? 0 };
}
