// Day 63 Intelligence Fusion: one goal-aware recommendation per lane from
// what Scout already stored. Eligibility before order, each post and trend
// counted once, conflicts resolved conservatively, stable picks, no forecast
// and $0 per view. Synthetic data only; OpenAI and X are mocked. Database
// tests run sequentially on the local test database.
import "./setup/env";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";
import pg from "pg";

import db from "@/db";
import { conversationLeadStates } from "@/db/queries/leads";
import * as s from "@/db/schema";
import { planSteps } from "@/lib/autopilot/plan";
import { describePriority, selectPriorities } from "@/lib/briefing/briefing";
import { createInsight, EXPERIMENT_UNKNOWN, type FusionContext, type FusionTrend, GOAL_LANE, goalFit, type GrowthGoal, insightFor, orderForGoal, resolveGoal, trendFor } from "@/lib/fusion/fusion";
import { assembleInbox, type InboxSources, LEAVE_ALONE_HOLD, recordedFit, WEAK_FIT_HOLD } from "@/lib/inbox/assemble";
import type { InboxItem } from "@/lib/inbox/types";
import { UNKNOWN_NOTE } from "@/lib/leads/intent";
import { planAction } from "@/services/autopilot/autopilot";
import { loadDailyBriefing } from "@/services/briefing/dailyBriefing";
import { loadGrowthGoal } from "@/services/fusion/goal";
import { actOnItem, loadInbox, preparePost } from "@/services/inbox/inbox";

import { cleanup, getProfile, newProfile, rememberXUsage, trackXUser } from "./helpers/db";
import { autopilotPlan, draft, lead, opportunity, trend, watchSomeone } from "./helpers/fixtures";
import { ai, installMocks, nextId, x, xOAuth } from "./helpers/mocks";

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  ai.calls.length = 0;
  ai.requests.length = 0;
  x.calls.length = 0;
  xOAuth.userTokenCalls.length = 0;
});

const HOUR = 3_600_000;
const NOW = new Date("2026-12-18T12:00:00.000Z");

function assertNoPaidCalls() {
  assert.deepEqual(ai.calls, [], "no OpenAI call");
  assert.deepEqual(x.calls, [], "no X API call");
  assert.deepEqual(xOAuth.userTokenCalls, [], "no X user-token call");
}

// ---- Pure builders ----------------------------------------------------------------------

const card = (key: string, type: InboxItem["type"], extra: Partial<InboxItem> = {}): InboxItem => ({
  key,
  type,
  rank: 5,
  score: 70,
  at: new Date(NOW.getTime() - HOUR).toISOString(),
  label: type,
  text: key,
  why: "Because.",
  ...extra,
});
const goal = (kind: GrowthGoal["kind"], focusTopics: string[] = []): GrowthGoal => ({ kind, label: kind, source: "autopilot", focusTopics });
const tr = (extra: Partial<FusionTrend> = {}): FusionTrend => ({ id: "t1", key: "customer onboarding", label: "Customer onboarding", relevance: 80, lifecycle: "rising", postCount: 5, ...extra });
const ctx = (extra: Partial<FusionContext> = {}): FusionContext => ({ goal: null, trends: [], claimed: new Set(), now: NOW, ...extra });

const conversation = (id: string, extra: Partial<InboxSources["conversations"][number]> = {}): InboxSources["conversations"][number] => ({
  id,
  authorHandle: "founder",
  content: "How do you onboard customers?",
  postUrl: null,
  platformPostId: `p-${id}`,
  score: 90,
  topic: "Customer onboarding",
  reason: "Fits.",
  postedAt: new Date(NOW.getTime() - HOUR),
  createdAt: new Date(NOW.getTime() - HOUR),
  reply: null,
  ...extra,
});
const leadRow = (id: string, score: number, icpFit: number, problemFit: number): InboxSources["leads"][number] => ({
  id,
  authorHandle: "buyer",
  content: "Looking for a tool",
  postUrl: "https://x.com/buyer/status/1",
  platformPostId: `lp-${id}`,
  opportunityId: null,
  score,
  reason: "Asks for a tool.",
  createdAt: NOW,
  scoreBreakdown: { icpFit, intentStrength: 35, problemFit, evidence: 9, recency: 5 },
});
const inboxOf = (sources: Partial<InboxSources>) =>
  assembleInbox({ conversations: [], leads: [], posts: [], reminders: [], recommendations: [], ...sources }, new Set(), { avoidTopics: [] }, NOW);

