import "server-only";

import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, notInArray, or, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import db from "@/db";
import {
  discoveryTopicsTable,
  opportunitiesTable,
  scanJobsTable,
  type ScoutCandidate,
  scoutCandidatesTable,
  scoutRunsTable,
  type Trend,
  trendSnapshotsTable,
  trendsTable,
  watchlistAccountsTable,
} from "@/db/schema";
import type { DayCoverage, SnapshotValues } from "@/lib/trends/history";
import { type Ranked, rankTrends } from "@/lib/trends/lifecycle";
import type { TrendStatus } from "@/lib/trends/types";

// Day 29 Trend Scout. Every query is scoped by profileId.

/** Scored, relevant candidates of the observation period: the only input of trend detection */
export async function getTrendCandidates(profileId: string, since: Date): Promise<ScoutCandidate[]> {
  return db
    .select()
    .from(scoutCandidatesTable)
    .where(
      and(
        eq(scoutCandidatesTable.profileId, profileId),
        isNotNull(scoutCandidatesTable.scoredAt),
        isNotNull(scoutCandidatesTable.topic),
        isNull(scoutCandidatesTable.rejectedReason),
        isNull(scoutCandidatesTable.contentRemovedAt),
        gte(scoutCandidatesTable.postedAt, since),
      ),
    );
}

/**
 * When this user's completed scans happened: windows are compared only when
 * both were covered. Day 59.1: a window's scans are counted in distinct clock
 * hours (several scans within minutes add no coverage), and the UTC days with
 * a scan since `observedSince` are listed, so a day without one isn't read as
 * a day without posts.
 */
export async function getScanCoverage(profileId: string, windows: { currentStart: Date; previousStart: Date; observedSince?: Date; /** Day 62.5: also count hours since this moment (the UTC day's start) */ dayStart?: Date }) {
  // Day 62.5.1: UTC hours whatever the session's time zone (a +05:30 zone would shift the buckets)
  const hour = sql`date_trunc('hour', ${scoutRunsTable.createdAt} at time zone 'UTC')`;
  const since = (windows.observedSince ?? windows.previousStart).toISOString();
  const dayStart = (windows.dayStart ?? windows.currentStart).toISOString();
  const [row] = await db
    .select({
      first: sql<Date | null>`min(${scoutRunsTable.createdAt})`,
      current: sql<number>`count(distinct ${hour}) filter (where ${scoutRunsTable.createdAt} >= ${windows.currentStart.toISOString()})::int`,
      previous: sql<number>`count(distinct ${hour}) filter (where ${scoutRunsTable.createdAt} >= ${windows.previousStart.toISOString()} and ${scoutRunsTable.createdAt} < ${windows.currentStart.toISOString()})::int`,
      days: sql<string[] | null>`array_agg(distinct to_char(${scoutRunsTable.createdAt} at time zone 'UTC', 'YYYY-MM-DD')) filter (where ${scoutRunsTable.createdAt} >= ${since})`,
      today: sql<number>`count(distinct ${hour}) filter (where ${scoutRunsTable.createdAt} >= ${dayStart})::int`,
    })
    .from(scoutRunsTable)
    // The scan computing trends is still running: it counts as coverage too
    .where(and(eq(scoutRunsTable.profileId, profileId), inArray(scoutRunsTable.status, ["completed", "running"])));
  return {
    collectingSince: row?.first ? new Date(row.first) : null,
    scansInCurrentWindow: row?.current ?? 0,
    scansInPreviousWindow: row?.previous ?? 0,
    scanDays: row?.days ?? [],
    scanHoursToday: row?.today ?? 0,
  };
}

/** Day 62.5: what the user's scans watch now (active accounts + active discovery topics), for snapshot context */
export async function countScanSources(profileId: string): Promise<number> {
  const [[accounts], [topics]] = await Promise.all([
    db.select({ n: count() }).from(watchlistAccountsTable).where(and(eq(watchlistAccountsTable.profileId, profileId), eq(watchlistAccountsTable.isActive, true))),
    db.select({ n: count() }).from(discoveryTopicsTable).where(and(eq(discoveryTopicsTable.profileId, profileId), eq(discoveryTopicsTable.isActive, true))),
  ]);
  return (accounts?.n ?? 0) + (topics?.n ?? 0);
}

/** What a recompute writes: never the user's choices (saved) or the cached insight */
export type TrendValues = Omit<
  typeof trendsTable.$inferInsert,
  "id" | "profileId" | "createdAt" | "updatedAt" | "saved" | "insight" | "insightGeneratedAt" | "insightBasis" | "insightLockedUntil"
>;

