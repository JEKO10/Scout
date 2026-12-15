// Day 58 Opportunity Radar 2.0: live ranking (stored score with freshness
// recomputed for a supplied time), timing states, evidence kept apart from
// assessments, and its use in the feed, the Home inbox and the Daily
// Mission's Engage lane. Synthetic data only; OpenAI and X are mocked; the
// database tests run one file at a time on the local test database.
import "./setup/env";

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { desc, eq } from "drizzle-orm";

import db from "@/db";
import { freshOpportunities } from "@/db/queries/inbox";
import { countOpportunitiesByFilter, getOpportunities, getRadarContext, saveOpportunities } from "@/db/queries/opportunities";
import * as s from "@/db/schema";
import { CLOCK_SKEW_MS, liveScore, opportunityEvidence, radarView, rankOpportunities, TIMING_HOURS, timingOf } from "@/lib/opportunities/radar";
import type { OpportunityScoreBreakdown } from "@/lib/scout/types";
import { loadDailyBriefing } from "@/services/briefing/dailyBriefing";
import { loadInbox } from "@/services/inbox/inbox";

import { cleanup, getProfile, newProfile, rememberXUsage } from "./helpers/db";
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
// A fixed reference time: every pure result below is the same on every run
const NOW = new Date("2026-12-14T12:00:00.000Z");
const at = (hoursBefore: number, now = NOW) => new Date(now.getTime() - hoursBefore * HOUR);

/** A scoring breakdown with `ai` AI points (spread over the factors) and the freshness it got at scan time */
function breakdown(ai: number, freshness: number): OpportunityScoreBreakdown {
  const share = (max: number) => Math.round((ai * max) / 85);
  return { relevance: share(25), goalAlignment: share(20), expertiseFit: share(20), audienceValue: share(10), novelty: ai - share(25) - 2 * share(20) - share(10), freshness };
}

/** Scored right when Scout read it: the stored freshness is what the post had then */
const scored = (id: string, ai: number, postedAt: Date | null, freshnessThen = 15) => ({
  id,
  score: ai + freshnessThen,
  scoreBreakdown: breakdown(ai, freshnessThen),
  postedAt,
});

function assertNoPaidCalls() {
  assert.deepEqual(ai.calls, [], "no OpenAI call");
  assert.deepEqual(x.calls, [], "no X API call");
  assert.deepEqual(xOAuth.userTokenCalls, [], "no X user-token call");
}

// ---- Pure: timing --------------------------------------------------------------------

test("timing states use Scout's existing windows: 2 h, 12 h, 48 h", () => {
  assert.deepEqual(TIMING_HOURS, { fresh: 2, active: 12, aging: 48 });
  assert.equal(timingOf(at(1), NOW).state, "fresh");
  assert.equal(timingOf(at(2), NOW).state, "fresh");
  assert.equal(timingOf(at(6), NOW).state, "active");
  assert.equal(timingOf(at(30), NOW).state, "aging");
  assert.equal(timingOf(at(72), NOW).state, "stale");
});

test("missing, invalid and future timestamps: unknown age, never 'fresh' by accident; small clock skew is tolerated", () => {
  assert.deepEqual(timingOf(null, NOW), { state: "unknown", ageHours: null });
  assert.deepEqual(timingOf(new Date("not a date"), NOW), { state: "unknown", ageHours: null });
  // X's clock a little ahead of ours: just posted
  assert.deepEqual(timingOf(new Date(NOW.getTime() + CLOCK_SKEW_MS - 1000), NOW), { state: "fresh", ageHours: 0 });
  // Far in the future: invalid, not "fresh"
  assert.equal(timingOf(new Date(NOW.getTime() + 2 * HOUR), NOW).state, "unknown");
  // An unknown time earns no freshness: it ranks after the same match with a known fresh time
  const unknown = scored("u", 70, null);
  const future = scored("f", 70, new Date(NOW.getTime() + 2 * HOUR));
  const fresh = scored("k", 70, at(1));
  assert.equal(liveScore(unknown, NOW), 70);
  assert.equal(liveScore(future, NOW), 70);
  assert.equal(liveScore(fresh, NOW), 85);
  assert.deepEqual(rankOpportunities([unknown, future, fresh], NOW).map((o) => o.id), ["k", "f", "u"]);
});

