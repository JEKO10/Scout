import "server-only";

import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, type SQL, sql } from "drizzle-orm";

import db from "@/db";
import {
  analyticsEventsTable,
  automationItemsTable,
  growthPeersTable,
  importedPostsTable,
  leadsTable,
  opportunitiesTable,
  peerPostStatsTable,
  postsTable,
  scoutCandidatesTable,
  trendSnapshotsTable,
  trendsTable,
  type XComplianceJob,
  xComplianceJobsTable,
  xPostsTable,
} from "@/db/schema";
import { isMissingSchemaError } from "@/db/schemaErrors";
import type { THIRD_PARTY_RETENTION_DAYS } from "@/lib/compliance/retention";
import { normalizeLabel, OBSERVATION_DAYS } from "@/lib/trends/detect";
import { TREND_HISTORY } from "@/lib/trends/history";

/**
 * Day 62.1: a lead's Day 62 assessment keeps words copied from the post;
 * they go with the post. The kind of signal and the approach (no post text)
 * stay, so history and counts don't change.
 */
function withoutStatedQuotes() {
  return sql`case when ${leadsTable.scoreBreakdown} ? 'assessment'
    then jsonb_set(${leadsTable.scoreBreakdown}, '{assessment,stated}', '{"problem":null,"request":null,"currentSolution":null,"constraints":[]}'::jsonb)
    else ${leadsTable.scoreBreakdown} end`;
}

// Day 40.1 X content compliance. Removing content keeps the post ID, link
// and the user's own data around it (status, notes, their reply); it clears
// the third-party text and the AI text written about it.

export type RemovalReason = "deleted" | "protected" | "suspended" | "deactivated" | "edited" | "request" | "retention";

export type RemovalCounts = {
  cache: number;
  candidates: number;
  opportunities: number;
  leads: number;
  imported: number;
  snippets: number;
  /** The user's own posts */
  ownPosts?: number;
  peerBios?: number;
  /** Day 51: derived numbers of removed competitor posts */
  peerStats?: number;
  trendTexts?: number;
  /** Day 62.5.1: daily trend history rows the removed posts may have been counted in */
  trendSnapshots?: number;
};

const DAY = 86_400_000;

/**
 * Removes stored content of these posts (by post ID) or of everything these
 * authors posted (by X user ID), in every user's data and the shared cache.
 */
