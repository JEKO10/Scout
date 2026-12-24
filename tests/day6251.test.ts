// Day 62.5.1 Historical Data Integrity: a missing metric is never an
// observed zero and never replaces a reading; a day keeps at most 50
// snapshot rows (its latest computation's); a post removed on X takes the
// daily history rows it may have been counted in; UTC day and hour
// boundaries hold whatever the database session's time zone. X and OpenAI
// are mocked; nothing here makes a paid call.
import "./setup/env";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { and, eq, sql } from "drizzle-orm";

import db from "@/db";
import { removeXContent } from "@/db/queries/compliance";
import { getPeerStats, ingestPeerStats } from "@/db/queries/peers";
import { savePosts } from "@/db/queries/posts";
import { deleteExpiredTrendSnapshots, getScanCoverage, getTrendHistoryRows, replaceTrends } from "@/db/queries/trends";
import { completeFetch, getOrCreateXAccount } from "@/db/queries/xCache";
import * as s from "@/db/schema";
import { analyzePatterns, type PatternPost } from "@/lib/content/patterns";
import { parseTwExtractCsv } from "@/lib/import/twExtractCsv";
import { normalizeLabel } from "@/lib/trends/detect";
import { NO_TRENDS_KEY, type SnapshotValues, snapshotValues, TREND_HISTORY } from "@/lib/trends/history";
import { normalizeXCandidatePost, normalizeXPost } from "@/lib/x/normalize";
import type { XApiTweet } from "@/lib/x/types";
import { trendSnapshotCutoff } from "@/services/scheduler/cleanup";
import { computeTrends } from "@/services/trends/compute";
import { importOwnPosts } from "@/services/x/importOwnPosts";

import { cleanup, newProfile, rememberXUsage, trackXUser } from "./helpers/db";
import { ai, installMocks, nextId, x, xOAuth } from "./helpers/mocks";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = new Date("2026-12-10T12:00:00.000Z");
const dayOf = (date: Date) => date.toISOString().slice(0, 10);

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(async () => {
  await cleanup();
});
beforeEach(() => {
  ai.calls.length = 0;
  x.calls.length = 0;
  xOAuth.userTokenCalls.length = 0;
});

function assertNoPaidCalls() {
  assert.deepEqual(ai.calls, [], "no OpenAI call");
  assert.deepEqual(x.calls, [], "no X API call");
  assert.deepEqual(xOAuth.userTokenCalls, [], "no X user-token call");
}

const tweet = (publicMetrics?: Partial<NonNullable<XApiTweet["public_metrics"]>>): XApiTweet => ({
  id: nextId(),
  text: "A synthetic post about pricing",
  created_at: new Date(NOW.getTime() - 3 * DAY).toISOString(),
  ...(publicMetrics && { public_metrics: publicMetrics as NonNullable<XApiTweet["public_metrics"]> }),
});

// ---- 1. Missing metrics ---------------------------------------------------------------------

test("normalize: missing counts are null, never zeros; a real zero is a reading; a partial response is no reading", () => {
  const missing = normalizeXPost(tweet(), "h");
  assert.equal(missing.metrics, null);
  assert.equal(missing.metricsFetchedAt, undefined, "no numbers, no read time");

  const zero = normalizeXPost(tweet({ like_count: 0, reply_count: 0, retweet_count: 0, quote_count: 0 }), "h");
  assert.deepEqual(zero.metrics, { likes: 0, replies: 0, reposts: 0, quotes: 0 }, "zeros X returned are kept");
  assert.ok(zero.metricsFetchedAt instanceof Date);

  const partial = normalizeXPost(tweet({ like_count: 12, reply_count: 3, retweet_count: 1 }), "h");
  assert.equal(partial.metrics, null, "quote count missing: the reposts total isn't known");
  assert.equal(partial.metricsFetchedAt, undefined);

  const full = normalizeXPost(tweet({ like_count: 12, reply_count: 3, retweet_count: 1, quote_count: 2, impression_count: 900, bookmark_count: 0 }), "h");
  assert.deepEqual(full.metrics, { likes: 12, replies: 3, reposts: 3, quotes: 2, impressions: 900, bookmarks: 0 });
  const noViews = normalizeXPost(tweet({ like_count: 1, reply_count: 0, retweet_count: 0, quote_count: 0 }), "h");
  assert.equal("impressions" in (noViews.metrics ?? {}), false, "an optional count X didn't return stays missing");

  assert.equal(normalizeXCandidatePost(tweet(), { platformUserId: "1", handle: "h" }).metrics, undefined);
});

