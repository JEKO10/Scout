// Day 62.5 Historical Intelligence & Metrics Tracking: every new metric
// reading carries the moment X returned it (newer wins, numbers and time move
// together); approximate read times never become strong evidence; one
// aggregate snapshot per trend per day, idempotent, kept 35 days; a 30-day
// history that shows gaps as gaps and adds context without changing a
// trend's lifecycle. X and OpenAI are mocked; nothing here makes a paid call.
import "./setup/env";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";

import { and, eq, inArray } from "drizzle-orm";

import db from "@/db";
import { deleteProfileData } from "@/db/queries/accountDeletions";
import { competitorPostRows } from "@/db/queries/competitors";
import { removeXContent } from "@/db/queries/compliance";
import { getPeerStats, ingestPeerStats } from "@/db/queries/peers";
import { savePosts } from "@/db/queries/posts";
import { deleteExpiredTrendSnapshots, getRankedTrends, getTrendHistoryRows, replaceTrends } from "@/db/queries/trends";
import { completeFetch, getOrCreateXAccount } from "@/db/queries/xCache";
import * as s from "@/db/schema";
import { spendAs } from "@/lib/billing/spend";
import { toPatternPost } from "@/lib/competitors/analysis";
import {
  analyzePatterns,
  COMPARABILITY_NOTE,
  evidenceText,
  observationBand,
  type PatternPost,
  readingCoverage,
  readingCoverageText,
} from "@/lib/content/patterns";
import { peerFindings, type PeerStat } from "@/lib/strategy/peers";
import { buildTrends, type TrendPost } from "@/lib/trends/detect";
import { buildTrendHistory, type DayCoverage, HISTORY_NOTE, snapshotValues, TREND_HISTORY } from "@/lib/trends/history";
import type { DailyCount } from "@/lib/trends/types";
import { loadCompetitorIntelligence } from "@/services/competitors/intelligence";
import { loadContentPatterns } from "@/services/content/patterns";
import { trendSnapshotCutoff } from "@/services/scheduler/cleanup";
import { computeTrends } from "@/services/trends/compute";
import { loadTrendHistory } from "@/services/trends/history";
import { ensureFreshPosts } from "@/services/x/sharedFetch";

