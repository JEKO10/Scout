// Day 54 Agent Execution 1.0: one specialist task per explicit approval.
// Prepare Content through Content Studio's own createDraft (budget checks,
// reservation, a draft that's never approved or posted); research and lead
// briefs from stored records only ($0); one request id = one run (double
// clicks, retries, two tabs); honest failure, interruption and retry;
// results that hide what's gone; nothing runs on a page view, nothing
// chains, nothing reaches X. Synthetic users with the synthetic Brain only.
import "./setup/env";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { removeXContent } from "@/db/queries/compliance";
import * as s from "@/db/schema";
import {
  type AgentBrief,
  leadBrief,
  parseSourceKey,
  researchBrief,
  type ResearchInputs,
  STALE_RUNNING_SECONDS,
  TASK_SOURCES,
  visibleBrief,
} from "@/lib/autopilot/tasks";
import { buildPlan, loadAutopilot, planAction } from "@/services/autopilot/autopilot";
import { runTask } from "@/services/autopilot/tasks";

import { cleanup, getProfile, newProfile, rememberXUsage, setOverrides } from "./helpers/db";
import { ai, installMocks, nextId, x, xOAuth } from "./helpers/mocks";
import { endpointOf } from "./setup/dbGuard";

const HOUR = 3_600_000;
const NOW = new Date("2026-12-06T12:00:00Z");

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  ai.calls.length = 0;
  ai.failFormats.length = 0;
  ai.incompleteFormats.length = 0;
  x.calls.length = 0;
  xOAuth.userTokenCalls.length = 0;
});

const assertNoX = () => {
  assert.deepEqual(x.calls, [], "no X API call");
  assert.deepEqual(xOAuth.userTokenCalls, [], "no X user-token call");
};

// ---- Pure ----------------------------------------------------------------------------

test("sources: strict keys, allowlisted per task, untrusted text cleaned and bounded", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  assert.deepEqual(parseSourceKey(`lead:${id}`), { kind: "lead", id });
  assert.deepEqual(parseSourceKey(`plan:${id.toUpperCase()}`), { kind: "plan", id });
  assert.deepEqual(parseSourceKey("topic:  SaaS\npricing ‮"), { kind: "topic", label: "SaaS pricing" });
  for (const bad of ["lead:not-a-uuid", "draft:" + id, "topic:", `topic:${"x".repeat(121)}`, 42, null, "javascript:alert(1)", `trend:${id}/../x`]) {
    assert.equal(parseSourceKey(bad), null, String(bad));
  }
  assert.deepEqual(TASK_SOURCES, { prepare_content: ["trend", "topic"], research_brief: ["plan"], lead_brief: ["lead"] });
});

const research = (extra: Partial<ResearchInputs> = {}): ResearchInputs => ({
  objective: "Build authority in my niche",
  topics: ["SaaS pricing", "onboarding"],
  audience: ["SaaS founders"],
  brainBasis: "onboarding",
  strategy: null,
  trends: [],
  conversationTopics: [],
  competitor: [],
  leads: { total: 0, high: 0 },
  ...extra,
});

test("research brief: synthesis where independent sources agree; thin evidence is insufficient, never filled in", () => {
  const thin = researchBrief(research());
  assert.equal(thin.status, "insufficient");
  assert.ok(!thin.brief.sections.some((s) => s.title === "Supported angles"), "no conclusions from one source");
  assert.ok(thin.brief.sections.find((s) => s.title === "Missing information")!.items.length >= 3);

  const rich = researchBrief(
    research({
      trends: [{ id: "t1", label: "SaaS pricing pages", opportunityScore: 70, growthPct: 40 }],
      conversationTopics: [{ topic: "onboarding", count: 3 }, { topic: "hiring", count: 1 }],
      competitor: [{ id: "gap:onboarding", action: 'Write about "onboarding"', evidence: "2 of 40 analyzed posts mention it.", topic: "onboarding", preliminary: true }],
    }),
  );
  assert.equal(rich.status, "succeeded");
  const angles = rich.brief.sections.find((s) => s.title === "Supported angles")!.items.map((i) => i.text);
  assert.ok(angles.some((a) => a.startsWith("SaaS pricing: supported by your Brain and your trends")));
  assert.ok(angles.some((a) => a.startsWith("onboarding: supported by your Brain and recent conversations and Competitor Intelligence")));
  assert.ok(!angles.some((a) => a.startsWith("hiring")), "one source isn't an angle");
  assert.match(rich.brief.nextAction!, /^Prepare a draft about SaaS pricing/);
  const facts = rich.brief.sections.find((s) => s.title === "What Scout knows")!.items;
  assert.ok(facts.some((f) => f.text.includes("+40% posts") && f.ref?.type === "trend" && f.ref.id === "t1"), "numbers only from stored records, with their source");
  assert.ok(facts.some((f) => f.text.includes("(small sample)")));
  assert.ok(JSON.stringify(rich.brief).length < 8_000);
});