test("CSV: a blank or unreadable count is missing, never zero; a partial row is no reading; a real 0 stays", () => {
  const header = "ID,Text,Author Username,Created At,Favorite Count,Reply Count,Retweet Count,Quote Count,View Count";
  const [blank, zero, partial, junk] = parseTwExtractCsv(
    [header, "1,a,me,2026-12-01 10:00:00,,,,,", "2,b,me,2026-12-01 10:00:00,0,0,0,0,0", "3,c,me,2026-12-01 10:00:00,5,1,,0,", "4,d,me,2026-12-01 10:00:00,n/a,1,1,1,10"].join("\n"),
  );
  assert.equal(blank.metrics, undefined);
  assert.deepEqual(zero.metrics, { likes: 0, replies: 0, reposts: 0, impressions: 0 });
  assert.equal(partial.metrics, undefined);
  assert.equal(junk.metrics, undefined);
  const noColumns = parseTwExtractCsv("ID,Text,Author Username,Created At\n5,e,me,2026-12-01 10:00:00");
  assert.equal(noColumns[0].metrics, undefined, "an export without count columns has no readings");
});

test("own CSV import: posts without counts are stored without metrics or a read time", async () => {
  const me = await newProfile();
  const handle = `me${nextId().slice(-6)}`;
  await db.update(s.profilesTable).set({ xHandle: handle }).where(eq(s.profilesTable.id, me.id));
  const result = await importOwnPosts(
    me.id,
    ["ID,Text,Author Username,Created At,Favorite Count,Reply Count,Retweet Count,Quote Count", `${nextId()},counted,${handle},2026-12-01 10:00:00,0,2,1,0`, `${nextId()},blank,${handle},2026-12-01 11:00:00,,,,`].join("\n"),
  );
  assert.equal(result.status, "imported");
  const [account] = await db.select().from(s.socialAccountsTable).where(eq(s.socialAccountsTable.profileId, me.id));
  const rows = await db.select().from(s.postsTable).where(eq(s.postsTable.socialAccountId, account.id));
  const counted = rows.find((r) => r.content === "counted")!;
  const blank = rows.find((r) => r.content === "blank")!;
  assert.deepEqual([counted.metrics?.likes, counted.metrics?.replies, counted.metrics?.reposts], [0, 2, 1]);
  assert.ok(counted.metricsFetchedAt);
  assert.equal(blank.metrics, null);
  assert.equal(blank.metricsFetchedAt, null);
  assertNoPaidCalls();
});

test("cache: a newer response without counts never overwrites a valid reading, nor its time", async () => {
  const userId = nextId();
  trackXUser(userId);
  await getOrCreateXAccount(userId, `h${userId}`);
  const postId = nextId();
  const post = (metrics?: { likes: number; replies: number; reposts: number }) => ({
    platform: "x" as const,
    platformPostId: postId,
    authorPlatformUserId: userId,
    authorHandle: `h${userId}`,
    content: "Synthetic",
    url: "u",
    postedAt: new Date(NOW.getTime() - 3 * DAY),
    kind: "post" as const,
    ...(metrics && { metrics }),
  });
  const t1 = new Date("2026-12-09T10:00:00.000Z");
  await completeFetch(userId, randomUUID(), [post({ likes: 40, replies: 2, reposts: 1 })], null, t1);
  await completeFetch(userId, randomUUID(), [post()], null, new Date("2026-12-09T14:00:00.000Z"));
  const [row] = await db.select().from(s.xPostsTable).where(eq(s.xPostsTable.platformPostId, postId));
  assert.equal(row.metrics?.likes, 40);
  assert.equal(row.metricsFetchedAt?.toISOString(), t1.toISOString(), "numbers and time stay together");
});

test("own posts: a newer X API response without counts never replaces a reading; a new post without counts has no read time", async () => {
  const me = await newProfile();
  const [account] = await db.insert(s.socialAccountsTable).values({ profileId: me.id, platform: "x", handle: `me${nextId().slice(-6)}`, platformUserId: nextId() }).returning();
  const postId = nextId();
  const base = { platformPostId: postId, content: "mine", url: "u", publishedAt: new Date(NOW.getTime() - 5 * DAY), metricsSource: "x_api" as const };
  const t1 = new Date("2026-12-08T10:00:00.000Z");
  await savePosts(account.id, [{ ...base, metrics: { likes: 0, replies: 1, reposts: 0 }, metricsFetchedAt: t1 }]);
  await savePosts(account.id, [{ ...base, metrics: null }]);
  const [kept] = await db.select().from(s.postsTable).where(and(eq(s.postsTable.socialAccountId, account.id), eq(s.postsTable.platformPostId, postId)));
  assert.deepEqual(kept.metrics, { likes: 0, replies: 1, reposts: 0 }, "the real zero stays");
  assert.equal(kept.metricsFetchedAt?.toISOString(), t1.toISOString());

  const fresh = nextId();
  await savePosts(account.id, [{ ...base, platformPostId: fresh, metrics: null }]);
  const [row] = await db.select().from(s.postsTable).where(and(eq(s.postsTable.socialAccountId, account.id), eq(s.postsTable.platformPostId, fresh)));
  assert.equal(row.metrics, null);
  assert.equal(row.metricsFetchedAt, null);
});

