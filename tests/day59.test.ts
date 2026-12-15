// Day 59 Trend Intelligence 2.0: lifecycle (Emerging / Rising / Established /
// Cooling / Insufficient data) read at a supplied time from the stored trend,
// momentum kept apart from personal relevance, Facts vs Scout's read, one
// next step that opens an existing flow, the Trends page's filter and order
// from the same read, the Daily Mission's Create lane, isolation, budget and
// $0 per view. Synthetic data only; OpenAI and X are mocked. Database tests
// run sequentially on the local test database.
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { getTrendOpenings } from "@/db/queries/trends";
import * as s from "@/db/schema";
import { buildTrends, type Coverage, type TrendPost } from "@/lib/trends/detect";
import {
  BUDGET_NOTE,
  compareTrendReads,
  LIFECYCLE,
  liveBreakdown,
  liveOpportunity,
  readTrend,
  TREND_LIFECYCLES,
  type TrendLifecycle,
  trendLifecycle,
  type TrendViewInput,
} from "@/lib/trends/lifecycle";
import { loadDailyBriefing, type MissionLaneView } from "@/services/briefing/dailyBriefing";
import { choosePostBasis } from "@/services/content/postBasis";
import { loadInbox } from "@/services/inbox/inbox";
import { loadTrendView, loadTrendViews } from "@/services/trends/view";

import { cleanup, getProfile, newProfile, rememberXUsage, setOverrides } from "./helpers/db";
import { lead } from "./helpers/fixtures";
import { ai, installMocks, nextId, x, xOAuth } from "./helpers/mocks";

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  ai.calls.length = 0;
  x.calls.length = 0;
  xOAuth.userTokenCalls.length = 0;
});

const HOUR = 3_600_000;
const NOW = new Date("2026-12-15T12:00:00.000Z");
const at = (hoursAgo: number, now = NOW) => new Date(now.getTime() - hoursAgo * HOUR);

/** Posts per UTC day over the 7 days ending at `now`, oldest first */
const days = (counts: number[], now = NOW) =>
  counts.map((posts, i) => ({ day: new Date(now.getTime() - (counts.length - 1 - i) * 24 * HOUR).toISOString().slice(0, 10), posts }));

/** A synthetic stored trend: rising, relevant, checked an hour ago */
function row(over: Partial<TrendViewInput> = {}, now = NOW): TrendViewInput {
  return {
    id: "00000000-0000-4000-8000-000000005901",
    label: "AI agents for small businesses",
    status: "rising",
    confidence: "medium",
    momentum: { windowHours: 24, current: 6, previous: 2, growthPct: 200, comparable: true, currentAuthors: 4 },
    dailyCounts: days([0, 0, 1, 0, 1, 2, 6], now),
    postCount: 10,
    authorCount: 5,
    firstPostAt: at(120, now),
    lastPostAt: at(2, now),
    updatedAt: at(1, now),
    relevance: 82,
    engagement: 340,
    opportunityScore: 71,
    opportunityBreakdown: { relevance: 29, momentum: 20, audience: 10, conversation: 5, openings: 0, confidence: 7 },
    ...over,
  };
}

const ctx = (over: Partial<Parameters<typeof readTrend>[1]> = {}) => ({ hasBrain: true, openings: [], writingBudgetLeft: true, ...over });
const life = (over: Partial<TrendViewInput> = {}) => trendLifecycle(row(over), NOW).lifecycle;

function post(over: Partial<TrendPost> & { hoursAgo: number }, now = NOW): TrendPost {
  const { hoursAgo, ...rest } = over;
  return {
    id: nextId(),
    label: "AI agents for small businesses",
    content: `Agents for a small shop ${nextId()}`,
    authorKey: `author-${nextId()}`,
    postedAt: at(hoursAgo, now),
    score: 80,
    metrics: { likes: 3, replies: 1, reposts: 0 },
    discoveryTopicId: null,
    reason: null,
    ...rest,
  };
}

