// Day 53 Scout Team: the specialist view of a Day 52 Autopilot plan.
// Stages derived from the plan (never stored), one per role in the
// template's order, readiness from the plan's own statuses and provenance,
// real dependencies only (creative waits for a draft, analytics for a
// confirmed outcome), one deterministic next step to an existing route,
// $0 and read only. Every database test uses synthetic users with the
// synthetic test Brain: no stored (possibly production-derived) profile.
import "./setup/env";

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { removeXContent } from "@/db/queries/compliance";
import * as s from "@/db/schema";
import type { CompletedVia } from "@/lib/autopilot/plan";
import {
  ageText,
  buildTeam,
  isSafeHref,
  roleOf,
  stepGuidance,
  TEAM,
  type TeamEvidence,
  type TeamPlan,
  type TeamStep,
} from "@/lib/autopilot/team";
import type { StepStatus } from "@/lib/autopilot/types";
import { buildPlan, loadAutopilot, planAction, refreshPlan, stepAction } from "@/services/autopilot/autopilot";
import { loadDailyBriefing } from "@/services/briefing/dailyBriefing";
import { actOnItem, loadInbox } from "@/services/inbox/inbox";
import { resolveScoutBrain } from "@/services/scout-brain/resolveBrain";

import { cleanup, getProfile, newProfile, rememberXUsage, trackXUser } from "./helpers/db";
import { ai, installMocks, nextId, x, xOAuth } from "./helpers/mocks";
import { endpointOf, testDatabaseProblem } from "./setup/dbGuard";

const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOW = new Date("2026-12-06T12:00:00Z");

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

let n = 0;
const st = (kind: TeamStep["kind"], status: StepStatus = "pending", extra: Partial<TeamStep> = {}): TeamStep => {
  const id = `s${++n}`;
  return {
    id,
    kind,
    role: roleOf({ kind, ref: extra.title === "format" ? "format:thread" : null }),
    title: `Do ${kind}`,
    status,
    detail: null,
    via: null,
    href: `/x/${kind}`,
    actionLabel: `Open ${kind}`,
    external: false,
    ...extra,
  };
};

const plan = (steps: TeamStep[], extra: Partial<TeamPlan> = {}): TeamPlan => ({ id: "plan-1", status: "active", template: "customer_discovery", steps, ...extra });

const ev = (extra: Partial<TeamEvidence> = {}): TeamEvidence => ({
  now: NOW,
  topics: ["SaaS pricing"],
  audience: ["SaaS founders"],
  brainBasis: "onboarding",
  hasStrategy: false,
  trends: [],
  draft: null,
  outcomes: { published: 0, crm: 0, experiments: 0 },
  latestSnapshotAt: null,
  ...extra,
});

const done = (kind: TeamStep["kind"], via: CompletedVia, detail: string, extra: Partial<TeamStep> = {}) => st(kind, "completed", { via, detail, ...extra });

// ---- Roles and stages ----------------------------------------------------------------

test("roles: every Day 52 step kind has one owner; format insights are creative, topic insights research, setup the Chief's", () => {
  assert.equal(roleOf({ kind: "lead", ref: "lead:a" }), "engagement");
  assert.equal(roleOf({ kind: "conversation", ref: "opportunity:a" }), "engagement");
  assert.equal(roleOf({ kind: "setup_watchlist", ref: null }), "engagement");
  assert.equal(roleOf({ kind: "post", ref: "draft:a" }), "writing");
  assert.equal(roleOf({ kind: "studio", ref: null }), "writing");
  assert.equal(roleOf({ kind: "competitor_topic", ref: "gap:onboarding" }), "research");
  assert.equal(roleOf({ kind: "competitor_topic", ref: "format:thread" }), "creative");
  assert.equal(roleOf({ kind: "strategy", ref: null }), "research");
  assert.equal(roleOf({ kind: "growth", ref: null }), "analytics");
  assert.equal(roleOf({ kind: "experiment", ref: "experiment:a" }), "analytics");
  assert.equal(roleOf({ kind: "setup_brain", ref: null }), "chief");
  assert.equal(roleOf({ kind: "setup_x", ref: null }), "chief");
});

