// Day 59.1 Trend Intelligence consistency: one lifecycle reading for every
// consumer (Trends, Studio, Home / Daily Mission, growth strategy,
// automations, Autopilot), scan coverage that's never read as silence,
// legacy trend rows, history left as it was, isolation and $0. Synthetic
// data only; OpenAI and X are mocked. Database tests run sequentially on the
// local test database.
import "./setup/env";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { getTrendsForContent } from "@/db/queries/content";
import { getStrategyModuleCounts } from "@/db/queries/strategy";
import { getRankedTrends, getScanCoverage } from "@/db/queries/trends";
import * as s from "@/db/schema";
import { matchConditions } from "@/lib/automations/rules";
import { buildTrends, type TrendPost } from "@/lib/trends/detect";
import { currentStatus, isPromotable, readTrend, trendLifecycle, type TrendViewInput } from "@/lib/trends/lifecycle";
import { eventsFor } from "@/services/automations/engine";
import { loadTasks, runTask } from "@/services/autopilot/tasks";
import { choosePostBasis } from "@/services/content/postBasis";
import { postBasisFor } from "@/services/inbox/inbox";
import { loadTrendViews } from "@/services/trends/view";

import { cleanup, getProfile, newProfile, rememberXUsage } from "./helpers/db";
import { automation, customerDiscoveryUser } from "./helpers/fixtures";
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
const dayOf = (hoursAgo: number, now = NOW) => at(hoursAgo, now).toISOString().slice(0, 10);

/** The 7 UTC days ending at `now`, oldest first; `scanned` given per day when known */
const days = (counts: number[], scanned?: boolean[], now = NOW) =>
  counts.map((posts, i) => {
    const day = new Date(now.getTime() - (counts.length - 1 - i) * 24 * HOUR).toISOString().slice(0, 10);
    return scanned ? { day, posts, scanned: scanned[i] } : { day, posts };
  });

function row(over: Partial<TrendViewInput> = {}, now = NOW): TrendViewInput {
  return {
    id: "00000000-0000-4000-8000-000000005911",
    label: "AI agents for small businesses",
    status: "rising",
    confidence: "medium",
    momentum: { windowHours: 24, current: 6, previous: 2, growthPct: 200, comparable: true, currentAuthors: 4, scans: { current: 2, previous: 2 } },
    dailyCounts: days([0, 0, 0, 0, 0, 2, 6], undefined, now),
    postCount: 8,
    authorCount: 5,
    firstPostAt: at(150, now),
    lastPostAt: at(2, now),
    updatedAt: at(1, now),
    relevance: 82,
    engagement: 120,
    opportunityScore: 71,
    opportunityBreakdown: { relevance: 29, momentum: 20, audience: 10, conversation: 5, openings: 0, confidence: 7 },
    ...over,
  };
}
const life = (over: Partial<TrendViewInput> = {}) => trendLifecycle(row(over), NOW);

function assertNoPaidCalls() {
  assert.deepEqual(ai.calls, [], "no OpenAI call");
  assert.deepEqual(x.calls, [], "no X API call");
  assert.deepEqual(xOAuth.userTokenCalls, [], "no X user-token call");
}

// ---- Pure: coverage ----------------------------------------------------------------------

test("unequal coverage: more posts in a window scanned 3× as often isn't growth, and fewer isn't cooling", () => {
  const uneven = life({ momentum: { ...row().momentum, scans: { current: 3, previous: 1 } } });
  assert.equal(uneven.lifecycle, "insufficient");
  assert.match(uneven.reason, /scanned in 3 separate hours in the last 24 h and 1 hour the 24 h before/);
  // Up to twice the scanning is still comparable
  assert.equal(life({ momentum: { ...row().momentum, scans: { current: 2, previous: 1 } } }).lifecycle, "rising");
  // Declining while the previous window had 3× the scans: not cooling
  const declining = { status: "declining" as const, momentum: { windowHours: 24, current: 1, previous: 6, growthPct: -83, comparable: true, currentAuthors: 1, scans: { current: 1, previous: 3 } } };
  assert.equal(life(declining).lifecycle, "insufficient");
  assert.equal(life({ ...declining, momentum: { ...declining.momentum, scans: { current: 2, previous: 3 } } }).lifecycle, "cooling");
});