// ---- Pure: ranking -------------------------------------------------------------------

test("deterministic at a fixed reference time; the freshness part is recomputed, the AI part kept", () => {
  const o = scored("a", 70, at(30));
  // 30 h: 15 × (1 − 28/70) = 9 points of freshness now (it had 15 when scored)
  assert.equal(liveScore(o, NOW), 79);
  assert.equal(liveScore(o, NOW), liveScore({ ...o }, new Date(NOW)));
  assert.equal(liveScore(o, at(-42)), 70, "72 h later: no freshness left");
  // No breakdown (no scoring record): the stored score as it is
  assert.equal(liveScore({ score: 77, scoreBreakdown: null, postedAt: at(100) }, NOW), 77);
  // The learning nudge stays part of the score
  const nudged = { ...o, score: o.score + 5, scoreBreakdown: { ...o.scoreBreakdown, learning: 5 } };
  assert.equal(liveScore(nudged, NOW), 84);
});

test("recent relevant beats older relevant; an older strong match beats a recent weak one", () => {
  const recent = scored("recent", 70, at(1));
  const older = scored("older", 70, at(30));
  assert.deepEqual(rankOpportunities([older, recent], NOW).map((o) => o.id), ["recent", "older"]);
  // Before Day 58 the frozen scores were equal (85 and 85) and the order fell to the post time;
  // the AI part decides between unequal matches: 80 + 9 now beats 40 + 15
  const strongOld = scored("strong-old", 80, at(30));
  const weakNew = scored("weak-new", 40, at(0.5));
  assert.deepEqual(rankOpportunities([weakNew, strongOld], NOW).map((o) => o.id), ["strong-old", "weak-new"]);
  // An old high score no longer holds the top: 85 scored 40 h ago (now 76) vs 80 scored an hour ago
  const stale = scored("old-85", 70, at(40));
  const fresh = scored("new-80", 65, at(1));
  assert.deepEqual(rankOpportunities([stale, fresh], NOW).map((o) => o.id), ["new-80", "old-85"]);
});

test("engagement never ranks: a viral off-topic post stays below a quiet relevant one; the evidence says what X showed", () => {
  const quietRelevant = { ...scored("quiet", 75, at(3)), content: "How do you price an AI tool for agencies?", topic: "AI pricing" };
  const viralOffTopic = { ...scored("viral", 20, at(3)), content: "Look at this sunset", topic: null };
  assert.deepEqual(rankOpportunities([viralOffTopic, quietRelevant], NOW).map((o) => o.id), ["quiet", "viral"]);
  const quiet = opportunityEvidence(quietRelevant, { now: NOW, engagement: { likes: 1, replies: 0 } });
  assert.deepEqual(quiet.observed, ["Posted 3 h ago", "Asks a question", "No replies yet when Scout read it"]);
  assert.ok(quiet.assessed.includes("Relevant to your topic: AI pricing"));
  const viral = opportunityEvidence(viralOffTopic, { now: NOW, engagement: { likes: 5000, replies: 800, reposts: 900 } });
  assert.deepEqual(viral.observed, ["Posted 3 h ago", "800 replies when Scout read it"]);
  assert.deepEqual(viral.assessed, [], "weak factors give no reasons");
  // Nothing predicts reach
  for (const line of [...quiet.observed, ...quiet.assessed, ...viral.observed]) assert.doesNotMatch(line, /viral|will |expected|predict|reach/i);
});