const covered = (now = NOW): Coverage => ({ collectingSince: at(24 * 6, now), scansInCurrentWindow: 2, scansInPreviousWindow: 2 });

function assertNoPaidCalls() {
  assert.deepEqual(ai.calls, [], "no OpenAI call");
  assert.deepEqual(x.calls, [], "no X API call");
  assert.deepEqual(xOAuth.userTokenCalls, [], "no X user-token call");
}

// ---- Pure: lifecycle ----------------------------------------------------------------------

test("emerging: new in two covered windows, several accounts; the next step is a question to the audience", () => {
  const t = row({ status: "emerging", momentum: { windowHours: 24, current: 3, previous: 0, growthPct: null, comparable: true, currentAuthors: 3 }, postCount: 4, authorCount: 3, dailyCounts: days([0, 0, 0, 0, 0, 1, 3]) });
  const read = readTrend(t, ctx(), NOW);
  assert.equal(read.lifecycle.lifecycle, "emerging");
  assert.match(read.lifecycle.reason, /3 posts in the last 24 h after none/);
  assert.equal(read.action.kind, "question");
  assert.equal(read.action.href, `/studio?trend=${t.id}`);
  // A newly detected trend counts as emerging only when both windows were covered
  assert.equal(life({ status: "newly_detected", momentum: { windowHours: 24, current: 2, previous: 0, growthPct: null, comparable: true, currentAuthors: 2 } }), "emerging");
  assert.equal(life({ status: "newly_detected", momentum: { windowHours: 24, current: 2, previous: 0, growthPct: null, comparable: false }, dailyCounts: days([0, 0, 0, 0, 0, 1, 2]) }), "insufficient");
});