import { cleanup, getProfile, newProfile, rememberXUsage, trackXUser } from "./helpers/db";
import { addTweets, ai, installMocks, nextId, x, xOAuth } from "./helpers/mocks";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = new Date("2026-12-10T12:00:00.000Z");
const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const daysAgo = (n: number, now = NOW) => dayOf(new Date(now.getTime() - n * DAY));

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(async () => {
  x.failures.clear();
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

// ---- Fixtures ------------------------------------------------------------------------------

/** An X account with a cached post; returns ids */
async function cachedAccount() {
  const userId = nextId();
  trackXUser(userId);
  await getOrCreateXAccount(userId, `h${userId}`);
  return { userId, handle: `h${userId}` };
}

const candidatePost = (userId: string, postId: string, likes: number | undefined, postedAt = new Date(NOW.getTime() - 3 * DAY)) => ({
  platform: "x" as const,
  platformPostId: postId,
  authorPlatformUserId: userId,
  authorHandle: `h${userId}`,
  content: `Synthetic post ${postId} about pricing`,
  url: `https://x.com/h${userId}/status/${postId}`,
  postedAt,
  kind: "post" as const,
  ...(likes !== undefined && { metrics: { likes, replies: 1, reposts: 1, impressions: likes * 10 } }),
});

async function cached(postId: string) {
  const [row] = await db.select().from(s.xPostsTable).where(eq(s.xPostsTable.platformPostId, postId));
  return row;
}

async function peerFor(profileId: string, userId: string, handle: string) {
  const [peer] = await db.insert(s.growthPeersTable).values({ profileId, platformUserId: userId, handle, followers: 5000, source: "manual", lookedUpAt: new Date() }).returning();
  return peer;
}

async function statOf(peerId: string, postId: string) {
  const [row] = await db.select().from(s.peerPostStatsTable).where(and(eq(s.peerPostStatsTable.peerId, peerId), eq(s.peerPostStatsTable.platformPostId, postId)));
  return row;
}

const PLAIN = "Notes from a quiet week of building the dashboard.";
const PROBLEM = "Most founders struggle with pricing because they never talk to buyers.";

const pattern = (author: string, text: string, engagement: number, hoursAgo: number, exact: boolean): PatternPost => ({
  authorId: author,
  handle: author,
  postedAt: new Date(NOW.getTime() - hoursAgo * HOUR),
  text,
  storedFormats: null,
  engagement,
  metricsAt: new Date(NOW.getTime() - (hoursAgo - 60) * HOUR),
  metricsExact: exact,
});

/** 5 accounts: 6 plain posts at 10 and 3 problem-hook posts at 20 each; `exact(i)` per post index */
function sample(exact: (index: number) => boolean): PatternPost[] {
  let i = 0;
  return Array.from({ length: 5 }, (_, a) => [
    ...Array.from({ length: 6 }, (_, k) => pattern(`acct${a}`, PLAIN, 10, 72 + k, exact(i++))),
    ...Array.from({ length: 3 }, (_, k) => pattern(`acct${a}`, PROBLEM, 20, 100 + k, exact(i++))),
  ]).flat();
}
const problemOf = (posts: PatternPost[]) => analyzePatterns(posts, { scope: "tracked_accounts", now: NOW }).find((p) => p.key === "hook:problem")!;

const peerStat = (postedAt: Date, extra: Partial<PeerStat> = {}): PeerStat => ({
  postedAt,
  lengthBucket: "standard",
  hookType: "statement",
  topics: [],
  likes: 10,
  replies: 2,
  reposts: 1,
  impressions: 1000,
  metricsAt: new Date(postedAt.getTime() + 3 * DAY),
  metricsExact: true,
  ...extra,
});
/** 30 posts over 60 days; question posts get 9 replies, the rest 2 */
const peerSample = (exact: (i: number) => boolean) =>
  Array.from({ length: 30 }, (_, i) => {
    const postedAt = new Date(NOW.getTime() - (5 + i * 1.8) * DAY);
    const question = i % 2 === 0;
    return peerStat(postedAt, { hookType: question ? "question" : "statement", replies: question ? 9 : 2, metricsExact: exact(i) });
  });

let seq = 0;
const trendPost = (label: string, author: string, postedAt: Date): TrendPost => ({
  id: `t${seq++}`,
  label,
  content: `Post ${seq} about ${label} and agents`,
  authorKey: author,
  postedAt,
  score: 70,
  metrics: { likes: 1 },
  discoveryTopicId: null,
  reason: null,
});

/** A completed scan at `at` and scored candidates about `label` from `authors` */
async function scanWithPosts(profileId: string, at: Date, label: string, authors: string[], { hoursBefore = 1 } = {}) {
  const [run] = await db.insert(s.scoutRunsTable).values({ profileId, status: "completed", createdAt: at, startedAt: at, completedAt: at }).returning();
  const ids: string[] = [];
  for (const author of authors) {
    const postId = nextId();
    ids.push(postId);
    await db.insert(s.scoutCandidatesTable).values({
      runId: run.id,
      profileId,
      platform: "x",
      platformPostId: postId,
      authorHandle: author,
      authorPlatformUserId: `${author}-id`,
      content: `Synthetic ${postId}: thoughts on ${label}`,
      url: `https://x.com/${author}/status/${postId}`,
      kind: "post",
      postedAt: new Date(at.getTime() - hoursBefore * HOUR),
      source: "x_api",
      topic: label,
      score: 80,
      scoredAt: at,
    });
  }
  return { runId: run.id, ids };
}

/** A stored row as replaceTrends takes it */
const withoutProfile = (row: s.TrendSnapshot) => {
  const values: Partial<s.TrendSnapshot> = { ...row };
  delete values.profileId;
  return values as Omit<s.TrendSnapshot, "profileId">;
};

async function snapshotsOf(profileId: string) {
  return db.select().from(s.trendSnapshotsTable).where(eq(s.trendSnapshotsTable.profileId, profileId)).orderBy(s.trendSnapshotsTable.day);
}

const coverageDay = (day: string, over: Partial<DayCoverage> = {}): DayCoverage => ({ day, scanHours: 2, failedRuns: 0, limitedRuns: 0, budgetSkips: 0, ...over });

// ---- 1. Metric observations: the shared cache ------------------------------------------------

test("cache: a reading is stored with the moment it was observed, atomically with the numbers", async () => {
  const { userId } = await cachedAccount();
  const postId = nextId();
  const observedAt = new Date("2026-12-09T10:00:00.000Z");
  await completeFetch(userId, randomUUID(), [candidatePost(userId, postId, 40)], null, observedAt);
  const row = await cached(postId);
  assert.equal(row.metricsFetchedAt?.toISOString(), observedAt.toISOString());
  assert.equal(row.metrics?.likes, 40);
  assert.ok(row.fetchedAt.getTime() > 0, "first-cache time kept separately");
});

test("cache: a newer reading replaces numbers and time together; an older one landing late is rejected", async () => {
  const { userId } = await cachedAccount();
  const postId = nextId();
  const t1 = new Date("2026-12-09T10:00:00.000Z");
  const t2 = new Date("2026-12-09T14:00:00.000Z");
  await completeFetch(userId, randomUUID(), [candidatePost(userId, postId, 40)], null, t1);
  await completeFetch(userId, randomUUID(), [candidatePost(userId, postId, 90)], null, t2);
  let row = await cached(postId);
  assert.equal(row.metrics?.likes, 90);
  assert.equal(row.metricsFetchedAt?.toISOString(), t2.toISOString());

  // A worker whose response was read at t1.5 finishes after the t2 write
  await completeFetch(userId, randomUUID(), [candidatePost(userId, postId, 55)], null, new Date("2026-12-09T12:00:00.000Z"));
  row = await cached(postId);
  assert.equal(row.metrics?.likes, 90, "older numbers never overwrite newer ones");
  assert.equal(row.metricsFetchedAt?.toISOString(), t2.toISOString(), "nor their time");

  // The same reading again changes nothing
  await completeFetch(userId, randomUUID(), [candidatePost(userId, postId, 77)], null, t2);
  assert.equal((await cached(postId)).metrics?.likes, 90, "equal time: not newer");
});

test("cache: a legacy row (read time unknown) is replaced by a timed reading; a post without numbers gets no read time", async () => {
  const { userId, handle } = await cachedAccount();
  const legacy = nextId();
  await db.insert(s.xPostsTable).values({ platformPostId: legacy, authorPlatformUserId: userId, authorHandle: handle, content: "old", url: "u", kind: "post", metrics: { likes: 1 }, postedAt: new Date(NOW.getTime() - 5 * DAY) });
  assert.equal((await cached(legacy)).metricsFetchedAt, null, "legacy rows stay null: never backfilled");
  const t = new Date("2026-12-09T09:00:00.000Z");
  await completeFetch(userId, randomUUID(), [candidatePost(userId, legacy, 12)], null, t);
  assert.equal((await cached(legacy)).metricsFetchedAt?.toISOString(), t.toISOString());
  assert.equal((await cached(legacy)).metrics?.likes, 12);

  const bare = nextId();
  await completeFetch(userId, randomUUID(), [candidatePost(userId, bare, undefined)], null, t);
  assert.equal((await cached(bare)).metrics, null);
  assert.equal((await cached(bare)).metricsFetchedAt, null, "no numbers, no read time");
});

test("shared fetch: a successful X read timestamps its posts; a cached reuse and a failed read never refresh the time", async () => {
  const userId = nextId();
  trackXUser(userId);
  const [postId, bare] = addTweets(userId, 2);
  // Day 62.5.1: one with counts (a real zero included), one X returned without any
  x.timelines.get(userId)!.find((t) => t.id === postId)!.public_metrics = { like_count: 0, reply_count: 2, retweet_count: 1, quote_count: 0 };
  const options = { firstLimit: 10, nextLimit: 10, notBefore: new Date(Date.now() - 2 * DAY), lockWaitMs: 0 };
  const me = await newProfile();
  const fetchShared = () => spendAs(me.id, () => ensureFreshPosts({ platformUserId: userId, handle: `h${userId}` }, options));
  const before = Date.now();
  assert.equal((await fetchShared()).status, "fetched");
  const after = Date.now();
  const first = (await cached(postId)).metricsFetchedAt!;
  assert.ok(first.getTime() >= before - 1000 && first.getTime() <= after + 1000, "the response's moment, not a guess");
  assert.deepEqual((await cached(postId)).metrics, { likes: 0, replies: 2, reposts: 1, quotes: 0 }, "a real zero is a reading");
  assert.equal((await cached(bare)).metrics, null, "missing counts are not zeros");
  assert.equal((await cached(bare)).metricsFetchedAt, null, "no numbers, no read time");

  // Within the freshness window: reused, no X call, time untouched
  const calls = x.calls.length;
  assert.equal((await fetchShared()).status, "fresh");
  assert.equal(x.calls.length, calls);
  assert.equal((await cached(postId)).metricsFetchedAt?.toISOString(), first.toISOString(), "a cached read isn't a new observation");

  // Stale again, and X fails: nothing changes
  await db.update(s.xAccountsTable).set({ lastFetchedAt: new Date(Date.now() - DAY) }).where(eq(s.xAccountsTable.platformUserId, userId));
  x.failures.set(userId, ["500", "500", "500"]);
  await assert.rejects(fetchShared());
  x.failures.delete(userId);
  assert.equal((await cached(postId)).metricsFetchedAt?.toISOString(), first.toISOString(), "a failed read isn't an observation");
});

// ---- 2. Metric observations: peer stats and own posts ----------------------------------------

test("peer stats: the read time is copied from the cache, never 'now'; an older or unknown-time reading never replaces a known one", async () => {
  const me = await newProfile();
  const { userId, handle } = await cachedAccount();
  const peer = await peerFor(me.id, userId, handle);
  const postId = nextId();
  const t1 = new Date(Date.now() - 2 * DAY);
  await completeFetch(userId, randomUUID(), [candidatePost(userId, postId, 40, new Date(Date.now() - 4 * DAY))], null, t1);
  await ingestPeerStats([peer], []);
  let stat = await statOf(peer.id, postId);
  assert.equal(stat.metricsFetchedAt?.toISOString(), t1.toISOString(), "the cache's read time");
  assert.equal(stat.likes, 40);

  // Newer reading: all four numbers and the time move together
  const t2 = new Date(Date.now() - DAY);
  await completeFetch(userId, randomUUID(), [{ ...candidatePost(userId, postId, 80, new Date(Date.now() - 4 * DAY)), metrics: { likes: 80, replies: 5, reposts: 3 } }], null, t2);
  await ingestPeerStats([peer], []);
  stat = await statOf(peer.id, postId);
  assert.deepEqual([stat.likes, stat.replies, stat.reposts, stat.impressions], [80, 5, 3, null], "one reading, not a mix of two");
  assert.equal(stat.metricsFetchedAt?.toISOString(), t2.toISOString());

  // The cached row is put back to an older reading (e.g. restored): the stats keep the newer one
  await db.update(s.xPostsTable).set({ metrics: { likes: 10, replies: 0, reposts: 0 }, metricsFetchedAt: t1 }).where(eq(s.xPostsTable.platformPostId, postId));
  await ingestPeerStats([peer], []);
  assert.equal((await statOf(peer.id, postId)).likes, 80, "older reading rejected");

  // Unknown read time (legacy cache row) never replaces a known one
  await db.update(s.xPostsTable).set({ metrics: { likes: 999, replies: 0, reposts: 0 }, metricsFetchedAt: null }).where(eq(s.xPostsTable.platformPostId, postId));
  await ingestPeerStats([peer], []);
  assert.equal((await statOf(peer.id, postId)).likes, 80);
  assert.equal((await statOf(peer.id, postId)).metricsFetchedAt?.toISOString(), t2.toISOString());
});

test("peer stats: rows from before Day 62.5 (both times unknown) keep the old merge", async () => {
  const me = await newProfile();
  const { userId, handle } = await cachedAccount();
  const peer = await peerFor(me.id, userId, handle);
  const postId = nextId();
  const postedAt = new Date(Date.now() - 4 * DAY);
  await db.insert(s.xPostsTable).values({ platformPostId: postId, authorPlatformUserId: userId, authorHandle: handle, content: "legacy text", url: "u", kind: "post", metrics: { likes: 7 }, postedAt });
  await db.insert(s.peerPostStatsTable).values({ peerId: peer.id, platformPostId: postId, postedAt, lengthBucket: "short", hookType: "statement", likes: 3, replies: 4, reposts: 5, impressions: 600 });
  await ingestPeerStats([peer], []);
  const stat = await statOf(peer.id, postId);
  assert.deepEqual([stat.likes, stat.replies, stat.reposts, stat.impressions], [7, 4, 5, 600], "coalesce per metric, as before");
  assert.equal(stat.metricsFetchedAt, null, "still unknown");
});

test("own posts: a newer X API reading wins; an older one and any CSV export never replace an X API reading", async () => {
  const me = await newProfile();
  const [account] = await db.insert(s.socialAccountsTable).values({ profileId: me.id, platform: "x", handle: `me${nextId().slice(-6)}`, platformUserId: nextId() }).returning();
  const postId = nextId();
  const base = { platformPostId: postId, content: "mine", url: "u", publishedAt: new Date(NOW.getTime() - 5 * DAY) };
  const read = async () => (await db.select().from(s.postsTable).where(and(eq(s.postsTable.socialAccountId, account.id), eq(s.postsTable.platformPostId, postId))))[0];
  const t1 = new Date("2026-12-08T10:00:00.000Z");
  const t2 = new Date("2026-12-09T10:00:00.000Z");
  await savePosts(account.id, [{ ...base, metrics: { likes: 10, replies: 0, reposts: 0 }, metricsSource: "x_api", metricsFetchedAt: t1 }]);
  await savePosts(account.id, [{ ...base, metrics: { likes: 30, replies: 0, reposts: 0 }, metricsSource: "x_api", metricsFetchedAt: t2 }]);
  assert.equal((await read()).metrics?.likes, 30);
  await savePosts(account.id, [{ ...base, metrics: { likes: 20, replies: 0, reposts: 0 }, metricsSource: "x_api", metricsFetchedAt: t1 }]);
  assert.equal((await read()).metrics?.likes, 30, "older X API reading rejected");
  assert.equal((await read()).metricsFetchedAt?.toISOString(), t2.toISOString());

  await savePosts(account.id, [{ ...base, metrics: { likes: 5, replies: 0, reposts: 0 }, metricsSource: "csv_import", metricsFetchedAt: new Date("2026-12-10T10:00:00.000Z") }]);
  const kept = await read();
  assert.equal(kept.metrics?.likes, 30, "a CSV export never replaces an X API reading, even imported later");
  assert.equal(kept.metricsSource, "x_api");
});

test("own posts: X API replaces CSV (exact beats approximate); a newer CSV replaces an older CSV", async () => {
  const me = await newProfile();
  const [account] = await db.insert(s.socialAccountsTable).values({ profileId: me.id, platform: "x", handle: `me${nextId().slice(-6)}`, platformUserId: nextId() }).returning();
  const postId = nextId();
  const base = { platformPostId: postId, content: "mine", url: "u", publishedAt: new Date(NOW.getTime() - 5 * DAY) };
  const read = async () => (await db.select().from(s.postsTable).where(and(eq(s.postsTable.socialAccountId, account.id), eq(s.postsTable.platformPostId, postId))))[0];
  await savePosts(account.id, [{ ...base, metrics: { likes: 5, replies: 0, reposts: 0 }, metricsSource: "csv_import", metricsFetchedAt: new Date("2026-12-08T00:00:00.000Z") }]);
  await savePosts(account.id, [{ ...base, metrics: { likes: 8, replies: 0, reposts: 0 }, metricsSource: "csv_import", metricsFetchedAt: new Date("2026-12-09T00:00:00.000Z") }]);
  assert.equal((await read()).metrics?.likes, 8);
  // The import time is later than the export: an X API reading with an earlier clock still wins
  await savePosts(account.id, [{ ...base, metrics: { likes: 6, replies: 0, reposts: 0 }, metricsSource: "x_api", metricsFetchedAt: new Date("2026-12-08T12:00:00.000Z") }]);
  const row = await read();
  assert.equal(row.metrics?.likes, 6);
  assert.equal(row.metricsSource, "x_api");
});

test("own posts: a reading without a read time never replaces one (nothing is guessed)", async () => {
  const me = await newProfile();
  const [account] = await db.insert(s.socialAccountsTable).values({ profileId: me.id, platform: "x", handle: `me${nextId().slice(-6)}`, platformUserId: nextId() }).returning();
  const postId = nextId();
  const base = { platformPostId: postId, content: "mine", url: "u", publishedAt: new Date(NOW.getTime() - 5 * DAY) };
  await savePosts(account.id, [{ ...base, metrics: { likes: 10, replies: 0, reposts: 0 }, metricsSource: "x_api", metricsFetchedAt: new Date("2026-12-08T10:00:00.000Z") }]);
  await savePosts(account.id, [{ ...base, content: "edited", metrics: { likes: 99, replies: 0, reposts: 0 } }]);
  const [row] = await db.select().from(s.postsTable).where(and(eq(s.postsTable.socialAccountId, account.id), eq(s.postsTable.platformPostId, postId)));
  assert.equal(row.metrics?.likes, 10);
  assert.equal(row.content, "edited", "text still refreshes");
});

test("end to end: a timed X reading flows cache → peer stats → comparison as exact", async () => {
  const me = await newProfile();
  const { userId, handle } = await cachedAccount();
  const peer = await peerFor(me.id, userId, handle);
  const postId = nextId();
  const postedAt = new Date(Date.now() - 6 * DAY);
  const readAt = new Date(postedAt.getTime() + 74 * HOUR);
  await completeFetch(userId, randomUUID(), [candidatePost(userId, postId, 30, postedAt)], null, readAt);
  await ingestPeerStats([peer], []);
  const [stat] = (await getPeerStats([peer.id])).get(peer.id)!;
  assert.equal(stat.metricsExact, true);
  assert.equal(stat.metricsAt?.toISOString(), readAt.toISOString());
  assert.equal(observationBand(stat, new Date()), "first_week");
  assertNoPaidCalls();
});

// ---- 3. Consumers: exact vs approximate ----------------------------------------------------

test("peer stats read: the recorded read time when known (exact), else the first-cache time (approximate), null once both are gone", async () => {
  const me = await newProfile();
  const { userId, handle } = await cachedAccount();
  const peer = await peerFor(me.id, userId, handle);
  const postedAt = new Date(Date.now() - 6 * DAY);
  const [exact, approx, gone] = [nextId(), nextId(), nextId()];
  for (const id of [exact, approx]) await db.insert(s.xPostsTable).values({ platformPostId: id, authorPlatformUserId: userId, authorHandle: handle, content: "t", url: "u", kind: "post", postedAt, fetchedAt: new Date(postedAt.getTime() + 2 * HOUR) });
  const readAt = new Date(postedAt.getTime() + 74 * HOUR);
  await db.insert(s.peerPostStatsTable).values([
    { peerId: peer.id, platformPostId: exact, postedAt, lengthBucket: "short", hookType: "statement", likes: 1, replies: 1, reposts: 1, metricsFetchedAt: readAt },
    { peerId: peer.id, platformPostId: approx, postedAt, lengthBucket: "short", hookType: "statement", likes: 1, replies: 1, reposts: 1 },
    { peerId: peer.id, platformPostId: gone, postedAt, lengthBucket: "short", hookType: "statement", likes: 1, replies: 1, reposts: 1 },
  ]);
  const stats = (await getPeerStats([peer.id])).get(peer.id)!;
  const byTime = (t: Date | null) => stats.find((st) => (st.metricsAt?.getTime() ?? null) === (t?.getTime() ?? null));
  const e = byTime(readAt)!;
  assert.equal(e.metricsExact, true);
  assert.equal(observationBand(e, new Date()), "first_week", "re-read at 74 hours: comparable");
  const a = byTime(new Date(postedAt.getTime() + 2 * HOUR))!;
  assert.equal(a.metricsExact, false);
  assert.equal(observationBand(a, new Date()), "early", "only the 2-hour lower bound: left out");
  assert.equal(byTime(null)?.metricsExact, false, "cache expired, no recorded time: unknown");

  const rows = await competitorPostRows(me.id);
  assert.equal(rows.find((r) => r.platformPostId === exact)?.metricsFetchedAt?.toISOString(), readAt.toISOString());
  assert.equal(rows.find((r) => r.platformPostId === approx)?.metricsFetchedAt, null);
});

test("comparison: approximate readings are counted, never compared: no performance claim rests on them", () => {
  const allExact = problemOf(sample(() => true));
  assert.equal(allExact.strength, "supported");
  assert.equal(allExact.approximateReadings, 0);

  const approximate = problemOf(sample(() => false));
  assert.equal(approximate.posts, 15, "descriptive statistics stay");
  assert.equal(approximate.comparablePosts, 0);
  assert.equal(approximate.performance, null, "no effectiveness claim");
  assert.equal(approximate.relative, null);
  assert.equal(approximate.strength, "insufficient");
  assert.equal(approximate.approximateReadings, 15);
  const text = evidenceText({ ...approximate, scope: "tracked_accounts" });
  assert.match(text, /Too few comparable posts to say how it performs/);
  assert.match(text, /15 more were left out: Scout doesn't know exactly when their numbers were read/);
});

test("comparison: in a mixed sample only the exact readings are compared (lower bounds never pass for exact ages)", () => {
  // Problem-hook posts are indices 6–8 of every 9: mark some of them approximate
  const mostlyExact = problemOf(sample((i) => !(i % 9 === 8 && i < 18))); // 2 of 15 approximate
  assert.equal(mostlyExact.approximateReadings, 2);
  assert.equal(mostlyExact.comparablePosts, 13);
  assert.equal(mostlyExact.relative, 2);
  assert.equal(mostlyExact.strength, "limited", "13 compared posts: below the 15 a supported pattern needs");
  const half = problemOf(sample((i) => i % 9 !== 7 && i % 9 !== 8)); // 10 of 15 approximate
  assert.equal(half.comparablePosts, 5);
  assert.equal(half.approximateReadings, 10);
  assert.notEqual(half.strength, "supported");
  // An approximate reading with an inflated number changes nothing
  const inflated = problemOf(sample((i) => i % 9 !== 8).map((p, i) => (i % 9 === 8 ? { ...p, engagement: 10_000 } : p)));
  assert.equal(inflated.relative, 2);
});

test("own posts: CSV readings (import time only) are counted, not compared; X API readings can be supported", () => {
  const own = (exact: boolean) =>
    Array.from({ length: 30 }, (_, i) => ({ ...pattern("self", i < 12 ? PROBLEM : PLAIN, i < 12 ? 40 : 10, 72 + i, exact), handle: "me" }));
  const api = analyzePatterns(own(true), { scope: "own_posts", now: NOW }).find((p) => p.key === "hook:problem")!;
  assert.equal(api.strength, "supported");
  const csv = analyzePatterns(own(false), { scope: "own_posts", now: NOW }).find((p) => p.key === "hook:problem")!;
  assert.equal(csv.posts, 12);
  assert.equal(csv.strength, "insufficient");
  assert.equal(csv.performance, null);
  assert.equal(csv.approximateReadings, 12);
});

test("peer findings: only exact readings are compared; approximate ones are counted as left out", () => {
  const exact = peerFindings(peerSample(() => true), NOW).find((f) => f.dimension === "hook" && f.metric === "replies")!;
  assert.equal(exact.confidence, "good");
  assert.equal(exact.approximateReadings, 0);
  assert.equal(peerFindings(peerSample(() => false), NOW).length, 0, "no finding from approximate readings");
  const mixed = peerFindings(peerSample((i) => i < 20), NOW).find((f) => f.dimension === "hook" && f.metric === "replies")!;
  assert.equal(mixed.groupN, 10, "the 10 exact question posts");
  assert.equal(mixed.approximateReadings, 5, "the 5 approximate question posts, left out");
});

test("reading coverage: the label matches the data behind it", () => {
  const posts = [pattern("a", PLAIN, 1, 80, true), pattern("a", PLAIN, 1, 80, false), { ...pattern("a", PLAIN, 1, 80, false), metricsAt: null }, { ...pattern("a", PLAIN, 1, 80, true), engagement: null }];
  assert.deepEqual(readingCoverage(posts), { exact: 1, approximate: 1, unknown: 1 });
  assert.equal(readingCoverageText(readingCoverage(posts)), "Of 3 posts with engagement numbers: 1 with a recorded read time, 1 with only an approximate read time (not compared), 1 with an unknown read time (not compared).");
  assert.equal(readingCoverageText({ exact: 0, approximate: 0, unknown: 0 }), null);
  assert.match(COMPARABILITY_NOTE, /records when it reads/);
  assert.match(COMPARABILITY_NOTE, /counted but not compared/);
  assert.doesNotMatch(COMPARABILITY_NOTE, /Day 62/, "no internal jargon for users");
});

test("bands are unchanged: the same documented ranges, whatever the read time's source", () => {
  const postedAt = new Date(NOW.getTime() - 40 * DAY);
  for (const [hours, band] of [[10, "early"], [72, "first_week"], [8 * 24, "first_month"], [31 * 24, "later"]] as const) {
    for (const exact of [true, false]) assert.equal(observationBand({ postedAt, metricsAt: new Date(postedAt.getTime() + hours * HOUR), metricsExact: exact } as PatternPost, NOW), band);
  }
});

test("DB: Competitor Intelligence and content patterns carry exactness; own CSV posts are approximate; $0", async () => {
  const me = await newProfile();
  const { userId, handle } = await cachedAccount();
  const peer = await peerFor(me.id, userId, handle);
  const postedAt = new Date(Date.now() - 5 * DAY);
  const [p1, p2] = [nextId(), nextId()];
  await db.insert(s.peerPostStatsTable).values([
    { peerId: peer.id, platformPostId: p1, postedAt, lengthBucket: "short", hookType: "statement", formats: [], likes: 4, replies: 1, reposts: 0, metricsFetchedAt: new Date(postedAt.getTime() + 3 * DAY) },
    { peerId: peer.id, platformPostId: p2, postedAt, lengthBucket: "short", hookType: "statement", formats: [], likes: 4, replies: 1, reposts: 0 },
  ]);
  const [account] = await db.insert(s.socialAccountsTable).values({ profileId: me.id, platform: "x", handle: `me${nextId().slice(-6)}`, platformUserId: nextId() }).returning();
  await db.update(s.profilesTable).set({ xHandle: account.handle }).where(eq(s.profilesTable.id, me.id));
  await db.insert(s.postsTable).values([
    { socialAccountId: account.id, platformPostId: nextId(), content: PLAIN, metrics: { likes: 1, replies: 0, reposts: 0 }, publishedAt: postedAt, kind: "post", metricsSource: "csv_import", metricsFetchedAt: new Date() },
    { socialAccountId: account.id, platformPostId: nextId(), content: PLAIN, metrics: { likes: 1, replies: 0, reposts: 0 }, publishedAt: postedAt, kind: "post", metricsSource: "x_api", metricsFetchedAt: new Date() },
  ]);
  const profile = await getProfile(me.id);
  const intel = await loadCompetitorIntelligence(profile, new Date(), { ingest: false });
  assert.deepEqual(intel.posts.map((p) => p.metricsExact).sort(), [false, true]);
  assert.deepEqual(intel.posts.map(toPatternPost).map((p) => p.metricsExact).sort(), [false, true]);
  const patterns = await loadContentPatterns(profile, new Date());
  assert.deepEqual(patterns.ownPosts.map((p) => p.metricsExact).sort(), [false, true], "CSV: approximate; X API: exact");
  assertNoPaidCalls();
});

// ---- 4. Trend snapshots --------------------------------------------------------------------

test("snapshot values: the top 50 trends only, aggregate counts only, today's count from the live daily counts", () => {
  const drafts = Array.from({ length: 60 }, (_, i) => ({
    key: `trend ${i}`,
    memberKeys: [`trend ${i}`, `trend ${i} tools`],
    label: `Trend ${i}`,
    score: i,
    dailyCounts: [{ day: daysAgo(1), posts: 2 }, { day: daysAgo(0), posts: 3 + i }] as DailyCount[],
    postCount: 10,
    momentum: { windowHours: 24, current: 4, previous: 2, growthPct: 100, comparable: true },
    authorCount: 3,
    status: "rising" as const,
    confidence: "medium" as const,
    lastPostAt: new Date(NOW.getTime() - HOUR),
  }));
  const rows = snapshotValues(drafts, { now: NOW, scanHours: 3, sourceCount: 12 });
  assert.equal(rows.length, TREND_HISTORY.perProfileDay);
  assert.equal(rows[0].trendKey, "trend 59", "highest score first");
  assert.equal(rows[0].postsOnDay, 62);
  assert.equal(rows[0].day, dayOf(NOW));
  assert.deepEqual(Object.keys(rows[0]).sort(), ["authorCount", "comparable", "computedAt", "confidence", "day", "label", "lastPostAt", "memberKeys", "method", "postsInWindow", "postsLast24h", "postsOnDay", "scanHours", "sourceCount", "status", "trendKey"], "no post IDs, authors or text");
  const lone = snapshotValues([{ ...drafts[0], memberKeys: ["other"] }], { now: NOW, scanHours: 99, sourceCount: null })[0];
  assert.deepEqual(lone.memberKeys, ["trend 0", "other"], "the key is always a member");
  assert.equal(lone.scanHours, 24, "bounded");
});

test("trend identity: member keys are the normalized labels clustered into the trend", () => {
  const posts = [trendPost("AI coding tools", "a", new Date(NOW.getTime() - HOUR)), trendPost("AI coding tools startups", "b", new Date(NOW.getTime() - 2 * HOUR)), trendPost("AI coding tools", "c", new Date(NOW.getTime() - 3 * HOUR))];
  const [draft] = buildTrends(posts, { collectingSince: new Date(NOW.getTime() - 5 * DAY), scansInCurrentWindow: 1, scansInPreviousWindow: 1 }, NOW);
  assert.ok(draft.memberKeys.includes(draft.key));
  assert.equal(draft.memberKeys.length, 2, "both spellings");
});

test("DB: a successful scan's trend computation writes today's snapshots; recomputing the same day replaces them (idempotent); $0", async () => {
  const me = await newProfile();
  await db.insert(s.watchlistAccountsTable).values({ profileId: me.id, platform: "x", platformUserId: nextId(), handle: "w1" });
  await scanWithPosts(me.id, new Date(NOW.getTime() - 2 * HOUR), "Pricing pages for SaaS", ["a", "b", "c"]);
  await computeTrends(me.id, NOW);
  let rows = await snapshotsOf(me.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].day, dayOf(NOW));
  assert.equal(rows[0].postsOnDay, 3);
  assert.equal(rows[0].scanHours, 1);
  assert.equal(rows[0].sourceCount, 1, "one watched account, no topics");
  assert.equal(rows[0].computedAt.toISOString(), NOW.toISOString());

  await scanWithPosts(me.id, new Date(NOW.getTime() + HOUR), "Pricing pages for SaaS", ["d"]);
  const later = new Date(NOW.getTime() + 2 * HOUR);
  await computeTrends(me.id, later);
  await computeTrends(me.id, later);
  rows = await snapshotsOf(me.id);
  assert.equal(rows.length, 1, "one row per trend per day");
  assert.equal(rows[0].postsOnDay, 4, "today's row is provisional: the later computation replaces it");
  assert.equal(rows[0].scanHours, 2);
  assert.equal(rows[0].computedAt.toISOString(), later.toISOString());
  assertNoPaidCalls();
});

test("DB: an older computation never overwrites a newer one; past days are never rewritten", async () => {
  const me = await newProfile();
  await scanWithPosts(me.id, new Date(NOW.getTime() - 2 * HOUR), "Pricing pages for SaaS", ["a", "b", "c"]);
  await computeTrends(me.id, NOW);
  const [today] = await snapshotsOf(me.id);

  // A slower worker's computation from earlier the same day lands last
  const stale = { ...today, computedAt: new Date(NOW.getTime() - 3 * HOUR), postsOnDay: 1 };
  await replaceTrends(me.id, [], [withoutProfile(stale)]);
  const [kept] = await snapshotsOf(me.id);
  assert.equal(kept.postsOnDay, 3, "older computation rejected");
  assert.equal(kept.computedAt.toISOString(), NOW.toISOString());

  // Next day: a new row; yesterday's stays as recorded
  const tomorrow = new Date(NOW.getTime() + DAY);
  await scanWithPosts(me.id, new Date(tomorrow.getTime() - HOUR), "Pricing pages for SaaS", ["d", "e"]);
  await computeTrends(me.id, tomorrow);
  const rows = await snapshotsOf(me.id);
  assert.deepEqual(rows.map((r) => r.day), [dayOf(NOW), dayOf(tomorrow)]);
  assert.equal(rows[0].postsOnDay, 3, "past day immutable");
  assert.equal(rows[0].computedAt.toISOString(), NOW.toISOString());
});

test("DB: trends and snapshots are written in one transaction: a failing snapshot leaves the trends as they were", async () => {
  const me = await newProfile();
  await scanWithPosts(me.id, new Date(NOW.getTime() - 2 * HOUR), "Pricing pages for SaaS", ["a", "b", "c"]);
  await computeTrends(me.id, NOW);
  const [trendBefore] = await db.select().from(s.trendsTable).where(eq(s.trendsTable.profileId, me.id));
  const [snap] = await snapshotsOf(me.id);
  const values = withoutProfile(snap);
  // scanHours outside 0–24 violates the table's check: the whole batch rolls back
  await assert.rejects(replaceTrends(me.id, [], [{ ...values, computedAt: new Date(NOW.getTime() + HOUR), scanHours: 30 }]));
  const trendsAfter = await db.select().from(s.trendsTable).where(eq(s.trendsTable.profileId, me.id));
  assert.deepEqual(trendsAfter.map((t) => t.id), [trendBefore.id], "the delete of unsupported trends rolled back too");
  assert.equal((await snapshotsOf(me.id))[0].scanHours, snap.scanHours);
});

test("DB: no trend, no snapshot; a trend that goes away keeps its recorded days", async () => {
  const me = await newProfile();
  await computeTrends(me.id, NOW);
  assert.equal((await snapshotsOf(me.id)).length, 0, "nothing invented");
  await scanWithPosts(me.id, new Date(NOW.getTime() - 2 * HOUR), "Pricing pages for SaaS", ["a", "b", "c"]);
  await computeTrends(me.id, NOW);
  // Eight days later its posts are out of the window: the trend is removed, the recorded day stays (until retention)
  await computeTrends(me.id, new Date(NOW.getTime() + 8 * DAY));
  assert.equal((await db.select().from(s.trendsTable).where(eq(s.trendsTable.profileId, me.id))).length, 0);
  assert.equal((await snapshotsOf(me.id)).length, 1);
});

test("retention: snapshots older than 35 days are deleted in bounded batches; account deletion removes them all", async () => {
  const me = await newProfile();
  const row = (day: string) => ({ profileId: me.id, trendKey: "k", day, label: "K", memberKeys: ["k"], computedAt: new Date(`${day}T12:00:00Z`), postsOnDay: 1, postsInWindow: 3, postsLast24h: 1, authorCount: 2, status: "stable" as const, confidence: "low" as const, comparable: false, scanHours: 1, sourceCount: null, lastPostAt: new Date(`${day}T11:00:00Z`) });
  // Far in the past, so no other row in the database is old enough to be touched
  const old = new Date("2001-03-01T12:00:00.000Z");
  await db.insert(s.trendSnapshotsTable).values([40, 37, 36, 35, 34, 1].map((n) => row(daysAgo(n, old))));
  const cutoff = trendSnapshotCutoff(old);
  assert.equal(cutoff, daysAgo(35, old));
  assert.equal(await deleteExpiredTrendSnapshots(cutoff, 2), 2, "bounded batch");
  assert.equal(await deleteExpiredTrendSnapshots(cutoff, 2), 1);
  assert.equal(await deleteExpiredTrendSnapshots(cutoff, 2), 0);
  assert.deepEqual((await snapshotsOf(me.id)).map((r) => r.day), [daysAgo(35, old), daysAgo(34, old), daysAgo(1, old)], "35 days kept");

  assert.ok(await deleteProfileData(me.id));
  assert.equal((await db.select().from(s.trendSnapshotsTable).where(eq(s.trendSnapshotsTable.profileId, me.id))).length, 0, "cascades with the account");
});

test("compliance: a removed post leaves today's counts; aggregates of days before it was posted stay until retention", async () => {
  const me = await newProfile();
  const yesterday = new Date(NOW.getTime() - DAY);
  await scanWithPosts(me.id, new Date(yesterday.getTime() - HOUR), "Pricing pages for SaaS", ["a", "b", "c"]);
  await computeTrends(me.id, yesterday);
  const { ids } = await scanWithPosts(me.id, new Date(NOW.getTime() - HOUR), "Pricing pages for SaaS", ["d", "e"]);
  await computeTrends(me.id, NOW);
  assert.equal((await snapshotsOf(me.id))[1].postsOnDay, 2);

  await removeXContent({ postIds: [ids[0]] }, "deleted");
  await computeTrends(me.id, new Date(NOW.getTime() + HOUR));
  const rows = await snapshotsOf(me.id);
  assert.equal(rows[1].postsOnDay, 1, "today's row no longer counts the removed post");
  assert.equal(rows[0].postsOnDay, 3, "yesterday's aggregate never counted it (posted today): it stays until it expires (Day 62.5.1 removes days it was counted in)");
});

// ---- 5. Historical analysis -----------------------------------------------------------------

test("history: a missing collection day is a gap, never a zero; quiet, failed, budget-limited and partial days are told apart", () => {
  const coverage = [coverageDay(daysAgo(9)), coverageDay(daysAgo(8), { scanHours: 0, failedRuns: 2 }), coverageDay(daysAgo(6), { scanHours: 0, budgetSkips: 1 }), coverageDay(daysAgo(5), { limitedRuns: 1 }), coverageDay(daysAgo(3)), coverageDay(daysAgo(2))];
  const live: DailyCount[] = [6, 5, 4, 3, 2, 1, 0].map((n) => {
    const day = daysAgo(n);
    return { day, posts: n === 3 ? 4 : n === 2 ? 0 : n === 5 ? 2 : 0, scanned: coverage.some((c) => c.day === day && c.scanHours > 0) };
  });
  const h = buildTrendHistory({ trendKey: "k", dailyCounts: live, snapshots: [{ trendKey: "k", day: daysAgo(9), postsOnDay: 5, computedAt: new Date(), method: 1 }], coverage, collectingSince: new Date(NOW.getTime() - 9 * DAY), now: NOW });
  const day = (n: number) => h.days.find((d) => d.day === daysAgo(n))!;
  assert.equal(day(10).state, "before_start");
  assert.deepEqual([day(9).state, day(9).posts], ["observed", 5], "older day from its snapshot");
  assert.deepEqual([day(8).state, day(8).posts], ["failed", null]);
  assert.deepEqual([day(7).state, day(7).posts], ["not_collected", null], "no scan: unknown, not zero");
  assert.deepEqual([day(6).state, day(6).posts], ["budget_limited", null]);
  assert.deepEqual([day(5).state, day(5).partial], ["observed", true], "a scan stopped early: the count may be low");
  assert.deepEqual([day(3).state, day(3).posts], ["observed", 4]);
  assert.deepEqual([day(2).state, day(2).posts], ["quiet", 0], "scanned, nothing: a real zero");
  assert.equal(day(0).provisional, true);
  const month = h.views.find((v) => v.days === 30)!;
  assert.equal(month.available, false, "10 of 30 days collected");
  assert.equal(month.gapDays, 6, "failed, no scan ×4 (7, 4, 1, 0 days ago), budget");
  assert.deepEqual(month.peak, { day: daysAgo(9), posts: 5 });
});

test("history: a new profile has no history yet, and says so", () => {
  const h = buildTrendHistory({ trendKey: "k", dailyCounts: [{ day: daysAgo(0), posts: 3, scanned: true }], snapshots: [], coverage: [coverageDay(daysAgo(0))], collectingSince: new Date(NOW.getTime() - 2 * HOUR), now: NOW });
  assert.equal(h.days.filter((d) => d.state !== "before_start").length, 1);
  assert.equal(h.direction, "insufficient");
  assert.match(h.note, /Not enough history to compare weeks yet: 0 of the 7 days before last week and 1 of the last 7/);
  assert.equal(h.views.every((v) => !v.available), true);
  assert.equal(h.latestAt, null);
  const none = buildTrendHistory({ trendKey: "k", dailyCounts: [], snapshots: [], coverage: [], collectingSince: null, now: NOW });
  assert.equal(none.days.every((d) => d.state === "before_start"), true, "no scan ever: nothing shown as zero");
});

/** 14 scanned days: `previous` posts per day the week before, `recent` in the last 7 */
function twoWeeks(previous: number, recent: number, { gaps = [] as number[] } = {}) {
  const coverage = Array.from({ length: 14 }, (_, i) => coverageDay(daysAgo(i), gaps.includes(i) ? { scanHours: 0 } : {}));
  const live: DailyCount[] = Array.from({ length: 7 }, (_, k) => 6 - k).map((n) => ({ day: daysAgo(n), posts: gaps.includes(n) ? 0 : recent, scanned: !gaps.includes(n) }));
  const snapshots = Array.from({ length: 7 }, (_, k) => 13 - k)
    .filter((n) => !gaps.includes(n))
    .map((n) => ({ trendKey: "k", day: daysAgo(n), postsOnDay: previous, computedAt: new Date(NOW.getTime() - n * DAY), method: 1 }));
  return buildTrendHistory({ trendKey: "k", dailyCounts: live, snapshots, coverage, collectingSince: new Date(NOW.getTime() - 20 * DAY), now: NOW });
}

test("history: a genuinely cooling trend (6/day → 2/day on scanned days) reads as cooling; building and new are told apart", () => {
  const cooling = twoWeeks(6, 2);
  assert.equal(cooling.direction, "cooling");
  assert.match(cooling.note, /^Cooling over two weeks: 2\/day in the last 7 days against 6\/day the week before, on days Scout scanned \(7 and 7 days\)\.$/);
  assert.equal(twoWeeks(2, 5).direction, "building");
  assert.equal(twoWeeks(0, 3).direction, "new");
  assert.equal(twoWeeks(4, 5).direction, "steady");
});

test("history: days without a scan are left out of the rates, not counted as zero", () => {
  // Without the gap rule, three empty unscanned days would make 6/day look like ~3.4/day
  const h = twoWeeks(6, 6, { gaps: [1, 2, 3] });
  assert.equal(h.direction, "steady");
  assert.match(h.note, /6\/day against 6\/day, on days Scout scanned \(4 and 7 days\)/);
  assert.equal(twoWeeks(6, 6, { gaps: [0, 1, 2, 3] }).direction, "insufficient", "3 scanned days in a week: too few");
});

test("history: the live daily counts win for the last 7 days; per day the trend's own key beats a member match; method changes are flagged", () => {
  const h = buildTrendHistory({
    trendKey: "k",
    dailyCounts: [{ day: daysAgo(1), posts: 9, scanned: true }],
    snapshots: [
      { trendKey: "k", day: daysAgo(1), postsOnDay: 4, computedAt: new Date(), method: 1 },
      { trendKey: "older spelling", day: daysAgo(10), postsOnDay: 7, computedAt: new Date(), method: 1 },
      { trendKey: "k", day: daysAgo(10), postsOnDay: 2, computedAt: new Date(), method: 2 },
    ],
    coverage: [coverageDay(daysAgo(1)), coverageDay(daysAgo(10))],
    collectingSince: new Date(NOW.getTime() - 12 * DAY),
    now: NOW,
  });
  assert.equal(h.days.find((d) => d.day === daysAgo(1))!.posts, 9, "recomputed after every scan");
  assert.equal(h.days.find((d) => d.day === daysAgo(10))!.posts, 2, "own key first");
  assert.equal(h.methodChanged, true);
  assert.match(HISTORY_NOTE, /status comes from the last 48 hours/);
});

test("DB: history follows a trend through a key change (shared member label), never another trend or another profile", async () => {
  const me = await newProfile();
  const other = await newProfile();
  const row = (profileId: string, trendKey: string, day: string, memberKeys: string[], postsOnDay = 2) => ({ profileId, trendKey, day, label: trendKey, memberKeys, computedAt: new Date(`${day}T12:00:00Z`), postsOnDay, postsInWindow: 5, postsLast24h: 1, authorCount: 2, status: "stable" as const, confidence: "low" as const, comparable: true, scanHours: 2, sourceCount: 4, lastPostAt: new Date(`${day}T11:00:00Z`) });
  await db.insert(s.trendSnapshotsTable).values([
    row(me.id, "ai coding tools", daysAgo(1), ["ai coding tools", "ai coding tool"]),
    row(me.id, "ai coding tool", daysAgo(9), ["ai coding tool"], 6),
    row(me.id, "pricing pages", daysAgo(9), ["pricing pages"]),
    row(other.id, "ai coding tools", daysAgo(9), ["ai coding tools"], 50),
  ]);
  await db.insert(s.scoutRunsTable).values([
    { profileId: me.id, status: "completed", createdAt: new Date(`${daysAgo(9)}T10:00:00Z`) },
    { profileId: me.id, status: "failed", createdAt: new Date(`${daysAgo(8)}T10:00:00Z`) },
  ]);
  const { snapshots, coverage, collectingSince } = await getTrendHistoryRows(me.id, "ai coding tools", daysAgo(29));
  assert.deepEqual(snapshots.map((r) => r.trendKey).sort(), ["ai coding tool", "ai coding tools"], "the old spelling, not the unrelated trend or the other profile");
  assert.deepEqual(coverage.find((c) => c.day === daysAgo(8)), { day: daysAgo(8), scanHours: 0, failedRuns: 1, limitedRuns: 0, budgetSkips: 0 });
  assert.equal(collectingSince?.toISOString(), `${daysAgo(9)}T10:00:00.000Z`);
  assert.equal((await getTrendHistoryRows(other.id, "pricing pages", daysAgo(29))).snapshots.length, 0, "isolated");
});

test("DB: history adds context only; the lifecycle and ranking read the same with or without snapshots; $0", async () => {
  const me = await newProfile();
  await scanWithPosts(me.id, new Date(Date.now() - 2 * HOUR), "Pricing pages for SaaS", ["a", "b", "c"]);
  await computeTrends(me.id);
  await db.delete(s.trendSnapshotsTable).where(eq(s.trendSnapshotsTable.profileId, me.id));
  const before = await getRankedTrends(me.id);
  await db.insert(s.trendSnapshotsTable).values(
    Array.from({ length: 14 }, (_, n) => ({ profileId: me.id, trendKey: before[0].key, day: dayOf(new Date(Date.now() - (n + 1) * DAY)), label: "x", memberKeys: [before[0].key], computedAt: new Date(Date.now() - (n + 1) * DAY), postsOnDay: 40, postsInWindow: 100, postsLast24h: 40, authorCount: 9, status: "rising" as const, confidence: "high" as const, comparable: true, scanHours: 6, sourceCount: 10, lastPostAt: new Date(Date.now() - (n + 1) * DAY) })),
  );
  const after = await getRankedTrends(me.id);
  assert.deepEqual(after.map((r) => [r.id, r.lifecycle, r.liveScore]), before.map((r) => [r.id, r.lifecycle, r.liveScore]));
  const history = await loadTrendHistory(me.id, before[0]);
  assert.ok(history && history.days.some((d) => d.state === "observed"));
  assertNoPaidCalls();
});

// ---- 6. Privacy, surfaces and migration safety ----------------------------------------------

test("privacy: the snapshot table holds no post IDs, authors or text; only the trend page reads history", () => {
  const columns = Object.keys(s.trendSnapshotsTable).filter((k) => !k.startsWith("_") && k !== "enableRLS");
  for (const banned of ["platformPostId", "authorHandle", "content", "text", "representativeCandidateIds"]) assert.ok(!columns.includes(banned), banned);
  const read = (path: string) => readFileSync(path, "utf8");
  assert.match(read("app/trends/[id]/page.tsx"), /loadTrendHistory/);
  for (const path of ["app/page.tsx", "services/briefing/dailyBriefing.ts", "services/home/home.ts", "services/autopilot/tasks.ts"]) {
    let source = "";
    try {
      source = read(path);
    } catch {
      continue;
    }
    assert.doesNotMatch(source, /loadTrendHistory|trendSnapshots|getTrendHistoryRows/, `${path} doesn't read history`);
  }
  assert.doesNotMatch(read("services/trends/history.ts"), /openai|xApi|fetch\(/i, "database only");
});

test("migration: additive only, with a matching manual rollback", () => {
  const up = readFileSync("drizzle/20261218104839_trend_snapshots/migration.sql", "utf8");
  assert.match(up, /CREATE TABLE "trend_snapshots"/);
  assert.match(up, /ALTER TABLE "x_posts" ADD COLUMN "metricsFetchedAt" timestamp with time zone;/);
  assert.match(up, /ALTER TABLE "peer_post_stats" ADD COLUMN "metricsFetchedAt" timestamp with time zone;/);
  assert.match(up, /ON DELETE CASCADE/);
  assert.doesNotMatch(up, /\bDROP\b|^\s*UPDATE\b|DELETE FROM|hookPattern/im, "no data change, no backfill, no hookPattern");
  const down = readFileSync("drizzle/rollbacks/20261218104839_trend_snapshots.down.sql", "utf8");
  // Read as text only (quoted inputs, never executed here; the rollback was tested on a disposable database)
  for (const statement of ['DROP TABLE IF EXISTS "trend_snapshots";', 'ALTER TABLE "x_posts" DROP COLUMN IF EXISTS "metricsFetchedAt";', 'ALTER TABLE "peer_post_stats" DROP COLUMN IF EXISTS "metricsFetchedAt";']) {
    assert.ok(down.includes(statement), statement);
  }
  assert.match(down, /DELETE FROM drizzle\.__drizzle_migrations WHERE name = '20261218104839_trend_snapshots';/);
});

test("DB: legacy metric rows are untouched by the migration (null read times, metrics unchanged)", async () => {
  const { userId, handle } = await cachedAccount();
  const id = nextId();
  await db.insert(s.xPostsTable).values({ platformPostId: id, authorPlatformUserId: userId, authorHandle: handle, content: "t", url: "u", kind: "post", metrics: { likes: 3 }, postedAt: new Date() });
  const rows = await db.select({ at: s.xPostsTable.metricsFetchedAt, metrics: s.xPostsTable.metrics }).from(s.xPostsTable).where(inArray(s.xPostsTable.platformPostId, [id]));
  assert.deepEqual(rows, [{ at: null, metrics: { likes: 3 } }]);
});