test("missing engagement metrics: no engagement line, nothing invented; ranking unaffected", () => {
  const o = { ...scored("a", 70, at(5)), content: "Shipping notes", topic: null };
  const evidence = opportunityEvidence(o, { now: NOW, engagement: null });
  assert.deepEqual(evidence.observed, ["Posted 5 h ago"]);
  assert.equal(radarView(o, { now: NOW }).score, liveScore(o, NOW));
  assert.equal(radarView(o, { now: NOW }).timingLabel, "Active");
});

test("lead intent vs an ordinary conversation: only Lead Scout's own finding adds the buying-intent reason", () => {
  const o = { ...scored("a", 70, at(5)), content: "Anyone know a tool that does this?", topic: null };
  assert.equal(opportunityEvidence(o, { now: NOW, lead: true }).assessed[0], "Lead Scout saw a possible buying-intent signal");
  assert.ok(!opportunityEvidence(o, { now: NOW, lead: false }).assessed.some((line) => /buying/i.test(line)), "'tool' in the text alone isn't a lead");
  // A lead doesn't change the conversation's score (no double counting)
  assert.equal(radarView(o, { now: NOW, lead: true }).score, radarView(o, { now: NOW, lead: false }).score);
});

// ---- Database ------------------------------------------------------------------------

async function run(profileId: string) {
  const [row] = await db.insert(s.scoutRunsTable).values({ profileId, status: "completed", completedAt: new Date() }).returning();
  return row;
}

/** An opportunity as scoring stores it (breakdown included), optionally with the candidate row X's counts came on */
async function scoredOpportunity(
  profileId: string,
  { ai: aiPoints = 70, ageHours = 1 as number, scoredAgeHours = undefined as number | undefined, author = "founder", content = "How do you find your first customers?", metrics = null as s.ScoutCandidate["metrics"] | null, status = "new" as s.Opportunity["status"] } = {},
) {
  const r = await run(profileId);
  const postedAt = new Date(Date.now() - ageHours * HOUR);
  const freshnessThen = Math.max(0, Math.min(15, Math.round(15 * (1 - Math.max(0, (scoredAgeHours ?? ageHours) - 2) / 70))));
  const postId = nextId();
  if (metrics) {
    await db.insert(s.scoutCandidatesTable).values({ runId: r.id, profileId, platform: "x", platformPostId: postId, authorHandle: author, content, url: `https://x.com/${author}/status/1`, kind: "post", metrics, postedAt, source: "x_api" });
  }
  const [row] = await db
    .insert(s.opportunitiesTable)
    .values({ scoutRunId: r.id, profileId, platform: "x", platformPostId: postId, postUrl: `https://x.com/${author}/status/1`, authorHandle: author, content, score: aiPoints + freshnessThen, scoreBreakdown: breakdown(aiPoints, freshnessThen), topic: "First customers", reason: "You've done this.", postedAt, status })
    .returning();
  return row;
}

async function missionFor(profileId: string, now = new Date()) {
  const profile = await getProfile(profileId);
  const inbox = await loadInbox(profile, now);
  return { inbox, mission: await loadDailyBriefing(profile, inbox, now) };
}

test("the feed ranks by the live score: a strong match scored yesterday drops below today's equal match", async () => {
  const me = await newProfile();
  // Both scored right when found: 70 AI points + 15 freshness = 85 stored
  const yesterday = await scoredOpportunity(me.id, { ageHours: 30, scoredAgeHours: 0 });
  const today = await scoredOpportunity(me.id, { ageHours: 1 });
  const feed = await getOpportunities(me.id, "new");
  assert.deepEqual(feed.map((o) => o.id), [today.id, yesterday.id]);
  // Stored scores are untouched
  assert.deepEqual(feed.map((o) => o.score), [85, 85]);
  assertNoPaidCalls();
});