test("days without a scan: silence counts only after scans on two days since the last post; facts say how much was scanned", () => {
  // Last post 60 h ago (three days back); scans since on one day only
  const quietOneScan = row({ status: "stable", lastPostAt: at(60), updatedAt: at(2), dailyCounts: days([0, 0, 0, 0, 3, 0, 0], [false, false, false, true, true, false, true]) });
  const read = trendLifecycle(quietOneScan, NOW);
  assert.equal(read.lifecycle, "insufficient");
  assert.match(read.reason, /scanned too little since to tell whether it went quiet/);
  assert.equal(read.scannedDays, 3);
  // Scans on two days since: it went quiet
  assert.equal(trendLifecycle({ ...quietOneScan, dailyCounts: days([0, 0, 0, 0, 3, 0, 0], [false, false, false, true, true, true, true]) }, NOW).lifecycle, "cooling");
  const facts = readTrend(quietOneScan, { hasBrain: true, openings: [], writingBudgetLeft: true }, NOW).evidence.observed;
  assert.ok(facts.includes("Posts on 1 of the last 7 days; Scout scanned on 3 of them"));
});

test("the user stopped scanning: a stored Rising isn't current after one window and is stale after 72 h", () => {
  const paused = life({ updatedAt: at(30), lastPostAt: at(31) });
  assert.equal(paused.lifecycle, "insufficient");
  assert.match(paused.reason, /growth was measured 30 hours ago/);
  const stopped = life({ updatedAt: at(100), lastPostAt: at(101) });
  assert.equal(stopped.lifecycle, "insufficient");
  assert.equal(stopped.stale, true);
  assert.equal(currentStatus(row({ updatedAt: at(30), lastPostAt: at(31) }), NOW), "insufficient_history", "nobody else calls it rising either");
});

test("legacy rows (no per-window authors, no scan counts, no scan days) read as before Day 59.1", () => {
  const legacy = row({ momentum: { windowHours: 24, current: 6, previous: 2, growthPct: 200, comparable: true }, dailyCounts: days([0, 0, 0, 0, 0, 2, 6]) });
  assert.equal(trendLifecycle(legacy, NOW).lifecycle, "rising");
  assert.equal(trendLifecycle(legacy, NOW).scannedDays, null);
  // Quiet rule without scan days: one recompute a window after the last post
  assert.equal(life({ ...legacy, status: "stable", lastPostAt: at(60), updatedAt: at(2) }).lifecycle, "cooling");
  assert.equal(life({ ...legacy, status: "stable", lastPostAt: at(60), updatedAt: at(50) }).lifecycle, "insufficient");
  assert.ok(readTrend(legacy, { hasBrain: true, openings: [], writingBudgetLeft: true }, NOW).evidence.observed.includes("Posts on 2 of the last 7 days"));
});

test("detection records scan days and scan hours; history before collection isn't invented", () => {
  const post = (hoursAgo: number, author: string): TrendPost => ({
    id: nextId(),
    label: "AI agents for small businesses",
    content: `Agents for a small shop ${nextId()}`,
    authorKey: author,
    postedAt: at(hoursAgo),
    score: 80,
    metrics: null,
    discoveryTopicId: null,
    reason: null,
  });
  const [draft] = buildTrends([post(2, "a"), post(5, "b"), post(30, "c")], { collectingSince: at(50), scansInCurrentWindow: 2, scansInPreviousWindow: 1, scanDays: [dayOf(30), dayOf(0)] }, NOW);
  assert.deepEqual(draft.momentum.scans, { current: 2, previous: 1 });
  assert.deepEqual(
    draft.dailyCounts,
    [dayOf(50), dayOf(30), dayOf(0)].filter((d, i, all) => all.indexOf(d) === i).map((day) => ({ day, posts: day === dayOf(0) ? 2 : day === dayOf(30) ? 1 : 0, scanned: day !== dayOf(50) })),
  );
});