const noSetup = { hasBrain: true, xMissing: false, watchlist: 1, leads: 1, peers: 0, hasStrategy: true };

// ---- Goal -------------------------------------------------------------------------------

test("the goal comes from a started plan, then the growth plan; a preview or free text never sets one", () => {
  const plan = { goal: "find_customers" as const, customGoal: null, template: "customer_discovery" as const, status: "active" as const, focusTopics: [] };
  assert.equal(resolveGoal(plan, "build_authority")?.kind, "find_customers");
  assert.equal(resolveGoal({ ...plan, status: "paused" }, null)?.kind, "find_customers");
  assert.equal(resolveGoal({ ...plan, status: "draft" }, "build_authority")?.kind, "build_authority", "a draft plan is only a preview");
  assert.equal(resolveGoal({ ...plan, status: "archived" }, null), null);
  assert.deepEqual(resolveGoal({ ...plan, goal: "custom", customGoal: "Meet agency owners", template: "audience_growth", focusTopics: ["Agencies"] }, null), {
    kind: "grow_audience",
    label: "Meet agency owners",
    source: "autopilot",
    focusTopics: ["Agencies"],
  });
  assert.equal(resolveGoal(null, "generate_leads")?.kind, "find_customers");
  assert.equal(resolveGoal(null, "meaningful_engagement")?.kind, "meaningful_engagement");
  for (const unknown of [null, undefined, "", "world_domination", "toString"]) assert.equal(resolveGoal(null, unknown), null);
});

test("goal words are direct and promise nothing; no goal, no claim", () => {
  assert.equal(goalFit(null, "convert"), null);
  assert.equal(goalFit(goal("find_customers"), "improve"), null, "an indirect link isn't claimed");
  for (const kind of Object.keys(GOAL_LANE) as GrowthGoal["kind"][]) {
    for (const lane of ["engage", "create", "convert", "improve"] as const) {
      assert.doesNotMatch(goalFit(goal(kind), lane) ?? "", /\d|%|will |guarantee|likely|viral/i);
    }
  }
});

test("the goal refines the order inside a rank and never crosses one", () => {
  const items = [card("opportunity:urgent", "reply", { rank: 1 }), card("lead:partial", "lead", { rank: 2, fit: "partial", score: 95 }), card("lead:strong", "lead", { rank: 2, fit: "strong", score: 80 }), card("opportunity:a", "conversation"), card("opportunity:core", "conversation", { coreTopic: true })];
  const keys = (g: GrowthGoal | null) => orderForGoal(items, g).map((i) => i.key);
  assert.deepEqual(keys(null), items.map((i) => i.key), "no goal: Home's order");
  assert.deepEqual(keys(goal("find_customers")), ["opportunity:urgent", "lead:strong", "lead:partial", "opportunity:a", "opportunity:core"]);
  assert.deepEqual(keys(goal("build_authority")), ["opportunity:urgent", "lead:partial", "lead:strong", "opportunity:core", "opportunity:a"]);
  assert.deepEqual(keys(goal("grow_audience")), items.map((i) => i.key));
  assert.deepEqual(selectPriorities(orderForGoal(items, goal("build_authority"))).map((e) => e.key), ["opportunity:urgent", "lead:partial"], "urgent still wins its lane");
  assert.deepEqual(orderForGoal(items, goal("find_customers")), orderForGoal(items, goal("find_customers")), "deterministic");
});

test("a custom goal's own topics go first, as whole words only", () => {
  const items = [card("opportunity:1", "conversation", { text: "Repricing a pricingtool" }), card("opportunity:2", "conversation", { text: "Our pricing page, again" })];
  assert.deepEqual(orderForGoal(items, goal("grow_audience", ["Pricing"])).map((i) => i.key), ["opportunity:2", "opportunity:1"]);
});

// ---- Eligibility ------------------------------------------------------------------------------

test("strong intent with a weak fit: shown with the reason, after a lead that fits, never recommended", () => {
  const items = inboxOf({ leads: [leadRow("weak", 98, 5, 5), leadRow("fits", 70, 25, 15)] });
  assert.deepEqual(items.map((i) => i.key), ["lead:fits", "lead:weak"]);
  const weak = items[1];
  assert.equal(weak.hold, WEAK_FIT_HOLD);
  assert.ok(weak.signals?.includes(WEAK_FIT_HOLD));
  assert.deepEqual(selectPriorities(items).map((e) => e.key), ["lead:fits"]);
  assert.deepEqual(selectPriorities([weak]), [], "an empty lane beats a forced one");
  const steps = planSteps({ template: "customer_discovery", items: [weak], focusTopics: [], competitorRecs: [], setup: noSetup, now: NOW });
  assert.ok(!steps.some((step) => step.ref === weak.key), "nor an Autopilot step");
});