test("duplicates: the same post is one opportunity; acted-upon posts leave the feed, Home and the mission", async () => {
  const me = await newProfile();
  const first = await scoredOpportunity(me.id);
  const r = await run(me.id);
  const again = await saveOpportunities(r.id, me.id, [{ platform: "x", platformPostId: first.platformPostId, postUrl: first.postUrl, authorPlatformUserId: null, authorHandle: "founder", content: first.content, score: 99, scoreBreakdown: first.scoreBreakdown, reason: "dup", suggestedAngle: null, topic: null, postedAt: first.postedAt, discoveryTopicId: null } as never]);
  assert.equal(again, 0, "not stored twice");
  assert.equal((await getOpportunities(me.id, "all")).length, 1);

  const replied = await scoredOpportunity(me.id, { ai: 80, status: "replied" });
  const dismissed = await scoredOpportunity(me.id, { ai: 80, status: "dismissed" });
  const ids = (await getOpportunities(me.id, "all")).map((o) => o.id);
  assert.ok(!ids.includes(replied.id) && !ids.includes(dismissed.id));
  const { inbox, mission } = await missionFor(me.id);
  const keys = inbox.items.map((i) => i.key);
  assert.equal(new Set(keys).size, keys.length, "no card twice");
  assert.ok(!keys.includes(`opportunity:${replied.id}`) && !keys.includes(`opportunity:${dismissed.id}`));
  assert.equal(mission.lanes.find((l) => l.lane === "engage")?.priority?.key, `opportunity:${first.id}`);
  assertNoPaidCalls();
});

test("evidence from stored data: X's counts from the scan's candidate row, Lead Scout's lead; another profile's rows never leak", async () => {
  const me = await newProfile();
  const other = await newProfile();
  const withCounts = await scoredOpportunity(me.id, { metrics: { likes: 3, replies: 2 } });
  const withoutCounts = await scoredOpportunity(me.id);
  // The other profile has the same post (shared X cache) with different counts, and a lead on it
  const theirs = await scoredOpportunity(other.id, { metrics: { likes: 900, replies: 300 } });
  await db.update(s.opportunitiesTable).set({ platformPostId: withCounts.platformPostId }).where(eq(s.opportunitiesTable.id, theirs.id));
  await db.update(s.scoutCandidatesTable).set({ platformPostId: withCounts.platformPostId }).where(eq(s.scoutCandidatesTable.profileId, other.id));
  const theirLead = await lead(other.id);
  await db.update(s.leadsTable).set({ platformPostId: withCounts.platformPostId }).where(eq(s.leadsTable.id, theirLead.id));

  const context = await getRadarContext(me.id, [withCounts, withoutCounts]);
  assert.deepEqual(context.engagement.get(withCounts.id), { likes: 3, replies: 2 });
  assert.equal(context.engagement.has(withoutCounts.id), false, "no counts recorded: none shown");
  assert.equal(context.leads.size, 0, "the other profile's lead isn't mine");

  // My own lead on the post counts
  const mine = await lead(me.id);
  await db.update(s.leadsTable).set({ platformPostId: withCounts.platformPostId, opportunityId: withCounts.id }).where(eq(s.leadsTable.id, mine.id));
  assert.deepEqual([...(await getRadarContext(me.id, [withCounts, withoutCounts])).leads], [withCounts.id]);
  // The feed shows only my opportunities
  assert.deepEqual((await getOpportunities(me.id, "all")).map((o) => o.id).sort(), [withCounts.id, withoutCounts.id].sort());
  assertNoPaidCalls();
});