test("insufficient data and cooling aren't put forward for content; a saved trend stays the user's choice", () => {
  const base = { auto: false, now: NOW, localDate: "2026-12-15", planTasks: [], expertise: ["Onboarding"], knownFor: [], chosenTopics: [], brainTopics: [], audience: [], usedTopics: new Set<string>(), usedTrendIds: new Set<string>(), avoidTopics: new Set<string>(), autoMinTrendRelevance: 60 };
  const thin = { id: "t1", label: "Thin topic", saved: false, relevance: 90, lastPostAt: at(2), lifecycle: "insufficient" as const };
  const quiet = { id: "t2", label: "Quiet topic", saved: false, relevance: 90, lastPostAt: at(60), lifecycle: "cooling" as const };
  for (const auto of [false, true]) {
    const pick = choosePostBasis({ ...base, auto, trends: [thin, quiet] });
    assert.notEqual(pick.ok && pick.source, "trend", `auto=${auto}: no weak trend as the topic`);
  }
  const saved = choosePostBasis({ ...base, trends: [{ ...thin, saved: true }] });
  assert.equal(saved.ok && saved.trendId, "t1");
  assert.equal(isPromotable({ saved: false, lifecycle: "established" }), true);
  assert.equal(isPromotable({ saved: true, lifecycle: "cooling" }), true);
  assert.equal(readTrend(row({ status: "insufficient_history", momentum: { ...row().momentum, comparable: false } }), { hasBrain: true, openings: [], writingBudgetLeft: true }, NOW).action.kind, "monitor");
});

// ---- Database ----------------------------------------------------------------------------