const leadInput = {
  id: "11111111-1111-4111-8111-111111111111",
  handle: "buyer",
  intent: "high" as const,
  score: 88,
  breakdown: { icpFit: 25, intentStrength: 30, problemFit: 8, evidence: 9, recency: 5 },
  reason: "They ask for a tool to find customers on X.",
  suggestedAction: "Help first.",
  postedAt: new Date("2026-12-01T10:00:00Z"),
  saved: false,
  status: "new",
  notes: 0,
  lastActivityAt: null,
  followUpAt: null,
  conversations: 2,
  hasLeadProfile: false,
  now: NOW,
};

test("lead brief: stored signals only, unknowns stated (no guessed company, budget or traits), next step by CRM status", () => {
  const brief = leadBrief(leadInput);
  const text = JSON.stringify(brief);
  assert.equal(brief.title, "Lead brief: @buyer");
  assert.ok(text.includes("fits your ideal customer, clearly signals a need, says it explicitly"), "strong breakdown parts only");
  assert.ok(!text.includes("problem your product solves"), "a weak signal isn't claimed");
  assert.ok(text.includes("Company, role, budget and timing: Scout doesn't know these"));
  assert.ok(text.includes("ideal-customer profile isn't set up"));
  assert.ok(text.includes("2 conversations of theirs"));
  assert.match(brief.nextAction!, /^Read their post and decide/);
  assert.match(leadBrief({ ...leadInput, status: "contacted", saved: true }).nextAction!, /^Wait for their answer/);
});

test("stored results: facts whose source is gone are hidden; a lead brief whose lead is gone isn't shown", () => {
  const brief: AgentBrief = {
    kind: "research",
    title: "R",
    sections: [{ title: "What Scout knows", items: [{ text: "Trend A", ref: { type: "trend", id: "t1" } }, { text: "Topics", ref: { type: "brain" } }] }, { title: "Only gone", items: [{ text: "Trend B", ref: { type: "trend", id: "t2" } }] }],
    nextAction: null,
  };
  const visible = visibleBrief(brief, { trends: new Set(["t1", "t2"]), leadGone: false })!;
  assert.deepEqual(visible.sections.map((s) => s.items.map((i) => i.text)), [["Topics"]]);
  assert.equal(visibleBrief(leadBrief(leadInput), { trends: new Set(), leadGone: true }), null);
});

// ---- With the database (synthetic users only) ----------------------------------------

const synthetic = () => newProfile({}, { synthetic: true });

async function opportunity(profileId: string, topic = "SaaS pricing") {
  const [run] = await db.insert(s.scoutRunsTable).values({ profileId, status: "completed" }).returning();
  const [row] = await db
    .insert(s.opportunitiesTable)
    .values({ scoutRunId: run.id, profileId, platform: "x", platformPostId: nextId(), postUrl: "https://x.com/a/status/1", authorHandle: "buyer", content: "PRIVATE POST TEXT about pricing", score: 85, topic, reason: "r", createdAt: new Date(), postedAt: new Date() })
    .returning();
  return row;
}

async function lead(profileId: string) {
  const [row] = await db
    .insert(s.leadsTable)
    .values({
      profileId,
      platform: "x",
      platformPostId: nextId(),
      authorPlatformUserId: nextId(),
      authorHandle: "buyer",
      postUrl: "https://x.com/buyer/status/1",
      content: "PRIVATE POST TEXT looking for a tool",
      postedAt: new Date(),
      intent: "high",
      score: 90,
      scoreBreakdown: { icpFit: 25, intentStrength: 30, problemFit: 15, evidence: 9, recency: 5 },
      evidence: "PRIVATE QUOTE",
      reason: "They ask for a tool like yours.",
      suggestedAction: "Help first.",
    })
    .returning();
  return row;
}

