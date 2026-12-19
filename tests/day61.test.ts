// Day 61 Competitor Intelligence 2.0: one performance methodology for Day 51
// formats, Day 60 hooks, topics and Growth Strategy peer findings (settled
// readings only, each account against its own posts read at a similar age);
// topic intelligence with frequency, momentum, performance and relevance kept
// apart; conservative content gaps and positioning from the Scout Brain;
// recommendations that separate facts from Scout's read. X and OpenAI are
// mocked; nothing here makes a paid call.
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { getPeerStats } from "@/db/queries/peers";
import * as s from "@/db/schema";
import {
  type Competitor,
  type CompetitorPost,
  contentGaps,
  formatPatterns,
  GAP_MAX_STALE_DAYS,
  GAP_MIN_CONVERSATIONS,
  type GapCandidate,
  NO_TOPIC_PREFERENCES,
  OWN_COVERED_POSTS,
  recommendations,
  toPatternPost,
  topicCoverage,
  topicStats,
} from "@/lib/competitors/analysis";
import { analyzePatterns, observationBand, type PatternFit } from "@/lib/content/patterns";
import { peerFindings,type PeerStat } from "@/lib/strategy/peers";
import { loadCompetitorIntelligence } from "@/services/competitors/intelligence";

import { cleanup, getProfile, newProfile, rememberXUsage, trackXUser } from "./helpers/db";
import { opportunity, trend } from "./helpers/fixtures";
import { ai, installMocks, nextId, x, xOAuth } from "./helpers/mocks";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = new Date("2026-12-15T12:00:00Z");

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

function assertNoPaidCalls() {
  assert.deepEqual(ai.calls, [], "no OpenAI call");
  assert.deepEqual(x.calls, [], "no X API call");
  assert.deepEqual(xOAuth.userTokenCalls, [], "no X user-token call");
}

// ---- Pure fixtures ---------------------------------------------------------------------

const competitor = (id: string): Competitor => ({ id, handle: id, displayName: null, followers: null, lookedUpAt: NOW });
let seq = 0;
/** Posted 3 days ago, numbers read 60 hours after posting (settled, first week) */
const post = (peerId: string, extra: Partial<CompetitorPost> = {}): CompetitorPost => {
  const postedAt = extra.postedAt ?? new Date(NOW.getTime() - 3 * DAY);
  return {
    peerId,
    handle: peerId,
    platformPostId: String(++seq),
    postedAt,
    recordedAt: new Date(NOW.getTime() - 2 * DAY),
    text: "A plain observation about building.",
    url: `https://x.com/${peerId}/status/${seq}`,
    likes: 10,
    replies: 2,
    reposts: 1,
    metricsReadFrom: new Date(postedAt.getTime() + 60 * HOUR),
    // Day 62.5.1: a recorded read time (approximate ones are counted, not compared)
    metricsExact: true,
    formats: [],
    topics: [],
    ...extra,
  };
};
const many = (n: number, make: (i: number) => CompetitorPost) => Array.from({ length: n }, (_, i) => make(i));
const cand = (topic: string, conversations: number, extra: Partial<GapCandidate> = {}): GapCandidate => ({
  topic,
  suitability: "A core topic of your own posts (Scout Brain)",
  conversations,
  trend: null,
  ownPosts: 0,
  ...extra,
});
const anyFit = (): PatternFit => ({ level: "unknown", reasons: ["Build your Scout Brain so Scout can tell whether it suits you."] });

/** Four accounts where questions get 3× the account's other posts (all read at a similar age) */
const questionNiche = (read?: (i: number) => Partial<CompetitorPost>) =>
  ["a", "b", "c", "d"].flatMap((id) => [
    ...many(4, (i) => post(id, { text: "Why do onboarding flows lose people at step two?", formats: ["question"], likes: 30, replies: 6, reposts: 3, ...read?.(i) })),
    ...many(6, (i) => post(id, { ...read?.(i) })),
  ]);

