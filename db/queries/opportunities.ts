import "server-only";

import { and, count, desc, eq, gte, inArray, sql } from "drizzle-orm";

import db from "@/db";
import {
  leadsTable,
  opportunitiesTable,
  type Opportunity,
  postsTable,
  repliesTable,
  scoutCandidatesTable,
  type ScoutRun,
  scoutRunsTable,
  socialAccountsTable,
  watchlistAccountsTable,
} from "@/db/schema";
import { leadScoutEnabled } from "@/lib/features";
import { type Engagement, liveScore, rankOpportunities } from "@/lib/opportunities/radar";

/**
 * Everything that belongs to one Scout profile and is needed by the workspace.
 * Keeping the ownership filter here prevents UI code from ever querying data
 * for an arbitrary authenticated user.
 */
export async function getWorkspaceData(profileId: string) {
  const [socialAccounts, posts, watchlist, scoutRuns, opportunities, replies] =
    await Promise.all([
      db
        .select()
        .from(socialAccountsTable)
        .where(eq(socialAccountsTable.profileId, profileId))
        .orderBy(desc(socialAccountsTable.createdAt)),
      db
        .select({ post: postsTable, account: socialAccountsTable })
        .from(postsTable)
        .innerJoin(
          socialAccountsTable,
          eq(postsTable.socialAccountId, socialAccountsTable.id),
        )
        .where(eq(socialAccountsTable.profileId, profileId))
        .orderBy(desc(postsTable.publishedAt)),
      db
        .select()
        .from(watchlistAccountsTable)
        .where(eq(watchlistAccountsTable.profileId, profileId))
        .orderBy(desc(watchlistAccountsTable.createdAt)),
      db
        .select()
        .from(scoutRunsTable)
        .where(eq(scoutRunsTable.profileId, profileId))
        .orderBy(desc(scoutRunsTable.createdAt)),
      db
        .select()
        .from(opportunitiesTable)
        .where(eq(opportunitiesTable.profileId, profileId))
        .orderBy(desc(opportunitiesTable.score), desc(opportunitiesTable.createdAt)),
      db
        .select({ reply: repliesTable, opportunity: opportunitiesTable })
        .from(repliesTable)
        .innerJoin(
          opportunitiesTable,
          eq(repliesTable.opportunityId, opportunitiesTable.id),
        )
        .where(eq(opportunitiesTable.profileId, profileId))
        .orderBy(desc(repliesTable.createdAt)),
    ]);

  return {
    socialAccounts,
    posts,
    watchlist,
    scoutRuns,
    opportunities,
    replies,
  };
}

export type WorkspaceData = Awaited<ReturnType<typeof getWorkspaceData>>;

/**
 * Day 86: what the Overview shows, and no more: it used to load every
 * opportunity, run and reply (getWorkspaceData) to show five, one and none.
 */
export async function getOverviewData(profileId: string) {
  const isNew = and(eq(opportunitiesTable.profileId, profileId), eq(opportunitiesTable.status, "new"));
  const [posts, watchlist, [latestRun], topOpportunities, [{ value: newOpportunities }]] = await Promise.all([
    db
      .select({ post: postsTable, account: socialAccountsTable })
      .from(postsTable)
      .innerJoin(socialAccountsTable, eq(postsTable.socialAccountId, socialAccountsTable.id))
      .where(eq(socialAccountsTable.profileId, profileId))
      .orderBy(desc(postsTable.publishedAt)),
    db.select().from(watchlistAccountsTable).where(eq(watchlistAccountsTable.profileId, profileId)).orderBy(desc(watchlistAccountsTable.createdAt)),
    db.select().from(scoutRunsTable).where(eq(scoutRunsTable.profileId, profileId)).orderBy(desc(scoutRunsTable.createdAt)).limit(1),
    db.select().from(opportunitiesTable).where(isNew).orderBy(desc(opportunitiesTable.score), desc(opportunitiesTable.createdAt)).limit(5),
    db.select({ value: count() }).from(opportunitiesTable).where(isNew),
  ]);
  return { posts, watchlist, latestRun: latestRun as ScoutRun | undefined, topOpportunities, newOpportunities };
}