test("rising: growth across comparable windows; many accounts → a thread, with a video idea as a suggestion only", () => {
  const read = readTrend(row(), ctx(), NOW);
  assert.equal(read.lifecycle.lifecycle, "rising");
  assert.equal(read.lifecycle.reason, "6 posts in the last 24 h vs 2 in the 24 h before (+200%).");
  assert.equal(read.action.kind, "thread");
  assert.match(read.action.video ?? "", /suggestion only: Scout doesn't make or post videos/);
  assert.equal(read.score, 71, "rising keeps the stored momentum part");
  // Fewer posts or accounts: a post, not a thread
  assert.equal(readTrend(row({ postCount: 6, authorCount: 3 }), ctx(), NOW).action.kind, "post");
});

test("established: posts on several collected days from several accounts; the next step is the user's expert perspective", () => {
  const t = row({ status: "stable", momentum: { windowHours: 24, current: 2, previous: 2, growthPct: 0, comparable: true, currentAuthors: 2 }, dailyCounts: days([1, 2, 0, 1, 2, 1, 2]), postCount: 9, authorCount: 4 });
  const read = readTrend(t, ctx(), NOW);
  assert.equal(read.lifecycle.lifecycle, "established");
  assert.match(read.lifecycle.reason, /Posts on 6 different days in the last 7, from 4 accounts/);
  assert.equal(read.action.kind, "expert");
  assert.equal(read.score, 71 - 20 + 10, "momentum part as established");
  // Established doesn't need a window comparison: it's about sustained activity
  assert.equal(life({ ...t, momentum: { ...t.momentum, comparable: false }, status: "insufficient_history" }), "established");
  // Too thin to be established
  assert.equal(life({ ...t, dailyCounts: days([0, 0, 0, 0, 0, 2, 2]) }), "insufficient");
});

test("cooling: fewer posts than the window before, or no new post in 48 h while Scout kept scanning; next step: keep monitoring", () => {
  const declining = row({ status: "declining", momentum: { windowHours: 24, current: 1, previous: 6, growthPct: -83, comparable: true, currentAuthors: 1 } });
  const read = readTrend(declining, ctx(), NOW);
  assert.equal(read.lifecycle.lifecycle, "cooling");
  assert.match(read.lifecycle.reason, /1 post in the last 24 h, down from 6/);
  assert.equal(read.action.kind, "monitor");
  assert.equal(read.score, 71 - 20 + 2);
  // Quiet: last post 60 h ago, Scout checked 2 h ago
  assert.equal(life({ lastPostAt: at(60), updatedAt: at(2) }), "cooling");
  // Quiet only because Scout didn't look: not evidence of cooling
  assert.notEqual(life({ lastPostAt: at(60), updatedAt: at(50) }), "cooling");
});

test("insufficient data: scans don't cover two windows and activity is thin; the score loses its momentum part", () => {
  const t = row({ status: "newly_detected", confidence: "low", momentum: { windowHours: 24, current: 3, previous: 0, growthPct: null, comparable: false }, dailyCounts: days([0, 0, 0, 0, 0, 0, 3]), postCount: 3, authorCount: 2, opportunityScore: 51, opportunityBreakdown: { relevance: 29, momentum: 10, audience: 5, conversation: 4, openings: 0, confidence: 3 } });
  const read = readTrend(t, ctx(), NOW);
  assert.equal(read.lifecycle.lifecycle, "insufficient");
  assert.match(read.lifecycle.reason, /don't cover two comparable 24 h windows/);
  assert.equal(read.action.kind, "monitor");
  assert.equal(read.score, 41);
  assert.match(read.evidence.assessed.join(" "), /Thin data/);
});

test("a single viral post: engagement changes neither the lifecycle nor the opportunity score; its points stay capped", () => {
  assert.equal(life({ engagement: 50_000 }), life({ engagement: 0 }));
  assert.equal(liveOpportunity(row({ engagement: 50_000 }), "rising"), liveOpportunity(row({ engagement: 0 }), "rising"));
  const [draft] = buildTrends(
    [post({ hoursAgo: 3, metrics: { likes: 50_000, replies: 4_000, reposts: 9_000 } }), post({ hoursAgo: 30 }), post({ hoursAgo: 40 })],
    { collectingSince: at(10), scansInCurrentWindow: 1, scansInPreviousWindow: 0 },
    NOW,
  );
  assert.ok(draft);
  assert.ok(draft.scoreBreakdown.engagement <= 10);
  assert.equal(draft.momentum.comparable, false);
  assert.equal(trendLifecycle({ ...draft, updatedAt: NOW }, NOW).lifecycle, "insufficient", "one big post isn't momentum");
});

test("same author: a burst from one account isn't growth, even when the counts say +200%", () => {
  const posts = [
    post({ hoursAgo: 30, authorKey: "b" }),
    post({ hoursAgo: 34, authorKey: "c" }),
    ...[1, 2, 3, 4, 5, 6].map((h) => post({ hoursAgo: h, authorKey: "a" })),
  ];
  const [draft] = buildTrends(posts, covered(), NOW);
  assert.equal(draft.status, "rising", "the scan-time count still says rising");
  assert.equal(draft.momentum.currentAuthors, 1, "stored: one account in the current window");
  const read = trendLifecycle({ ...draft, updatedAt: NOW }, NOW);
  assert.notEqual(read.lifecycle, "rising");
  assert.match(read.reason, /one account/);
  // Trends stored before Day 59 have no per-window authors: the counts are used as before
  assert.equal(life({ momentum: { windowHours: 24, current: 6, previous: 2, growthPct: 200, comparable: true } }), "rising");
});

test("missing metrics: no engagement numbers is said plainly and never treated as zero interest in the lifecycle", () => {
  const [draft] = buildTrends([post({ hoursAgo: 2, metrics: null }), post({ hoursAgo: 3, metrics: null }), post({ hoursAgo: 30, metrics: null })], covered(), NOW);
  assert.equal(draft.engagement, 0);
  const read = readTrend(row({ engagement: 0 }), ctx(), NOW);
  assert.ok(read.evidence.observed.includes("No engagement numbers recorded"));
  assert.equal(read.lifecycle.lifecycle, "rising");
});

test("stale: not checked for 72 h → insufficient data; growth measured over a window ago isn't claimed as current", () => {
  const stale = trendLifecycle(row({ updatedAt: at(80), lastPostAt: at(81) }), NOW);
  assert.equal(stale.lifecycle, "insufficient");
  assert.equal(stale.stale, true);
  assert.match(stale.reason, /last checked it 3 days ago/);
  const old = trendLifecycle(row({ updatedAt: at(30), lastPostAt: at(31), dailyCounts: days([0, 0, 0, 0, 0, 2, 6]) }), NOW);
  assert.equal(old.lifecycle, "insufficient");
  assert.match(old.reason, /measured 30 hours ago/);
  // With sustained activity it is still a steady topic, just not "rising" any more
  assert.equal(trendLifecycle(row({ updatedAt: at(30), lastPostAt: at(31) }), NOW).lifecycle, "established");
  assert.equal(LIFECYCLE.momentumValidHours, 24);
});

test("bad timestamps: future, invalid or reversed times → insufficient data, no age claimed", () => {
  for (const bad of [{ lastPostAt: new Date(NOW.getTime() + HOUR) }, { lastPostAt: new Date("not a date") }, { firstPostAt: at(1), lastPostAt: at(5) }, { updatedAt: new Date(NOW.getTime() + 2 * HOUR) }]) {
    const read = readTrend(row(bad), ctx(), NOW);
    assert.equal(read.lifecycle.lifecycle, "insufficient");
    assert.equal(read.lifecycle.hoursSinceLast, null);
    assert.ok(!read.evidence.observed.some((f) => f.startsWith("Latest post")));
  }
  // Within the 5-minute clock skew: just posted
  assert.equal(life({ lastPostAt: new Date(NOW.getTime() + 60_000) }), "rising");
});

test("coverage differences: the same counts are Rising only when Scout's scans covered both windows", () => {
  const posts = [post({ hoursAgo: 30 }), post({ hoursAgo: 33 }), ...[1, 2, 3, 4, 5, 6].map((h) => post({ hoursAgo: h }))];
  const [withCoverage] = buildTrends(posts, covered(), NOW);
  const [without] = buildTrends(posts, { collectingSince: at(30), scansInCurrentWindow: 2, scansInPreviousWindow: 0 }, NOW);
  assert.equal(trendLifecycle({ ...withCoverage, updatedAt: NOW }, NOW).lifecycle, "rising");
  assert.equal(trendLifecycle({ ...without, updatedAt: NOW }, NOW).lifecycle, "insufficient");
});

test("niche vs popular: relevance outweighs volume in the score; momentum never depends on relevance", () => {
  const niche = [1, 3, 5, 26].map((h, i) => post({ hoursAgo: h, label: "Bookkeeping automations", authorKey: `n${i % 3}`, score: 92 }));
  const popular = Array.from({ length: 14 }, (_, i) => post({ hoursAgo: i < 10 ? i + 1 : 30 + i, label: "Crypto prices", authorKey: `p${i}`, score: 25, metrics: { likes: 900, replies: 80, reposts: 120 } }));
  const drafts = buildTrends([...niche, ...popular], covered(), NOW);
  const byLabel = (label: string) => drafts.find((d) => d.label === label)!;
  assert.ok(byLabel("Bookkeeping automations").opportunityScore > byLabel("Crypto prices").opportunityScore);
  for (const relevance of [5, 50, 95]) assert.equal(life({ relevance }), "rising", "relevance doesn't make or break momentum");
  assert.equal(readTrend(row({ relevance: 30 }), ctx(), NOW).relevance, "low");
  assert.equal(readTrend(row({ relevance: 82 }), ctx(), NOW).relevance, "high");
});

test("evidence: facts and Scout's read stay apart; nothing predicts reach or promises results", () => {
  const read = readTrend(row(), ctx({ openings: [{ opportunityId: "o1", postedAt: at(1) }] }), NOW);
  assert.deepEqual(read.evidence.observed, [
    "10 posts from 5 accounts in your scans",
    "6 in the last 24 h vs 2 the 24 h before",
    "Posts on 4 of the last 7 days",
    "Latest post 2 hours ago",
    "340 likes, replies and reposts on X",
    "1 open conversation in your Opportunities",
  ]);
  assert.match(read.evidence.assessed[0], /^Rising: /);
  assert.ok(read.evidence.assessed.includes("Close to your Scout Brain (82/100)"));
  assert.ok(read.evidence.assessed.includes("A sample of your niche, not all of X"));
  const everything = TREND_LIFECYCLES.flatMap((status) => {
    const r = readTrend(row({ status: status === "cooling" ? "declining" : status === "established" ? "stable" : status === "insufficient" ? "insufficient_history" : status }), ctx(), NOW);
    return [...r.evidence.observed, ...r.evidence.assessed, r.lifecycle.reason, r.action.text, r.action.video ?? ""];
  });
  assert.doesNotMatch(everything.join(" "), /\bwill (grow|go|get|reach)|predict(?!ion)|guarantee|go viral|followers|impressions/i);
});

test("determinism: the same row and time give the same read; ties break by relevance, recency, then id", () => {
  assert.deepEqual(readTrend(row(), ctx(), NOW), readTrend(row(), ctx(), new Date(NOW.getTime())));
  const a = { trend: { id: "a", relevance: 80, lastPostAt: at(2) }, read: readTrend(row(), ctx(), NOW) };
  const b = { trend: { id: "b", relevance: 80, lastPostAt: at(2) }, read: readTrend(row(), ctx(), NOW) };
  const c = { trend: { id: "c", relevance: 90, lastPostAt: at(5) }, read: readTrend(row(), ctx(), NOW) };
  assert.deepEqual([b, a, c].sort(compareTrendReads).map((v) => v.trend.id), ["c", "a", "b"]);
  assert.deepEqual([a, c, b].sort(compareTrendReads).map((v) => v.trend.id), ["c", "a", "b"]);
  // The live score is never above the stored one, and its parts add up
  for (const lifecycle of TREND_LIFECYCLES) {
    const t = row();
    const live = liveOpportunity(t, lifecycle);
    assert.ok(live <= t.opportunityScore!);
    assert.equal(Object.values(liveBreakdown(t.opportunityBreakdown!, lifecycle)).reduce((x, y) => x + y, 0), live);
  }
});

test("mission: Create skips an unsaved cooling trend and says the lifecycle of the one it picks", () => {
  const base = { auto: false, now: NOW, localDate: "2026-12-15", planTasks: [], expertise: [], knownFor: [], chosenTopics: [], brainTopics: [], audience: [], usedTopics: new Set<string>(), usedTrendIds: new Set<string>(), avoidTopics: new Set<string>(), autoMinTrendRelevance: 60 };
  const cooling = { id: "t1", label: "Old news", saved: false, relevance: 90, lastPostAt: at(60), lifecycle: "cooling" as TrendLifecycle };
  const rising = { id: "t2", label: "AI agents for small businesses", saved: false, relevance: 80, lastPostAt: at(2), lifecycle: "rising" as TrendLifecycle };
  const pick = choosePostBasis({ ...base, trends: [cooling, rising] });
  assert.equal(pick.ok && pick.trendId, "t2");
  assert.match(pick.ok ? pick.why : "", /"AI agents for small businesses" \(rising in your scans, 80% relevant to you\)/);
  // Saved: the user's choice stands
  assert.equal((choosePostBasis({ ...base, trends: [{ ...cooling, saved: true }, rising] }) as { trendId?: string }).trendId, "t1");
  // Already used: no duplicate
  assert.equal((choosePostBasis({ ...base, trends: [rising], usedTrendIds: new Set(["t2"]) }) as { ok: boolean }).ok, false);
});

// ---- Database ----------------------------------------------------------------------------

/** A stored trend at real time (`updatedAt` and post times relative to now) */
async function storedTrend(profileId: string, over: Partial<typeof s.trendsTable.$inferInsert> = {}) {
  const now = new Date();
  const base = row({}, now);
  const [created] = await db
    .insert(s.trendsTable)
    .values({
      profileId,
      key: `trend ${nextId()}`,
      label: base.label,
      terms: [],
      summary: "Synthetic trend.",
      status: base.status,
      confidence: base.confidence,
      score: 60,
      relevance: base.relevance,
      scoreBreakdown: { momentum: 25, relevance: 29, engagement: 3, sources: 10, freshness: 10 },
      momentum: base.momentum,
      dailyCounts: base.dailyCounts,
      postCount: base.postCount,
      authorCount: base.authorCount,
      engagement: base.engagement,
      representativeCandidateIds: [],
      firstPostAt: base.firstPostAt,
      lastPostAt: base.lastPostAt,
      opportunityScore: base.opportunityScore ?? 0,
      opportunityBreakdown: base.opportunityBreakdown,
      updatedAt: base.updatedAt,
      ...over,
    })
    .returning();
  return created;
}

/** A candidate post in one of the profile's runs; with an opportunity on the same X post when asked */
async function candidate(profileId: string, { postId = nextId(), hoursAgo = 1, opportunity = null as null | { status?: s.Opportunity["status"]; score?: number } } = {}) {
  const [r] = await db.insert(s.scoutRunsTable).values({ profileId, status: "completed", completedAt: new Date() }).returning();
  const postedAt = new Date(Date.now() - hoursAgo * HOUR);
  const [c] = await db
    .insert(s.scoutCandidatesTable)
    .values({ runId: r.id, profileId, platform: "x", platformPostId: postId, authorHandle: "founder", content: "How are you using AI agents?", url: "https://x.com/founder/status/1", kind: "post", postedAt, source: "x_api", topic: "AI agents for small businesses", score: 80, scoredAt: new Date() })
    .returning();
  let opportunityId: string | null = null;
  if (opportunity) {
    const [o] = await db
      .insert(s.opportunitiesTable)
      .values({ scoutRunId: r.id, profileId, platform: "x", platformPostId: postId, postUrl: "https://x.com/founder/status/1", authorHandle: "founder", content: "How are you using AI agents?", score: opportunity.score ?? 85, topic: "AI agents", reason: "r", postedAt, status: opportunity.status ?? "new" })
      .returning();
    opportunityId = o.id;
  }
  return { candidateId: c.id, postId, opportunityId };
}

test("join: an active open conversation of a rising trend links to the existing opportunity; deduplicated, isolated", async () => {
  const me = await newProfile();
  const other = await newProfile();
  const open = await candidate(me.id, { opportunity: { score: 90 } });
  const done = await candidate(me.id, { opportunity: { status: "dismissed" } });
  // Another profile's opportunity on a post with the same id is never linked
  const foreign = await candidate(other.id, { opportunity: { score: 99 } });
  const mine = await candidate(me.id, { postId: foreign.postId });
  const t = await storedTrend(me.id, { representativeCandidateIds: [open.candidateId, open.candidateId, done.candidateId, mine.candidateId] });

  // A second trend sharing the post: each lists it once
  const shared = await storedTrend(me.id, { representativeCandidateIds: [open.candidateId] });
  const openings = await getTrendOpenings(me.id, [t, shared]);
  assert.deepEqual(openings.get(t.id)?.map((o) => o.opportunityId), [open.opportunityId]);
  assert.deepEqual(openings.get(shared.id)?.map((o) => o.opportunityId), [open.opportunityId]);
  const { read } = await loadTrendView(await getProfile(me.id), t);
  assert.equal(read.action.kind, "join");
  assert.equal(read.action.href, `/opportunities/${open.opportunityId}`);
  assert.ok(read.evidence.observed.includes("1 open conversation in your Opportunities"));
  // B sees none of A's trends
  assert.deepEqual((await loadTrendViews(await getProfile(other.id), {})).views, []);
  assertNoPaidCalls();
});

test("missing Scout Brain: relevance isn't called personal and the step isn't 'your expert perspective'", async () => {
  const me = await newProfile();
  await db.update(s.profilesTable).set({ voiceBrain: null, interestBrain: null, goalBrain: null }).where(eq(s.profilesTable.id, me.id));
  await storedTrend(me.id, { status: "stable", momentum: { windowHours: 24, current: 2, previous: 2, growthPct: 0, comparable: true, currentAuthors: 2 }, dailyCounts: days([1, 2, 0, 1, 2, 1, 2], new Date()), postCount: 9, authorCount: 4 });
  const { views, hasBrain } = await loadTrendViews(await getProfile(me.id), {});
  assert.equal(hasBrain, false);
  assert.equal(views[0].read.lifecycle.lifecycle, "established");
  assert.equal(views[0].read.relevance, "unknown");
  assert.equal(views[0].read.action.kind, "post");
  assert.equal(views[0].read.action.video, null);
  assert.ok(views[0].read.evidence.assessed.some((a) => /no Scout Brain/.test(a)));
  assertNoPaidCalls();
});

test("writing budget used up: trends, evidence and steps stay; the step says Scout can't draft it; still $0", async () => {
  const me = await newProfile({ monthlyReplyUsd: 0 });
  await storedTrend(me.id);
  const aiRowsBefore = (await db.select().from(s.aiUsageTable).where(eq(s.aiUsageTable.profileId, me.id))).length;
  const { views, writingBudgetLeft } = await loadTrendViews(await getProfile(me.id), {});
  assert.equal(writingBudgetLeft, false);
  assert.equal(views[0].read.action.budgetNote, BUDGET_NOTE);
  assert.equal(views[0].read.action.href?.startsWith("/studio?trend="), true, "writing it yourself stays possible");
  await setOverrides(me.id, {});
  assert.equal((await loadTrendViews(await getProfile(me.id), {})).views[0].read.action.budgetNote, null);
  assert.equal((await db.select().from(s.aiUsageTable).where(eq(s.aiUsageTable.profileId, me.id))).length, aiRowsBefore);
  assertNoPaidCalls();
});

test("flags off: viewing trends prepares, publishes and schedules nothing; every step is a link inside Scout", async () => {
  const saved = { publishing: process.env.X_PUBLISHING_ENABLED, autoPrepare: process.env.INBOX_AUTO_PREPARE_ENABLED };
  delete process.env.X_PUBLISHING_ENABLED;
  process.env.INBOX_AUTO_PREPARE_ENABLED = "false";
  try {
    const me = await newProfile();
    const open = await candidate(me.id, { opportunity: {} });
    const t = await storedTrend(me.id, { representativeCandidateIds: [open.candidateId] });
    await storedTrend(me.id, { status: "declining", label: "Cooling topic" });
    const { views } = await loadTrendViews(await getProfile(me.id), {});
    await loadTrendView(await getProfile(me.id), t);
    for (const { read } of views) assert.ok(read.action.href === null || read.action.href.startsWith("/"), "internal links only");
    const drafts = await db.select().from(s.contentDraftsTable).where(eq(s.contentDraftsTable.profileId, me.id));
    const publications = await db.select().from(s.xPublicationsTable).where(eq(s.xPublicationsTable.profileId, me.id));
    assert.deepEqual(drafts, []);
    assert.deepEqual(publications, []);
    assertNoPaidCalls();
  } finally {
    if (saved.publishing === undefined) delete process.env.X_PUBLISHING_ENABLED;
    else process.env.X_PUBLISHING_ENABLED = saved.publishing;
    if (saved.autoPrepare === undefined) delete process.env.INBOX_AUTO_PREPARE_ENABLED;
    else process.env.INBOX_AUTO_PREPARE_ENABLED = saved.autoPrepare;
  }
});

test("Daily Mission: trends steer Create (rising over a higher-scored cooling one), four lanes, stable across views, $0", async () => {
  const me = await newProfile();
  await lead(me.id);
  await storedTrend(me.id, { label: "Quiet topic", status: "declining", opportunityScore: 95, opportunityBreakdown: { relevance: 35, momentum: 20, audience: 15, conversation: 10, openings: 10, confidence: 5 } });
  await storedTrend(me.id, { label: "AI agents for small businesses" });
  const profile = await getProfile(me.id);
  const view = async () => {
    const now = new Date();
    return loadDailyBriefing(profile, await loadInbox(profile, now), now);
  };
  const first = await view();
  const second = await view();
  const create = (lanes: MissionLaneView[]) => lanes.find((l) => l.lane === "create")!;
  assert.deepEqual(first.lanes.map((l) => l.lane), ["engage", "create", "convert", "improve"], "no fifth lane");
  assert.match(create(first.lanes).empty?.detail ?? "", /^Scout would write about "AI agents for small businesses"\. .*rising in your scans/);
  assert.deepEqual(second.lanes, first.lanes, "no reshuffle between views");
  const drafts = await db.select().from(s.contentDraftsTable).where(eq(s.contentDraftsTable.profileId, me.id));
  assert.deepEqual(drafts, [], "viewing prepares nothing");
  assertNoPaidCalls();
});

test("score and filter: the Momentum filter returns exactly the trends whose badge says so, best live score first", async () => {
  const me = await newProfile();
  const now = new Date();
  await storedTrend(me.id, { label: "Rising one" });
  await storedTrend(me.id, { label: "Cooling one", status: "declining", opportunityScore: 85, opportunityBreakdown: { relevance: 35, momentum: 20, audience: 15, conversation: 10, openings: 0, confidence: 5 } });
  await storedTrend(me.id, { label: "Stale one", updatedAt: new Date(now.getTime() - 80 * HOUR), lastPostAt: new Date(now.getTime() - 81 * HOUR) });
  await storedTrend(me.id, { label: "Established one", status: "stable", dailyCounts: days([1, 2, 0, 1, 2, 1, 2], now), postCount: 9, authorCount: 4 });
  const profile = await getProfile(me.id);
  const all = (await loadTrendViews(profile, {}, now)).views;
  assert.equal(all.length, 4);
  for (let i = 1; i < all.length; i++) assert.ok(all[i - 1].read.score >= all[i].read.score, "ordered by the score shown");
  assert.equal(all[0].trend.label, "Rising one", "the cooling trend's higher stored score doesn't put it first");
  let seen = 0;
  for (const lifecycle of TREND_LIFECYCLES) {
    const filtered = (await loadTrendViews(profile, { lifecycle }, now)).views;
    assert.ok(filtered.every((v) => v.read.lifecycle.lifecycle === lifecycle));
    assert.deepEqual(filtered.map((v) => v.trend.id), all.filter((v) => v.read.lifecycle.lifecycle === lifecycle).map((v) => v.trend.id));
    seen += filtered.length;
  }
  assert.equal(seen, all.length, "every trend appears under exactly one filter");
  assertNoPaidCalls();
});

test("no external actions: the lifecycle, the view and the page components have no path to OpenAI, X or writes", () => {
  for (const file of ["lib/trends/lifecycle.ts", "services/trends/view.ts", "components/trends/TrendRead.tsx"]) {
    const code = readFileSync(file, "utf8");
    assert.doesNotMatch(code, /from "openai"|getOpenAI|@\/lib\/ai\/client|fetch\(|xClient|services\/x\/|\.insert\(|\.update\(|\.delete\(|createDraft|preparePost|generateTrendInsight/, file);
  }
  const page = readFileSync("app/trends/page.tsx", "utf8");
  assert.doesNotMatch(page, /generateTrendInsight|computeTrends|runScout/);
});