async function trend(profileId: string, label = "SaaS pricing pages") {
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
      opportunityScore: 70,
    })
    .returning();
  return row;
}

/** A synthetic user with an active Customer Discovery plan over a lead, a conversation and a trend */
async function setup({ activate = true } = {}) {
  const me = await synthetic();
  const uid = nextId();
  await db.insert(s.watchlistAccountsTable).values({ profileId: me.id, platform: "x", platformUserId: uid, handle: `acct${uid.slice(-6)}`, isActive: true });
  const l = await lead(me.id);
  await opportunity(me.id);
  const t = await trend(me.id);
  const profile = await getProfile(me.id);
  const built = await buildPlan(profile, { goal: "find_customers" });
  assert.ok(built.ok);
  if (activate) await planAction(profile, built.planId, "activate");
  return { me, profile: await getProfile(me.id), planId: built.planId, lead: l, trend: t };
}

const tasksOf = (profileId: string) => db.select().from(s.agentTasksTable).where(eq(s.agentTasksTable.profileId, profileId));
const draftsOf = (profileId: string) => db.select().from(s.contentDraftsTable).where(eq(s.contentDraftsTable.profileId, profileId));
/** What the preview sends: a paid task also carries the budget acknowledgement */
const ask = (type: string, source: string, planId: string, extra: Record<string, unknown> = {}) => ({
  type,
  source,
  planId,
  requestId: randomUUID(),
  confirm: true,
  ...(type === "prepare_content" ? { acceptCost: true } : {}),
  ...extra,
});

/** A running row as a request left it (startedAt seconds ago) */
async function running(profileId: string, planId: string, sourceKey: string, secondsAgo: number, type: "prepare_content" | "research_brief" = "prepare_content") {
  const at = new Date(Date.now() - secondsAgo * 1000);
  const [row] = await db
    .insert(s.agentTasksTable)
    .values({ profileId, type, role: type === "prepare_content" ? "writing" : "research", planId, sourceKey, requestId: randomUUID(), paid: type === "prepare_content", status: "running", startedAt: at, createdAt: at })
    .returning();
  return row;
}

const agedUsage = (profileId: string) => db.update(s.aiUsageTable).set({ createdAt: new Date(Date.now() - HOUR) }).where(eq(s.aiUsageTable.profileId, profileId));

test("no production database: the suite runs on an isolated test endpoint", () => {
  assert.ok(!endpointOf(process.env.DATABASE_URL)?.startsWith("ep-lingering"));
  assert.equal(process.env.SCOUT_TESTS_ISOLATED_DB, "true");
});