test("a fit that was never recorded is unknown, not weak", () => {
  assert.equal(recordedFit(undefined), undefined);
  assert.equal(recordedFit({} as never), undefined);
  const [item] = inboxOf({ leads: [{ ...leadRow("old", 90, 0, 0), scoreBreakdown: undefined }] });
  assert.equal(item.hold, undefined);
  assert.deepEqual(insightFor(item, ctx()).chips, []);
});

test("a conversation Lead Scout advises leaving alone isn't urgent, recommended or a plan step", () => {
  const items = inboxOf({ conversations: [conversation("solved", { leadState: "leave_alone", score: 99 }), conversation("open", { score: 60 })] });
  const solved = items.find((i) => i.key === "opportunity:solved")!;
  assert.equal(solved.hold, LEAVE_ALONE_HOLD);
  assert.notEqual(solved.label, "Join now");
  assert.deepEqual(selectPriorities(items).map((e) => e.key), ["opportunity:open"]);
  const steps = planSteps({ template: "audience_growth", items, focusTopics: [], competitorRecs: [], setup: noSetup, now: NOW });
  assert.deepEqual(steps.filter((step) => step.kind === "conversation").map((step) => step.ref), ["opportunity:open"]);
});

test("a dismissed person doesn't return as a conversation; CRM work isn't offered twice, a written reply stays", () => {
  const items = inboxOf({
    conversations: [
      conversation("dismissed", { leadState: "dismissed", reply: { id: "r", content: "Hi" } }),
      conversation("crm", { leadState: "in_crm" }),
      conversation("crm-reply", { leadState: "in_crm", reply: { id: "r2", content: "Hi" } }),
    ],
  });
  assert.deepEqual(items.map((i) => i.key), ["opportunity:crm-reply"]);
});

// ---- Evidence & conflicts ------------------------------------------------------------------------

test("a conversation inside a trend isn't counted as its own support", () => {
  const item = card("opportunity:1", "conversation", { topic: "Customer onboarding" });
  const insight = insightFor(item, ctx({ trends: [tr({ postCount: 5 })] }));
  assert.deepEqual(insight.chips, ["Fresh conversation", "Relevant rising trend"]);
  assert.match(insight.facts[0], /^4 posts besides this one about "Customer onboarding"/);
  const alone = insightFor(item, ctx({ trends: [tr({ postCount: 1 })] }));
  assert.deepEqual([alone.chips, alone.facts], [["Fresh conversation"], []], "the post alone is no trend support");
});

test("one trend backs one lane a day", () => {
  const shared = ctx({ trends: [tr()] });
  assert.ok(createInsight({ topic: "Customer onboarding", trendId: "t1", gap: null, structure: null }, shared).chips.includes("Relevant rising trend"));
  const second = insightFor(card("opportunity:1", "conversation", { topic: "Customer onboarding" }), shared);
  assert.deepEqual([second.chips, second.facts], [["Fresh conversation"], []]);
});

test("popular but barely relevant supports nothing; a near topic isn't the same topic", () => {
  assert.equal(trendFor("Customer onboarding", [tr({ relevance: 59, postCount: 500 })]), null);
  assert.equal(trendFor("Onboarding", [tr()]), null);
  assert.equal(trendFor(null, [tr()]), null);
  assert.equal(trendFor("customer  Onboarding!", [tr()])?.id, "t1");
});

test("cooling never supports, and doesn't disqualify a good conversation; thin data says nothing", () => {
  const item = card("opportunity:1", "conversation", { topic: "Customer onboarding" });
  const cooling = insightFor(item, ctx({ trends: [tr({ lifecycle: "cooling" })] }));
  assert.deepEqual(cooling.chips, ["Fresh conversation"]);
  assert.match(cooling.facts[0], /is cooling in your scans; this conversation is here on its own merit/);
  const thin = insightFor(item, ctx({ trends: [tr({ lifecycle: "insufficient" })] }));
  assert.deepEqual([thin.chips, thin.facts], [["Fresh conversation"], []]);
});