export async function removeXContent(
  target: { postIds?: string[]; authorIds?: string[] },
  reason: RemovalReason,
  now = new Date(),
): Promise<RemovalCounts> {
  const postIds = [...new Set(target.postIds ?? [])];
  const authorIds = [...new Set(target.authorIds ?? [])];
  const counts: RemovalCounts = { cache: 0, candidates: 0, opportunities: 0, leads: 0, imported: 0, snippets: 0 };
  if (postIds.length === 0 && authorIds.length === 0) return counts;

  const match = (postCol: typeof xPostsTable.platformPostId, authorCol: typeof xPostsTable.authorPlatformUserId | null) =>
    sql`(${postIds.length ? inArray(postCol, postIds) : sql`false`} or ${authorCol && authorIds.length ? inArray(authorCol, authorIds) : sql`false`})`;
  const removed = { contentRemovedAt: now, contentRemovedReason: reason };

  // Day 62.5.1: first, and found from every matching candidate (already cleared ones too), so a
  // failure anywhere below leaves what a retry needs: the job applies the same IDs again.
  // Retention only expires text Scout kept long enough; the post still exists on X.
  if (reason !== "retention") {
    counts.trendSnapshots = await removeTrendSnapshotsOf(match(scoutCandidatesTable.platformPostId as never, scoutCandidatesTable.authorPlatformUserId as never), now);
  }

  counts.cache = (
    await db
      .delete(xPostsTable)
      .where(match(xPostsTable.platformPostId, xPostsTable.authorPlatformUserId))
      .returning({ id: xPostsTable.platformPostId })
  ).length;
  // Imported posts carry no author ID: by post ID only
  if (postIds.length) {
    counts.imported = (await db.delete(importedPostsTable).where(inArray(importedPostsTable.platformPostId, postIds)).returning({ id: importedPostsTable.id })).length;
  }
  const candidates = await db
    .update(scoutCandidatesTable)
    .set({ content: "", reason: null, suggestedAngle: null, ...removed })
    .where(and(isNull(scoutCandidatesTable.contentRemovedAt), match(scoutCandidatesTable.platformPostId as never, scoutCandidatesTable.authorPlatformUserId as never)))
    .returning({ id: scoutCandidatesTable.id });
  counts.candidates = candidates.length;
  const opportunities = await db
    .update(opportunitiesTable)
    .set({ content: "", reason: null, suggestedAngle: null, ...removed })
    .where(and(isNull(opportunitiesTable.contentRemovedAt), match(opportunitiesTable.platformPostId as never, opportunitiesTable.authorPlatformUserId as never)))
    .returning({ id: opportunitiesTable.id });
  const leads = await db
    .update(leadsTable)
    .set({ content: "", evidence: "", reason: "", scoreBreakdown: withoutStatedQuotes(), ...removed })
    .where(and(isNull(leadsTable.contentRemovedAt), match(leadsTable.platformPostId as never, leadsTable.authorPlatformUserId as never)))
    .returning({ id: leadsTable.id });
  counts.opportunities = opportunities.length;
  counts.leads = leads.length;
  counts.snippets = await clearSnippets([...opportunities, ...leads].map((row) => row.id));
  // The user's own posts (posts table has no author column: by post ID)
  if (postIds.length) {
    counts.ownPosts = (
      await db
        .update(postsTable)
        .set({ content: "", unavailableAt: now })
        .where(and(inArray(postsTable.platformPostId, postIds), sql`${postsTable.content} <> ''`))
        .returning({ id: postsTable.id })
    ).length;
  }
  // Accounts the user compares with: an author removed from X keeps only its handle and counts
  if (authorIds.length) {
    counts.peerBios = (
      await db
        .update(growthPeersTable)
        .set({ bio: null, displayName: null })
        .where(and(inArray(growthPeersTable.platformUserId, authorIds), isNotNull(growthPeersTable.bio)))
        .returning({ id: growthPeersTable.id })
    ).length;
  }
  // Day 51: derived numbers of removed competitor posts go too, so they're never shown as a "top post"
  counts.peerStats = (
    await db
      .delete(peerPostStatsTable)
      .where(
        sql`(${postIds.length ? inArray(peerPostStatsTable.platformPostId, postIds) : sql`false`} or ${
          authorIds.length ? inArray(peerPostStatsTable.peerId, db.select({ id: growthPeersTable.id }).from(growthPeersTable).where(inArray(growthPeersTable.platformUserId, authorIds))) : sql`false`
        })`,
      )
      .returning({ id: peerPostStatsTable.platformPostId })
  ).length;
  counts.trendTexts = await clearTrendTexts(candidates.map((row) => row.id));
  return counts;
}

/**
 * Day 62.5.1: X's terms count copies and derivative works of a post as X
 * Content, and don't say whether counts derived from it may outlive it. So,
 * conservatively, a removed post takes with it every daily history row it
 * may have been counted in: the user's trends whose labels include the
 * post's topic, on each day it was inside the observation window. Snapshots
 * hold no post IDs; the candidate row (profile, topic, posting time) says
 * where it could be. Candidate rows are never deleted while their history
 * can exist (only with the account), and their topic never changes after
 * scoring. Rows written with another detection method (other member keys)
 * can't be matched by label: in the window they all go. Idempotent: a retry
 * finds nothing left to remove. Days with nothing left show as "not recorded".
 */
async function removeTrendSnapshotsOf(matches: SQL, now: Date): Promise<number> {
  const since = new Date(now.getTime() - (TREND_HISTORY.retentionDays + OBSERVATION_DAYS + 1) * DAY);
  const rows = await db
    .select({ profileId: scoutCandidatesTable.profileId, topic: scoutCandidatesTable.topic, postedAt: scoutCandidatesTable.postedAt })
    .from(scoutCandidatesTable)
    // Only scored candidates with a topic ever enter a trend (getTrendCandidates)
    .where(and(matches, isNotNull(scoutCandidatesTable.topic), gte(scoutCandidatesTable.postedAt, since)));
  const day = (time: number) => new Date(time).toISOString().slice(0, 10);
  const targets = rows.flatMap((row) =>
    row.topic
      ? [{ profileId: row.profileId, key: normalizeLabel(row.topic), from: day(row.postedAt.getTime()), to: day(row.postedAt.getTime() + OBSERVATION_DAYS * DAY) }]
      : [],
  );
  if (targets.length === 0) return 0;
  const t = trendSnapshotsTable;
  try {
    const result = await db.execute(sql`
      delete from ${t} s using jsonb_to_recordset(${JSON.stringify(targets)}::jsonb) as v("profileId" uuid, "key" text, "from" date, "to" date)
      where s."profileId" = v."profileId" and s."day" between v."from" and v."to"
        and (s."memberKeys" @> array[v."key"] or s."method" <> ${TREND_HISTORY.method})
    `);
    return result.rowCount ?? 0;
  } catch (error) {
    // Before the snapshot migration there is nothing to remove; the rest of the removal still counts
    if (isMissingSchemaError(error)) return 0;
    throw error;
  }
}