export type OverviewData = Awaited<ReturnType<typeof getOverviewData>>;

export type NewOpportunity = Omit<
  typeof opportunitiesTable.$inferInsert,
  "id" | "scoutRunId" | "profileId" | "createdAt" | "updatedAt"
>;

/** UNIQUE(profileId, platform, platformPostId): a post surfaces once per user. */
export async function saveOpportunities(
  scoutRunId: string,
  profileId: string,
  opportunities: NewOpportunity[],
): Promise<number> {
  if (opportunities.length === 0) return 0;

  const inserted = await db
    .insert(opportunitiesTable)
    .values(opportunities.map((item) => ({ ...item, scoutRunId, profileId })))
    .onConflictDoNothing({
      target: [
        opportunitiesTable.profileId,
        opportunitiesTable.platform,
        opportunitiesTable.platformPostId,
      ],
    })
    .returning({ id: opportunitiesTable.id });
  return inserted.length;
}

export const OPPORTUNITY_FILTERS = ["all", "new", "saved", "high", "replied"] as const;
export type OpportunityFilter = (typeof OPPORTUNITY_FILTERS)[number];

/**
 * Score a post needs for the "High" filter. Day 58.1: the live score, the one
 * the card shows and the feed is ordered by. The stored score is its upper
 * bound (lib/opportunities/radar.ts liveScore), so the database narrows by
 * the stored score and the code decides by the live one.
 */
export const HIGH_SCORE = 80;

// "all" means everything still in play: new and saved, not dismissed or replied
function filterCondition(filter: OpportunityFilter) {
  const inPlay = inArray(opportunitiesTable.status, ["new", "saved"]);
  switch (filter) {
    case "new":
      return eq(opportunitiesTable.status, "new");
    case "saved":
      return eq(opportunitiesTable.status, "saved");
    case "replied":
      return eq(opportunitiesTable.status, "replied");
    case "high":
      return and(inPlay, gte(opportunitiesTable.score, HIGH_SCORE));
    case "all":
      return inPlay;
  }
}

/**
 * The feed: best first, then newest. Day 58: "best" is the Radar's live score
 * (the stored score with its freshness part recomputed for now, see
 * lib/opportunities/radar.ts), so an old high score doesn't hold the top.
 */
export async function getOpportunities(
  profileId: string,
  filter: OpportunityFilter,
  now = new Date(),
): Promise<Opportunity[]> {
  const rows = await db
    .select()
    .from(opportunitiesTable)
    .where(and(eq(opportunitiesTable.profileId, profileId), filterCondition(filter)))
    .orderBy(desc(opportunitiesTable.score), desc(opportunitiesTable.postedAt));
  const ranked = rankOpportunities(rows, now);
  return filter === "high" ? ranked.filter((o) => liveScore(o, now) >= HIGH_SCORE) : ranked;
}

/**
 * Day 58: stored evidence for the Radar's "why", for this profile's
 * opportunities only: X's counts when Scout read each post (the scan's
 * candidate row) and whether Lead Scout made it a lead. Database reads only.
 */
export async function getRadarContext(
  profileId: string,
  opportunities: Pick<Opportunity, "id" | "scoutRunId" | "platformPostId">[],
): Promise<{ engagement: Map<string, Engagement>; leads: Set<string> }> {
  if (opportunities.length === 0) return { engagement: new Map(), leads: new Set() };
  const postIds = [...new Set(opportunities.map((o) => o.platformPostId))];
  const [candidates, leadRows] = await Promise.all([
    db
      .select({ runId: scoutCandidatesTable.runId, platformPostId: scoutCandidatesTable.platformPostId, metrics: scoutCandidatesTable.metrics })
      .from(scoutCandidatesTable)
      .where(and(eq(scoutCandidatesTable.profileId, profileId), inArray(scoutCandidatesTable.platformPostId, postIds))),
    // Day 66b1: no "possible customer" mark while Lead Scout is off
    leadScoutEnabled()
      ? db
          .select({ opportunityId: leadsTable.opportunityId, platformPostId: leadsTable.platformPostId })
          .from(leadsTable)
          .where(and(eq(leadsTable.profileId, profileId), inArray(leadsTable.platformPostId, postIds)))
      : [],
  ]);
  const key = (runId: string, platformPostId: string) => `${runId}:${platformPostId}`;
  const metricsOf = new Map(candidates.map((c) => [key(c.runId, c.platformPostId), c.metrics]));
  const engagement = new Map<string, Engagement>();
  for (const o of opportunities) {
    const metrics = metricsOf.get(key(o.scoutRunId, o.platformPostId));
    if (metrics) engagement.set(o.id, metrics);
  }
  const leadPosts = new Set(leadRows.map((l) => l.platformPostId));
  const leads = new Set(opportunities.filter((o) => leadPosts.has(o.platformPostId)).map((o) => o.id));
  return { engagement, leads };
}