test("a page view runs nothing: options are offered with their cost, only for an active plan", async () => {
  const draft = await setup({ activate: false });
  let data = await loadAutopilot(draft.profile);
  assert.match(data.tasks.options.writing!.unavailable!, /Start the plan/);
  await planAction(draft.profile, draft.planId, "activate");
  data = await loadAutopilot(draft.profile);
  await loadAutopilot(draft.profile);
  const o = data.tasks.options;
  assert.deepEqual([o.writing?.unavailable, o.research?.unavailable, o.engagement?.unavailable], [null, null, null]);
  assert.ok(o.writing!.paid && /exact cost isn't known in advance/.test(o.writing!.cost));
  assert.ok(!o.research!.paid && /^Free/.test(o.research!.cost));
  // Customer Discovery doesn't use trends (Day 53): the user's own topics are offered
  assert.ok(o.writing!.sources.some((src) => src.key === "topic:SaaS pricing"));
  assert.ok(!o.writing!.sources.some((src) => src.key.startsWith("trend:")));
  assert.deepEqual(o.engagement!.sources, [{ key: `lead:${draft.lead.id}`, label: "@buyer" }]);
  assert.deepEqual(await tasksOf(draft.me.id), [], "viewing created no task");
  assert.deepEqual(ai.calls, []);
  assertNoX();
});

test("explicit approval: unconfirmed, unknown types and wrong sources are refused before anything runs", async () => {
  const { me, profile, planId, lead: l } = await setup();
  const base = ask("lead_brief", `lead:${l.id}`, planId);
  assert.equal((await runTask(profile, { ...base, confirm: false })).ok, false);
  assert.equal((await runTask(profile, { ...base, type: "send_dm" })).ok, false);
  assert.equal((await runTask(profile, { ...base, source: `plan:${planId}` })).ok, false, "a lead brief needs a lead");
  assert.equal((await runTask(profile, { ...base, requestId: "not-a-uuid" })).ok, false);
  assert.equal((await runTask(profile, { ...base, source: `lead:${randomUUID()}` })).ok, false, "missing source");
  assert.equal((await runTask(profile, ask("prepare_content", "topic:Crypto airdrops", planId))).ok, false, "only the user's own topics");
  assert.deepEqual(await tasksOf(me.id), []);
  assert.deepEqual(ai.calls, []);
});

test("research brief: $0, stored, retrievable; same request = one run; a second tab gets the same result; run again is explicit", async () => {
  const { me, profile, planId } = await setup();
  const req = ask("research_brief", `plan:${planId}`, planId);
  const [first, second] = await Promise.all([runTask(profile, req), runTask(profile, req)]);
  assert.ok(first.ok && second.ok);
  assert.equal(first.task.id, second.task.id, "double click: one run");
  assert.equal((await tasksOf(me.id)).length, 1);
  // The request that ran has the result; the duplicate may have seen it still running
  const a = [first, second].find((r) => r.ok && !r.already)!;
  assert.ok(a.ok);
  assert.equal(a.task.status, "succeeded");
  const knows = a.task.brief!.sections.find((s) => s.title === "What Scout knows")!.items.map((i) => i.text).join(" | ");
  assert.match(knows, /Your topics \(from your own answers\): SaaS pricing/);
  assert.match(knows, /Trend in your scans: SaaS pricing pages \(opportunity 70\/100, \+100% posts/);
  assert.match(knows, /1 conversation found in the last 14 days, most about: SaaS pricing \(1\)/);
  assert.ok(!JSON.stringify(a.task).includes("PRIVATE"), "no third-party post text");
  assert.deepEqual(ai.calls, [], "deterministic: no AI");
  assertNoX();

  const tab = await runTask(profile, ask("research_brief", `plan:${planId}`, planId));
  assert.ok(tab.ok && tab.already && tab.task.id === a.task.id, "another tab: the existing result, not a second run");
  const again = await runTask(profile, ask("research_brief", `plan:${planId}`, planId, { again: true }));
  assert.ok(again.ok && !again.already && again.task.id !== a.task.id);

  const view = await loadAutopilot(profile, { taskId: a.task.id });
  assert.equal(view.tasks.selected?.id, a.task.id);
  assert.equal(view.tasks.history.length, 2);
});

test("lead brief: from Lead Scout and the CRM, read only; another user can't run it or read it; compliance removal hides it", async () => {
  const { me, profile, planId, lead: l } = await setup();
  const before = await db.select().from(s.leadsTable).where(eq(s.leadsTable.id, l.id));
  const run = await runTask(profile, ask("lead_brief", `lead:${l.id}`, planId));
  assert.ok(run.ok && run.task.status === "succeeded");
  const text = JSON.stringify(run.task.brief);
  assert.ok(text.includes("@buyer") && text.includes("They ask for a tool like yours.") && text.includes("Not saved yet; status: new"));
  assert.ok(!text.includes("PRIVATE"), "the post text and quote aren't copied");
  assert.deepEqual(await db.select().from(s.leadsTable).where(eq(s.leadsTable.id, l.id)), before, "the CRM record is unchanged");
  assert.deepEqual(await db.select().from(s.leadNotesTable).where(eq(s.leadNotesTable.profileId, me.id)), []);

  const other = await getProfile((await synthetic()).id);
  assert.equal((await runTask(other, ask("lead_brief", `lead:${l.id}`, planId))).ok, false, "not their plan or lead");
  const otherPlan = await buildPlan(other, { goal: "find_customers" });
  assert.ok(otherPlan.ok);
  await planAction(other, otherPlan.planId, "activate");
  assert.equal((await runTask(other, ask("lead_brief", `lead:${l.id}`, otherPlan.planId))).ok, false, "not their lead");
  assert.equal((await loadAutopilot(other, { taskId: run.task.id })).tasks.selected, null, "not their result");

  await removeXContent({ postIds: [l.platformPostId] }, "deleted");
  const view = (await loadAutopilot(profile, { taskId: run.task.id })).tasks.selected!;
  assert.ok(view.briefHidden && view.brief === null, "nothing stale shown after compliance removal");
  assert.equal((await runTask(profile, ask("lead_brief", `lead:${l.id}`, planId))).ok, false, "removed: refused");
  assertNoX();
});

test("prepare content: one real Content Studio draft, never approved or published; the plan sees it as created, not posted", async () => {
  const { me, profile, planId, trend: t } = await setup();
  const req = ask("prepare_content", `trend:${t.id}`, planId);
  const [a, b] = await Promise.all([runTask(profile, req), runTask(profile, req)]);
  assert.ok(a.ok && b.ok && a.task.id === b.task.id);
  assert.deepEqual(ai.calls, ["content_draft"], "one AI call for a double click");
  const drafts = await draftsOf(me.id);
  assert.equal(drafts.length, 1);
  assert.deepEqual([drafts[0].status, drafts[0].origin, drafts[0].publishedConfirmedAt, drafts[0].topic, drafts[0].sourceTrendId], ["draft", "studio", null, t.label, t.id]);
  // The request that ran has the draft; the duplicate may have seen it still running
  const ran = [a, b].find((r) => r.ok && !r.already)!;
  assert.ok(ran.ok && ran.task.draftHref === `/studio/${drafts[0].id}`);
  assert.equal((await loadAutopilot(profile, { taskId: a.task.id })).tasks.selected?.draftHref, `/studio/${drafts[0].id}`);
  assert.deepEqual(await db.select().from(s.xPublicationsTable).where(eq(s.xPublicationsTable.profileId, me.id)), [], "nothing published");
  const usage = await db.select().from(s.aiUsageTable).where(eq(s.aiUsageTable.profileId, me.id));
  assert.ok(usage.some((u) => u.operation === "content_generation"), "recorded against the user's budget like any Studio draft");

  const view = await loadAutopilot(profile);
  const studio = view.plan!.steps.find((step) => step.kind === "studio" || step.kind === "post");
  if (studio?.kind === "studio") assert.deepEqual([studio.status, studio.via], ["completed", "created"], "created, not published");
  assert.equal(view.tasks.history.length, 1, "one task; nothing chained after it");
  assert.notEqual(view.team?.stages.find((st) => st.role === "analytics")?.status, "completed");
  assertNoX();
});

test("two tabs at once: one run per source, one AI call", async () => {
  const { me, profile, planId, trend: t } = await setup();
  const [a, b] = await Promise.all([runTask(profile, ask("prepare_content", `trend:${t.id}`, planId)), runTask(profile, ask("prepare_content", `trend:${t.id}`, planId))]);
  assert.ok(a.ok && b.ok);
  assert.equal(a.task.id, b.task.id);
  assert.equal(ai.calls.filter((c) => c === "content_draft").length, 1);
  assert.equal((await draftsOf(me.id)).length, 1);
});

test("budget: an exhausted writing budget refuses before anything is recorded or called", async () => {
  const { me, planId, trend: t } = await setup();
  await setOverrides(me.id, { monthlyReplyUsd: 0 });
  const profile = await getProfile(me.id);
  const result = await runTask(profile, ask("prepare_content", `trend:${t.id}`, planId));
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.message : "", /budget is used up/);
  assert.deepEqual(ai.calls, []);
  assert.deepEqual(await tasksOf(me.id), [], "no orphaned record");
  assert.match((await loadAutopilot(profile)).tasks.options.writing!.unavailable!, /budget is used up/);
  const free = await runTask(profile, ask("research_brief", `plan:${planId}`, planId));
  assert.ok(free.ok, "free tasks still run");
});

test("failure and retry: a failed run stays failed for its request; retrying is a new, explicit request", async () => {
  const { me, profile, planId } = await setup();
  ai.incompleteFormats.push("content_draft");
  const first = ask("prepare_content", "topic:SaaS pricing", planId);
  const failed = await runTask(profile, first);
  assert.ok(failed.ok && failed.task.status === "failed" && failed.task.canRetry);
  assert.equal((await draftsOf(me.id)).length, 0, "no artifact: not a success");
  const repeat = await runTask(profile, first);
  assert.ok(repeat.ok && repeat.already && repeat.task.id === failed.task.id);
  assert.equal(ai.calls.length, 1, "the same request never calls again");

  // Content Studio's own spacing between AI requests
  await db.update(s.aiUsageTable).set({ createdAt: new Date(Date.now() - HOUR) }).where(eq(s.aiUsageTable.profileId, me.id));
  const retry = await runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId));
  assert.ok(retry.ok && retry.task.status === "succeeded");
  assert.equal((await draftsOf(me.id)).length, 1);
});