test("stages: one per role in the template's order, stable ids, every step owned once, deterministic", () => {
  const steps = [st("lead", "ready"), st("lead"), st("conversation", "ready"), st("post", "ready"), st("growth")];
  const a = buildTeam(plan(steps), ev());
  assert.deepEqual(a.stages.map((x) => x.role), TEAM.customer_discovery);
  assert.deepEqual(a.stages.map((x) => x.id), TEAM.customer_discovery.map((r) => `plan-1:${r}`), "stable: plan + role");
  assert.equal(new Set(a.stages.map((x) => x.role)).size, a.stages.length, "no duplicate stages");
  const owned = a.stages.flatMap((x) => x.stepIds);
  assert.deepEqual([...owned].sort(), steps.map((x) => x.id).sort(), "every step belongs to exactly one stage");
  assert.deepEqual(buildTeam(plan(steps), ev()), a, "same input, same team");

  // A role with steps joins even if the template doesn't list it (an experiment in a content plan)
  const extra = buildTeam(plan([st("experiment")], { template: "content_improvement" }), ev());
  assert.deepEqual(extra.stages.map((x) => x.role), TEAM.content_improvement);
  const withLead = buildTeam(plan([st("lead", "ready")], { template: "content_improvement" }), ev());
  assert.equal(withLead.stages.at(-1)!.role, "engagement");
});

test("readiness: ready = prepared for review, waiting = the user's move, skipped and gone are never done", () => {
  const team = (steps: TeamStep[]) => buildTeam(plan(steps), ev()).stages.find((x) => x.role === "engagement")!;
  assert.equal(team([st("lead", "ready")]).status, "ready");
  assert.equal(team([st("setup_leads", "pending")]).status, "waiting_for_user");
  assert.deepEqual(
    [team([st("lead", "skipped")]).status, team([st("lead", "skipped")]).blockedReason],
    ["unavailable", "Skipped by you"],
    "skipped stays skipped, not done",
  );
  const gone = team([st("lead", "unavailable", { detail: "The post is no longer available on X", href: null })]);
  assert.deepEqual([gone.status, gone.blockedReason, gone.action], ["unavailable", "The post is no longer available on X", null]);
  const mixed = team([done("lead", "decision", "Saved to your CRM"), st("lead", "unavailable", { href: null })]);
  assert.deepEqual([mixed.status, mixed.completion], ["completed", { via: "decision", detail: "Saved to your CRM" }]);
});

test("dependencies: creative waits for a draft; analytics waits for a confirmed outcome, then becomes measurable", () => {
  const steps = [st("post", "ready"), st("growth")];
  const authority = (e: Partial<TeamEvidence>) => buildTeam(plan(steps, { template: "authority_building" }), ev(e)).stages;
  const creative = (e: Partial<TeamEvidence>) => authority(e).find((x) => x.role === "creative")!;
  assert.deepEqual([creative({}).status, creative({}).blockedBy], ["blocked", "writing"]);
  assert.equal(creative({}).action, null, "nothing to open while it waits");
  assert.ok(creative({}).evidence.some((e) => e.includes("doesn't create images")), "no pretend graphics");
  const open = creative({ draft: { format: "thread", state: "open", href: "/studio/d1" } });
  assert.deepEqual([open.status, open.action?.href], ["ready", "/studio/d1"]);
  assert.match(open.summary, /a thread/);
  const approved = creative({ draft: { format: "post", state: "approved", href: "/studio/d1" } });
  assert.deepEqual([approved.status, approved.completion], ["completed", { via: "approved", detail: "Approved by you, not published yet" }]);

  const analytics = (e: Partial<TeamEvidence>) => authority(e).find((x) => x.role === "analytics")!;
  assert.deepEqual([analytics({}).status, analytics({}).blockedBy], ["blocked", "writing"]);
  assert.match(analytics({}).summary, /Not yet measurable/);
  assert.ok(analytics({}).evidence.includes("Account numbers not read yet"));
  const measured = analytics({ outcomes: { published: 1, crm: 0, experiments: 0 }, latestSnapshotAt: new Date(NOW.getTime() - 3 * DAY) });
  assert.equal(measured.status, "waiting_for_user", "measurable: the growth step is the user's to open");
  assert.ok(measured.evidence.includes("1 post from this plan confirmed published by X"));
  assert.ok(measured.evidence.includes("Account numbers last read 3 days ago"), "stale data shows its age; nothing refreshed");

  // Customer discovery: outcomes come from engagement (CRM), so that's what analytics waits on
  const discovery = buildTeam(plan([st("lead", "ready"), st("growth")]), ev()).stages.find((x) => x.role === "analytics")!;
  assert.equal(discovery.blockedBy, "engagement");
  const crm = buildTeam(plan([st("lead", "ready"), st("growth")]), ev({ outcomes: { published: 0, crm: 2, experiments: 0 } })).stages.find((x) => x.role === "analytics")!;
  assert.ok(crm.evidence.includes("2 possible customers moved forward in your CRM"));
  assert.equal(crm.blockedBy, null);
});

