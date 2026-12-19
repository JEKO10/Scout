// Day 57 Daily Mission: the Day 49 briefing as four lanes (Engage, Create,
// Convert, Improve). One priority per lane from the Home inbox, honest empty
// lanes from stored state, decisions through the existing inbox actions, no
// refill of a decided lane, profile isolation, budget exhaustion, flags off,
// and $0 per view: no OpenAI or X call. Synthetic data only; OpenAI and X
// are mocked. Database tests run sequentially on the test branch.
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { appDatabaseProblem } from "@/db/guard";
import * as s from "@/db/schema";
import { BRIEFING_SIZE, inLaneOrder, laneOf, MISSION_LANES, selectPriorities } from "@/lib/briefing/briefing";
import type { InboxItem } from "@/lib/inbox/types";
import { loadDailyBriefing, type MissionLaneView } from "@/services/briefing/dailyBriefing";
import { actOnItem, loadInbox, preparePost } from "@/services/inbox/inbox";

import { cleanup, getProfile, newProfile, rememberXUsage } from "./helpers/db";
import { draft, lead, opportunity, trend, watchSomeone } from "./helpers/fixtures";
import { ai, installMocks, x, xOAuth } from "./helpers/mocks";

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

// ---- Helpers ----------------------------------------------------------------------------

async function missionFor(profileId: string, now = new Date()) {
  const profile = await getProfile(profileId);
  const inbox = await loadInbox(profile, now);
  return { inbox, mission: await loadDailyBriefing(profile, inbox, now) };
}

const lane = (lanes: MissionLaneView[], name: MissionLaneView["lane"]) => lanes.find((l) => l.lane === name)!;

async function replyFor(opportunityId: string) {
  await db.insert(s.repliesTable).values({ opportunityId, variant: "natural", originalContent: "Start where they talk.", content: "Start where they talk." });
}

/** An active growth plan; with a task due today when asked */
async function growthPlan(profileId: string, { taskToday = false } = {}) {
  const today = new Date().toISOString().slice(0, 10);
  const [strategy] = await db
    .insert(s.growthStrategiesTable)
    .values({ profileId, status: "active", mode: "starter", objective: "grow_audience", weeklyMinutes: 60, weekStart: today, evidence: { items: [], missing: [], mode: "starter", snapshot: {} as never, changes: [] }, evidenceKey: "k" })
    .returning();
  if (taskToday) {
    await db.insert(s.growthPlanTasksTable).values({ strategyId: strategy.id, profileId, day: today, position: 1, title: "Rewrite your X bio around your offer", objective: "o", activity: "Profile", reason: "r", effortMinutes: 15, module: "growth", status: "todo" });
  }
  return strategy;
}

const discoveryTopic = (profileId: string) => db.insert(s.discoveryTopicsTable).values({ profileId, name: "Founders", keywords: ["founders"] });

const draftCount = async (profileId: string) => (await db.select().from(s.contentDraftsTable).where(eq(s.contentDraftsTable.profileId, profileId))).length;
const aiUsageCount = async (profileId: string) => (await db.select().from(s.aiUsageTable).where(eq(s.aiUsageTable.profileId, profileId))).length;

function assertNoPaidCalls() {
  assert.deepEqual(ai.calls, [], "no OpenAI call");
  assert.deepEqual(x.calls, [], "no X API call");
  assert.deepEqual(xOAuth.userTokenCalls, [], "no X user-token call");
}

const item = (key: string, type: InboxItem["type"]): InboxItem => ({ key, type, rank: 1, score: 0, at: new Date().toISOString(), label: type, text: key, why: key });

// ---- Pure: lanes ------------------------------------------------------------------------

test("every inbox kind maps to one lane; reminders by what they remind of", () => {
  assert.equal(BRIEFING_SIZE, 4);
  assert.deepEqual([...MISSION_LANES], ["engage", "create", "convert", "improve"]);
  assert.equal(laneOf({ key: "opportunity:a", type: "reply" }), "engage");
  assert.equal(laneOf({ key: "opportunity:a", type: "conversation" }), "engage");
  assert.equal(laneOf({ key: "draft:a", type: "post" }), "create");
  assert.equal(laneOf({ key: "publication:a", type: "publish" }), "create");
  assert.equal(laneOf({ key: "lead:a", type: "lead" }), "convert");
  assert.equal(laneOf({ key: "followup:a:1", type: "reminder" }), "convert");
  assert.equal(laneOf({ key: "task:a:2026-12-13", type: "reminder" }), "improve");
  assert.equal(laneOf({ key: "experiment:a", type: "recommendation" }), "improve");
  // An automation reminder has no lane: it's never a mission priority
  assert.equal(laneOf({ key: "item:a", type: "reminder" }), null);
  assert.deepEqual(selectPriorities([item("item:a", "reminder")]), []);
});