test("uncertain outcome: a provider failure is reported as unknown and never repeated by itself", async () => {
  const { me, profile, planId } = await setup();
  ai.failFormats.push("content_draft", "content_draft", "content_draft", "content_draft");
  const result = await runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId));
  assert.ok(result.ok);
  assert.equal(result.task.status, "interrupted");
  assert.match(result.task.error!, /couldn't confirm whether the draft was written/);
  assert.ok(result.task.uncertain);
  const calls = ai.calls.length;
  const view = await loadAutopilot(profile);
  assert.equal(ai.calls.length, calls, "viewing doesn't retry");
  assert.equal((await draftsOf(me.id)).length, 0);
  assert.ok(view.tasks.history[0].uncertain);

  // Writing again needs the user to have checked Content Studio, said so explicitly, for that run
  ai.failFormats.length = 0;
  await agedUsage(me.id);
  const blind = await runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId));
  assert.equal(blind.ok, false);
  assert.match(!blind.ok ? blind.message : "", /Check Content Studio first/);
  const wrong = await runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId, { resolve: randomUUID() }));
  assert.equal(wrong.ok, false);
  assert.equal(ai.calls.length, calls, "no new paid request without the user's check");
  assert.equal((await tasksOf(me.id)).length, 1);

  const checked = await runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId, { resolve: result.task.id }));
  assert.ok(checked.ok && checked.task.status === "succeeded");
  const old = (await tasksOf(me.id)).find((row) => row.id === result.task.id)!;
  assert.deepEqual([old.status, old.error], ["failed", "Outcome unknown. You checked Content Studio and chose to write a new draft."]);
  assert.equal((await draftsOf(me.id)).length, 1);
});