/** Two accounts, 32 posts with text, all about pricing */
const gapPosts = () => [...many(16, () => post("a", { topics: ["pricing"] })), ...many(16, () => post("b", { topics: ["pricing"] }))];
const pair = [competitor("a"), competitor("b")];
const rising = { id: "t1", label: "onboarding", lifecycle: "rising" as const, promotable: true };
const cooling = { id: "t2", label: "onboarding", lifecycle: "cooling" as const, promotable: false };

// ---- 1. Day 51 formats: comparable readings only ------------------------------------------------

test("formats: an unknown read time is never compared; no 'better at @x' from it", () => {
  const [question] = formatPatterns(questionNiche(() => ({ metricsReadFrom: null })), NOW).filter((p) => p.format === "question");
  assert.equal(question.posts, 16, "frequency is still counted");
  assert.equal(question.evidence?.comparablePosts, 0);
  assert.equal(question.evidence?.strength, "insufficient");
  assert.deepEqual([question.accountsHigher, question.accountsLower], [[], []], "no lift without known read times");
});

test("formats: a reading taken within 48h of posting is counted, not compared", () => {
  const early = questionNiche(() => ({ metricsReadFrom: new Date(NOW.getTime() - 3 * DAY + 20 * HOUR) }));
  const [question] = formatPatterns(early, NOW).filter((p) => p.format === "question");
  assert.equal(question.evidence?.comparablePosts, 0);
  assert.equal(question.evidence?.unsettled, 16, "left out, and said so");
  assert.equal(question.evidence?.performance, null);
});

test("formats: posts read at different ages after posting are not compared with each other", () => {
  // Questions read 3 days after posting, the rest read 40 days after: no common band
  const posts = ["a", "b", "c", "d"].flatMap((id) => [
    ...many(4, () => post(id, { formats: ["question"], likes: 30 })),
    ...many(6, () =>
      post(id, { postedAt: new Date(NOW.getTime() - 50 * DAY), recordedAt: new Date(NOW.getTime() - 9 * DAY), metricsReadFrom: new Date(NOW.getTime() - 10 * DAY) }),
    ),
  ]);
  const [question] = formatPatterns(posts, NOW).filter((p) => p.format === "question");
  assert.equal(question.evidence?.comparablePosts, 0, "a 2-day reading isn't measured against a 40-day one");
  assert.equal(observationBand(toPatternPost(posts[0]), NOW), "first_week");
  assert.equal(observationBand(toPatternPost(posts[4]), NOW), "later");
});

test("formats: settled, same-band readings are compared; the numbers equal the Day 60 format patterns", () => {
  const posts = questionNiche();
  const [question] = formatPatterns(posts, NOW).filter((p) => p.format === "question");
  assert.equal(question.evidence?.comparablePosts, 16);
  assert.equal(question.evidence?.performance, "above");
  assert.deepEqual(question.accountsHigher, ["a", "b", "c", "d"]);
  const day60 = analyzePatterns(posts.map(toPatternPost), { scope: "tracked_accounts", now: NOW }).find((e) => e.key === "format:question")!;
  for (const field of ["comparablePosts", "relative", "performance", "strength", "metricCoverage", "authorsAbove"] as const) {
    assert.deepEqual(question.evidence![field], day60[field], `one methodology: ${field}`);
  }
});

test("formats: a thread is never compared (X's thread metadata isn't stored)", () => {
  const [thread] = formatPatterns(many(12, () => post("a", { formats: ["thread"] })), NOW);
  assert.equal(thread.format, "thread");
  assert.equal(thread.evidence, null);
  assert.deepEqual(thread.accountsHigher, []);
});

test("formats: a zero baseline compares nothing (no divide by zero)", () => {
  const posts = ["a", "b"].flatMap((id) => [...many(5, () => post(id, { formats: ["question"] })), ...many(6, () => post(id, { likes: 0, replies: 0, reposts: 0 }))]);
  const [question] = formatPatterns(posts, NOW).filter((p) => p.format === "question");
  assert.equal(question.evidence?.comparablePosts, 0);
  assert.equal(question.evidence?.relative, null);
});

