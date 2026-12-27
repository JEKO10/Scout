import "server-only";

import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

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
  watchlistAccountsTable,
  xAccountsTable,
  type XComplianceJob,
  xComplianceJobsTable,
  xPostsTable,
} from "@/db/schema";
import { isMissingSchemaError } from "@/db/schemaErrors";
import type { THIRD_PARTY_RETENTION_DAYS } from "@/lib/compliance/retention";
import { QUOTED_POST_MARKER } from "@/lib/posts/quotedPost";
import { normalizeLabel, OBSERVATION_DAYS, WINDOW_HOURS } from "@/lib/trends/detect";
import { TREND_HISTORY } from "@/lib/trends/history";

import { deleteCachedHandlesOf } from "./xHandleCache";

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
  /** Day 72: profiles in the shared handle cache */
  handles?: number;
  /** Day 51: derived numbers of removed competitor posts */
  peerStats?: number;
  trendTexts?: number;
  /** Day 62.5.1: daily trend history rows the removed posts may have been counted in */
  trendSnapshots?: number;
  /** Day 64: live trends the removed posts were counted in (dropped, or emptied when the user saved them) */
  trends?: number;
  /** Day 90: other people's posts that quoted a removed one and lost its words (their own stay) */
  quotes?: number;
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

  // Day 90: posts from a CSV file, and what a scan made of them, know their author only by handle
  const handles = authorIds.length ? await handlesOf(authorIds) : [];
  const byHandle = (handleCol: AnyPgColumn) => (handles.length ? inArray(sql`lower(${handleCol})`, handles) : sql`false`);
  const match = (t: { platformPostId: AnyPgColumn; authorPlatformUserId: AnyPgColumn; authorHandle: AnyPgColumn }) =>
    sql`(${postIds.length ? inArray(t.platformPostId, postIds) : sql`false`} or ${
      authorIds.length ? sql`${inArray(t.authorPlatformUserId, authorIds)} or (${t.authorPlatformUserId} is null and ${byHandle(t.authorHandle)})` : sql`false`
    })`;
  const importedMatch = sql`(${postIds.length ? inArray(importedPostsTable.platformPostId, postIds) : sql`false`} or ${byHandle(importedPostsTable.authorHandle)})`;
  const removed = { contentRemovedAt: now, contentRemovedReason: reason };

  // Day 62.5.1: first, and found from every matching candidate (already cleared ones too), so a
  // failure anywhere below leaves what a retry needs: the job applies the same IDs again.
  // Retention only expires text Scout kept long enough; the post still exists on X.
  if (reason !== "retention") {
    const candidateMatch = match(scoutCandidatesTable);
    counts.trendSnapshots = await removeTrendSnapshotsOf(candidateMatch, now);
    // Day 64: the live trends too, for the same reason and in the same retry-safe place
    counts.trends = await invalidateTrendsOf(candidateMatch);
    // Day 90: and their words inside other people's quotes, while the rows that name an author's posts are still here
    const quotable = authorIds.length
      ? await db
          .select({ id: xPostsTable.platformPostId })
          .from(xPostsTable)
          .where(match(xPostsTable))
          .union(db.select({ id: scoutCandidatesTable.platformPostId }).from(scoutCandidatesTable).where(candidateMatch))
          .union(db.select({ id: importedPostsTable.platformPostId }).from(importedPostsTable).where(importedMatch))
      : [];
    counts.quotes = await removeQuotesOf([...new Set([...postIds, ...quotable.map((row) => row.id)])]);
  }

  counts.cache = (await db.delete(xPostsTable).where(match(xPostsTable)).returning({ id: xPostsTable.platformPostId })).length;
  counts.imported = (await db.delete(importedPostsTable).where(importedMatch).returning({ id: importedPostsTable.id })).length;
  const candidates = await db
    .update(scoutCandidatesTable)
    .set({ content: "", reason: null, suggestedAngle: null, ...removed })
    .where(and(isNull(scoutCandidatesTable.contentRemovedAt), match(scoutCandidatesTable)))
    .returning({ id: scoutCandidatesTable.id });
  counts.candidates = candidates.length;
  const opportunities = await db
    .update(opportunitiesTable)
    .set({ content: "", reason: null, suggestedAngle: null, ...removed })
    .where(and(isNull(opportunitiesTable.contentRemovedAt), match(opportunitiesTable)))
    .returning({ id: opportunitiesTable.id });
  const leads = await db
    .update(leadsTable)
    .set({ content: "", evidence: "", reason: "", scoreBreakdown: withoutStatedQuotes(), ...removed })
    .where(and(isNull(leadsTable.contentRemovedAt), match(leadsTable)))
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
        .where(and(inArray(growthPeersTable.platformUserId, authorIds), or(isNotNull(growthPeersTable.bio), isNotNull(growthPeersTable.displayName))))
        .returning({ id: growthPeersTable.id })
    ).length;
    // Day 72: the shared handle cache (name and picture); a database without it has nothing to remove
    counts.handles = await deleteCachedHandlesOf(authorIds).catch((error: unknown) => {
      if (!isMissingSchemaError(error)) throw error;
      return 0;
    });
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
  // Day 64: a scan that read the posts before they were cleared may have stored its trends meanwhile
  if (reason !== "retention" && candidates.length) {
    counts.trends = (counts.trends ?? 0) + (await invalidateTrendsOf(inArray(scoutCandidatesTable.id, candidates.map((row) => row.id)), { evenIfNewer: true }));
  }
  return counts;
}