test("Home and the Engage lane follow the live ranking; a lead still comes first as its own card", async () => {
  const me = await newProfile();
  // Stored 85 (scored when posted 30 h ago, now 79) vs stored 82 posted an hour ago (now 82)
  const old = await scoredOpportunity(me.id, { ai: 70, ageHours: 30, scoredAgeHours: 0, author: "old" });
  const fresh = await scoredOpportunity(me.id, { ai: 67, ageHours: 1, author: "fresh" });
  const { inbox, mission } = await missionFor(me.id);
  const conversations = inbox.items.filter((i) => i.key.startsWith("opportunity:")).map((i) => i.key);
  assert.deepEqual(conversations, [`opportunity:${fresh.id}`, `opportunity:${old.id}`]);
  assert.equal(mission.lanes.find((l) => l.lane === "engage")?.priority?.key, `opportunity:${fresh.id}`);

  // Lead intent vs an ordinary conversation: the lead is a card of its own, ranked above conversations
  // that aren't urgent (Day 44: only a strong match from the last 12 hours comes before a lead)
  const other = await newProfile();
  const conversation = await scoredOpportunity(other.id, { ai: 80, ageHours: 20 });
  const l = await lead(other.id);
  const items = (await loadInbox(await getProfile(other.id))).items;
  assert.ok(items.findIndex((i) => i.key === `lead:${l.id}`) < items.findIndex((i) => i.key === `opportunity:${conversation.id}`));
  assertNoPaidCalls();
});

test("the mission keeps today's Engage priority when a better-ranked conversation arrives later", async () => {
  const me = await newProfile();
  const morning = await scoredOpportunity(me.id, { ai: 60, ageHours: 2 });
  const first = (await missionFor(me.id)).mission;
  assert.equal(first.lanes.find((l) => l.lane === "engage")?.priority?.key, `opportunity:${morning.id}`);
  const better = await scoredOpportunity(me.id, { ai: 84, ageHours: 0.2 });
  const { inbox, mission } = await missionFor(me.id);
  // Home ranks the new one first; the mission doesn't reshuffle
  assert.equal(inbox.items.find((i) => i.key.startsWith("opportunity:"))?.key, `opportunity:${better.id}`);
  assert.equal(mission.lanes.find((l) => l.lane === "engage")?.priority?.key, `opportunity:${morning.id}`);
  const [row] = await db.select().from(s.dailyBriefingsTable).where(eq(s.dailyBriefingsTable.profileId, me.id));
  assert.deepEqual(row.items.map((e) => e.key), [`opportunity:${morning.id}`]);
  assertNoPaidCalls();
});

test("budgets exhausted: ranking and evidence still work from stored data, with no paid call", async () => {
  const me = await newProfile({ monthlyScoringUsd: 0, monthlyReplyUsd: 0, monthlyXPostReads: 0, monthlyApiCapUsd: 0 });
  const o = await scoredOpportunity(me.id, { metrics: { replies: 4 } });
  const feed = await getOpportunities(me.id, "new");
  assert.deepEqual(feed.map((x) => x.id), [o.id]);
  const context = await getRadarContext(me.id, feed);
  const view = radarView(feed[0], { now: new Date(), engagement: context.engagement.get(o.id) });
  assert.ok(view.observed.includes("4 replies when Scout read it"));
  const { mission } = await missionFor(me.id);
  assert.equal(mission.lanes.find((l) => l.lane === "engage")?.priority?.key, `opportunity:${o.id}`);
  assertNoPaidCalls();
});

test("no automatic scanning or publishing: ranking reads only; no run, no scan schedule, no publication", async () => {
  const saved = process.env.X_PUBLISHING_ENABLED;
  delete process.env.X_PUBLISHING_ENABLED;
  try {
    const me = await newProfile();
    await scoredOpportunity(me.id);
    const runsBefore = (await db.select().from(s.scoutRunsTable).where(eq(s.scoutRunsTable.profileId, me.id))).length;
    await getOpportunities(me.id, "new");
    await missionFor(me.id);
    const profile = await getProfile(me.id);
    assert.equal(profile.autoScanEnabled, false);
    assert.equal(profile.nextScanAt, null);
    assert.equal((await db.select().from(s.scoutRunsTable).where(eq(s.scoutRunsTable.profileId, me.id))).length, runsBefore, "no scan started");
    assert.deepEqual(await db.select().from(s.scanJobsTable).where(eq(s.scanJobsTable.profileId, me.id)), []);
    assert.deepEqual(await db.select().from(s.xPublicationsTable).where(eq(s.xPublicationsTable.profileId, me.id)), []);
    assertNoPaidCalls();
  } finally {
    if (saved === undefined) delete process.env.X_PUBLISHING_ENABLED;
    else process.env.X_PUBLISHING_ENABLED = saved;
  }
});