test("observation bands: documented ranges; a sub-second clock difference isn't a reading 'from the future'", () => {
  const at = (postedHoursAgo: number, readHoursAgo: number | null) =>
    observationBand({ postedAt: new Date(NOW.getTime() - postedHoursAgo * HOUR), metricsAt: readHoursAgo === null ? null : new Date(NOW.getTime() - readHoursAgo * HOUR) }, NOW);
  assert.equal(at(100, 90), "early");
  assert.equal(at(100, 40), "first_week");
  assert.equal(at(400, 100), "first_month");
  assert.equal(at(2000, 100), "later");
  assert.equal(at(100, null), "unknown");
  assert.equal(at(100, 101), "unknown", "read before it was posted");
  assert.equal(at(100, -2), "unknown", "hours in the future");
  assert.equal(observationBand({ postedAt: new Date(NOW.getTime() - 100 * HOUR), metricsAt: new Date(NOW.getTime() + 1) }, NOW), "first_week", "database microseconds");
});

// ---- 2. Topics: frequency, momentum and performance stay apart -----------------------------------

test("topics: performance comes from the shared comparison, separate from frequency; coverage is reported", () => {
  const posts = ["a", "b", "c", "d"].flatMap((id) => [
    ...many(4, () => post(id, { topics: ["pricing"], likes: 40 })),
    ...many(6, () => post(id, { topics: [] })),
  ]);
  const [pricing] = topicStats(posts, NOW);
  assert.equal(pricing.posts, 16);
  assert.equal(pricing.evidence?.performance, "above");
  assert.equal(pricing.evidence?.comparableAuthors, 4);
  assert.equal(pricing.direction, null, "no momentum claim from one short period");
  assert.deepEqual(topicCoverage(posts), { tagged: 16, total: 40 });

  const [few] = topicStats(many(3, () => post("a", { topics: ["hiring"] })), NOW);
  assert.equal(few.evidence?.strength, "insufficient");
  assert.equal(few.evidence?.performance, null, "frequent or not, no performance claim from three posts");
});

// ---- 3. Gaps: conservative, with positive evidence ------------------------------------------------

test("gaps: rare in tracked accounts is not enough; the rejection says why", () => {
  const result = contentGaps(gapPosts(), pair, [cand("onboarding", GAP_MIN_CONVERSATIONS - 1)], NO_TOPIC_PREFERENCES, NOW);
  assert.deepEqual(result.gaps, []);
  assert.equal(result.rejected.length, 1);
  assert.match(result.rejected[0].reason, /no evidence your audience cares: 2 conversations in your scans \(needs 3\)/);
});

test("gaps: wording is 'less represented in the accounts you track', never 'no one is talking about this'", () => {
  const { gaps } = contentGaps(gapPosts(), pair, [cand("onboarding", 6)], NO_TOPIC_PREFERENCES, NOW);
  assert.equal(gaps.length, 1);
  assert.match(gaps[0].evidence, /^Less represented in the accounts you track: mentioned in 0 of 32 posts/);
  const recs = recommendations({ gaps, topics: [], patterns: [], prefs: NO_TOPIC_PREFERENCES, analyzedPosts: 32, fit: anyFit });
  const all = JSON.stringify({ gaps, recs });
  assert.doesNotMatch(all, /no one|nobody is|no-one|untapped|everyone is missing/i);
});