test("leads keep intent, fit and what's unknown apart; experiments claim no result", () => {
  const item = inboxOf({ leads: [leadRow("a", 90, 25, 15)] })[0];
  const insight = insightFor(item, ctx({ goal: goal("find_customers") }));
  assert.deepEqual(insight.chips, ["Strong fit"]);
  assert.equal(insight.unknown, UNKNOWN_NOTE);
  assert.match(insight.goalFit!, /finding customers/);
  assert.equal(insightFor(card("experiment:1", "recommendation"), ctx()).unknown, EXPERIMENT_UNKNOWN);
  assert.equal(insightFor(card("task:1:2026-12-18", "reminder"), ctx()).unknown, null);
});

test("a lead's intent is said once, in its fuller form", () => {
  const breakdown = { ...leadRow("a", 90, 25, 15).scoreBreakdown!, assessment: { version: 1, signal: "recommendation", speaker: "self", resolved: false, stated: { problem: null, request: null, currentSolution: null, constraints: [] }, approach: "helpful_answer", lowered: null } };
  const [item] = inboxOf({ leads: [{ ...leadRow("a", 90, 25, 15), scoreBreakdown: breakdown }] });
  const view = describePriority({ key: item.key, type: item.type }, item, "pending");
  assert.equal(view.selected, "Scout rated the buying intent high: asking for recommendations.");
  assert.ok(!view.source.some((s) => /buying intent/.test(s)));
});

test("an unsupported gap or structure is never mentioned; a supported one carries its limits", () => {
  const none = createInsight({ topic: "X", gap: null, structure: null }, ctx());
  assert.deepEqual(none, { chips: [], facts: [], unknown: null, goalFit: null });
  const full = createInsight({ topic: "X", gap: { competitorPosts: 1, analyzedPosts: 40, accounts: 2 }, structure: "Problem-first" }, ctx());
  assert.deepEqual(full.chips, ["Possible content gap", "Problem-first structure"]);
  assert.match(full.facts[0], /^1 of 40 posts from the 2 accounts you track/);
  assert.match(full.unknown!, /doesn't prove there's demand/);
});

test("a pick whose advice changed stays, says why, and drops its goal claim", () => {
  const item = card("opportunity:1", "conversation", { hold: LEAVE_ALONE_HOLD, signals: [LEAVE_ALONE_HOLD] });
  const insight = insightFor(item, ctx({ goal: goal("grow_audience") }));
  assert.equal(insight.facts[0], LEAVE_ALONE_HOLD);
  assert.equal(insight.goalFit, null);
  assert.ok(!describePriority({ key: item.key, type: item.type }, item, "pending").source.includes(LEAVE_ALONE_HOLD), "said once");
  assert.deepEqual(selectPriorities([item], [{ key: item.key, type: item.type }]).length, 1);
});

// ---- Database -----------------------------------------------------------------------------------

async function missionFor(profileId: string, now = new Date()) {
  const profile = await getProfile(profileId);
  const inbox = await loadInbox(profile, now);
  return { inbox, mission: await loadDailyBriefing(profile, inbox, now) };
}
const laneOfMission = (mission: Awaited<ReturnType<typeof missionFor>>["mission"], name: string) => mission.lanes.find((l) => l.lane === name)!;

/** A lead on the very post an opportunity is about */
async function leadOn(profileId: string, opp: { id: string; platformPostId: string }, set: Partial<typeof s.leadsTable.$inferInsert> = {}) {
  const row = await lead(profileId);
  const [updated] = await db.update(s.leadsTable).set({ platformPostId: opp.platformPostId, opportunityId: opp.id, ...set }).where(eq(s.leadsTable.id, row.id)).returning();
  return updated;
}
const assessed = (approach: string, resolved = false) => ({ icpFit: 25, intentStrength: 30, problemFit: 15, evidence: 9, recency: 5, assessment: { version: 1, signal: "buying", speaker: "self", resolved, stated: { problem: null, request: null, currentSolution: null, constraints: [] }, approach, lowered: null } }) as never;

async function strategy(profileId: string, objective: "build_authority" | "generate_leads") {
  const day = new Date().toISOString().slice(0, 10);
  await db.insert(s.growthStrategiesTable).values({ profileId, status: "active", mode: "starter", objective, weeklyMinutes: 60, weekStart: day, evidence: { items: [], missing: [], mode: "starter", snapshot: {} as never, changes: [] }, evidenceKey: "k" });
}