export async function countOpportunitiesByFilter(
  profileId: string,
  now = new Date(),
): Promise<Record<OpportunityFilter, number>> {
  const inPlay = sql`${opportunitiesTable.status} in ('new', 'saved')`;
  const [[row], highCandidates] = await Promise.all([
    db
      .select({
        all: count(sql`case when ${inPlay} then 1 end`),
        new: count(sql`case when ${opportunitiesTable.status} = 'new' then 1 end`),
        saved: count(sql`case when ${opportunitiesTable.status} = 'saved' then 1 end`),
        replied: count(sql`case when ${opportunitiesTable.status} = 'replied' then 1 end`),
      })
      .from(opportunitiesTable)
      .where(eq(opportunitiesTable.profileId, profileId)),
    // Day 58.1: High counts what the High filter shows (live score), from the rows that can reach it
    db
      .select({ score: opportunitiesTable.score, scoreBreakdown: opportunitiesTable.scoreBreakdown, postedAt: opportunitiesTable.postedAt })
      .from(opportunitiesTable)
      .where(and(eq(opportunitiesTable.profileId, profileId), filterCondition("high"))),
  ]);
  return { ...row, high: highCandidates.filter((o) => liveScore(o, now) >= HIGH_SCORE).length };
}

/** Returns false when the opportunity doesn't belong to this profile. */
export async function setOpportunityStatus(
  profileId: string,
  opportunityId: string,
  status: Opportunity["status"],
): Promise<boolean> {
  const updated = await db
    .update(opportunitiesTable)
    .set({ status })
    .where(
      and(
        eq(opportunitiesTable.id, opportunityId),
        eq(opportunitiesTable.profileId, profileId),
      ),
    )
    .returning({ id: opportunitiesTable.id });
  return updated.length > 0;
}

export async function getOpportunityForProfile(
  profileId: string,
  opportunityId: string,
): Promise<Opportunity | undefined> {
  const [opportunity] = await db
    .select()
    .from(opportunitiesTable)
    .where(
      and(
        eq(opportunitiesTable.id, opportunityId),
        eq(opportunitiesTable.profileId, profileId),
      ),
    )
    .limit(1);
  return opportunity;
}

/**
 * After the user lowers their threshold: recent posts Scout already scored
 * that pass it now join the feed, without scoring anything again. A post that
 * is already an opportunity (even dismissed) is left alone.
 */
export async function surfaceScoredCandidates(
  profileId: string,
  threshold: number,
  postedAfter: Date,
): Promise<number> {
  const result = await db.execute<{ id: string }>(sql`
    insert into ${opportunitiesTable} (
      "scoutRunId", "profileId", "platform", "platformPostId", "postUrl",
      "authorPlatformUserId", "authorHandle", "content", "score", "scoreBreakdown",
      "reason", "suggestedAngle", "topic", "postedAt"
    )
    select
      "runId", "profileId", "platform", "platformPostId", "url",
      "authorPlatformUserId", "authorHandle", "content", "score", "scoreBreakdown",
      "reason", "suggestedAngle", "topic", "postedAt"
    from ${scoutCandidatesTable}
    where "profileId" = ${profileId}::uuid
      and "shouldEngage" = true
      and "score" >= ${threshold}
      and "postedAt" > ${postedAfter.toISOString()}::timestamptz
    on conflict do nothing
    returning "id"
  `);
  return result.rows.length;
}