test("gaps: a trend Scout would put forward is audience evidence; a cooling one isn't", () => {
  const withTrend = contentGaps(gapPosts(), pair, [cand("onboarding", 0, { trend: rising })], NO_TOPIC_PREFERENCES, NOW);
  assert.equal(withTrend.gaps.length, 1);
  assert.match(withTrend.gaps[0].evidence, /Trend "onboarding" in your scans is rising/);
  assert.deepEqual(withTrend.gaps[0].trend, rising);

  const withCooling = contentGaps(gapPosts(), pair, [cand("onboarding", 0, { trend: cooling })], NO_TOPIC_PREFERENCES, NOW);
  assert.deepEqual(withCooling.gaps, [], "an outdated trend is no reason");
  assert.match(withCooling.rejected[0].reason, /related trend "onboarding" is cooling, so it doesn't count/);
});

test("gaps: a topic the user already posts about is their positioning, not a gap", () => {
  const result = contentGaps(gapPosts(), pair, [cand("onboarding", 9, { ownPosts: OWN_COVERED_POSTS })], NO_TOPIC_PREFERENCES, NOW);
  assert.deepEqual(result.gaps, []);
  assert.equal(result.owned[0].topic, "onboarding");
  assert.match(result.owned[0].evidence, /You posted about it 3 times .* 0 of 32 posts/);
});

test("gaps: a stale sample claims none", () => {
  const old = gapPosts().map((p) => ({ ...p, recordedAt: new Date(NOW.getTime() - (GAP_MAX_STALE_DAYS + 1) * DAY) }));
  const result = contentGaps(old, pair, [cand("onboarding", 9)], NO_TOPIC_PREFERENCES, NOW);
  assert.deepEqual(result.gaps, []);
  assert.match(result.insufficient!, /older than 14 days/);
});

test("gaps: posts without text don't count (their stored labels may predate a topic)", () => {
  const textless = gapPosts().map((p) => ({ ...p, text: null }));
  const result = contentGaps(textless, pair, [cand("onboarding", 9)], NO_TOPIC_PREFERENCES, NOW);
  assert.deepEqual(result.gaps, []);
  assert.match(result.insufficient!, /posts whose text Scout still holds.*So far: 0 posts/);
});

test("gaps: a well-represented topic is neither a gap nor listed as rejected", () => {
  const result = contentGaps(gapPosts(), pair, [cand("pricing", 9)], NO_TOPIC_PREFERENCES, NOW);
  assert.deepEqual([result.gaps, result.rejected, result.owned], [[], [], []]);
});

// ---- 4. Recommendations -------------------------------------------------------------------------

test("recommendations: a structure only with comparable evidence above the usual post, and never against the user's rules", () => {
  const posts = questionNiche();
  const patterns = formatPatterns(posts, NOW);
  const recs = recommendations({ gaps: [], topics: [], patterns, prefs: NO_TOPIC_PREFERENCES, analyzedPosts: posts.length, fit: anyFit });
  const format = recs.find((r) => r.id === "format:question")!;
  assert.equal(format.kind, "format", "the Day 51 id is kept: Autopilot steps still match");
  assert.match(format.evidence, /each against posts read at a similar age/);
  assert.equal(format.nextStep.href, "/studio?from=competitors&pattern=format%3Aquestion");
  assert.equal(format.related, null);

  const ruled = recommendations({
    gaps: [],
    topics: [],
    patterns,
    prefs: NO_TOPIC_PREFERENCES,
    analyzedPosts: posts.length,
    fit: () => ({ level: "poor", reasons: ['You told Scout: "No questions in my posts".'] }),
  });
  assert.ok(!ruled.some((r) => r.kind === "format"), "explicit rules win over what performs");

  const unknownTimes = formatPatterns(questionNiche(() => ({ metricsReadFrom: null })), NOW);
  assert.ok(!recommendations({ gaps: [], topics: [], patterns: unknownTimes, prefs: NO_TOPIC_PREFERENCES, analyzedPosts: 40, fit: anyFit }).some((r) => r.kind === "format"), "no unsupported Day 51 claim");
});

test("recommendations: facts, Scout's read, relevance and next step are separate; a related trend only when promotable", () => {
  const { gaps } = contentGaps(gapPosts(), pair, [cand("onboarding", 6, { trend: rising })], NO_TOPIC_PREFERENCES, NOW);
  const [rec] = recommendations({ gaps, topics: [], patterns: [], prefs: NO_TOPIC_PREFERENCES, analyzedPosts: 32, fit: anyFit });
  assert.equal(rec.id, "gap:onboarding");
  assert.match(rec.evidence, /0 of 32 posts/, "facts cite the sample");
  assert.match(rec.why, /isn't proof nobody covers it/, "Scout's read states its limit");
  assert.match(rec.relevance!, /core topic of your own posts/);
  assert.deepEqual(rec.related, { label: "Trend: onboarding (rising)", href: "/trends/t1" });
  assert.equal(rec.nextStep.href, "/studio?topic=onboarding&from=competitors", "Studio only when the user clicks");
});

test("recommendations: a topic picking up among tracked accounts isn't pushed while its trend is cooling", () => {
  const early = many(12, (i) => post("a", { postedAt: new Date(NOW.getTime() - (30 - i) * DAY), topics: i < 2 ? ["pricing"] : [] }));
  const late = many(12, (i) => post(i % 2 ? "a" : "b", { postedAt: new Date(NOW.getTime() - (10 - i * 0.5) * DAY), topics: i < 8 ? ["pricing"] : [] }));
  const [pricing] = topicStats([...early, ...late], NOW);
  assert.equal(pricing.direction, "more");
  const cool = { ...cooling, label: "pricing" };
  const recs = recommendations({ gaps: [], topics: [{ ...pricing, trend: cool }], patterns: [], prefs: NO_TOPIC_PREFERENCES, analyzedPosts: 24, fit: anyFit });
  assert.ok(!recs.some((r) => r.kind === "rising_topic"));
  const warm = recommendations({ gaps: [], topics: [{ ...pricing, trend: { ...rising, label: "pricing" } }], patterns: [], prefs: NO_TOPIC_PREFERENCES, analyzedPosts: 24, fit: anyFit });
  assert.ok(warm.some((r) => r.kind === "rising_topic" && r.related?.href === "/trends/t1"));
});

test("recommendations: a frequent shared topic makes no performance claim without comparable posts (no pooled medians)", () => {
  const posts = [...many(10, () => post("a", { topics: ["pricing"], metricsReadFrom: null })), ...many(10, () => post("b", { topics: ["pricing"], metricsReadFrom: null }))];
  const recs = recommendations({ gaps: [], topics: topicStats(posts, NOW), patterns: [], prefs: NO_TOPIC_PREFERENCES, analyzedPosts: 20, fit: anyFit });
  const shared = recs.find((r) => r.kind === "shared_topic")!;
  assert.match(shared.evidence, /How these posts perform isn't compared yet/);
  assert.doesNotMatch(shared.evidence, /median public engagement/i);
});

// ---- 5. Growth Strategy peer findings: the same rules ------------------------------------------------

const peerStat = (extra: Partial<PeerStat>): PeerStat => {
  const postedAt = extra.postedAt ?? new Date(NOW.getTime() - 10 * DAY);
  return { postedAt, lengthBucket: "standard", hookType: "statement", topics: [], likes: 10, replies: 2, reposts: 1, impressions: 1000, metricsAt: new Date(postedAt.getTime() + 3 * DAY), metricsExact: true, ...extra };
};
const peerSample = (metricsAt?: (i: number, postedAt: Date) => Date | null) =>
  Array.from({ length: 14 }, (_, i) => {
    const postedAt = new Date(NOW.getTime() - (5 + i * 2) * DAY);
    const question = i < 6;
    return peerStat({ postedAt, hookType: question ? "question" : "statement", replies: question ? 9 : 2, ...(metricsAt ? { metricsAt: metricsAt(i, postedAt) } : {}) });
  });

test("peer findings: settled readings in the same band are compared; unknown read times give none", () => {
  const found = peerFindings(peerSample(), NOW).find((f) => f.dimension === "hook" && f.metric === "replies");
  assert.equal(found?.group, "question");
  assert.equal(found?.direction, "higher");
  assert.ok(found!.lift > 3);
  assert.deepEqual(peerFindings(peerSample(() => null), NOW), [], "the 14-day cache expired: nothing is claimed");
});

test("peer findings: readings at different ages aren't mixed", () => {
  // Questions read 3 days after posting, statements read weeks later
  const mixed = peerSample((i, postedAt) => new Date(postedAt.getTime() + (i < 6 ? 3 : 40) * DAY > NOW.getTime() ? NOW.getTime() : postedAt.getTime() + (i < 6 ? 3 : 40) * DAY));
  assert.ok(!peerFindings(mixed, NOW).some((f) => f.dimension === "hook" && f.group === "question"));
});

// ---- 6. With the database -----------------------------------------------------------------------

async function withTopics(profileId: string, labels: string[]) {
  const p = await getProfile(profileId);
  const stored = p.interestBrain as unknown as { data: { topics: { name: string; tier: string }[] }; edits: Record<string, unknown> };
  const template = stored.data.topics[0];
  await db
    .update(s.profilesTable)
    .set({ interestBrain: { ...stored, data: { ...stored.data, topics: labels.map((name) => ({ ...template, name, tier: "core" })) }, edits: { ...stored.edits, topics: undefined } } as never })
    .where(eq(s.profilesTable.id, profileId));
}

/** A tracked account with posts in the shared cache, read by a scan 3 days after posting */
async function trackedAccount(profileId: string, handle: string, texts: string[]) {
  const userId = nextId();
  trackXUser(userId);
  await db.insert(s.xAccountsTable).values({ platformUserId: userId, handle }).onConflictDoNothing();
  const ids: string[] = [];
  for (const [i, text] of texts.entries()) {
    const id = nextId();
    ids.push(id);
    const postedAt = new Date(Date.now() - (4 + i * 0.25) * DAY);
    await db.insert(s.xPostsTable).values({
      platformPostId: id,
      authorPlatformUserId: userId,
      authorHandle: handle,
      content: text,
      url: `https://x.com/${handle}/status/${id}`,
      kind: "post",
      metrics: { likes: 10 + i, replies: 2, reposts: 1, impressions: 999_999 },
      postedAt,
      fetchedAt: new Date(postedAt.getTime() + 3 * DAY),
      // Day 62.5.1: a reading at a recorded time (approximate ones aren't compared)
      metricsFetchedAt: new Date(postedAt.getTime() + 3 * DAY),
    });
  }
  const [peer] = await db.insert(s.growthPeersTable).values({ profileId, platformUserId: userId, handle, followers: 5000, source: "manual", lookedUpAt: new Date() }).returning();
  return { peer, ids };
}

const PRICING = Array.from({ length: 16 }, (_, i) => `Pricing lesson ${i}: charge more than feels comfortable.`);

test("DB: a gap from the Scout Brain with audience evidence and a rising trend; $0; facts and read kept apart", async () => {
  const me = await newProfile();
  await withTopics(me.id, ["pricing", "onboarding"]);
  await trackedAccount(me.id, "gaprivalone", PRICING);
  await trackedAccount(me.id, "gaprivaltwo", PRICING);
  for (let i = 0; i < GAP_MIN_CONVERSATIONS; i++) await opportunity(me.id, { topic: "onboarding", content: "How do you handle onboarding for new users?" });
  const risingTrend = await trend(me.id, "onboarding");

  const data = await loadCompetitorIntelligence(await getProfile(me.id));
  assertNoPaidCalls();
  assert.equal(data.hasBrain, true);
  const [gap] = data.gaps;
  assert.equal(gap.topic, "onboarding");
  assert.match(gap.suitability, /core topic of your own posts/);
  assert.equal(gap.trend?.id, risingTrend.id);
  assert.ok(gap.trend?.promotable);
  const rec = data.recommendations.find((r) => r.id === "gap:onboarding")!;
  assert.ok(rec.evidence && rec.why && rec.relevance && rec.related?.href === `/trends/${risingTrend.id}`);
  assert.ok(data.topics.find((t) => t.topic === "pricing")?.evidence, "pricing has comparison evidence");
  assert.deepEqual(data.topicCoverage, { tagged: 32, total: 32 });
  assert.ok(!JSON.stringify(data.gaps).includes("999999"), "impressions of other accounts never used");
});

test("DB: without a Scout Brain, topics stay descriptive and no gap or positioning is claimed", async () => {
  const me = await newProfile();
  await db.update(s.profilesTable).set({ interestBrain: null, topics: "pricing, onboarding" }).where(eq(s.profilesTable.id, me.id));
  await trackedAccount(me.id, "nobrainone", PRICING);
  await trackedAccount(me.id, "nobraintwo", PRICING);
  for (let i = 0; i < 4; i++) await opportunity(me.id, { topic: "onboarding", content: "Onboarding question" });
  const data = await loadCompetitorIntelligence(await getProfile(me.id));
  assert.equal(data.hasBrain, false);
  assert.deepEqual([data.gaps, data.owned, data.gapsRejected], [[], [], []]);
  assert.match(data.gapsInsufficient!, /Build your Scout Brain first/);
  assert.ok(data.topics.some((t) => t.topic === "pricing"), "what they post is still shown");
  assertNoPaidCalls();
});

test("DB: hooks and formats come from the same rows (one read), and agree with the formats section", async () => {
  const me = await newProfile();
  await withTopics(me.id, ["pricing"]);
  await trackedAccount(me.id, "samerowsone", PRICING);
  const data = await loadCompetitorIntelligence(await getProfile(me.id));
  assert.equal(data.content.sample.posts, data.posts.length);
  for (const pattern of data.patterns) {
    const day60 = data.content.observed.find((e) => e.key === `format:${pattern.format}`);
    if (pattern.evidence && day60) assert.equal(pattern.evidence.comparablePosts, day60.comparablePosts);
  }
});

test("DB: peer stats carry when their numbers were read; a recorded time outlives the cache, a legacy one doesn't", async () => {
  const me = await newProfile();
  const { peer, ids } = await trackedAccount(me.id, "readtimes", PRICING.slice(0, 3));
  await loadCompetitorIntelligence(await getProfile(me.id));
  const before = (await getPeerStats([peer.id])).get(peer.id)!;
  assert.ok(before.every((stat) => stat.metricsAt instanceof Date));
  await db.delete(s.xPostsTable).where(eq(s.xPostsTable.platformPostId, ids[0]));
  const after = (await getPeerStats([peer.id])).get(peer.id)!;
  assert.equal(after.filter((stat) => stat.metricsAt === null).length, 0, "Day 62.5: the recorded read time is kept with the numbers");
  // A row from before Day 62.5 (no recorded time): once the cache is gone, unknown, never guessed
  await db.update(s.peerPostStatsTable).set({ metricsFetchedAt: null }).where(eq(s.peerPostStatsTable.platformPostId, ids[0]));
  const legacy = (await getPeerStats([peer.id])).get(peer.id)!;
  assert.equal(legacy.filter((stat) => stat.metricsAt === null).length, 1, "unknown, never guessed");
});

// ---- 7. Static guarantees ------------------------------------------------------------------------

test("static: the analysis stays pure; Daily Mission gets no competitor lane; no AI or X in the page path", () => {
  const lib = readFileSync("lib/competitors/analysis.ts", "utf8");
  const service = readFileSync("services/competitors/intelligence.ts", "utf8");
  assert.doesNotMatch(lib, /from "@\/db|from "@\/services|from "@\/lib\/ai\/|from "@\/lib\/x\//);
  assert.doesNotMatch(service, /from "@\/lib\/ai\/|from "@\/lib\/x\/|from "@\/services\/x\/|getOpenAI/);
  // Day 63: the Create lane may cite a gap that passed every check here, from stored data only (read once, no ingestion)
  const briefing = readFileSync("services/briefing/dailyBriefing.ts", "utf8");
  assert.deepEqual(briefing.match(/loadCompetitorIntelligence\(.*\)/g), ["loadCompetitorIntelligence(profile, now, { ingest: false })"]);
  assert.doesNotMatch(lib, /accountLift|MIN_ACCOUNT_LIFT/, "the Day 51 lift is gone: one methodology");
});