test("a run whose request died: shown as interrupted without a write; settled on the next start, its draft found if it was saved", async () => {
  const { me, profile, planId } = await setup();
  const old = new Date(Date.now() - (STALE_RUNNING_SECONDS + 60) * 1000);
  const [stuck] = await db
    .insert(s.agentTasksTable)
    .values({ profileId: me.id, type: "prepare_content", role: "writing", planId, sourceKey: "topic:SaaS pricing", requestId: randomUUID(), paid: true, status: "running", startedAt: old })
    .returning();
  const [made] = await db
    .insert(s.contentDraftsTable)
    .values({ profileId: me.id, title: "T", goal: "generate_leads", format: "post", tone: "conversational", length: "medium", posts: ["p"], topic: "SaaS pricing", origin: "studio", createdAt: new Date(old.getTime() + 30_000) })
    .returning();
  const view = (await loadAutopilot(profile, { taskId: stuck.id })).tasks.selected!;
  assert.equal(view.status, "interrupted");
  assert.equal((await tasksOf(me.id))[0].status, "running", "a view writes nothing");

  const next = await runTask(profile, ask("research_brief", `plan:${planId}`, planId));
  assert.ok(next.ok);
  const settled = (await tasksOf(me.id)).find((row) => row.id === stuck.id)!;
  assert.deepEqual([settled.status, settled.draftId], ["succeeded", made.id], "the draft it saved is found, not paid for twice");
});

test("source invalidation after a run: a deleted draft says so, a deleted trend's facts disappear", async () => {
  const { me, profile, planId, trend: t } = await setup();
  const content = await runTask(profile, ask("prepare_content", `trend:${t.id}`, planId));
  const brief = await runTask(profile, ask("research_brief", `plan:${planId}`, planId));
  assert.ok(content.ok && brief.ok);
  assert.ok(JSON.stringify(brief.task.brief).includes("SaaS pricing pages (opportunity"));
  await db.delete(s.contentDraftsTable).where(eq(s.contentDraftsTable.profileId, me.id));
  await db.delete(s.trendsTable).where(eq(s.trendsTable.id, t.id));
  const after = await loadAutopilot(profile, { taskId: brief.task.id });
  assert.ok(!JSON.stringify(after.tasks.selected?.brief).includes("SaaS pricing pages (opportunity"));
  const gone = after.tasks.history.find((h) => h.id === content.task.id)!;
  assert.deepEqual([gone.status, gone.draftGone, gone.draftHref], ["succeeded", true, null]);
});