const textArray = (values: string[]) => sql`array(select jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))`;

/**
 * Day 90: every handle Scout has stored for these X accounts, lowercased. An
 * old handle may belong to someone else by now; then their imported posts go
 * too, which the user can import again. None for an account Scout only knows
 * from a CSV file: there the post IDs are needed.
 */
async function handlesOf(authorIds: string[]): Promise<string[]> {
  const ids = textArray(authorIds);
  const { rows } = await db.execute<{ handle: string }>(sql`
    select lower("handle") as handle from ${xAccountsTable} where "platformUserId" = any(${ids})
    union select lower("handle") from ${watchlistAccountsTable} where "platformUserId" = any(${ids})
    union select lower("handle") from ${growthPeersTable} where "platformUserId" = any(${ids})
    union select lower("authorHandle") from ${scoutCandidatesTable} where "authorPlatformUserId" = any(${ids})
  `);
  return rows.map((row) => row.handle);
}

const holdsQuote = (content: AnyPgColumn) => sql`position(${QUOTED_POST_MARKER} in ${content}) > 0`;
/** What the post's own author wrote (splitQuotedPost, in SQL) */
const ownWords = (content: AnyPgColumn) => sql`split_part(${content}, ${QUOTED_POST_MARKER}, 1)`;

/**
 * Day 90: these posts' words where someone else quoted them, for every user.
 * The quoting post stays, with its author's own words; the AI text about it
 * goes, because it was written from both. The shared copy names the quoted
 * post and so does the candidate, which outlives it and stands for the
 * opportunity and the lead of the same post. Candidates from before Day 90
 * don't: those are found only while the shared copy is there.
 *
 * The list doesn't say which post is quoted and which replied to, so a reply
 * that also quotes loses the quote when either is removed: too much rather
 * than too little.
 *
 * The texts go last: after a failure the retry still finds what is left.
 */