test("peer stats: a cached post without counts gives no numbers and no read time; it never replaces a reading", async () => {
  const me = await newProfile();
  const userId = nextId();
  trackXUser(userId);
  await getOrCreateXAccount(userId, `h${userId}`);
  const [peer] = await db.insert(s.growthPeersTable).values({ profileId: me.id, platformUserId: userId, handle: `h${userId}`, followers: 5000, source: "manual", lookedUpAt: new Date() }).returning();
  const [withCounts, without] = [nextId(), nextId()];
  const postedAt = new Date(Date.now() - 3 * DAY);
  const at = new Date(Date.now() - DAY);
  for (const [id, metrics] of [[withCounts, { likes: 9, replies: 1, reposts: 0 }], [without, null]] as const) {
    await db.insert(s.xPostsTable).values({ platformPostId: id, authorPlatformUserId: userId, authorHandle: `h${userId}`, content: "Synthetic", url: "u", kind: "post", metrics, metricsFetchedAt: metrics ? at : null, postedAt });
  }
  await ingestPeerStats([{ id: peer.id, platformUserId: userId }], []);
  const stats = await db.select().from(s.peerPostStatsTable).where(eq(s.peerPostStatsTable.peerId, peer.id));
  const bare = stats.find((r) => r.platformPostId === without)!;
  assert.deepEqual([bare.likes, bare.replies, bare.reposts, bare.metricsFetchedAt], [null, null, null, null]);

  // X later returns the post without counts: the stored reading stays
  await db.update(s.xPostsTable).set({ metrics: null, metricsFetchedAt: null }).where(eq(s.xPostsTable.platformPostId, withCounts));
  await ingestPeerStats([{ id: peer.id, platformUserId: userId }], []);
  const [kept] = await db.select().from(s.peerPostStatsTable).where(and(eq(s.peerPostStatsTable.peerId, peer.id), eq(s.peerPostStatsTable.platformPostId, withCounts)));
  assert.deepEqual([kept.likes, kept.replies, kept.reposts], [9, 1, 0]);
  assert.equal(kept.metricsFetchedAt?.toISOString(), at.toISOString());
  const read = (await getPeerStats([peer.id])).get(peer.id)!;
  assert.equal(read.filter((r) => r.likes === null).length, 1, "missing stays missing when read");
});

test("historical zeros: a stored legacy zero (read time unknown) is never treated as a measured value", () => {
  const legacy = (i: number): PatternPost => ({ authorId: `a${i % 5}`, handle: `a${i % 5}`, postedAt: new Date(NOW.getTime() - (80 + i) * HOUR), text: "Why do founders avoid pricing calls?", storedFormats: null, engagement: 0, metricsAt: new Date(NOW.getTime() - (20 + i) * HOUR), metricsExact: false });
  const plain = (i: number): PatternPost => ({ ...legacy(i), text: "Notes from a quiet week of building.", engagement: 10, metricsExact: true });
  const evidence = analyzePatterns([...Array.from({ length: 15 }, (_, i) => legacy(i)), ...Array.from({ length: 40 }, (_, i) => plain(i))], { scope: "tracked_accounts", now: NOW });
  const question = evidence.find((e) => e.key === "format:question" || e.key === "hook:question")!;
  assert.equal(question.comparablePosts, 0, "never compared");
  assert.equal(question.performance, null, "no 'below usual' claim from zeros that may be missing counts");
  assert.equal(question.approximateReadings, 15);
});

// ---- 2. The daily snapshot bound ------------------------------------------------------------

const snap = (key: string, computedAt: Date, posts = 3): SnapshotValues => ({
  trendKey: key,
  day: dayOf(computedAt),
  label: key,
  memberKeys: [key],
  computedAt,
  postsOnDay: posts,
  postsInWindow: posts,
  postsLast24h: posts,
  authorCount: 2,
  status: "stable",
  confidence: "medium",
  comparable: true,
  scanHours: 2,
  sourceCount: 10,
  lastPostAt: computedAt,
  method: TREND_HISTORY.method,
});
const keys = (prefix: string, n = 50) => Array.from({ length: n }, (_, i) => `${prefix} ${i}`);
const rowsOn = async (profileId: string, day: string) =>
  db.select().from(s.trendSnapshotsTable).where(and(eq(s.trendSnapshotsTable.profileId, profileId), eq(s.trendSnapshotsTable.day, day)));