test("stale plan: an archived plan's tasks are refused", async () => {
  const { profile, planId } = await setup();
  await planAction(profile, planId, "archive");
  const result = await runTask(profile, ask("research_brief", `plan:${planId}`, planId));
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.message : "", /no longer in progress/);
});

test("side effects: no chaining, no X, no peer ingestion, no learning signal, only Content Studio's own event", async () => {
  const { me, profile, planId, lead: l, trend: t } = await setup();
  const before = await getProfile(me.id);
  await runTask(profile, ask("research_brief", `plan:${planId}`, planId));
  await runTask(profile, ask("lead_brief", `lead:${l.id}`, planId));
  await runTask(profile, ask("prepare_content", `trend:${t.id}`, planId));
  assert.equal((await tasksOf(me.id)).length, 3, "three approvals, three runs, nothing more");
  assert.deepEqual(await db.select().from(s.inboxDecisionsTable).where(eq(s.inboxDecisionsTable.profileId, me.id)), [], "no learning signal");
  const after = await getProfile(me.id);
  assert.deepEqual(
    [after.interestBrain, after.replyPreferences, after.learnedRejectedKeys, after.learningPauses, after.personalizationEnabled],
    [before.interestBrain, before.replyPreferences, before.learnedRejectedKeys, before.learningPauses, before.personalizationEnabled],
  );
  const peers = await db.select().from(s.peerPostStatsTable).innerJoin(s.growthPeersTable, eq(s.growthPeersTable.id, s.peerPostStatsTable.peerId)).where(eq(s.growthPeersTable.profileId, me.id));
  assert.deepEqual(peers, []);
  const events = (await db.select().from(s.analyticsEventsTable).where(eq(s.analyticsEventsTable.profileId, me.id))).map((e) => e.name);
  assert.ok(events.every((name) => ["autopilot_plan_built", "autopilot_plan_action", "content_draft_created"].includes(name)), events.join(","));
  assert.deepEqual(ai.calls, ["content_draft"]);
  assertNoX();
});

// ---- Day 54 final review: stale runs, approval and budget ------------------------------

test("approval is checked on the server: a paid task without the budget acknowledgement never runs", async () => {
  const { me, profile, planId } = await setup();
  const result = await runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId, { acceptCost: undefined }));
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.message : "", /uses your AI writing budget/);
  assert.equal((await runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId, { acceptCost: false }))).ok, false);
  assert.deepEqual(await tasksOf(me.id), [], "nothing recorded");
  assert.deepEqual(ai.calls, []);
  const free = await runTask(profile, ask("research_brief", `plan:${planId}`, planId));
  assert.ok(free.ok, "free tasks don't need it");
});

test("the request bound: maxDuration on the page equals TASK_MAX_SECONDS, well under the stale limit", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync("app/autopilot/page.tsx", "utf8");
  const { TASK_MAX_SECONDS } = await import("@/lib/autopilot/tasks");
  assert.match(page, new RegExp(`export const maxDuration = ${TASK_MAX_SECONDS};`));
  assert.ok(STALE_RUNNING_SECONDS >= TASK_MAX_SECONDS + 60);
});

test("a paid run that may still be in flight blocks every new paid run, on any source; free tasks still run", async () => {
  const { me, profile, planId, trend: t } = await setup();
  // Past Content Studio's 180 s lease, before the stale limit: it may still be calling OpenAI
  const inFlight = await running(me.id, planId, "topic:SaaS pricing", 200);
  const other = await runTask(profile, ask("prepare_content", `trend:${t.id}`, planId));
  assert.equal(other.ok, false);
  assert.match(!other.ok ? other.message : "", /still writing another draft/);
  const same = await runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId));
  assert.ok(same.ok && same.already && same.task.id === inFlight.id && same.task.status === "running", "the same source: that run, shown as running");
  assert.deepEqual(ai.calls, [], "no second paid request");
  assert.equal((await tasksOf(me.id)).length, 1);
  assert.ok((await runTask(profile, ask("research_brief", `plan:${planId}`, planId))).ok);
  assert.equal((await tasksOf(me.id)).find((row) => row.id === inFlight.id)!.status, "running", "not settled before the stale limit");
});