// ---- Day 58.1: one score everywhere; Home's selection --------------------------------

test("the live score never exceeds the stored score (any age, future times, a clock that moved back)", () => {
  for (const ai of [0, 40, 70, 85]) {
    for (const freshnessThen of [0, 5, 15]) {
      for (const hours of [-48, -1, -0.05, 0, 1, 2, 3, 12, 30, 48, 71, 72, 200]) {
        const o = scored("x", ai, at(hours), freshnessThen);
        assert.ok(liveScore(o, NOW) <= o.score, `${ai}/${freshnessThen}/${hours}h`);
      }
    }
  }
});

test("High 80+ shows and counts by the score the card shows: a stored 85 that aged below 80 isn't High", async () => {
  const me = await newProfile();
  // Stored 85 when found 40 h ago (now 70 + 7 = 77); stored 82 an hour ago (still 82)
  const aged = await scoredOpportunity(me.id, { ai: 70, ageHours: 40, scoredAgeHours: 0, author: "aged" });
  const fresh = await scoredOpportunity(me.id, { ai: 67, ageHours: 1, author: "fresh" });
  const now = new Date();
  assert.equal(liveScore(aged, now), 77);
  const high = await getOpportunities(me.id, "high", now);
  assert.deepEqual(high.map((o) => o.id), [fresh.id]);
  for (const o of high) assert.ok(liveScore(o, now) >= 80, "every High card shows 80+");
  const counts = await countOpportunitiesByFilter(me.id, now);
  assert.equal(counts.high, high.length, "the count matches the list");
  assert.equal(counts.all, 2, "the aged one is still in All");
  assertNoPaidCalls();
});

test("Home's selection: a fresh match beyond the first 40 by stored score still reaches the top", async () => {
  const me = await newProfile();
  const r = await run(me.id);
  // 45 conversations stored at 90 (75 AI + 15 freshness when found 40 h ago; live now 75 + 7 = 82)
  const postedOld = new Date(Date.now() - 40 * HOUR);
  await db.insert(s.opportunitiesTable).values(
    Array.from({ length: 45 }, () => ({ scoutRunId: r.id, profileId: me.id, platform: "x" as const, platformPostId: nextId(), authorHandle: "old", content: "Old thread", score: 90, scoreBreakdown: breakdown(75, 15), topic: "First customers", postedAt: postedOld })),
  );
  // One stored at 86, found an hour ago: live 86, the best conversation on Home
  const fresh = await scoredOpportunity(me.id, { ai: 71, ageHours: 1, author: "fresh" });
  const now = new Date();

  // What a single page by stored score (Day 58) read: the fresh one isn't in it
  const firstPage = await db
    .select({ id: s.opportunitiesTable.id })
    .from(s.opportunitiesTable)
    .where(eq(s.opportunitiesTable.profileId, me.id))
    .orderBy(desc(s.opportunitiesTable.score))
    .limit(40);
  assert.ok(!firstPage.some((o) => o.id === fresh.id), "outside the first 40 by stored score");

  const selected = await freshOpportunities(me.id, now, 48);
  assert.equal(selected.length, 40, "still bounded");
  assert.equal(selected[0].id, fresh.id, "the best live score is selected and first");
  const inbox = await loadInbox(await getProfile(me.id), now);
  assert.equal(inbox.items.find((i) => i.key.startsWith("opportunity:"))?.key, `opportunity:${fresh.id}`);
  assertNoPaidCalls();
});