test("daily bound: repeated identical computations keep one row per trend", async () => {
  const me = await newProfile();
  for (let i = 0; i < 3; i++) await replaceTrends(me.id, [], keys("same").map((k) => snap(k, new Date(NOW.getTime() + i * HOUR))));
  const rows = await rowsOn(me.id, dayOf(NOW));
  assert.equal(rows.length, 50);
  assert.ok(rows.every((r) => r.computedAt.getTime() === NOW.getTime() + 2 * HOUR), "the latest computation's values");
});

test("daily bound: changing top-50 membership and 150 distinct trends in one day still leave at most 50 rows, the latest computation's", async () => {
  const me = await newProfile();
  await replaceTrends(me.id, [], keys("first").map((k) => snap(k, NOW)));
  await replaceTrends(me.id, [], [...keys("first", 25), ...keys("second", 25)].map((k) => snap(k, new Date(NOW.getTime() + HOUR))));
  assert.equal((await rowsOn(me.id, dayOf(NOW))).length, 50, "the 25 that dropped out of the top went");
  await replaceTrends(me.id, [], keys("third").map((k) => snap(k, new Date(NOW.getTime() + 2 * HOUR))));
  const rows = await rowsOn(me.id, dayOf(NOW));
  assert.equal(rows.length, TREND_HISTORY.perProfileDay);
  assert.ok(rows.every((r) => r.trendKey.startsWith("third")));
});

test("daily bound: an older computation landing late adds nothing and changes nothing", async () => {
  const me = await newProfile();
  await replaceTrends(me.id, [], keys("newer").map((k) => snap(k, new Date(NOW.getTime() + 2 * HOUR), 9)));
  await replaceTrends(me.id, [], [...keys("newer", 10), ...keys("older", 40)].map((k) => snap(k, new Date(NOW.getTime() + HOUR), 1)));
  const rows = await rowsOn(me.id, dayOf(NOW));
  assert.equal(rows.length, 50);
  assert.ok(rows.every((r) => r.trendKey.startsWith("newer") && r.postsOnDay === 9));
});

test("daily bound: concurrent computations are serialized; the day holds one computation's rows", async () => {
  const me = await newProfile();
  await Promise.all(
    ["a", "b", "c", "d"].map((prefix, i) => replaceTrends(me.id, [], keys(prefix).map((k) => snap(k, new Date(NOW.getTime() + (i + 1) * 60_000))))),
  );
  const rows = await rowsOn(me.id, dayOf(NOW));
  assert.equal(rows.length, 50);
  assert.ok(rows.every((r) => r.trendKey.startsWith("d")), "the latest computation wins whatever order they ran in");
});

test("daily bound: other profiles and completed days are never touched", async () => {
  const [me, other] = [await newProfile(), await newProfile()];
  const yesterday = new Date(NOW.getTime() - DAY);
  await replaceTrends(me.id, [], keys("past", 30).map((k) => snap(k, yesterday)));
  await replaceTrends(other.id, [], keys("theirs").map((k) => snap(k, NOW)));
  await replaceTrends(me.id, [], keys("mine").map((k) => snap(k, NOW)));
  await replaceTrends(me.id, [], keys("later").map((k) => snap(k, new Date(NOW.getTime() + HOUR))));
  assert.equal((await rowsOn(me.id, dayOf(yesterday))).length, 30, "yesterday stays as it was");
  assert.equal((await rowsOn(other.id, dayOf(NOW))).length, 50, "another profile's day stays");
  assert.ok((await rowsOn(other.id, dayOf(NOW))).every((r) => r.trendKey.startsWith("theirs")));
});

// ---- 3. Compliance: removed posts take their history rows -----------------------------------

async function candidate(profileId: string, topic: string, postedAt: Date, author = "auth") {
  const [run] = await db.insert(s.scoutRunsTable).values({ profileId, status: "completed", createdAt: postedAt, startedAt: postedAt, completedAt: postedAt }).returning();
  const postId = nextId();
  await db.insert(s.scoutCandidatesTable).values({ runId: run.id, profileId, platform: "x", platformPostId: postId, authorHandle: author, authorPlatformUserId: `${author}-id`, content: `Post ${postId} about ${topic}`, url: "u", kind: "post", postedAt, source: "x_api", topic, score: 80, scoredAt: postedAt });
  return postId;
}