/** Trend texts written from these posts (summary, reasons, AI insight); counts and labels stay */
async function clearTrendTexts(candidateIds: string[]): Promise<number> {
  if (candidateIds.length === 0) return 0;
  const ids = sql`array[${sql.join(candidateIds.map((id) => sql`${id}`), sql`, `)}]::uuid[]`;
  const rows = await db
    .update(trendsTable)
    .set({ summary: null, why: null, insight: null, insightBasis: null, insightGeneratedAt: null })
    .where(
      sql`(${trendsTable.representativeCandidateIds} && ${ids} or coalesce(${trendsTable.insightBasis}->'candidateIds', '[]'::jsonb) ?| ${ids}::text[])`,
    )
    .returning({ id: trendsTable.id });
  return rows.length;
}

/** Notification and review-item snippets of removed posts */
async function clearSnippets(entityIds: string[]): Promise<number> {
  if (entityIds.length === 0) return 0;
  const rows = await db
    .update(automationItemsTable)
    .set({ body: null })
    .where(and(inArray(automationItemsTable.entityId, entityIds), isNotNull(automationItemsTable.body)))
    .returning({ id: automationItemsTable.id });
  return rows.length;
}

/**
 * Retention: removes third-party text older than Scout keeps it, in bounded
 * batches (each pass at most `batch` rows per table; the next tick continues).
 */
export async function expireThirdPartyContent(days: typeof THIRD_PARTY_RETENTION_DAYS, now: Date, batch: number): Promise<RemovalCounts> {
  const before = (d: number) => new Date(now.getTime() - d * DAY);
  const removed = { contentRemovedAt: now, contentRemovedReason: "retention" as const };

  const candidates = await db
    .update(scoutCandidatesTable)
    .set({ content: "", reason: null, suggestedAngle: null, ...removed })
    .where(
      inArray(
        scoutCandidatesTable.id,
        db
          .select({ id: scoutCandidatesTable.id })
          .from(scoutCandidatesTable)
          .where(and(isNull(scoutCandidatesTable.contentRemovedAt), lt(scoutCandidatesTable.postedAt, before(days.candidates))))
          .limit(batch),
      ),
    )
    .returning({ id: scoutCandidatesTable.id });
  const opportunities = await db
    .update(opportunitiesTable)
    .set({ content: "", reason: null, suggestedAngle: null, ...removed })
    .where(
      inArray(
        opportunitiesTable.id,
        db
          .select({ id: opportunitiesTable.id })
          .from(opportunitiesTable)
          .where(and(isNull(opportunitiesTable.contentRemovedAt), lt(sql`coalesce(${opportunitiesTable.postedAt}, ${opportunitiesTable.createdAt})`, before(days.opportunities))))
          .limit(batch),
      ),
    )
    .returning({ id: opportunitiesTable.id });
  const leads = await db
    .update(leadsTable)
    .set({ content: "", evidence: "", reason: "", scoreBreakdown: withoutStatedQuotes(), ...removed })
    .where(
      inArray(
        leadsTable.id,
        db
          .select({ id: leadsTable.id })
          .from(leadsTable)
          .where(and(isNull(leadsTable.contentRemovedAt), lt(leadsTable.postedAt, before(days.leads))))
          .limit(batch),
      ),
    )
    .returning({ id: leadsTable.id });
  const imported = await db
    .delete(importedPostsTable)
    .where(
      inArray(
        importedPostsTable.id,
        db.select({ id: importedPostsTable.id }).from(importedPostsTable).where(lt(importedPostsTable.postedAt, before(days.imported))).limit(batch),
      ),
    )
    .returning({ id: importedPostsTable.id });
  // Snippets of posts in automation items, after their own window
  const snippets = await db
    .update(automationItemsTable)
    .set({ body: null })
    .where(
      inArray(
        automationItemsTable.id,
        db
          .select({ id: automationItemsTable.id })
          .from(automationItemsTable)
          .where(
            and(
              isNotNull(automationItemsTable.body),
              inArray(automationItemsTable.entityType, ["opportunity", "lead", "trend"]),
              lt(automationItemsTable.createdAt, before(days.automationSnippets)),
            ),
          )
          .limit(batch),
      ),
    )
    .returning({ id: automationItemsTable.id });
  const peerBios = await db
    .update(growthPeersTable)
    .set({ bio: null })
    .where(
      inArray(
        growthPeersTable.id,
        db
          .select({ id: growthPeersTable.id })
          .from(growthPeersTable)
          .where(and(isNotNull(growthPeersTable.bio), lt(sql`coalesce(${growthPeersTable.lastRefreshedAt}, ${growthPeersTable.lookedUpAt})`, before(days.peerBios))))
          .limit(batch),
      ),
    )
    .returning({ id: growthPeersTable.id });
  const trendTexts = await db
    .update(trendsTable)
    .set({ summary: null, why: null, insight: null, insightBasis: null, insightGeneratedAt: null })
    .where(
      inArray(
        trendsTable.id,
        db
          .select({ id: trendsTable.id })
          .from(trendsTable)
          .where(
            and(
              lt(trendsTable.lastPostAt, before(days.trendTexts)),
              sql`(${trendsTable.summary} is not null or ${trendsTable.why} is not null or ${trendsTable.insight} is not null)`,
            ),
          )
          .limit(batch),
      ),
    )
    .returning({ id: trendsTable.id });
  return {
    cache: 0,
    candidates: candidates.length,
    opportunities: opportunities.length,
    leads: leads.length,
    imported: imported.length,
    snippets: snippets.length,
    peerBios: peerBios.length,
    trendTexts: trendTexts.length,
  };
}