/**
 * Replaces the user's trends with a fresh computation: same key → same row
 * (and ID), trends no longer supported by recent posts are removed.
 * Day 62.5: today's snapshot rows go in the same transaction. A later
 * computation the same day replaces a row, an older one never does; rows of
 * past days are never written (each row's day is its computation's day).
 */
export async function replaceTrends(profileId: string, trends: TrendValues[], snapshots: SnapshotValues[] = []): Promise<void> {
  const keys = trends.map((trend) => trend.key);
  const queries: [BatchItem<"pg">, ...BatchItem<"pg">[]] = [
    // Day 62.5.1: one computation per profile at a time (see the snapshot rows below)
    db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`trend_snapshots:${profileId}`}, 0))`),
    // Saved trends stay, even when they go quiet; the user decides when to drop them
    keys.length
      ? db
          .delete(trendsTable)
          .where(and(eq(trendsTable.profileId, profileId), eq(trendsTable.saved, false), notInArray(trendsTable.key, keys)))
      : db.delete(trendsTable).where(and(eq(trendsTable.profileId, profileId), eq(trendsTable.saved, false))),
  ];
  for (const trend of trends) {
    queries.push(
      db
        .insert(trendsTable)
        .values({ ...trend, profileId })
        .onConflictDoUpdate({ target: [trendsTable.profileId, trendsTable.key], set: { ...trend, updatedAt: new Date() } }),
    );
  }
  if (snapshots.length) {
    const t = trendSnapshotsTable;
    const excluded = (column: string) => sql`excluded.${sql.identifier(column)}`;
    const columns = ["label", "memberKeys", "computedAt", "postsOnDay", "postsInWindow", "postsLast24h", "authorCount", "status", "confidence", "comparable", "scanHours", "sourceCount", "lastPostAt", "method"] as const;
    queries.push(
      db
        .insert(t)
        .values(snapshots.map((row) => ({ ...row, profileId })))
        .onConflictDoUpdate({
          target: [t.profileId, t.trendKey, t.day],
          set: Object.fromEntries(columns.map((column) => [column, excluded(column)])),
          setWhere: sql`${t.computedAt} <= excluded."computedAt"`,
        }),
    );
    // Day 62.5.1: a day keeps only its latest computation's rows (at most perProfileDay):
    // trends that dropped out of the top since, and the rows of an older computation
    // that landed late, go. Other days are never touched.
    for (const day of new Set(snapshots.map((row) => row.day))) {
      queries.push(
        db.execute(sql`
          delete from ${t} where ${t.profileId} = ${profileId} and ${t.day} = ${day}
            and ${t.computedAt} < (select max(s2."computedAt") from ${t} s2 where s2."profileId" = ${profileId} and s2."day" = ${day})
        `),
      );
    }
  }
  // One transaction: readers never see a half-replaced set
  await db.batch(queries);
}

export type TrendFilters = { topicId?: string; minRelevance?: number; status?: TrendStatus; recentHours?: number; saved?: boolean };

export async function getTrends(profileId: string, filters: TrendFilters, now = new Date()): Promise<Trend[]> {
  const conditions = [eq(trendsTable.profileId, profileId)];
  if (filters.topicId) conditions.push(eq(trendsTable.discoveryTopicId, filters.topicId));
  if (filters.minRelevance) conditions.push(gte(trendsTable.relevance, filters.minRelevance));
  if (filters.status) conditions.push(eq(trendsTable.status, filters.status));
  if (filters.recentHours) conditions.push(gte(trendsTable.lastPostAt, new Date(now.getTime() - filters.recentHours * 3_600_000)));
  if (filters.saved) conditions.push(eq(trendsTable.saved, true));
  return db
    .select()
    .from(trendsTable)
    .where(and(...conditions))
    // Worth your attention first: opportunity, then overall trend strength
    .orderBy(desc(trendsTable.opportunityScore), desc(trendsTable.score), desc(trendsTable.lastPostAt));
}

/**
 * Day 59.1: all of the user's trends with their lifecycle and live score at
 * `now`, in recommendation order (lib/trends/lifecycle rankTrends). The one
 * reading Studio, Home, the Daily Mission, Autopilot and the growth strategy
 * share. A user has tens of trends at most: all of them are read.
 */
export async function getRankedTrends(profileId: string, now = new Date()): Promise<Ranked<Trend>[]> {
  return rankTrends(await db.select().from(trendsTable).where(eq(trendsTable.profileId, profileId)), now);
}

export async function getTrend(profileId: string, id: string): Promise<Trend | undefined> {
  const [row] = await db.select().from(trendsTable).where(and(eq(trendsTable.id, id), eq(trendsTable.profileId, profileId)));
  return row;
}

/** The representative posts, with the opportunity each became (if any) */
export async function getTrendPosts(profileId: string, candidateIds: string[]) {
  if (candidateIds.length === 0) return [];
  const candidates = await db
    .select()
    .from(scoutCandidatesTable)
    // Day 40.1: removed posts are neither shown nor sent to the AI
    .where(and(eq(scoutCandidatesTable.profileId, profileId), inArray(scoutCandidatesTable.id, candidateIds), isNull(scoutCandidatesTable.contentRemovedAt)))
    .orderBy(desc(scoutCandidatesTable.score), asc(scoutCandidatesTable.postedAt));
  const opportunities = await db
    .select({ id: opportunitiesTable.id, platformPostId: opportunitiesTable.platformPostId })
    .from(opportunitiesTable)
    .where(
      and(
        eq(opportunitiesTable.profileId, profileId),
        inArray(
          opportunitiesTable.platformPostId,
          candidates.map((candidate) => candidate.platformPostId),
        ),
      ),
    );
  const byPost = new Map(opportunities.map((item) => [item.platformPostId, item.id]));
  return candidates.map((candidate) => ({ candidate, opportunityId: byPost.get(candidate.platformPostId) ?? null }));
}

/**
 * Day 59: the open opportunities (new or saved) among each trend's
 * representative posts, best scored first. One query for any number of
 * trends; everything scoped to this profile.
 */
export async function getTrendOpenings(
  profileId: string,
  trends: Pick<Trend, "id" | "representativeCandidateIds">[],
): Promise<Map<string, { opportunityId: string; postedAt: Date | null }[]>> {
  const byTrend = new Map<string, { opportunityId: string; postedAt: Date | null }[]>();
  const candidateIds = [...new Set(trends.flatMap((trend) => trend.representativeCandidateIds))];
  if (candidateIds.length === 0) return byTrend;
  const rows = await db
    .select({ candidateId: scoutCandidatesTable.id, opportunityId: opportunitiesTable.id, postedAt: opportunitiesTable.postedAt })
    .from(scoutCandidatesTable)
    .innerJoin(
      opportunitiesTable,
      and(eq(opportunitiesTable.profileId, scoutCandidatesTable.profileId), eq(opportunitiesTable.platformPostId, scoutCandidatesTable.platformPostId)),
    )
    .where(
      and(
        eq(scoutCandidatesTable.profileId, profileId),
        inArray(scoutCandidatesTable.id, candidateIds),
        isNull(scoutCandidatesTable.contentRemovedAt),
        inArray(opportunitiesTable.status, ["new", "saved"]),
      ),
    )
    .orderBy(desc(opportunitiesTable.score), asc(opportunitiesTable.id));
  for (const trend of trends) {
    const own = new Set(trend.representativeCandidateIds);
    const seen = new Set<string>();
    const openings = rows.filter((row) => own.has(row.candidateId) && !seen.has(row.opportunityId) && seen.add(row.opportunityId));
    if (openings.length) byTrend.set(trend.id, openings.map(({ opportunityId, postedAt }) => ({ opportunityId, postedAt })));
  }
  return byTrend;
}

/** Posts (by X ID) that are opportunities the user can still act on */
export async function getOpenOpportunityPostIds(profileId: string, platformPostIds: string[]): Promise<Set<string>> {
  if (platformPostIds.length === 0) return new Set();
  const rows = await db
    .select({ platformPostId: opportunitiesTable.platformPostId })
    .from(opportunitiesTable)
    .where(
      and(
        eq(opportunitiesTable.profileId, profileId),
        inArray(opportunitiesTable.platformPostId, platformPostIds),
        inArray(opportunitiesTable.status, ["new", "saved"]),
      ),
    );
  return new Set(rows.map((row) => row.platformPostId));
}

export async function setTrendSaved(profileId: string, id: string, saved: boolean): Promise<boolean> {
  const rows = await db
    .update(trendsTable)
    .set({ saved })
    .where(and(eq(trendsTable.id, id), eq(trendsTable.profileId, profileId)))
    .returning({ id: trendsTable.id });
  return rows.length > 0;
}

/** Takes the trend's generation lock; false when another generation is running */
export async function lockTrendInsight(profileId: string, id: string, seconds: number): Promise<boolean> {
  const rows = await db
    .update(trendsTable)
    .set({ insightLockedUntil: new Date(Date.now() + seconds * 1000) })
    .where(
      and(
        eq(trendsTable.id, id),
        eq(trendsTable.profileId, profileId),
        sql`(${trendsTable.insightLockedUntil} is null or ${trendsTable.insightLockedUntil} < now())`,
      ),
    )
    .returning({ id: trendsTable.id });
  return rows.length > 0;
}

export async function saveTrendInsight(
  profileId: string,
  id: string,
  insight: NonNullable<Trend["insight"]>,
  basis: NonNullable<Trend["insightBasis"]>,
): Promise<void> {
  await db
    .update(trendsTable)
    .set({ insight, insightBasis: basis, insightGeneratedAt: new Date(), insightLockedUntil: null })
    .where(and(eq(trendsTable.id, id), eq(trendsTable.profileId, profileId)));
}

export async function unlockTrendInsight(profileId: string, id: string): Promise<void> {
  await db
    .update(trendsTable)
    .set({ insightLockedUntil: null })
    .where(and(eq(trendsTable.id, id), eq(trendsTable.profileId, profileId)));
}

// ---- Day 62.5 trend history ---------------------------------------------------------------

/**
 * One trend's snapshots and the user's scan coverage per UTC day since
 * `sinceDay` (YYYY-MM-DD). Snapshots follow the trend by key, or by a member
 * label it shares with the trend's latest row (a trend whose key changed).
 */
export async function getTrendHistoryRows(profileId: string, trendKey: string, sinceDay: string) {
  const since = `${sinceDay}T00:00:00.000Z`;
  const t = trendSnapshotsTable;
  const runDay = sql<string>`to_char(${scoutRunsTable.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`;
  const jobDay = sql<string>`to_char(${scanJobsTable.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`;
  const [snapshots, runs, jobs, [first]] = await Promise.all([
    db
      .select({ trendKey: t.trendKey, day: t.day, postsOnDay: t.postsOnDay, computedAt: t.computedAt, method: t.method })
      .from(t)
      .where(
        and(
          eq(t.profileId, profileId),
          gte(t.day, sinceDay),
          or(
            eq(t.trendKey, trendKey),
            // Hand-qualified: the subquery reads the same table
            sql`"trend_snapshots"."memberKeys" && coalesce((select s2."memberKeys" from "trend_snapshots" s2 where s2."profileId" = ${profileId} and s2."trendKey" = ${trendKey} order by s2."day" desc limit 1), array[${trendKey}]::text[])`,
          ),
        ),
      ),
    db
      .select({
        day: runDay,
        scanHours: sql<number>`count(distinct date_trunc('hour', ${scoutRunsTable.createdAt} at time zone 'UTC')) filter (where ${scoutRunsTable.status} in ('completed', 'running'))::int`,
        failedRuns: sql<number>`count(*) filter (where ${scoutRunsTable.status} = 'failed')::int`,
        limitedRuns: sql<number>`count(*) filter (where ${scoutRunsTable.status} = 'completed' and (${scoutRunsTable.stats} -> 'xApi' ->> 'stoppedReason' is not null or ${scoutRunsTable.stats} -> 'scoring' ->> 'skippedReason' is not null))::int`,
      })
      .from(scoutRunsTable)
      .where(and(eq(scoutRunsTable.profileId, profileId), gte(scoutRunsTable.createdAt, new Date(since))))
      .groupBy(runDay),
    db
      .select({ day: jobDay, budgetSkips: sql<number>`count(*)::int` })
      .from(scanJobsTable)
      .where(and(eq(scanJobsTable.profileId, profileId), eq(scanJobsTable.status, "skipped"), sql`${scanJobsTable.skipReason} like '%budget%'`, gte(scanJobsTable.createdAt, new Date(since))))
      .groupBy(jobDay),
    db
      .select({ at: sql<Date | null>`min(${scoutRunsTable.createdAt})` })
      .from(scoutRunsTable)
      .where(and(eq(scoutRunsTable.profileId, profileId), inArray(scoutRunsTable.status, ["completed", "running"]))),
  ]);
  const skips = new Map(jobs.map((row) => [row.day, row.budgetSkips]));
  const days = new Set([...runs.map((row) => row.day), ...skips.keys()]);
  const coverage: DayCoverage[] = [...days].map((day) => {
    const run = runs.find((row) => row.day === day);
    return { day, scanHours: run?.scanHours ?? 0, failedRuns: run?.failedRuns ?? 0, limitedRuns: run?.limitedRuns ?? 0, budgetSkips: skips.get(day) ?? 0 };
  });
  return { snapshots, coverage, collectingSince: first?.at ? new Date(first.at) : null };
}

/** Day 62.5: snapshot rows of days before `beforeDay` (YYYY-MM-DD), a bounded batch per pass */
export async function deleteExpiredTrendSnapshots(beforeDay: string, batch: number): Promise<number> {
  const t = trendSnapshotsTable;
  const result = await db.execute(sql`
    delete from ${t} where ctid in (
      select s.ctid from ${t} s where s."day" < ${beforeDay}::date limit ${batch}
    )
  `);
  return result.rowCount ?? 0;
}