test("compliance: a deleted post removes the history rows it may have been counted in, and only those", async () => {
  const [me, other] = [await newProfile(), await newProfile()];
  const topic = "Pricing pages for SaaS";
  const key = normalizeLabel(topic);
  const postedAt = new Date(NOW.getTime() - 10 * DAY);
  const postId = await candidate(me.id, topic, postedAt);
  const at = (n: number) => new Date(postedAt.getTime() + n * DAY);
  const row = (k: string, day: Date, members = [k]) => ({ ...snap(k, day), memberKeys: members, profileId: me.id });
  await db.insert(s.trendSnapshotsTable).values([
    row(key, at(-1)), // before it was posted: never counted it
    row(key, at(0)),
    row(key, at(3)),
    row("saas pricing", at(5), ["saas pricing", key]), // the trend's key changed; the post's label is still a member
    row(key, at(7)),
    row(key, at(8)), // past the 7-day window: it couldn't be counted
    row("onboarding emails", at(3)), // another trend
  ]);
  await db.insert(s.trendSnapshotsTable).values({ ...snap(key, at(3)), profileId: other.id });

  const counts = await removeXContent({ postIds: [postId] }, "deleted", NOW);
  assert.equal(counts.trendSnapshots, 4);
  const left = await db.select().from(s.trendSnapshotsTable).where(eq(s.trendSnapshotsTable.profileId, me.id));
  assert.deepEqual(left.map((r) => `${r.trendKey}@${r.day}`).sort(), [`${key}@${dayOf(at(-1))}`, `${key}@${dayOf(at(8))}`, `onboarding emails@${dayOf(at(3))}`].sort());
  assert.equal((await db.select().from(s.trendSnapshotsTable).where(eq(s.trendSnapshotsTable.profileId, other.id))).length, 1, "another user's history is separate");
  assertNoPaidCalls();
});

test("compliance: a suspended author removes rows in every affected profile; retention expiry removes none", async () => {
  const [me, other] = [await newProfile(), await newProfile()];
  const topic = "Cold email benchmarks";
  const key = normalizeLabel(topic);
  const author = `sus${nextId().slice(-6)}`;
  const postedAt = new Date(NOW.getTime() - 2 * DAY);
  for (const p of [me, other]) {
    await candidate(p.id, topic, postedAt, author);
    await db.insert(s.trendSnapshotsTable).values({ ...snap(key, postedAt), profileId: p.id });
  }
  const retention = await candidate(me.id, "Retention topic", new Date(NOW.getTime() - 40 * DAY));
  await db.insert(s.trendSnapshotsTable).values({ ...snap(normalizeLabel("Retention topic"), new Date(NOW.getTime() - 40 * DAY)), profileId: me.id });

  assert.equal((await removeXContent({ postIds: [retention] }, "retention", NOW)).trendSnapshots, undefined, "Scout's own expiry: the post still exists on X");
  const counts = await removeXContent({ authorIds: [`${author}-id`] }, "suspended", NOW);
  assert.equal(counts.trendSnapshots, 2);
  for (const p of [me, other]) {
    const rows = await db.select().from(s.trendSnapshotsTable).where(and(eq(s.trendSnapshotsTable.profileId, p.id), eq(s.trendSnapshotsTable.trendKey, key)));
    assert.equal(rows.length, 0);
  }
  assert.equal((await db.select().from(s.trendSnapshotsTable).where(eq(s.trendSnapshotsTable.profileId, me.id))).length, 1, "the retention-expired post's row stays");
});