async function storedTrend(profileId: string, label: string, over: Partial<typeof s.trendsTable.$inferInsert> = {}) {
  const now = new Date();
  const base = row({}, now);
  const [created] = await db
    .insert(s.trendsTable)
    .values({
      profileId,
      key: `${label.toLowerCase()} ${nextId()}`,
      label,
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

/** A rising trend, one whose stored Rising is outdated (not checked for 30 h), one cooling with a higher stored score */
async function threeTrends(profileId: string) {
  const now = new Date();
  const rising = await storedTrend(profileId, "Rising topic");
  const outdated = await storedTrend(profileId, "Outdated rising topic", { opportunityScore: 90, updatedAt: new Date(now.getTime() - 30 * HOUR), lastPostAt: new Date(now.getTime() - 31 * HOUR) });
  const cooling = await storedTrend(profileId, "Cooling topic", {
    opportunityScore: 88,
    lastPostAt: new Date(now.getTime() - 60 * HOUR),
    dailyCounts: days([0, 0, 0, 0, 3, 0, 0], [true, true, true, true, true, true, true], now),
  });
  return { rising, outdated, cooling };
}

test("one reading everywhere: Trends, Studio, Home's topic, growth strategy and automations agree; stored rows untouched", async () => {
  const me = await newProfile();
  const { rising, outdated, cooling } = await threeTrends(me.id);
  const stored = await db.select().from(s.trendsTable).where(eq(s.trendsTable.profileId, me.id));
  const profile = await getProfile(me.id);
  const now = new Date();
  const expected = new Map([
    [rising.id, "rising"],
    [outdated.id, "insufficient"],
    [cooling.id, "cooling"],
  ]);

  const views = (await loadTrendViews(profile, {}, now)).views;
  assert.deepEqual(new Map(views.map((v) => [v.trend.id, v.read.lifecycle.lifecycle])), expected, "Trends page");
  assert.equal(views[0].trend.id, rising.id, "higher stored scores don't outrank it once read now");
  const studio = await getTrendsForContent(me.id, 4, now);
  assert.deepEqual(new Map(studio.map((t) => [t.id, t.lifecycle])), expected, "Studio inspiration");
  assert.deepEqual(studio.map((t) => t.liveScore), views.map((v) => v.read.score), "same live scores, same order");
  const { basis } = await postBasisFor(profile, now, false);
  assert.equal(basis.ok && basis.trendId, rising.id, "Home / Daily Mission topic");
  assert.deepEqual((await getStrategyModuleCounts(me.id, now)).trends, [{ label: "Rising topic", status: "rising", postCount: rising.postCount, authorCount: rising.authorCount }], "growth strategy evidence");

  const rule = await automation(me.id, { trigger: "relevant_trend" });
  await db.update(s.automationsTable).set({ cursorAt: new Date(now.getTime() - 100 * HOUR) }).where(eq(s.automationsTable.id, rule.id));
  const [fresh] = await db.select().from(s.automationsTable).where(eq(s.automationsTable.id, rule.id));
  const events = await eventsFor(fresh, now);
  const byId = new Map(events.map((e) => [e.entityId, e]));
  assert.equal(byId.get(rising.id)?.facts.trendStatus, "rising");
  assert.equal(byId.get(outdated.id)?.facts.trendStatus, "insufficient_history");
  assert.equal(byId.get(cooling.id)?.facts.trendStatus, "declining");
  assert.match(byId.get(cooling.id)!.title, /\(declining\)$/);
  const template = { minRelevance: 60, trendStatuses: ["emerging" as const, "rising" as const] };
  assert.deepEqual(events.filter((e) => matchConditions(template, e).match).map((e) => e.entityId), [rising.id], "'Catch emerging trends' matches only the current one");

  assert.deepEqual(await db.select().from(s.trendsTable).where(eq(s.trendsTable.profileId, me.id)), stored, "reading never writes back");
  assertNoPaidCalls();
});

test("Autopilot: the research brief names only current trends at their live score; an earlier brief isn't rewritten", async () => {
  const { me, profile, planId } = await customerDiscoveryUser();
  const [fixture] = await db.select().from(s.trendsTable).where(eq(s.trendsTable.profileId, me.id));
  const now = new Date();
  await storedTrend(me.id, "Cooling topic", { opportunityScore: 95, lastPostAt: new Date(now.getTime() - 60 * HOUR), dailyCounts: days([0, 0, 0, 0, 3, 0, 0], [true, true, true, true, true, true, true], now) });
  const ask = () => ({ type: "research_brief", source: `plan:${planId}`, planId, requestId: randomUUID(), confirm: true });

  const first = await runTask(profile, ask());
  assert.ok(first.ok);
  const [task] = await db.select().from(s.agentTasksTable).where(eq(s.agentTasksTable.id, first.task.id));
  const text = JSON.stringify(task.result);
  assert.match(text, new RegExp(`Trend in your scans: ${fixture.label}`));
  assert.doesNotMatch(text, /Cooling topic/, "a cooling trend isn't put forward");

  // A later scan finds the fixture trend cooling: the stored brief stays as it was
  await db.update(s.trendsTable).set({ status: "declining", momentum: { windowHours: 24, current: 1, previous: 5, growthPct: -80, comparable: true } }).where(eq(s.trendsTable.id, fixture.id));
  await loadTasks(profile, first.task.id, new Date());
  const [after] = await db.select().from(s.agentTasksTable).where(eq(s.agentTasksTable.id, first.task.id));
  assert.deepEqual(after.result, task.result, "history isn't rewritten");
  assert.equal(after.status, task.status);
  assertNoPaidCalls();
});

test("scan coverage: scans minutes apart count as one hour; scan days listed; per profile only", async () => {
  const me = await newProfile();
  const other = await newProfile();
  const now = new Date();
  const run = (profileId: string, hoursAgo: number) => db.insert(s.scoutRunsTable).values({ profileId, status: "completed", createdAt: new Date(now.getTime() - hoursAgo * HOUR) });
  // Three scans within ten minutes in the current window, one the window before
  await run(me.id, 2);
  await run(me.id, 2.05);
  await run(me.id, 2.1);
  await run(me.id, 30);
  await run(other.id, 1);
  await run(other.id, 5);
  const coverage = await getScanCoverage(me.id, {
    currentStart: new Date(now.getTime() - 24 * HOUR),
    previousStart: new Date(now.getTime() - 48 * HOUR),
    observedSince: new Date(now.getTime() - 7 * 24 * HOUR),
  });
  assert.ok(coverage.scansInCurrentWindow <= 2, "a burst of scans isn't more coverage");
  assert.equal(coverage.scansInPreviousWindow, 1);
  assert.deepEqual([...coverage.scanDays].sort(), [...new Set([2, 2.05, 2.1, 30].map((h) => new Date(now.getTime() - h * HOUR).toISOString().slice(0, 10)))].sort());
  assert.deepEqual(await getRankedTrends(other.id, now), []);
});

test("isolation and cost: another profile's trends never appear in any consumer; nothing paid", async () => {
  const a = await newProfile();
  const b = await newProfile();
  await threeTrends(a.id);
  const now = new Date();
  const profileB = await getProfile(b.id);
  assert.deepEqual((await loadTrendViews(profileB, {}, now)).views, []);
  assert.deepEqual(await getTrendsForContent(b.id, 10, now), []);
  assert.deepEqual((await getStrategyModuleCounts(b.id, now)).trends, []);
  const { basis } = await postBasisFor(profileB, now, true);
  assert.notEqual(basis.ok && basis.source, "trend");
  assertNoPaidCalls();
});