test("an old running record never blocks for good: settled on the next start; a free one runs again at once", async () => {
  const { me, profile, planId } = await setup();
  const stuck = await running(me.id, planId, `plan:${planId}`, STALE_RUNNING_SECONDS + 5, "research_brief");
  const next = await runTask(profile, ask("research_brief", `plan:${planId}`, planId));
  assert.ok(next.ok && !next.already && next.task.status === "succeeded");
  const old = (await tasksOf(me.id)).find((row) => row.id === stuck.id)!;
  assert.deepEqual([old.status, old.error], ["interrupted", "It didn't finish, and nothing was changed. You can try again."]);
});

test("an old paid running record: settled as unknown (no draft), never retried by itself; the user's check unblocks it", async () => {
  const { me, profile, planId, trend: t } = await setup();
  const stuck = await running(me.id, planId, "topic:SaaS pricing", STALE_RUNNING_SECONDS + 5);
  const view = (await loadAutopilot(profile, { taskId: stuck.id })).tasks.selected!;
  assert.deepEqual([view.status, view.uncertain], ["interrupted", true], "shown as unknown, without a write");

  // Another source isn't blocked once the old run can't be in flight any more
  const elsewhere = await runTask(profile, ask("prepare_content", `trend:${t.id}`, planId));
  assert.ok(elsewhere.ok && elsewhere.task.status === "succeeded");
  const settled = (await tasksOf(me.id)).find((row) => row.id === stuck.id)!;
  assert.equal(settled.status, "interrupted");

  await agedUsage(me.id);
  const blind = await runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId));
  assert.equal(blind.ok, false, "the same source waits for the user's check");
  assert.equal(ai.calls.length, 1);
  const checked = await runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId, { resolve: stuck.id }));
  assert.ok(checked.ok && checked.task.status === "succeeded");
  assert.equal(ai.calls.length, 2);
});

test("two tabs resolving the same unknown run: one new paid request", async () => {
  const { me, profile, planId } = await setup();
  const stuck = await running(me.id, planId, "topic:SaaS pricing", STALE_RUNNING_SECONDS + 5);
  const [a, b] = await Promise.all([
    runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId, { resolve: stuck.id })),
    runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId, { resolve: stuck.id })),
  ]);
  assert.ok(a.ok || b.ok);
  assert.equal(ai.calls.filter((c) => c === "content_draft").length, 1);
  assert.equal((await draftsOf(me.id)).length, 1);
});

test("a late finish: the run's own draft, saved after it was settled as unknown, makes it succeeded; a resolved run stays closed", async () => {
  const { finishTask, resolveUncertain } = await import("@/db/queries/agentTasks");
  const { me, planId } = await setup();
  const stuck = await running(me.id, planId, "topic:SaaS pricing", STALE_RUNNING_SECONDS + 5);
  await finishTask(me.id, stuck.id, { status: "interrupted", error: "unknown" });
  const [made] = await db
    .insert(s.contentDraftsTable)
    .values({ profileId: me.id, title: "T", goal: "generate_leads", format: "post", tone: "conversational", length: "medium", posts: ["p"], topic: "SaaS pricing", origin: "studio" })
    .returning();
  assert.equal(await finishTask(me.id, stuck.id, { status: "failed", error: "x" }), null, "only from running otherwise");
  const late = await finishTask(me.id, stuck.id, { status: "succeeded", draftId: made.id }, { draftSaved: true });
  assert.deepEqual([late?.status, late?.draftId], ["succeeded", made.id]);

  const other = await running(me.id, planId, "topic:onboarding", STALE_RUNNING_SECONDS + 5);
  await finishTask(me.id, other.id, { status: "interrupted", error: "unknown" });
  assert.equal(await resolveUncertain(me.id, other.id, "resolved"), true);
  assert.equal(await resolveUncertain(me.id, other.id, "resolved"), false, "once");
  assert.equal(await finishTask(me.id, other.id, { status: "succeeded", draftId: made.id }, { draftSaved: true }), null);
});