/** A Postgres trigger that makes `op` on `table` fail for one profile's rows; removed by the returned function */
async function failFor(table: "trend_snapshots" | "scout_candidates", op: "DELETE" | "UPDATE", profileId: string) {
  const name = `t6251_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  await db.execute(sql.raw(`create function ${name}() returns trigger language plpgsql as $$ begin if old."profileId" = '${profileId}' then raise exception 'injected failure'; end if; return old; end $$`));
  await db.execute(sql.raw(`create trigger ${name} before ${op} on "${table}" for each row execute function ${name}()`));
  return async () => {
    await db.execute(sql.raw(`drop trigger if exists ${name} on "${table}"`));
    await db.execute(sql.raw(`drop function if exists ${name}()`));
  };
}

/** The injected database error (Drizzle wraps it; the cause is Postgres's) */
const injected = (error: unknown) => String((error as { cause?: { message?: string } }).cause?.message).includes("injected failure");
const contentOf = async (postId: string) => (await db.select().from(s.scoutCandidatesTable).where(eq(s.scoutCandidatesTable.platformPostId, postId)))[0];
const historyRows = async (profileId: string) => db.select().from(s.trendSnapshotsTable).where(eq(s.trendSnapshotsTable.profileId, profileId));

test("compliance retry: a failed snapshot deletion changes nothing, so the retry (same IDs) removes everything", async () => {
  const me = await newProfile();
  const topic = "Churn interviews";
  const postedAt = new Date(NOW.getTime() - 2 * DAY);
  const postId = await candidate(me.id, topic, postedAt);
  await db.insert(s.trendSnapshotsTable).values({ ...snap(normalizeLabel(topic), postedAt), profileId: me.id });

  const restore = await failFor("trend_snapshots", "DELETE", me.id);
  try {
    await assert.rejects(removeXContent({ postIds: [postId] }, "deleted", NOW), injected);
  } finally {
    await restore();
  }
  assert.equal((await historyRows(me.id)).length, 1, "history still there");
  assert.equal((await contentOf(postId)).contentRemovedAt, null, "the candidate wasn't cleared, so nothing a retry needs is lost");

  const counts = await removeXContent({ postIds: [postId] }, "deleted", NOW);
  assert.equal(counts.trendSnapshots, 1);
  assert.equal((await historyRows(me.id)).length, 0);
  assert.ok((await contentOf(postId)).contentRemovedAt);
});

test("compliance retry: a failure after the snapshots went leaves them gone; the retry finishes the rest", async () => {
  const me = await newProfile();
  const topic = "Usage based pricing";
  const postedAt = new Date(NOW.getTime() - 3 * DAY);
  const postId = await candidate(me.id, topic, postedAt);
  await db.insert(s.trendSnapshotsTable).values({ ...snap(normalizeLabel(topic), postedAt), profileId: me.id });

  const restore = await failFor("scout_candidates", "UPDATE", me.id);
  try {
    await assert.rejects(removeXContent({ postIds: [postId] }, "deleted", NOW), injected);
  } finally {
    await restore();
  }
  assert.equal((await historyRows(me.id)).length, 0, "removed before the failing step");
  const retry = await removeXContent({ postIds: [postId] }, "deleted", NOW);
  assert.equal(retry.trendSnapshots, 0, "idempotent");
  assert.equal(retry.candidates, 1);
});

test("compliance mapping: an already-cleared candidate, a changed detection method and real clustering never leave rows behind", async () => {
  const me = await newProfile();
  // 1. Text expired by retention first (candidate already cleared), then the post is deleted on X
  const topic = "Founder led sales";
  const postedAt = new Date(NOW.getTime() - 31 * DAY);
  const expired = await candidate(me.id, topic, postedAt);
  await db.insert(s.trendSnapshotsTable).values({ ...snap(normalizeLabel(topic), new Date(postedAt.getTime() + DAY)), profileId: me.id });
  await removeXContent({ postIds: [expired] }, "retention", NOW);
  assert.equal((await historyRows(me.id)).length, 1, "retention keeps the history");
  assert.equal((await removeXContent({ postIds: [expired] }, "deleted", NOW)).trendSnapshots, 1, "found although the candidate was already cleared");

  // 2. Rows written by another detection method can't be matched by label: in the window they go
  const other = await newProfile();
  const posted = new Date(NOW.getTime() - 4 * DAY);
  const postId = await candidate(other.id, "Pricing pages", posted);
  await db.insert(s.trendSnapshotsTable).values([
    { ...snap("pricing page old normalizer", new Date(posted.getTime() + DAY)), method: 0, profileId: other.id },
    { ...snap("unrelated", new Date(posted.getTime() + DAY)), profileId: other.id },
    { ...snap("pricing page old normalizer", new Date(posted.getTime() - DAY)), method: 0, profileId: other.id },
  ]);
  assert.equal((await removeXContent({ postIds: [postId] }, "deleted", NOW)).trendSnapshots, 1);
  assert.deepEqual(
    (await historyRows(other.id)).map((r) => r.trendKey).sort(),
    ["pricing page old normalizer", "unrelated"],
    "the current method's other trend, and the day before the post, stay",
  );

  // 3. Real clustering: label variants in one trend; removing the variant's post removes the row
  const third = await newProfile();
  const at = new Date(NOW.getTime() - 2 * HOUR);
  const ids: string[] = [];
  for (const [i, label] of ["AI coding tools", "AI coding tool", "ai Coding Tools!"].entries()) ids.push(await candidate(third.id, label, at, `author${i}${nextId().slice(-4)}`));
  await computeTrends(third.id, NOW, { complete: true });
  const [row] = await historyRows(third.id);
  assert.ok(row && row.trendKey !== NO_TRENDS_KEY, "a trend was recorded");
  assert.ok(row.memberKeys.includes(normalizeLabel("ai Coding Tools!")));
  await removeXContent({ postIds: [ids[2]] }, "deleted", NOW);
  assert.equal((await historyRows(third.id)).length, 0);
  assertNoPaidCalls();
});

// ---- 3b. A complete computation with no trends ------------------------------------------------

test("zero trends, complete scan: today's earlier rows are superseded by a marker the history never shows", async () => {
  const me = await newProfile();
  const yesterday = new Date(NOW.getTime() - DAY);
  await replaceTrends(me.id, [], keys("past", 5).map((k) => snap(k, yesterday)));
  await replaceTrends(me.id, [], keys("today", 5).map((k) => snap(k, NOW)));
  await computeTrends(me.id, new Date(NOW.getTime() + HOUR), { complete: true });
  const today = await rowsOn(me.id, dayOf(NOW));
  assert.deepEqual(today.map((r) => r.trendKey), [NO_TRENDS_KEY]);
  assert.deepEqual([today[0].postsOnDay, today[0].memberKeys], [0, []], "no counts");
  assert.equal((await rowsOn(me.id, dayOf(yesterday))).length, 5, "a completed day is never touched");
  const history = await getTrendHistoryRows(me.id, "today 0", dayOf(yesterday));
  assert.deepEqual(history.snapshots, [], "the marker is no trend's history");
  const past = await getTrendHistoryRows(me.id, "past 0", dayOf(yesterday));
  assert.deepEqual(past.snapshots.map((r) => r.day), [dayOf(yesterday)]);
});

test("zero trends: an incomplete scan (or no flag) erases nothing; a failed computation changes nothing", async () => {
  const me = await newProfile();
  await replaceTrends(me.id, [], keys("kept", 5).map((k) => snap(k, NOW)));
  await computeTrends(me.id, new Date(NOW.getTime() + HOUR), { complete: false });
  await computeTrends(me.id, new Date(NOW.getTime() + 2 * HOUR));
  assert.equal((await rowsOn(me.id, dayOf(NOW))).length, 5, "valid observations stay");

  const bad = { ...snap(NO_TRENDS_KEY, new Date(NOW.getTime() + 3 * HOUR)), memberKeys: [], scanHours: 99 };
  await assert.rejects(replaceTrends(me.id, [], [bad]));
  assert.equal((await rowsOn(me.id, dayOf(NOW))).length, 5, "rolled back");
});

test("zero trends: an older computation landing late can't bring rows back; a newer one replaces the marker", async () => {
  const me = await newProfile();
  await computeTrends(me.id, new Date(NOW.getTime() + 2 * HOUR), { complete: true });
  await replaceTrends(me.id, [], keys("older", 5).map((k) => snap(k, new Date(NOW.getTime() + HOUR))));
  assert.deepEqual((await rowsOn(me.id, dayOf(NOW))).map((r) => r.trendKey), [NO_TRENDS_KEY]);
  await computeTrends(me.id, new Date(NOW.getTime() + 3 * HOUR), { complete: true });
  assert.equal((await rowsOn(me.id, dayOf(NOW))).length, 1, "still one marker");
  await replaceTrends(me.id, [], keys("newer", 5).map((k) => snap(k, new Date(NOW.getTime() + 4 * HOUR))));
  const rows = await rowsOn(me.id, dayOf(NOW));
  assert.equal(rows.length, 5);
  assert.ok(rows.every((r) => r.trendKey.startsWith("newer")));
});

test("static: only a scan with nothing cut short counts as complete", async () => {
  const { readFileSync } = await import("node:fs");
  const run = readFileSync("services/scout/runScout.ts", "utf8");
  assert.ok(run.includes("const complete = failures.length === 0 && !context.usage.stoppedReason && !stats.scoring?.skippedReason;"));
  assert.ok(run.includes("computeTrends(profileId, new Date(), { complete })"));
  assert.ok(readFileSync("services/trends/compute.ts", "utf8").includes("{ complete = false }"), "conservative default");
});

// ---- 4. Explicit UTC ------------------------------------------------------------------------

/** Runs `work` on one connection whose session time zone is `zone` (a transaction, rolled forward) */
async function inZone<T>(zone: string, work: () => Promise<T>): Promise<T> {
  let out: T | undefined;
  const run = { then: (ok: (v: unknown) => void, fail: (e: unknown) => void) => work().then((v) => ok((out = v)), fail) };
  await db.batch([db.execute(sql.raw(`set local time zone '${zone}'`)), run as never]);
  return out as T;
}

test("UTC: the session zone really is non-UTC inside the helper", async () => {
  const zone = await inZone("Asia/Kolkata", async () => (await db.execute(sql`show timezone`)).rows[0]);
  assert.deepEqual(zone, { TimeZone: "Asia/Kolkata" });
});

test("UTC: scan hours and days use UTC boundaries in a +05:30 and a +14:00 session (around midnight too)", async () => {
  const me = await newProfile();
  const day = "2026-11-20";
  const runAt = (iso: string) => db.insert(s.scoutRunsTable).values({ profileId: me.id, status: "completed", createdAt: new Date(iso), startedAt: new Date(iso), completedAt: new Date(iso) });
  // One UTC hour (10:00Z), but two local hours in +05:30 (15:40 and 16:10)
  await runAt(`${day}T10:10:00.000Z`);
  await runAt(`${day}T10:40:00.000Z`);
  // Either side of UTC midnight: two UTC days, one local day in +14:00
  await runAt(`${day}T23:50:00.000Z`);
  await runAt("2026-11-21T00:10:00.000Z");
  await db.insert(s.trendSnapshotsTable).values({ ...snap("utc trend", new Date(`${day}T23:59:59.000Z`)), profileId: me.id });

  for (const zone of ["UTC", "Asia/Kolkata", "Pacific/Kiritimati", "America/St_Johns"]) {
    const history = await inZone(zone, () => getTrendHistoryRows(me.id, "utc trend", "2026-11-19"));
    const byDay = new Map(history.coverage.map((c) => [c.day, c.scanHours]));
    assert.equal(byDay.get(day), 2, `${zone}: 10:xx and 23:50 are two UTC hours of ${day}`);
    assert.equal(byDay.get("2026-11-21"), 1, `${zone}: 00:10Z belongs to the next UTC day`);
    assert.deepEqual(history.snapshots.map((r) => r.day), [day], `${zone}: a date column reads back as the same UTC day`);

    const coverage = await inZone(zone, () =>
      getScanCoverage(me.id, {
        currentStart: new Date(`${day}T00:00:00.000Z`),
        previousStart: new Date("2026-11-19T00:00:00.000Z"),
        observedSince: new Date("2026-11-19T00:00:00.000Z"),
        dayStart: new Date(`${day}T00:00:00.000Z`),
      }),
    );
    assert.equal(coverage.scanHoursToday, 3, `${zone}: 10:00Z, 23:00Z and 00:00Z hours since the UTC day began`);
    assert.deepEqual([...coverage.scanDays].sort(), [day, "2026-11-21"], `${zone}: UTC days`);
  }
});

test("UTC: snapshot days and the retention cutoff follow UTC midnight; cleanup is exact in a non-UTC session", async () => {
  const draft = { key: "k", memberKeys: ["k"], label: "k", score: 1, postCount: 1, momentum: { current: 1, previous: 0, comparable: false }, authorCount: 1, status: "stable" as const, confidence: "low" as const, lastPostAt: NOW };
  const before = new Date("2026-11-20T23:59:59.999Z");
  const after = new Date("2026-11-21T00:00:00.000Z");
  const at = (now: Date) => snapshotValues([{ ...draft, dailyCounts: [{ day: dayOf(now), posts: 4 }] } as never], { now, scanHours: 1, sourceCount: 1 })[0];
  assert.equal(at(before).day, "2026-11-20");
  assert.equal(at(after).day, "2026-11-21");
  assert.equal(at(after).postsOnDay, 4);
  assert.equal(trendSnapshotCutoff(before), "2026-10-16");
  assert.equal(trendSnapshotCutoff(after), "2026-10-17");

  const me = await newProfile();
  // Far in the past, so no other row in the database is old enough to be touched
  const days = ["2001-01-30", "2001-01-31", "2001-02-01"];
  await db.insert(s.trendSnapshotsTable).values(days.map((d) => ({ ...snap("old", new Date(`${d}T12:00:00.000Z`)), profileId: me.id })));
  const removed = await inZone("Pacific/Kiritimati", () => deleteExpiredTrendSnapshots("2001-02-01", 100));
  assert.equal(removed, 2);
  const left = await db.select().from(s.trendSnapshotsTable).where(eq(s.trendSnapshotsTable.profileId, me.id));
  assert.deepEqual(left.map((r) => r.day), ["2001-02-01"]);
});

test("static: no snapshot or coverage day/hour depends on the session zone", async () => {
  const { readFileSync } = await import("node:fs");
  const trends = readFileSync("db/queries/trends.ts", "utf8");
  for (const match of trends.matchAll(/date_trunc\('hour', [^)]*\)/g)) assert.match(match[0], /at time zone 'UTC'/);
  for (const match of trends.matchAll(/to_char\([^)]*\)/g)) assert.match(match[0], /at time zone 'UTC'/);
});