test("provenance: approved ≠ published ≠ marked done by you, exactly as the plan recorded it", () => {
  const writing = (s: TeamStep) => buildTeam(plan([s]), ev()).stages.find((x) => x.role === "writing")!;
  assert.deepEqual(writing(done("post", "approved", "Approved by you, not published yet")).completion, { via: "approved", detail: "Approved by you, not published yet" });
  assert.deepEqual(writing(done("post", "published", "Published on X")).completion, { via: "published", detail: "Published on X" });
  assert.deepEqual(writing(done("studio", "created", "You created a draft in Content Studio (not published)")).completion?.via, "created");
  const manual = buildTeam(plan([done("growth", "manual", "Marked done by you (Scout doesn't verify this)")]), ev()).stages.find((x) => x.role === "analytics")!;
  assert.deepEqual([manual.status, manual.completion?.via, manual.completion?.detail], ["completed", "manual", "Marked done by you (Scout doesn't verify this)"]);
});

test("trend and research: evidence only from stored records; nothing when there's nothing", () => {
  const steps = [st("conversation", "ready"), st("post", "ready"), st("growth")];
  const growth = (e: Partial<TeamEvidence>) => buildTeam(plan(steps, { template: "audience_growth" }), ev(e)).stages;
  const none = growth({}).find((x) => x.role === "trend")!;
  assert.equal(none.status, "unavailable");
  assert.match(none.summary, /nothing was searched/);
  const trends = [
    { id: "t1", label: "pricing pages", saved: true, opportunityScore: 72, lastPostAt: new Date(NOW.getTime() - DAY) },
    { id: "t2", label: "onboarding", saved: false, opportunityScore: 40, lastPostAt: NOW },
  ];
  const trend = growth({ trends }).find((x) => x.role === "trend")!;
  assert.deepEqual([trend.status, trend.action?.href], ["ready", "/trends/t1"]);
  assert.equal(trend.summary, "2 trends from your scans are available for this goal.", "the count is the stored records'");
  assert.deepEqual(trend.evidence, ["Top: pricing pages (opportunity 72/100)", "Latest post yesterday", "1 trend you saved"]);
  assert.deepEqual(trend.inputs, [{ type: "trend", id: "t1" }, { type: "trend", id: "t2" }]);

  const research = growth({}).find((x) => x.role === "research")!;
  assert.equal(research.status, "ready");
  assert.deepEqual(research.evidence, ["Your topics: SaaS pricing", "Your audience: SaaS founders"]);
  const empty = growth({ topics: [], audience: [], brainBasis: null }).find((x) => x.role === "research")!;
  assert.equal(empty.status, "unavailable", "no claim that a profile supports anything");
  assert.equal(ageText(new Date(NOW.getTime() - 5 * DAY - HOUR), NOW), "5 days ago");
});

test("next best action: the plan's order, setup first, never a waiting stage, a stable fallback, and a reason when there's nothing", () => {
  const setup = st("setup_brain");
  const lead = st("lead", "ready", { href: "/crm/l1" });
  const growthStep = st("growth");
  const a = buildTeam(plan([setup, lead, growthStep]), ev());
  assert.deepEqual(a.chief.next, { stageId: null, stepId: setup.id, title: setup.title, href: setup.href, label: setup.actionLabel, external: false });
  assert.match(a.chief.message, /^First, some setup/);

  const b = buildTeam(plan([growthStep, lead]), ev());
  assert.equal(b.chief.next?.stepId, lead.id, "analytics is waiting for an outcome: its step isn't suggested yet");
  assert.equal(b.chief.next?.stageId, "plan-1:engagement");
  assert.equal(b.chief.message, `Your next step (Engagement Specialist): do lead.`);

  const fallback = buildTeam(plan([done("lead", "decision", "Saved"), done("post", "approved", "Approved by you, not published yet")], { template: "audience_growth" }), ev({ trends: [{ id: "t1", label: "pricing", saved: false, opportunityScore: 50, lastPostAt: NOW }] }));
  assert.equal(fallback.chief.next?.href, "/trends/t1", "nothing open in the plan: the first ready stage's handoff, in team order");

  const nothing = buildTeam(plan([done("lead", "decision", "Saved")]), ev({ topics: [], audience: [] }));
  assert.equal(nothing.chief.next, null);
  assert.match(nothing.chief.message, /Nothing is waiting for you right now\. Analytics Specialist: not yet measurable/);

  assert.equal(buildTeam(plan([lead], { status: "draft" }), ev()).chief.next, null, "a preview suggests nothing");
  assert.equal(buildTeam(plan([lead], { status: "paused" }), ev()).chief.next, null);
  const unsafe = buildTeam(plan([st("lead", "ready", { href: "//evil.example" }), st("conversation", "ready", { href: "/opportunities/o1" })]), ev());
  assert.equal(unsafe.chief.next?.href, "/opportunities/o1", "an unsafe destination is never offered");
});