test("one per lane, in the inbox order within a lane; displayed in lane order", () => {
  const items = [item("lead:1", "lead"), item("lead:2", "lead"), item("opportunity:1", "reply"), item("experiment:1", "recommendation"), item("draft:1", "post"), item("opportunity:2", "conversation")];
  const chosen = selectPriorities(items);
  assert.deepEqual(chosen.map((e) => e.key), ["opportunity:1", "draft:1", "lead:1", "experiment:1"]);
  assert.deepEqual(inLaneOrder([...chosen].reverse()).map((e) => e.key), ["opportunity:1", "draft:1", "lead:1", "experiment:1"]);
  // Duplicate keys in the inbox never give two priorities
  assert.deepEqual(selectPriorities([item("lead:1", "lead"), item("lead:1", "lead")]).map((e) => e.key), ["lead:1"]);
});

test("a kept day only grows: covered lanes stay, legacy rows keep their entries, empty lanes fill", () => {
  // A row from before Day 57: two conversations and a post
  const legacy = [
    { key: "opportunity:1", type: "reply" as const },
    { key: "opportunity:2", type: "conversation" as const },
    { key: "draft:1", type: "post" as const },
  ];
  const next = selectPriorities([item("opportunity:3", "reply"), item("draft:2", "post"), item("lead:1", "lead")], legacy);
  assert.deepEqual(next.map((e) => e.key), ["opportunity:1", "opportunity:2", "draft:1", "lead:1"], "nothing reshuffled or dropped; only Convert fills");
});

// ---- Database: generation --------------------------------------------------------------

test("a full day: four lanes, each an inbox card, no duplicates, nothing invented, $0", async () => {
  const me = await newProfile();
  const strongest = await opportunity(me.id, { score: 92, ageHours: 0 });
  await replyFor(strongest.id);
  await opportunity(me.id, { score: 70, ageHours: 0, author: "other", content: "Any tips for cold outreach?" });
  const post = await draft(me.id);
  const bestLead = await lead(me.id, { score: 95 });
  await lead(me.id, { score: 80, author: "buyer2" });
  await growthPlan(me.id, { taskToday: true });
  const aiBefore = await aiUsageCount(me.id);

  const { inbox, mission } = await missionFor(me.id);
  assert.equal(mission.state, "plan");
  assert.deepEqual(mission.lanes.map((l) => l.lane), ["engage", "create", "convert", "improve"]);
  const keys = mission.lanes.map((l) => l.priority?.key);
  assert.equal(keys[0], `opportunity:${strongest.id}`);
  assert.equal(keys[1], `draft:${post.id}`);
  assert.equal(keys[2], `lead:${bestLead.id}`);
  assert.match(keys[3] ?? "", /^task:/);
  assert.equal(new Set(keys).size, 4, "no priority twice");
  const inboxKeys = new Set(inbox.items.map((i) => i.key));
  for (const key of keys) assert.ok(inboxKeys.has(key!), `${key} is a card on Home`);
  for (const l of mission.lanes) {
    assert.equal(l.empty, null, `${l.lane} has work`);
    assert.equal(l.priority!.status, "pending");
    // Why it matters: the item's own reason, or (reminders) why it was chosen today
    assert.ok(l.priority!.why || l.priority!.selected, `${l.lane}: why it matters`);
  }
  // Evidence and timing come from stored data: the conversation's age is in its source line
  assert.ok(lane(mission.lanes, "engage").priority!.source.some((line) => /ago|just now|today/i.test(line)), "timing shown");
  assert.deepEqual(mission.progress, { reviewed: 0, total: 4 });
  assert.equal(await aiUsageCount(me.id), aiBefore, "no AI usage recorded");
  assertNoPaidCalls();
});

// ---- Database: empty and unavailable data ------------------------------------------------