test("DB: a full mission for a customer goal: one card per lane, fused facts, the goal's lane leads, $0", async () => {
  const me = await newProfile();
  await watchSomeone(me.id);
  await opportunity(me.id, { topic: "SaaS pricing pages", author: "asker" });
  await lead(me.id);
  await trend(me.id);
  await draft(me.id);
  await autopilotPlan(me.id, { goal: "find_customers" });
  const { mission } = await missionFor(me.id);
  assert.deepEqual(mission.goal, { label: "Find potential customers", source: "autopilot" });
  assert.equal(mission.leadLane, "convert");
  assert.deepEqual(mission.lanes.filter((l) => l.priority).map((l) => l.lane), ["engage", "create", "convert"]);
  const engage = laneOfMission(mission, "engage");
  assert.deepEqual(engage.insight?.chips, ["Fresh conversation", "Relevant rising trend"]);
  assert.match(engage.insight!.facts[0], /^3 posts besides this one/);
  assert.deepEqual(laneOfMission(mission, "convert").insight?.chips, ["Strong fit"]);
  assert.doesNotMatch(JSON.stringify(mission.lanes), /\d+% (?:chance|likely|confiden)|will (?:convert|go viral|grow)/i);
  assertNoPaidCalls();
});

test("DB: no goal set: Home's order, said plainly, no goal claims; the onboarding text isn't read as one", async () => {
  const me = await newProfile();
  await db.update(s.profilesTable).set({ primaryGoal: "Find customers for my SaaS" }).where(eq(s.profilesTable.id, me.id));
  await opportunity(me.id);
  const { mission } = await missionFor(me.id);
  assert.equal(mission.goal, null);
  assert.equal(mission.leadLane, "engage");
  assert.ok(mission.lanes.every((l) => !l.insight?.goalFit));
});

test("DB: the goal falls back to the growth plan; a draft Autopilot plan doesn't override it", async () => {
  const me = await newProfile();
  await strategy(me.id, "build_authority");
  const planId = await autopilotPlan(me.id, { goal: "find_customers", activate: false });
  assert.deepEqual(await loadGrowthGoal(me.id), { kind: "build_authority", label: "Build authority", source: "strategy", focusTopics: [] });
  await planAction(await getProfile(me.id), planId, "activate");
  assert.equal((await loadGrowthGoal(me.id))?.kind, "find_customers");
});

test("DB: a changed goal never reshuffles today's picks", async () => {
  const me = await newProfile();
  const top = await lead(me.id, { score: 95, author: "partialfit" });
  await db.update(s.leadsTable).set({ scoreBreakdown: { icpFit: 15, intentStrength: 35, problemFit: 10, evidence: 9, recency: 5 } }).where(eq(s.leadsTable.id, top.id));
  const strong = await lead(me.id, { score: 80, author: "strongfit" });
  const first = (await missionFor(me.id)).mission;
  assert.equal(laneOfMission(first, "convert").priority?.key, `lead:${top.id}`, "no goal: Home's order");
  await autopilotPlan(me.id, { goal: "find_customers" });
  assert.equal(laneOfMission((await missionFor(me.id)).mission, "convert").priority?.key, `lead:${top.id}`, "the pick stays");
  const tomorrow = new Date(Date.now() + 24 * HOUR);
  assert.equal(laneOfMission((await missionFor(me.id, tomorrow)).mission, "convert").priority?.key, `lead:${strong.id}`, "the goal applies to the next day's pick");
});

test("DB: a lead and its conversation are one recommendation", async () => {
  const me = await newProfile();
  const opp = await opportunity(me.id);
  const row = await leadOn(me.id, opp);
  const { inbox, mission } = await missionFor(me.id);
  assert.deepEqual(inbox.items.map((i) => i.key), [`lead:${row.id}`]);
  assert.equal(laneOfMission(mission, "engage").priority, null);
});

test("DB: dismissing or saving a lead doesn't bring its post back as a conversation", async () => {
  for (const action of ["dismiss", "save"] as const) {
    const me = await newProfile();
    const opp = await opportunity(me.id);
    const row = await leadOn(me.id, opp);
    await missionFor(me.id);
    assert.ok((await actOnItem(await getProfile(me.id), `lead:${row.id}`, action)).ok);
    assert.equal((await conversationLeadStates(me.id, [opp.id])).get(opp.id), action === "dismiss" ? "dismissed" : "in_crm");
    const { inbox, mission } = await missionFor(me.id);
    assert.deepEqual(inbox.items, []);
    assert.equal(laneOfMission(mission, "convert").priority?.status, action === "dismiss" ? "dismissed" : "saved", "the decided pick stays, its lane isn't refilled");
  }
});