test("links: only Scout routes (and X sign-in's route) are allowed", () => {
  for (const ok of ["/crm/abc", "/studio?topic=a&from=competitors", "/dashboard#card-draft-1", "/api/x/oauth/start"]) assert.ok(isSafeHref(ok), ok);
  for (const bad of ["//evil.com", "https://evil.com", "javascript:alert(1)", "/\\evil", "", null, undefined, "crm/abc", "/javascript:alert(1)"]) assert.ok(!isSafeHref(bad), String(bad));
});

test("guidance: Next actions and the timeline follow the Chief's pick in the plan's order; waiting steps stay visible but aren't offered", () => {
  const growthStep = st("growth");
  const lead = st("lead", "ready", { href: "/crm/l1" });
  const convo = st("conversation", "ready", { href: "/opportunities/o1" });
  const team = buildTeam(plan([growthStep, lead, convo]), ev());
  const g = stepGuidance(team);
  assert.equal(team.chief.next?.stepId, lead.id);
  assert.deepEqual(g.get(lead.id), { recommended: true, waitingOn: null }, "the one recommended next action");
  assert.deepEqual(g.get(growthStep.id), { recommended: false, waitingOn: "Engagement Specialist" }, "first in plan order, but waiting: shown, not offered");
  assert.equal(g.get(convo.id), undefined, "an ordinary open step: unchanged");
  assert.equal([...g.values()].filter((x) => x.recommended).length, 1, "never two recommendations");
  assert.equal(stepGuidance(null).size, 0);
  assert.equal(stepGuidance(buildTeam(plan([lead], { status: "draft" }), ev())).size, 0, "a preview recommends nothing");
});