test("empty lanes say what's missing, from stored state, and offer the existing next step", async () => {
  const me = await newProfile();
  await draft(me.id);
  let { mission } = await missionFor(me.id);
  assert.equal(mission.state, "plan");
  assert.deepEqual(lane(mission.lanes, "engage").empty?.action, { kind: "link", href: "/watchlist", cta: "Add accounts" });
  assert.deepEqual(lane(mission.lanes, "convert").empty?.action, { kind: "link", href: "/leads", cta: "Set up Lead Scout" });
  assert.deepEqual(lane(mission.lanes, "improve").empty?.action, { kind: "link", href: "/strategy", cta: "Create a growth plan" });
  assert.equal(lane(mission.lanes, "create").empty, null);

  // Watching, never scanned: run the first scan (the existing button)
  await watchSomeone(me.id);
  ({ mission } = await missionFor(me.id));
  assert.deepEqual(lane(mission.lanes, "engage").empty?.action, { kind: "scan" });

  // Scanned, nothing worth joining; Lead Scout set up, nothing high-intent; a plan, nothing due
  await db.insert(s.scoutRunsTable).values({ profileId: me.id, status: "completed", completedAt: new Date() });
  await discoveryTopic(me.id);
  await growthPlan(me.id);
  ({ mission } = await missionFor(me.id));
  assert.match(lane(mission.lanes, "engage").empty!.text, /No conversation worth joining/);
  assert.equal(lane(mission.lanes, "engage").empty!.action, undefined);
  assert.match(lane(mission.lanes, "convert").empty!.text, /No open high-intent lead/);
  assert.match(lane(mission.lanes, "improve").empty!.text, /Nothing new from your growth plan/);
  // No lane invents a metric: empty lanes carry no numbers
  for (const l of mission.lanes.filter((x) => x.empty)) assert.doesNotMatch(`${l.empty!.text} ${l.empty!.detail ?? ""}`, /\d+\s*%|\d+ (followers|impressions|likes)/);
  assertNoPaidCalls();
});

test("an empty Create lane previews the topic preparePost would use, without writing anything", async () => {
  const me = await newProfile();
  await lead(me.id);
  await trend(me.id, "Pricing page teardown", { opportunityScore: 80 });
  const { mission } = await missionFor(me.id);
  const create = lane(mission.lanes, "create");
  assert.equal(create.priority, null);
  assert.deepEqual(create.empty?.action, { kind: "prepare" });
  assert.match(create.empty?.detail ?? "", /^Scout would write about "Pricing page teardown"\./);
  assert.match(create.empty?.detail ?? "", /People in your niche are talking about/, "the evidence is the stored trend");
  assert.equal(await draftCount(me.id), 0, "previewing prepares nothing");
  assertNoPaidCalls();
});

// ---- Database: budget --------------------------------------------------------------------

test("writing budget used up: the Create lane says so, viewing is free, and Prepare is refused before AI", async () => {
  const me = await newProfile({ monthlyReplyUsd: 0 });
  await lead(me.id);
  const { mission } = await missionFor(me.id);
  const create = lane(mission.lanes, "create");
  assert.match(create.empty!.text, /writing budget is used up/);
  assert.notEqual(create.empty!.action?.kind, "prepare", "no Prepare button that would fail");
  assertNoPaidCalls();

  // The existing explicit action still refuses on its own (the mission doesn't bypass it)
  const result = await preparePost(await getProfile(me.id));
  assert.equal(result.ok, false);
  assert.equal(await draftCount(me.id), 0);
  assertNoPaidCalls();
});

test("overall monthly cap reached: same honest Create state", async () => {
  const me = await newProfile({ monthlyApiCapUsd: 0 });
  await lead(me.id);
  const { mission } = await missionFor(me.id);
  assert.match(lane(mission.lanes, "create").empty!.text, /writing budget is used up/);
  assertNoPaidCalls();
});

// ---- Database: decisions ---------------------------------------------------------------

test("approve and decline go through the inbox; decided lanes keep their item and aren't refilled today", async () => {
  const me = await newProfile();
  const opp = await opportunity(me.id, { ageHours: 0 });
  await replyFor(opp.id);
  const post = await draft(me.id);
  const l = await lead(me.id);
  const first = (await missionFor(me.id)).mission.lanes.map((x) => x.priority?.key ?? null);

  const profile = await getProfile(me.id);
  assert.ok((await actOnItem(profile, `draft:${post.id}`, "approve")).ok);
  assert.ok((await actOnItem(profile, `lead:${l.id}`, "dismiss")).ok);
  // New work arrives in the decided lanes
  await draft(me.id);
  await lead(me.id, { author: "later" });
  ai.calls.length = 0;

  const { mission } = await missionFor(me.id);
  assert.deepEqual(mission.lanes.map((x) => x.priority?.key ?? null), first, "same items, same lanes");
  assert.deepEqual(mission.lanes.map((x) => x.priority?.status ?? null), ["pending", "approved", "dismissed", null]);
  assert.deepEqual(mission.progress, { reviewed: 2, total: 3 });
  assertNoPaidCalls();
});