/** Analytics events older than `days` (bounded) */
export async function deleteOldAnalyticsEvents(days: number, now: Date, batch: number): Promise<number> {
  const rows = await db
    .delete(analyticsEventsTable)
    .where(
      inArray(
        analyticsEventsTable.id,
        db
          .select({ id: analyticsEventsTable.id })
          .from(analyticsEventsTable)
          .where(lt(analyticsEventsTable.createdAt, new Date(now.getTime() - days * DAY)))
          .limit(batch),
      ),
    )
    .returning({ id: analyticsEventsTable.id });
  return rows.length;
}

// ---- Batch compliance jobs ----------------------------------------------------------

/** IDs of posts (or their authors) whose content Scout still stores, for a compliance job */
export async function storedXIds(type: "tweets" | "users", limit: number): Promise<string[]> {
  const result =
    type === "tweets"
      ? await db.execute<{ id: string }>(sql`
          select id from (
            select "platformPostId" as id from ${xPostsTable}
            union select "platformPostId" from ${scoutCandidatesTable} where "contentRemovedAt" is null
            union select "platformPostId" from ${opportunitiesTable} where "contentRemovedAt" is null
            union select "platformPostId" from ${leadsTable} where "contentRemovedAt" is null
            union select "platformPostId" from ${postsTable} where "unavailableAt" is null
          ) ids where id ~ '^[0-9]+$' limit ${limit}
        `)
      : await db.execute<{ id: string }>(sql`
          select id from (
            select "authorPlatformUserId" as id from ${xPostsTable}
            union select "authorPlatformUserId" from ${scoutCandidatesTable} where "contentRemovedAt" is null
            union select "authorPlatformUserId" from ${opportunitiesTable} where "contentRemovedAt" is null
            union select "authorPlatformUserId" from ${leadsTable} where "contentRemovedAt" is null
            union select "platformUserId" from ${growthPeersTable} where "bio" is not null
          ) ids where id ~ '^[0-9]+$' limit ${limit}
        `);
  return result.rows.map((row) => String(row.id));
}

export async function latestComplianceJob(type: "tweets" | "users"): Promise<XComplianceJob | undefined> {
  const [row] = await db.select().from(xComplianceJobsTable).where(eq(xComplianceJobsTable.type, type)).orderBy(desc(xComplianceJobsTable.createdAt)).limit(1);
  return row;
}

export async function insertComplianceJob(values: Pick<XComplianceJob, "type" | "xJobId" | "status" | "idCount" | "downloadUrl">): Promise<XComplianceJob> {
  const [row] = await db.insert(xComplianceJobsTable).values(values).returning();
  return row;
}

export async function updateComplianceJob(id: string, patch: Partial<Omit<XComplianceJob, "id" | "createdAt">>): Promise<void> {
  await db.update(xComplianceJobsTable).set(patch).where(eq(xComplianceJobsTable.id, id));
}