test("test database guard: fails closed, rejects production's endpoint and the app's own database, never echoes the URL", () => {
  const test = "postgresql://user:secret@ep-test-branch-123-pooler.c-2.eu-west-2.aws.neon.tech/neondb?sslmode=require";
  const local = "postgresql://user:secret@localhost:5432/scout_test";
  const app = "postgresql://owner:prodsecret@ep-app-main-999-pooler.c-2.eu-west-2.aws.neon.tech/neondb";
  assert.equal(testDatabaseProblem(local, [app]), null);
  assert.match(testDatabaseProblem(test, [app])!, /isn't the local scout_test/, "Day 64: a hosted branch is no longer a test database");
  assert.match(testDatabaseProblem(undefined, [app])!, /no test database/);
  assert.match(testDatabaseProblem("not a url", [app])!, /can't be read/);
  assert.match(testDatabaseProblem("https://ep-test.neon.tech/db", [app])!, /isn't a Postgres URL/);
  assert.match(testDatabaseProblem("postgresql://u:p@ep-lingering-abc-pooler.c-2.eu-west-2.aws.neon.tech/neondb", [])!, /known production endpoint/);
  assert.match(testDatabaseProblem("postgresql://u:p@EP-LINGERING-abc.c-2.eu-west-2.aws.neon.tech/neondb", [])!, /known production endpoint/, "direct host, any case");
  assert.match(testDatabaseProblem(app.replace("-pooler", ""), [app])!, /application's own database/, "pooled and direct hosts are one database");
  assert.match(testDatabaseProblem(test, [app], ["ep-test-branch"])!, /known production endpoint/, "extra forbidden endpoints");
  for (const url of [test, app]) {
    for (const message of [testDatabaseProblem(url, [url]), testDatabaseProblem(url, [], ["ep-"])]) {
      assert.ok(message && !message.includes("secret") && !message.includes("ep-") && !message.includes("neon.tech"), "no credentials or hosts in messages");
    }
  }
  assert.equal(endpointOf(test), "ep-test-branch-123");
});

// ---- With the database (synthetic users only) ------------------------------------------

const synthetic = () => newProfile();

async function opportunity(profileId: string, { score = 85, author = "founder" } = {}) {
  const at = new Date(Date.now() - HOUR);
  const [run] = await db.insert(s.scoutRunsTable).values({ profileId, status: "completed" }).returning();
  const [row] = await db
    .insert(s.opportunitiesTable)
    .values({ scoutRunId: run.id, profileId, platform: "x", platformPostId: nextId(), postUrl: "https://x.com/a/status/1", authorHandle: author, content: "How do you find your first SaaS customers?", score, topic: "SaaS onboarding", reason: "You've built onboarding flows.", createdAt: at, postedAt: at })
    .returning();
  return row;
}

async function scoutDraft(profileId: string, format: "post" | "thread" = "post") {
  const [row] = await db
    .insert(s.contentDraftsTable)
    .values({ profileId, title: "Prepared", goal: "build_authority", format, tone: "conversational", length: "medium", posts: ["Most founders look for customers in the wrong place."], topic: "first customers", origin: "scout" })
    .returning();
  return row;
}

async function lead(profileId: string, { score = 90, author = "buyer" } = {}) {
  const [row] = await db
    .insert(s.leadsTable)
    .values({
      profileId,
      platform: "x",
      platformPostId: nextId(),
      authorPlatformUserId: nextId(),
      authorHandle: author,
      postUrl: `https://x.com/${author}/status/1`,
      content: "Looking for a tool to find customers on X",
      postedAt: new Date(),
      intent: "high",
      score,
      scoreBreakdown: {} as never,
      evidence: "Looking for a tool",
      reason: "They ask for a tool like yours.",
      suggestedAction: "Help first.",
    })
    .returning();
  return row;
}

async function trend(profileId: string, label: string, { opportunityScore = 60, saved = false } = {}) {
  const at = new Date(Date.now() - 2 * HOUR);
  const [row] = await db
    .insert(s.trendsTable)
    .values({
      profileId,
      key: label.toLowerCase(),
      label,
      terms: [],
      status: "rising",
      confidence: "medium",
      score: 50,
      relevance: 70,
      scoreBreakdown: { momentum: 10, relevance: 20, engagement: 5, sources: 5, freshness: 10 } as never,
      momentum: { windowHours: 72, current: 4, previous: 2, growthPct: 100, comparable: true },
      dailyCounts: [],
      postCount: 4,
      authorCount: 3,
      engagement: 40,
      representativeCandidateIds: [],
      firstPostAt: at,
      lastPostAt: at,
      opportunityScore,
      saved,
    })
    .returning();
  return row;
}

async function watchSomeone(profileId: string) {
  const uid = nextId();
  await db.insert(s.watchlistAccountsTable).values({ profileId, platform: "x", platformUserId: uid, handle: `acct${uid.slice(-6)}`, isActive: true });
}

/** Synthetic user: two leads, two conversations, a prepared post */
async function busyUser() {
  const me = await synthetic();
  await watchSomeone(me.id);
  const leads = [await lead(me.id, { score: 95, author: "bestbuyer" }), await lead(me.id, { score: 70, author: "otherbuyer" })];
  const convos = [await opportunity(me.id, { score: 90, author: "hot" }), await opportunity(me.id, { score: 60, author: "warm" })];
  // Home prepares single posts only (threads stay in Content Studio)
  const draft = await scoutDraft(me.id);
  return { me, leads, convos, draft };
}

/** What viewing must never change: the plan row, decisions, events, the profile and its records */
async function businessState(profileId: string) {
  const [plans, decisions, events, profile, leads, opps, drafts, trends, peers, briefings] = await Promise.all([
    db.select().from(s.autopilotPlansTable).where(eq(s.autopilotPlansTable.profileId, profileId)),
    db.select().from(s.inboxDecisionsTable).where(eq(s.inboxDecisionsTable.profileId, profileId)),
    db.select().from(s.analyticsEventsTable).where(eq(s.analyticsEventsTable.profileId, profileId)),
    getProfile(profileId),
    db.select().from(s.leadsTable).where(eq(s.leadsTable.profileId, profileId)),
    db.select().from(s.opportunitiesTable).where(eq(s.opportunitiesTable.profileId, profileId)),
    db.select().from(s.contentDraftsTable).where(eq(s.contentDraftsTable.profileId, profileId)),
    db.select().from(s.trendsTable).where(eq(s.trendsTable.profileId, profileId)),
    db.select().from(s.growthPeersTable).where(eq(s.growthPeersTable.profileId, profileId)),
    db.select().from(s.dailyBriefingsTable).where(eq(s.dailyBriefingsTable.profileId, profileId)),
  ]);
  const byId = <T extends { id: string }>(rows: T[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id));
  return { plans: byId(plans), decisions: byId(decisions), events: events.length, profile, leads: byId(leads), opps: byId(opps), drafts: byId(drafts), trends: byId(trends), peers: byId(peers), briefings };
}

test("synthetic fixtures: a valid test Brain, no stored profile copied", async () => {
  const me = await synthetic();
  const profile = await getProfile(me.id);
  assert.ok(profile.userId.startsWith("test-"));
  const brain = resolveScoutBrain(profile);
  assert.ok(brain, "the synthetic Brain passes the real schema");
  assert.equal(brain.basis, "onboarding");
  assert.equal((profile.voiceBrain as { model: string }).model, "test-synthetic");
});

test("the team on a real plan: from Autopilot's own steps, $0, and viewing writes nothing", async () => {
  const { me, leads, draft } = await busyUser();
  const profile = await getProfile(me.id);
  const built = await buildPlan(profile, { goal: "find_customers" });
  assert.ok(built.ok);

  const draftView = await loadAutopilot(profile);
  assert.equal(draftView.team?.planId, built.planId);
  assert.deepEqual(draftView.team?.stages.map((x) => x.role), TEAM.customer_discovery);
  assert.equal(draftView.team?.chief.next, null, "a draft plan is a preview");

  await planAction(profile, built.planId, "activate");
  const before = await businessState(me.id);
  const data = await loadAutopilot(profile);
  await loadAutopilot(profile);
  assert.deepEqual(await businessState(me.id), before, "no plan version bump, no decision, no event, no record changed");
  const team = data.team!;
  assert.deepEqual(team.chief.next, {
    stageId: `${built.planId}:engagement`,
    stepId: "s1",
    title: "Review possible customer @bestbuyer",
    href: `/crm/${leads[0].id}`,
    label: "Open lead",
    external: false,
  });
  const engagement = team.stages.find((x) => x.role === "engagement")!;
  assert.deepEqual(engagement.stepIds, ["s1", "s2", "s3", "s4"]);
  assert.deepEqual(engagement.evidence, ["2 possible customers", "2 conversations"]);
  const writing = team.stages.find((x) => x.role === "writing")!;
  assert.deepEqual([writing.status, writing.action?.href, writing.evidence], ["ready", `/studio/${draft.id}`, ["Draft: single post"]]);
  assert.equal(team.stages.find((x) => x.role === "analytics")!.status, "blocked");
  assert.ok(team.stages.every((x) => !x.action || isSafeHref(x.action.href)));
  // Every step's stage matches the step's role on the plan view
  for (const stage of team.stages) for (const id of stage.stepIds) assert.equal(data.plan!.steps.find((x) => x.id === id)!.role, stage.role);
  assert.ok(!JSON.stringify(team).includes("Looking for a tool"), "no third-party post text in the team");
  const g = stepGuidance(team);
  assert.ok(g.get("s1")?.recommended && data.plan!.next[0].id === "s1", "the Chief's pick is the plan's own first open step here");
  assert.ok(data.plan!.steps.find((x) => x.role === "analytics" && g.get(x.id)?.waitingOn === "Engagement Specialist"), "the review step waits, visibly");
  assertNoPaidCalls();
});

test("approval handoffs: Home approval completes Writing as approved; only X's publication makes it published and measurable", async () => {
  const { me, leads, draft } = await busyUser();
  const profile = await getProfile(me.id);
  const built = await buildPlan(profile, { goal: "find_customers" });
  assert.ok(built.ok);
  await planAction(profile, built.planId, "activate");

  assert.ok((await actOnItem(profile, `draft:${draft.id}`, "approve")).ok);
  ai.calls.length = 0;
  let team = (await loadAutopilot(profile)).team!;
  let writing = team.stages.find((x) => x.role === "writing")!;
  assert.deepEqual([writing.status, writing.completion], ["completed", { via: "approved", detail: "Approved by you, not published yet" }]);
  assert.equal(team.stages.find((x) => x.role === "analytics")!.status, "blocked", "approved isn't an outcome");

  assert.ok((await actOnItem(profile, `lead:${leads[0].id}`, "save")).ok);
  team = (await loadAutopilot(profile)).team!;
  const analytics = team.stages.find((x) => x.role === "analytics")!;
  assert.ok(analytics.evidence.includes("1 possible customer moved forward in your CRM"), "a confirmed CRM outcome is measurable");
  assert.notEqual(analytics.status, "blocked");

  await db.insert(s.xPublicationsTable).values({ profileId: me.id, draftId: draft.id, text: draft.posts[0], status: "published" });
  team = (await loadAutopilot(profile)).team!;
  writing = team.stages.find((x) => x.role === "writing")!;
  assert.deepEqual(writing.completion, { via: "published", detail: "Published on X" });
  assert.ok(team.stages.find((x) => x.role === "analytics")!.evidence.includes("1 post from this plan confirmed published by X"));
  assertNoPaidCalls();
});

test("deleted and compliance-removed sources: their stage loses them, the Chief never links to them, refresh doesn't restore them", async () => {
  const { me, leads, convos } = await busyUser();
  const profile = await getProfile(me.id);
  const built = await buildPlan(profile, { goal: "find_customers" });
  assert.ok(built.ok);
  await planAction(profile, built.planId, "activate");
  await removeXContent({ postIds: [leads[0].platformPostId, leads[1].platformPostId] }, "deleted");
  await db.delete(s.opportunitiesTable).where(eq(s.opportunitiesTable.id, convos[0].id));

  let data = await loadAutopilot(profile);
  let engagement = data.team!.stages.find((x) => x.role === "engagement")!;
  assert.equal(engagement.action?.href, `/opportunities/${convos[1].id}`, "the remaining conversation; no removed lead");
  assert.equal(data.team!.chief.next?.href, `/opportunities/${convos[1].id}`);
  const hrefs = JSON.stringify(data.team);
  assert.ok(!hrefs.includes(leads[0].id) && !hrefs.includes(leads[1].id) && !hrefs.includes(convos[0].id), "no link or reference to removed sources");

  await db.delete(s.opportunitiesTable).where(eq(s.opportunitiesTable.id, convos[1].id));
  assert.ok((await refreshPlan(profile, built.planId)).ok);
  data = await loadAutopilot(profile);
  engagement = data.team!.stages.find((x) => x.role === "engagement")!;
  assert.ok(!JSON.stringify(data.plan).includes(leads[0].id), "refresh didn't bring the removed lead back");
  assert.notEqual(engagement.status, "ready");
  assertNoPaidCalls();
});

test("isolation: the team is the user's own; another user's trends and plans never appear", async () => {
  const [{ me }, other] = await Promise.all([busyUser(), synthetic()]);
  await trend(other.id, "Their secret trend", { opportunityScore: 99 });
  const mine = await getProfile(me.id);
  const built = await buildPlan(mine, { goal: "grow_audience" });
  assert.ok(built.ok);
  const data = await loadAutopilot(mine);
  assert.ok(!JSON.stringify(data.team).includes("Their secret trend"));
  assert.equal(data.team!.stages.find((x) => x.role === "trend")!.status, "unavailable");

  const theirs = await loadAutopilot(await getProfile(other.id), { viewId: built.planId });
  assert.equal(theirs.team, null, "no open plan of theirs, and mine isn't visible");
  assert.equal(theirs.plan, null);
});

test("personalization: the user's own words decide which trends show (avoided out, wanted first); off still works the same way", async () => {
  const { me } = await busyUser();
  const avoided = await trend(me.id, "Crypto hype", { opportunityScore: 95 });
  const top = await trend(me.id, "Growth loops", { opportunityScore: 80 });
  const wanted = await trend(me.id, "Pricing pages", { opportunityScore: 40 });
  await db.update(s.profilesTable).set({ replyPreferences: { want: ["pricing"], avoid: ["crypto"] } }).where(eq(s.profilesTable.id, me.id));
  let profile = await getProfile(me.id);
  const built = await buildPlan(profile, { goal: "grow_audience" });
  assert.ok(built.ok);
  const stage = async () => (await loadAutopilot(await getProfile(me.id))).team!.stages.find((x) => x.role === "trend")!;
  let t = await stage();
  assert.deepEqual(t.inputs.map((i) => i.id), [wanted.id, top.id], "explicit avoid removes, explicit want goes first, Trend Scout's order otherwise");
  assert.ok(!JSON.stringify(t).includes(avoided.id));

  await db.update(s.profilesTable).set({ personalizationEnabled: false }).where(eq(s.profilesTable.id, me.id));
  t = await stage();
  assert.deepEqual(t.inputs.map((i) => i.id), [wanted.id, top.id], "learning off: the user's explicit words still apply; nothing learned is used");
  profile = await getProfile(me.id);
  const before = [profile.replyPreferences, profile.interestBrain, profile.learnedRejectedKeys, profile.learningPauses];
  await loadAutopilot(profile);
  const afterView = await getProfile(me.id);
  assert.deepEqual([afterView.replyPreferences, afterView.interestBrain, afterView.learnedRejectedKeys, afterView.learningPauses], before, "nothing about the user changed");
  assertNoPaidCalls();
});

test("concurrency and refresh: plan changes from two tabs keep the team consistent; skipped stays skipped after refresh", async () => {
  const { me } = await busyUser();
  const profile = await getProfile(me.id);
  const built = await buildPlan(profile, { goal: "find_customers" });
  assert.ok(built.ok);
  await planAction(profile, built.planId, "activate");
  const results = await Promise.all([stepAction(profile, built.planId, "s1", "skip"), stepAction(profile, built.planId, "s2", "skip"), refreshPlan(profile, built.planId)]);
  assert.ok(results.every((r) => r.ok), "compare-and-set retries; nothing lost");
  const data = await loadAutopilot(profile);
  const skipped = data.plan!.steps.filter((x) => x.status === "skipped").map((x) => x.id);
  assert.deepEqual(skipped, ["s1", "s2"]);
  assert.equal(data.team!.chief.next?.stepId, "s3", "the next step skips what the user skipped");
  assert.ok((await refreshPlan(profile, built.planId)).ok);
  const again = await loadAutopilot(profile);
  assert.deepEqual(again.plan!.steps.filter((x) => x.status === "skipped").map((x) => x.id), ["s1", "s2"], "refresh never resets the user's decisions");
  assert.deepEqual(again.team!.stages.map((x) => x.id), data.team!.stages.map((x) => x.id), "stable stages across refresh");
  assertNoPaidCalls();
});

test("read only: viewing the team never ingests competitor stats, and the Daily Briefing snapshot stays as it was", async () => {
  const me = await synthetic();
  const userId = nextId();
  trackXUser(userId);
  await db.insert(s.xAccountsTable).values({ platformUserId: userId, handle: "rivalone" }).onConflictDoNothing();
  await db.insert(s.xPostsTable).values({ platformPostId: nextId(), authorPlatformUserId: userId, authorHandle: "rivalone", content: "Threads about pricing work.", url: "https://x.com/rivalone/status/1", kind: "post", metrics: { likes: 10, replies: 2, reposts: 1 }, postedAt: new Date(Date.now() - DAY) });
  await db.insert(s.growthPeersTable).values({ profileId: me.id, platformUserId: userId, handle: "rivalone", followers: 5000, source: "manual", lookedUpAt: new Date() });
  await watchSomeone(me.id);
  await opportunity(me.id, { score: 60 });
  await scoutDraft(me.id);
  const profile = await getProfile(me.id);
  await loadDailyBriefing(profile, await loadInbox(profile));
  const snapshot = await db.select().from(s.dailyBriefingsTable).where(eq(s.dailyBriefingsTable.profileId, me.id));

  const built = await buildPlan(profile, { goal: "improve_content" });
  assert.ok(built.ok);
  await planAction(profile, built.planId, "activate");
  await loadAutopilot(profile);
  await loadAutopilot(profile);
  const stats = await db.select().from(s.peerPostStatsTable).innerJoin(s.growthPeersTable, eq(s.growthPeersTable.id, s.peerPostStatsTable.peerId)).where(eq(s.growthPeersTable.profileId, me.id));
  assert.deepEqual(stats, [], "no peer-stat ingestion");
  assert.deepEqual(await db.select().from(s.dailyBriefingsTable).where(eq(s.dailyBriefingsTable.profileId, me.id)), snapshot, "the briefing snapshot is untouched");
  assertNoPaidCalls();
});

test("empty state: a new synthetic user's team says what's missing instead of inventing work", async () => {
  const me = await synthetic();
  const profile = await getProfile(me.id);
  const built = await buildPlan(profile, { goal: "build_authority" });
  assert.ok(built.ok);
  await planAction(profile, built.planId, "activate");
  const team = (await loadAutopilot(profile)).team!;
  const by = (role: string) => team.stages.find((x) => x.role === role)!;
  assert.deepEqual(team.stages.map((x) => x.role), TEAM.authority_building);
  assert.equal(by("trend").status, "unavailable");
  assert.equal(by("research").status, "waiting_for_user", "no strategy yet: the strategy step is the user's");
  assert.ok(by("research").evidence.includes("Your topics: SaaS pricing"), "from the (synthetic) Brain");
  assert.equal(by("writing").status, "waiting_for_user");
  assert.equal(by("creative").status, "blocked");
  assert.equal(by("analytics").status, "blocked");
  assert.ok(team.chief.next && isSafeHref(team.chief.next.href));
  assert.ok(["/watchlist", "/strategy"].includes(team.chief.next.href), "setup or the first stage, in the plan's order");
  assertNoPaidCalls();
});