// ---- Database: isolation and safety -------------------------------------------------------

test("profile isolation: a mission shows only its own work and its own empty states", async () => {
  const a = await newProfile();
  const b = await newProfile();
  await watchSomeone(a.id);
  await discoveryTopic(a.id);
  const aDraft = await draft(a.id);
  const aLead = await lead(a.id);
  const bOpp = await opportunity(b.id, { ageHours: 0 });
  await replyFor(bOpp.id);

  const ma = (await missionFor(a.id)).mission;
  const mb = (await missionFor(b.id)).mission;
  const aKeys = ma.lanes.flatMap((l) => (l.priority ? [l.priority.key] : []));
  const bKeys = mb.lanes.flatMap((l) => (l.priority ? [l.priority.key] : []));
  assert.deepEqual(aKeys, [`draft:${aDraft.id}`, `lead:${aLead.id}`]);
  assert.deepEqual(bKeys, [`opportunity:${bOpp.id}`]);
  // A watches someone and has Lead Scout; B doesn't: each lane reads its own profile
  assert.deepEqual(lane(ma.lanes, "engage").empty?.action, { kind: "scan" });
  assert.equal(lane(ma.lanes, "convert").priority?.key, `lead:${aLead.id}`);
  assert.deepEqual(lane(mb.lanes, "convert").empty?.action, { kind: "link", href: "/leads", cta: "Set up Lead Scout" });
  assert.equal(JSON.stringify(mb).includes(aLead.authorHandle), false, "nothing of A's in B's mission");
  assertNoPaidCalls();
});

test("flags off: approving from the mission's card posts nothing, schedules nothing, prepares nothing", async () => {
  const saved = { publishing: process.env.X_PUBLISHING_ENABLED, autoPrepare: process.env.INBOX_AUTO_PREPARE_ENABLED };
  delete process.env.X_PUBLISHING_ENABLED;
  process.env.INBOX_AUTO_PREPARE_ENABLED = "false";
  try {
    const me = await newProfile();
    await lead(me.id);
    const post = await draft(me.id);
    const before = await draftCount(me.id);
    const { mission } = await missionFor(me.id);
    assert.equal(lane(mission.lanes, "create").priority?.key, `draft:${post.id}`);
    assert.ok((await actOnItem(await getProfile(me.id), `draft:${post.id}`, "approve")).ok);
    await missionFor(me.id);
    assert.equal(await draftCount(me.id), before, "no post prepared by viewing");
    const publications = await db.select().from(s.xPublicationsTable).where(eq(s.xPublicationsTable.profileId, me.id));
    assert.deepEqual(publications, [], "approval is not publishing");
    assertNoPaidCalls();
  } finally {
    if (saved.publishing === undefined) delete process.env.X_PUBLISHING_ENABLED;
    else process.env.X_PUBLISHING_ENABLED = saved.publishing;
    if (saved.autoPrepare === undefined) delete process.env.INBOX_AUTO_PREPARE_ENABLED;
    else process.env.INBOX_AUTO_PREPARE_ENABLED = saved.autoPrepare;
  }
});