async function removeQuotesOf(postIds: string[]): Promise<number> {
  if (postIds.length === 0) return 0;
  const ids = textArray(postIds);
  const { rows } = await db.execute<{ id: string }>(sql`
    select "platformPostId" as id from ${xPostsTable} where "referencedPostIds" && ${ids}
    union select "platformPostId" from ${scoutCandidatesTable} where "referencedPostIds" && ${ids}
  `);
  const quoting = rows.map((row) => row.id);
  if (quoting.length === 0) return 0;

  // First, so a scan running now doesn't deliver the quote again
  const cached = await db
    .update(xPostsTable)
    .set({ quotedContent: null })
    .where(and(inArray(xPostsTable.platformPostId, quoting), isNotNull(xPostsTable.quotedContent)))
    .returning({ id: xPostsTable.platformPostId });

  const c = scoutCandidatesTable;
  const o = opportunitiesTable;
  const l = leadsTable;
  const [candidates, opportunities, leads] = await Promise.all([
    db.select({ id: c.id, postId: c.platformPostId }).from(c).where(and(inArray(c.platformPostId, quoting), holdsQuote(c.content))),
    db.select({ id: o.id, postId: o.platformPostId }).from(o).where(and(inArray(o.platformPostId, quoting), holdsQuote(o.content))),
    db.select({ id: l.id, postId: l.platformPostId }).from(l).where(and(inArray(l.platformPostId, quoting), holdsQuote(l.content))),
  ]);
  const idsOf = (found: { id: string }[]) => found.map((row) => row.id);
  await clearSnippets(idsOf([...opportunities, ...leads]));
  await clearTrendTexts(idsOf(candidates));

  if (candidates.length) await db.update(c).set({ content: ownWords(c.content), reason: null, suggestedAngle: null }).where(inArray(c.id, idsOf(candidates)));
  if (opportunities.length) await db.update(o).set({ content: ownWords(o.content), reason: null, suggestedAngle: null }).where(inArray(o.id, idsOf(opportunities)));
  if (leads.length) {
    await db
      .update(l)
      .set({
        content: ownWords(l.content),
        // The words that show the need stay only when the author wrote them
        evidence: sql`case when position(lower(${l.evidence}) in lower(${ownWords(l.content)})) > 0 then ${l.evidence} else '' end`,
        reason: "",
        suggestedAction: "",
        scoreBreakdown: withoutStatedQuotes(),
      })
      .where(inArray(l.id, idsOf(leads)));
  }
  return new Set([...cached.map((row) => row.id), ...[...candidates, ...opportunities, ...leads].map((row) => row.postId)]).size;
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

/**
 * Day 64: a live trend's counts, scores, terms and texts all come from its
 * posts, so a removed post takes the trend with it until the next scan
 * recomputes it from what is left (computeTrends: no API calls). It isn't
 * recomputed here: without a scan it would look freshly checked.
 *
 * The trend row holds no list of all its posts. The candidate (profile,
 * topic, posting time) says where it could be: a trend with a post span
 * around the posting time, whose label shares a word with the topic (the
 * clustering needs 60% of them) or that shows the post. That can drop a
 * neighbouring trend too; the next scan brings it back.
 *
 * Saved trends are the user's choice: the row and its label stay, emptied.
 * A trend computed after the post was removed never counted it and is left
 * alone, so a repeated event changes nothing.
 */
async function invalidateTrendsOf(matches: SQL, { evenIfNewer = false }: { evenIfNewer?: boolean } = {}): Promise<number> {
  const c = scoutCandidatesTable;
  const rows = await db.select({ id: c.id, profileId: c.profileId, topic: c.topic, postedAt: c.postedAt, removedAt: c.contentRemovedAt }).from(c).where(matches);
  // Trends exist only for users whose candidates matched: usually one or two
  const affected = new Set<string>();
  for (const profileId of new Set(rows.map((row) => row.profileId))) {
    const posts = rows.filter((row) => row.profileId === profileId);
    const trends = await db
      .select({ id: trendsTable.id, key: trendsTable.key, postCount: trendsTable.postCount, representatives: trendsTable.representativeCandidateIds, first: trendsTable.firstPostAt, last: trendsTable.lastPostAt, updatedAt: trendsTable.updatedAt })
      .from(trendsTable)
      .where(eq(trendsTable.profileId, profileId));
    for (const trend of trends) {
      const words = new Set(trend.key.split(" "));
      const counted = posts.some((post) => {
        if (!evenIfNewer && post.removedAt && trend.updatedAt > post.removedAt) return false;
        if (trend.representatives.includes(post.id)) return true;
        // A millisecond of slack: the database keeps microseconds, JavaScript doesn't
        const inSpan = post.postedAt.getTime() >= trend.first.getTime() - 1 && post.postedAt.getTime() <= trend.last.getTime() + 1;
        return trend.postCount > 0 && inSpan && post.topic !== null && normalizeLabel(post.topic).split(" ").some((word) => words.has(word));
      });
      if (counted) affected.add(trend.id);
    }
  }
  if (affected.size === 0) return 0;
  const ids = [...affected];
  await db.update(automationItemsTable).set({ body: null }).where(and(eq(automationItemsTable.entityType, "trend"), inArray(automationItemsTable.entityId, ids), isNotNull(automationItemsTable.body)));
  await db.update(trendsTable).set(emptyTrend()).where(and(inArray(trendsTable.id, ids), eq(trendsTable.saved, true)));
  await db.delete(trendsTable).where(and(inArray(trendsTable.id, ids), eq(trendsTable.saved, false)));
  return ids.length;
}

/** A saved trend with nothing left from any post: never promoted (lib/trends/lifecycle), filled again by a scan that finds it */
function emptyTrend() {
  return {
    terms: [],
    summary: null,
    why: null,
    insight: null,
    insightBasis: null,
    insightGeneratedAt: null,
    status: "insufficient_history" as const,
    confidence: "low" as const,
    score: 0,
    relevance: 0,
    scoreBreakdown: { momentum: 0, relevance: 0, engagement: 0, sources: 0, freshness: 0 },
    momentum: { windowHours: WINDOW_HOURS, current: 0, previous: 0, growthPct: null, comparable: false },
    dailyCounts: [],
    postCount: 0,
    authorCount: 0,
    engagement: 0,
    representativeCandidateIds: [],
    opportunityScore: 0,
    opportunityBreakdown: null,
    timing: null,
  };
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

/**
 * IDs of posts (or their authors) Scout still holds anything of, for a
 * compliance job: text, and (Day 64) numbers derived from a post, which X's
 * terms treat as X content too. That adds competitor post statistics (kept
 * longer than the post), imported posts, and posts whose text expired while
 * a trend's daily history may still count them. Day 90: also posts whose
 * words Scout holds only because someone quoted them (their authors' IDs
 * aren't stored).
 */
export async function storedXIds(type: "tweets" | "users", limit: number, now = new Date()): Promise<string[]> {
  const historySince = new Date(now.getTime() - (TREND_HISTORY.retentionDays + OBSERVATION_DAYS + 1) * DAY).toISOString();
  const candidates = sql`${scoutCandidatesTable} where "contentRemovedAt" is null or ("contentRemovedReason" = 'retention' and "topic" is not null and "postedAt" >= ${historySince})`;
  const result =
    type === "tweets"
      ? await db.execute<{ id: string }>(sql`
          select id from (
            select "platformPostId" as id from ${xPostsTable}
            union select "platformPostId" from ${candidates}
            union select "platformPostId" from ${opportunitiesTable} where "contentRemovedAt" is null
            union select "platformPostId" from ${leadsTable} where "contentRemovedAt" is null
            union select "platformPostId" from ${postsTable} where "unavailableAt" is null
            union select "platformPostId" from ${peerPostStatsTable}
            union select "platformPostId" from ${importedPostsTable}
            union select unnest("referencedPostIds") from ${xPostsTable} where "quotedContent" is not null
            union select unnest("referencedPostIds") from ${scoutCandidatesTable} where ${holdsQuote(scoutCandidatesTable.content)}
            union select unnest(c."referencedPostIds") from ${scoutCandidatesTable} c join ${leadsTable} l on l."profileId" = c."profileId" and l."platformPostId" = c."platformPostId"
              where position(${QUOTED_POST_MARKER} in l."content") > 0
            union select unnest(c."referencedPostIds") from ${scoutCandidatesTable} c join ${opportunitiesTable} o on o."profileId" = c."profileId" and o."platformPostId" = c."platformPostId"
              where position(${QUOTED_POST_MARKER} in o."content") > 0
          ) ids where id ~ '^[0-9]+$' limit ${limit}
        `)
      : await db.execute<{ id: string }>(sql`
          select id from (
            select "authorPlatformUserId" as id from ${xPostsTable}
            union select "authorPlatformUserId" from ${candidates}
            union select "authorPlatformUserId" from ${opportunitiesTable} where "contentRemovedAt" is null
            union select "authorPlatformUserId" from ${leadsTable} where "contentRemovedAt" is null
            union select "platformUserId" from ${growthPeersTable} where "bio" is not null or "displayName" is not null or exists (select 1 from ${peerPostStatsTable} s where s."peerId" = ${growthPeersTable}."id")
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