test("DB: 'don't engage' and solved posts are held; each profile sees only its own leads", async () => {
  const [me, other] = await Promise.all([newProfile(), newProfile()]);
  const [a, b, c] = [await opportunity(me.id), await opportunity(me.id), await opportunity(me.id)];
  await leadOn(me.id, a, { scoreBreakdown: assessed("do_not_engage") });
  await leadOn(me.id, b, { scoreBreakdown: assessed("helpful_answer", true) });
  await leadOn(other.id, c, { opportunityId: null, saved: true });
  const states = await conversationLeadStates(me.id, [a.id, b.id, c.id]);
  assert.deepEqual([states.get(a.id), states.get(b.id), states.get(c.id)], ["leave_alone", "leave_alone", undefined]);
  assert.equal((await conversationLeadStates(other.id, [a.id])).size, 0, "another profile's opportunity gives nothing");
  const { inbox, mission } = await missionFor(me.id);
  assert.equal(inbox.items.length, 3, "still on Home, with the caution");
  assert.equal(laneOfMission(mission, "engage").priority?.key, `opportunity:${c.id}`);
});

test("DB: a pick whose post is gone stays in today's history, unavailable, and isn't replaced", async () => {
  const me = await newProfile();
  const opp = await opportunity(me.id);
  await missionFor(me.id);
  await db.update(s.opportunitiesTable).set({ contentRemovedAt: new Date() }).where(eq(s.opportunitiesTable.id, opp.id));
  await opportunity(me.id, { author: "later" });
  const engage = laneOfMission((await missionFor(me.id)).mission, "engage");
  assert.equal(engage.priority?.key, `opportunity:${opp.id}`);
  assert.equal(engage.priority?.status, "gone");
  assert.equal(engage.priority?.context, null, "no stored text of it");
  assert.equal(engage.insight, null);
});

/** Tracked accounts whose problem-first posts do better (Day 60.1's fixture, smaller) */
async function trackedNiche(profileId: string) {
  for (let a = 0; a < 5; a++) {
    const userId = nextId();
    trackXUser(userId);
    const handle = `f${a}${randomUUID().slice(0, 6)}`;
    await db.insert(s.xAccountsTable).values({ platformUserId: userId, handle }).onConflictDoNothing();
    const [peer] = await db.insert(s.growthPeersTable).values({ profileId, platformUserId: userId, handle, source: "manual", lookedUpAt: new Date() }).returning();
    for (let i = 0; i < 9; i++) {
      const id = nextId();
      const problem = i >= 6;
      const postedAt = new Date(Date.now() - (120 + i) * HOUR);
      const readAt = new Date(postedAt.getTime() + 72 * HOUR);
      const likes = problem ? 20 : 10;
      await db.insert(s.xPostsTable).values({ platformPostId: id, authorPlatformUserId: userId, authorHandle: handle, content: problem ? "Most founders struggle with pricing because they never talk to buyers." : "Notes from a quiet week of building the dashboard.", url: `https://x.com/${handle}/status/${id}`, kind: "post", metrics: { likes, replies: 0, reposts: 0 }, postedAt, fetchedAt: readAt, metricsFetchedAt: readAt });
      await db.insert(s.peerPostStatsTable).values({ peerId: peer.id, platformPostId: id, postedAt, lengthBucket: "short", hookType: "statement", formats: [], likes, replies: 0, reposts: 0, metricsFetchedAt: readAt });
    }
  }
}