test("the mission's code has no path to OpenAI, X or preparation; the topic preview only reads", () => {
  const inbox = readFileSync("services/inbox/inbox.ts", "utf8");
  const start = inbox.indexOf("export async function postBasisFor(");
  const rest = inbox.slice(start);
  const body = rest.slice(0, rest.search(/\r?\n\}\r?\n/));
  assert.ok(start > 0 && body.length > 0);
  assert.doesNotMatch(body, /createDraft|\.insert\(|\.update\(|\.delete\(|openai|xClient|archiveStale/i, "postBasisFor reads only");
  const mission = readFileSync("services/briefing/dailyBriefing.ts", "utf8");
  assert.doesNotMatch(mission, /openai|getOpenAI|fetch\(|xClient|services\/x\/(?!oauthConnection)|prepareInbox|preparePost|createDraft|runScout\(/i);
});

// ---- Day 57.1: legacy days and the test-database guard ---------------------------------

test("a day kept from before Day 57 shows every stored priority: two in one lane, one without a lane; progress matches the rows", async () => {
  const me = await newProfile();
  const first = await opportunity(me.id, { ageHours: 0 });
  const second = await opportunity(me.id, { ageHours: 0, author: "other" });
  const post = await draft(me.id);
  const profile = await getProfile(me.id);
  const inbox = await loadInbox(profile);
  // The Day 49 baseline: three priorities, two of them conversations, plus an automation reminder that has no lane
  const legacy = [
    { key: `opportunity:${first.id}`, type: "conversation" as const },
    { key: `opportunity:${second.id}`, type: "conversation" as const },
    { key: `draft:${post.id}`, type: "post" as const },
    { key: "item:00000000-0000-4000-8000-000000000000", type: "reminder" as const },
  ];
  await db.insert(s.dailyBriefingsTable).values({ profileId: me.id, day: inbox.local.date, items: legacy });

  const mission = await loadDailyBriefing(profile, inbox);
  const shown = mission.lanes.flatMap((l) => (l.priority ? [l.priority.key] : []));
  assert.deepEqual([...shown].sort(), legacy.map((e) => e.key).sort(), "no stored priority is hidden");
  assert.deepEqual(
    mission.lanes.map((l) => [l.lane, l.priority?.key ?? null]),
    [
      ["engage", `opportunity:${first.id}`],
      ["engage", `opportunity:${second.id}`],
      ["create", `draft:${post.id}`],
      ["convert", null],
      ["improve", null],
      ["other", legacy[3].key],
    ],
  );
  // Progress counts exactly the rows still on Home (the reminder is gone: shown as such, not counted)
  const counted = mission.lanes.filter((l) => l.priority && l.priority.status !== "gone").length;
  assert.deepEqual(mission.progress, { reviewed: 0, total: counted });
  assert.equal(counted, 3);
  // The stored day is unchanged
  const [row] = await db.select().from(s.dailyBriefingsTable).where(eq(s.dailyBriefingsTable.profileId, me.id));
  assert.deepEqual(row.items, legacy);
  assertNoPaidCalls();
});

test("the app refuses the test database outside the tests; production, local development and the test runner are unaffected", () => {
  const testBranch = "postgresql://u:p@ep-withered-rice-123-pooler.c-2.eu-west-2.aws.neon.tech/neondb";
  const app = "postgresql://u:p@ep-app-main-999-pooler.c-2.eu-west-2.aws.neon.tech/neondb";
  const local = "postgresql://postgres:p@localhost:5432/scout_test";
  const qa = "postgresql://postgres:p@localhost:5432/scout_qa";
  // The known test branch, even with DATABASE_TEST_URL removed from .env
  assert.match(appDatabaseProblem(testBranch, {})!, /test database/);
  // Whatever DATABASE_TEST_URL names (a local test database too)
  assert.match(appDatabaseProblem(local, { DATABASE_TEST_URL: local })!, /test database/);
  assert.match(appDatabaseProblem("postgresql://u:p@ep-other-1.neon.tech/db", { TEST_DATABASE_URL: "postgresql://u:p@ep-other-1-pooler.neon.tech/db" })!, /test database/, "pooled and direct are one endpoint");
  assert.equal(appDatabaseProblem(app, { DATABASE_TEST_URL: testBranch, NODE_ENV: "production", VERCEL: "1", VERCEL_DEPLOYMENT_ID: "dpl_test" }, "linux"), null, "the app's own database, deployed");
  assert.equal(appDatabaseProblem(qa, { DATABASE_TEST_URL: local }), null, "the local QA database, next to the tests' on one server");
  assert.equal(appDatabaseProblem(local, { SCOUT_TESTS_ISOLATED_DB: "true" }), null, "the test runner");
  assert.equal(appDatabaseProblem(testBranch, { NEXT_PHASE: "phase-production-build" }), null, "a build serves no one");
  assert.equal(appDatabaseProblem(testBranch, { NEXT_PHASE: "phase-development-server" }) !== null, true, "next dev is refused");
  const message = appDatabaseProblem(testBranch, {})!;
  assert.ok(!message.includes("ep-") && !message.includes("neon.tech") && !message.includes("postgres"), "no host or credentials in the message");
});