test("DB: a gap that passed Competitor Intelligence's checks backs the post Scout could write; another topic's gap doesn't", async () => {
  const me = await newProfile();
  const p = await getProfile(me.id);
  const stored = p.interestBrain as unknown as { data: { topics: object[] }; edits: object };
  const topics = ["pricing", "onboarding"].map((name) => ({ ...stored.data.topics[0], name, tier: "core" }));
  await db.update(s.profilesTable).set({ interestBrain: { ...stored, data: { ...stored.data, topics }, edits: { ...stored.edits, topics: undefined } } as never }).where(eq(s.profilesTable.id, me.id));
  for (const handle of ["fuseone", "fusetwo"]) {
    const userId = nextId();
    trackXUser(userId);
    await db.insert(s.xAccountsTable).values({ platformUserId: userId, handle }).onConflictDoNothing();
    const [peer] = await db.insert(s.growthPeersTable).values({ profileId: me.id, platformUserId: userId, handle, source: "manual", lookedUpAt: new Date() }).returning();
    for (let i = 0; i < 16; i++) {
      const id = nextId();
      const postedAt = new Date(Date.now() - (96 + i * 6) * HOUR);
      const readAt = new Date(postedAt.getTime() + 72 * HOUR);
      await db.insert(s.xPostsTable).values({ platformPostId: id, authorPlatformUserId: userId, authorHandle: handle, content: `Pricing lesson ${i}: charge more than feels comfortable.`, url: `https://x.com/${handle}/status/${id}`, kind: "post", metrics: { likes: 10, replies: 2, reposts: 1 }, postedAt, fetchedAt: readAt, metricsFetchedAt: readAt });
      await db.insert(s.peerPostStatsTable).values({ peerId: peer.id, platformPostId: id, postedAt, lengthBucket: "short", hookType: "statement", formats: [], topics: ["pricing"], likes: 10, replies: 2, reposts: 1, metricsFetchedAt: readAt });
    }
  }
  const about = await trend(me.id, "onboarding");
  for (let i = 0; i < 3; i++) await opportunity(me.id, { topic: "onboarding", author: `o${i}`, content: "How do you handle onboarding for new users?" });

  const { mission } = await missionFor(me.id);
  const create = laneOfMission(mission, "create");
  assert.deepEqual(create.insight?.chips, ["Relevant rising trend", "Possible content gap"]);
  assert.match(create.insight!.facts.join(" "), /0 of 32 posts from the 2 accounts you track/);
  assert.ok(!laneOfMission(mission, "engage").insight?.chips.some((c) => /trend/.test(c)), "the same trend isn't cited twice");

  // Scout would now write about something else: the onboarding gap isn't borrowed
  await db.delete(s.trendsTable).where(eq(s.trendsTable.id, about.id));
  await trend(me.id, "pricing");
  const other = laneOfMission((await missionFor(me.id)).mission, "create");
  assert.ok(!other.insight?.chips.includes("Possible content gap"));
  assertNoPaidCalls();
});

test("DB: the structure the mission names is the one Prepare uses, and only on the click", async () => {
  const me = await newProfile();
  await lead(me.id);
  await trackedNiche(me.id);
  await autopilotPlan(me.id, { goal: "find_customers" });
  const create = laneOfMission((await missionFor(me.id)).mission, "create");
  assert.equal(create.empty?.action?.kind, "prepare");
  assert.ok(create.insight?.chips.includes("Problem-first structure"), JSON.stringify(create.insight));
  assertNoPaidCalls();

  const prepared = await preparePost(await getProfile(me.id));
  assert.ok(prepared.ok);
  assert.equal(ai.calls.length, 1, "one existing writing call, no extra one");
  const [row] = await db.select().from(s.contentDraftsTable).where(eq(s.contentDraftsTable.id, prepared.draftId));
  assert.equal(row.status, "draft", "prepared, not approved");
  assert.equal(row.goal, "generate_leads", "written for the goal the user chose");
  assert.match(row.idea?.why ?? "", /Structure: Problem-first/);
});

test("DB: reads per Home view stay bounded and don't grow with the number of cards", async () => {
  const count = async (profileId: string) => {
    const profile = await getProfile(profileId);
    let n = 0;
    const original = pg.Client.prototype.query;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (pg.Client.prototype as any).query = function (...args: unknown[]) {
      n++;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (original as any).apply(this, args);
    };
    try {
      await loadDailyBriefing(profile, await loadInbox(profile));
    } finally {
      pg.Client.prototype.query = original;
    }
    return n;
  };
  const build = async (n: number) => {
    const me = await newProfile();
    for (let i = 0; i < n; i++) {
      await opportunity(me.id, { author: `a${i}`, topic: `Topic ${i}` });
      await lead(me.id, { author: `b${i}` });
      await trend(me.id, `Topic ${i}`);
    }
    await draft(me.id);
    await count(me.id); // the day's row is written by the first view
    return count(me.id);
  };
  assert.equal(await build(8), await build(1));
  assertNoPaidCalls();
});
