// Day 55 Agent Execution reliability & UX: live status (read only), task
// history (bounded, owned, ordered), one outcome vocabulary, honest cost
// notes, results that hide what's gone, retries only on a deliberate,
// server-checked action. Synthetic users with the synthetic Brain only;
// OpenAI and X mocked.
import "./setup/env";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { removeXContent } from "@/db/queries/compliance";
import * as s from "@/db/schema";
import { startTaskPoll } from "@/lib/autopilot/poll";
import {
  historyLimit,
  STALE_RUNNING_SECONDS,
  TASK_DISPLAY_LABEL,
  TASK_HISTORY_MAX,
  taskCostNote,
  taskStatusNote,
} from "@/lib/autopilot/tasks";
import { PLANS } from "@/lib/billing/plans";
import { buildPlan, loadAutopilot, planAction } from "@/services/autopilot/autopilot";
import { loadTasks, runTask, taskStatus } from "@/services/autopilot/tasks";

import { cleanup, getProfile, newProfile, rememberXUsage, setOverrides } from "./helpers/db";
import { ai, installMocks, nextId, x, xOAuth } from "./helpers/mocks";
import { endpointOf } from "./setup/dbGuard";

const HOUR = 3_600_000;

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

const assertNoExternal = () => {
  assert.deepEqual(ai.calls, [], "no OpenAI call");
  assert.deepEqual(x.calls, [], "no X API call");
  assert.deepEqual(xOAuth.userTokenCalls, [], "no X user-token call");
};

// ---- Polling logic (pure, fake timers) ------------------------------------------------

function fakeClock() {
  let time = 0;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let next = 1;
  return {
    now: () => time,
    setTimer: (fn: () => void, ms: number) => {
      const id = next++;
      timers.push({ at: time + ms, fn, id });
      return id;
    },
    clearTimer: (id: unknown) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
    pending: () => timers.length,
    /** Runs the next timer (advancing time to it), then lets its promise chain settle */
    async step() {
      timers.sort((a, b) => a.at - b.at);
      const t = timers.shift();
      if (!t) return false;
      time = t.at;
      t.fn();
      for (let i = 0; i < 10; i++) await Promise.resolve();
      return true;
    },
  };
}

const POLL = { intervalMs: 4_000, hiddenIntervalMs: 15_000, maxMs: 8 * 60_000 };

test("polling: checks at the interval, stops on a final status, never runs anything else", async () => {
  const clock = fakeClock();
  const answers = [{ terminal: false }, { terminal: false }, { terminal: true }];
  let checks = 0;
  let done = 0;
  startTaskPoll({ ...POLL, ...clock, check: async () => answers[checks++], onTerminal: () => done++ });
  while (await clock.step());
  assert.equal(checks, 3);
  assert.equal(done, 1);
  assert.equal(clock.pending(), 0, "stopped: nothing scheduled after the final status");
  assert.equal(clock.now(), 12_000, "every 4 s");
});

test("polling: a failed check backs off and keeps reading; it never retries the task", async () => {
  const clock = fakeClock();
  const trouble: boolean[] = [];
  let checks = 0;
  const results: (() => Promise<{ terminal: boolean }>)[] = [
    () => Promise.reject(new Error("offline")),
    () => Promise.reject(new Error("offline")),
    () => Promise.resolve({ terminal: false }),
    () => Promise.resolve({ terminal: true }),
  ];
  const times: number[] = [];
  let done = 0;
  startTaskPoll({
    ...POLL,
    ...clock,
    check: () => {
      times.push(clock.now());
      return results[checks++]();
    },
    onTerminal: () => done++,
    onTrouble: (failing) => trouble.push(failing),
  });
  while (await clock.step());
  assert.deepEqual(times, [4_000, 12_000, 28_000, 32_000], "8 s, then 16 s after failures, back to 4 s");
  assert.deepEqual(trouble, [true, false]);
  assert.equal(done, 1);
});

test("polling: one check at a time; stop() aborts the one in flight and nothing follows", async () => {
  const clock = fakeClock();
  let checks = 0;
  let signal: AbortSignal | null = null;
  const stop = startTaskPoll({
    ...POLL,
    ...clock,
    check: (s) => {
      checks += 1;
      signal = s;
      return new Promise(() => {}); // never answers
    },
    onTerminal: () => assert.fail("not terminal"),
  });
  await clock.step();
  assert.equal(checks, 1);
  assert.equal(clock.pending(), 0, "nothing scheduled while a check is in flight: no overlap");
  stop();
  assert.equal(signal!.aborted, true);
  assert.equal(await clock.step(), false);
});

test("polling: a hidden tab sends no request; not found or too long gives up", async () => {
  const clock = fakeClock();
  let hidden = true;
  let checks = 0;
  startTaskPoll({ ...POLL, ...clock, isHidden: () => hidden, check: async () => (checks++, { terminal: false }), onTerminal: () => {} });
  await clock.step();
  await clock.step();
  assert.equal(checks, 0, "hidden: no request");
  assert.equal(clock.now(), 2 * 15_000, "at the slower interval");
  hidden = false;
  await clock.step();
  assert.equal(checks, 1);

  const missing = fakeClock();
  const gaveUp: string[] = [];
  startTaskPoll({ ...POLL, ...missing, check: async () => null, onTerminal: () => {}, onGiveUp: (r) => gaveUp.push(r) });
  while (await missing.step());
  const slow = fakeClock();
  startTaskPoll({ ...POLL, ...slow, check: async () => ({ terminal: false }), onTerminal: () => {}, onGiveUp: (r) => gaveUp.push(r) });
  while (await slow.step());
  assert.deepEqual(gaveUp, ["missing", "timeout"]);
  assert.ok(slow.now() <= POLL.maxMs + POLL.intervalMs);
});

test("polling lifecycle: hidden → visible never overlaps; visibility doesn't move the deadline; a final status stops it for good", async () => {
  const clock = fakeClock();
  let hidden = false;
  let inFlight = 0;
  let maxInFlight = 0;
  let checks = 0;
  let release: (() => void) | null = null;
  const gaveUp: string[] = [];
  startTaskPoll({
    ...POLL,
    ...clock,
    isHidden: () => hidden,
    check: () => {
      checks += 1;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise((resolve) => {
        release = () => {
          inFlight -= 1;
          resolve({ terminal: false });
        };
      });
    },
    onTerminal: () => assert.fail("not terminal"),
    onGiveUp: (r) => gaveUp.push(r),
  });
  await clock.step(); // visible: one request, left in flight
  assert.equal(checks, 1);
  hidden = true; // hide while it's in flight, then come back: still one request at a time
  hidden = false;
  assert.equal(clock.pending(), 0, "nothing scheduled while a request is in flight");
  release!();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  // Hidden for a long while: no requests, and the deadline still counts from the start
  hidden = true;
  const sent = checks;
  while (clock.now() < POLL.maxMs - POLL.hiddenIntervalMs) await clock.step();
  assert.equal(checks, sent, "hidden: no request");
  hidden = false;
  while (await clock.step()) if (release) (release as () => void)();
  assert.deepEqual(gaveUp, ["timeout"]);
  assert.ok(clock.now() <= POLL.maxMs + POLL.hiddenIntervalMs, "the eight-minute limit wasn't reset by visibility changes");
  assert.equal(maxInFlight, 1);

  // A final status: nothing scheduled afterwards, ever
  const done = fakeClock();
  let after = 0;
  let terminal = 0;
  startTaskPoll({ ...POLL, ...done, check: async () => (after++, { terminal: true }), onTerminal: () => terminal++ });
  while (await done.step());
  assert.deepEqual([after, terminal, done.pending()], [1, 1, 0]);
});

test("polling on unmount: the request in flight is aborted and a late final answer doesn't refresh the page", async () => {
  const clock = fakeClock();
  let answer: ((s: { terminal: boolean }) => void) | null = null;
  let signal: AbortSignal | null = null;
  let refreshed = 0;
  let trouble = 0;
  const stop = startTaskPoll({
    ...POLL,
    ...clock,
    check: (s) => {
      signal = s;
      return new Promise((resolve) => (answer = resolve));
    },
    onTerminal: () => refreshed++,
    onTrouble: () => trouble++,
  });
  await clock.step();
  stop(); // what the component's effect cleanup does on unmount
  assert.equal(signal!.aborted, true);
  answer!({ terminal: true }); // the answer arrives anyway
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.deepEqual([refreshed, trouble, clock.pending()], [0, 0, 0], "no router.refresh, no message, nothing scheduled");

  // Aborted fetch rejecting after unmount: also silent
  const other = fakeClock();
  let reject: ((e: Error) => void) | null = null;
  const stopOther = startTaskPoll({ ...POLL, ...other, check: () => new Promise((_, r) => (reject = r)), onTerminal: () => refreshed++, onTrouble: () => trouble++ });
  await other.step();
  stopOther();
  reject!(new Error("AbortError"));
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.deepEqual([refreshed, trouble, other.pending()], [0, 0, 0]);
});

// ---- Language ----------------------------------------------------------------------------

test("one outcome vocabulary: running, succeeded, insufficient, failed, interrupted, uncertain, unavailable", () => {
  assert.deepEqual(TASK_DISPLAY_LABEL, {
    running: "Running",
    succeeded: "Succeeded",
    insufficient: "Insufficient evidence",
    failed: "Failed",
    interrupted: "Interrupted",
    uncertain: "Outcome uncertain",
    unavailable: "Source unavailable",
  });
  assert.match(taskStatusNote("research_brief", "running"), /still working on it/);
  assert.doesNotMatch(taskStatusNote("research_brief", "running"), /%|step \d/i, "no invented progress");
  assert.match(taskStatusNote("research_brief", "insufficient"), /doesn't support a conclusion.*isn't a finding/);
  assert.match(taskStatusNote("prepare_content", "failed"), /without a result/);
  assert.match(taskStatusNote("prepare_content", "uncertain"), /can't confirm.*may already exist.*may have used your AI writing budget/);
  assert.doesNotMatch(taskStatusNote("prepare_content", "uncertain"), /cancel/i);
  assert.match(taskStatusNote("prepare_content", "succeeded"), /isn't approved or posted/);
  assert.match(taskStatusNote("research_brief", "succeeded"), /isn't verified external research/);
  assert.match(taskStatusNote("lead_brief", "succeeded"), /doesn't mean they're a customer/);
});

test("cost notes: briefs $0; a paid task never shows $0 or an invented amount", () => {
  assert.match(taskCostNote("research_brief", "succeeded"), /\$0/);
  assert.match(taskCostNote("lead_brief", "failed"), /\$0/);
  for (const display of ["running", "succeeded", "failed", "interrupted", "uncertain"] as const) {
    const note = taskCostNote("prepare_content", display);
    assert.doesNotMatch(note, /\$\d|token/i, display);
    assert.match(note, /AI writing budget/);
  }
  assert.match(taskCostNote("prepare_content", "uncertain"), /May have used.*even though no draft/);
  // The caps stay as approved
  assert.deepEqual(
    Object.fromEntries(Object.entries(PLANS).map(([id, p]) => [id, p.limits.monthlyApiCapUsd])),
    { free: 0.5, starter: 4, pro: 10, internal: 60 },
  );
});

test("history size: bounded page sizes from the URL", () => {
  assert.deepEqual(
    ["", "abc", "0", "10", "15", "20", "49", "50", "999", "-5", "1e3"].map((v) => historyLimit(v)),
    [10, 10, 10, 10, 20, 20, 50, 50, 50, 10, 10],
  );
  assert.equal(historyLimit(undefined), 10);
  assert.equal(TASK_HISTORY_MAX, 50);
});

// ---- With the database ------------------------------------------------------------------

async function setup() {
  const me = await newProfile({}, { synthetic: true });
  const uid = nextId();
  await db.insert(s.watchlistAccountsTable).values({ profileId: me.id, platform: "x", platformUserId: uid, handle: `acct${uid.slice(-6)}`, isActive: true });
  const [lead] = await db
    .insert(s.leadsTable)
    .values({
      profileId: me.id,
      platform: "x",
      platformPostId: nextId(),
      authorPlatformUserId: nextId(),
      authorHandle: "buyer55",
      postUrl: "https://x.com/buyer55/status/1",
      content: "PRIVATE POST TEXT",
      postedAt: new Date(),
      intent: "high",
      score: 90,
      scoreBreakdown: { icpFit: 25, intentStrength: 30, problemFit: 15, evidence: 9, recency: 5 },
      evidence: "PRIVATE QUOTE",
      reason: "They ask for a tool like yours.",
      suggestedAction: "Help first.",
    })
    .returning();
  const at = new Date(Date.now() - 2 * HOUR);
  const [trend] = await db
    .insert(s.trendsTable)
    .values({
      profileId: me.id,
      key: "saas pricing pages",
      label: "SaaS pricing pages",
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
  const profile = await getProfile(me.id);
  const built = await buildPlan(profile, { goal: "find_customers" });
  assert.ok(built.ok);
  await planAction(profile, built.planId, "activate");
  return { me, profile: await getProfile(me.id), planId: built.planId, lead, trend };
}

const ask = (type: string, source: string, planId: string, extra: Record<string, unknown> = {}) => ({
  type,
  source,
  planId,
  requestId: randomUUID(),
  confirm: true,
  ...(type === "prepare_content" ? { acceptCost: true } : {}),
  ...extra,
});

async function running(profileId: string, planId: string, sourceKey: string, secondsAgo: number, type: "prepare_content" | "research_brief" = "prepare_content") {
  const at = new Date(Date.now() - secondsAgo * 1000);
  const [row] = await db
    .insert(s.agentTasksTable)
    .values({ profileId, type, role: type === "prepare_content" ? "writing" : "research", planId, sourceKey, requestId: randomUUID(), paid: type === "prepare_content", status: "running", startedAt: at, createdAt: at })
    .returning();
  return row;
}

const tasksOf = (profileId: string) => db.select().from(s.agentTasksTable).where(eq(s.agentTasksTable.profileId, profileId));

/** Everything a read could have touched, for "no writes" checks */
async function snapshot(profileId: string) {
  const [tasks, events, usage, drafts, plans] = await Promise.all([
    tasksOf(profileId),
    db.select().from(s.analyticsEventsTable).where(eq(s.analyticsEventsTable.profileId, profileId)),
    db.select().from(s.aiUsageTable).where(eq(s.aiUsageTable.profileId, profileId)),
    db.select().from(s.contentDraftsTable).where(eq(s.contentDraftsTable.profileId, profileId)),
    db.select().from(s.autopilotPlansTable).where(eq(s.autopilotPlansTable.profileId, profileId)),
  ]);
  return JSON.stringify({ tasks, events, usage, drafts, plans });
}

test("no production database", () => {
  assert.ok(!endpointOf(process.env.DATABASE_URL)?.startsWith("ep-lingering"));
  assert.equal(process.env.SCOUT_TESTS_ISOLATED_DB, "true");
});

test("live status: the user's own task only; read only (no writes, events, AI or X), even for a run past the stale limit", async () => {
  const { me, profile, planId } = await setup();
  const fresh = await running(me.id, planId, `plan:${planId}`, 10, "research_brief");
  const stale = await running(me.id, planId, "topic:SaaS pricing", STALE_RUNNING_SECONDS + 30);
  const before = await snapshot(me.id);

  assert.deepEqual(await taskStatus(profile, fresh.id), { id: fresh.id, display: "running", statusLabel: "Running", terminal: false });
  // Past the stale limit: shown as the Day 54 outcome (uncertain), final for the page; still not settled
  assert.deepEqual(await taskStatus(profile, stale.id), { id: stale.id, display: "uncertain", statusLabel: "Outcome uncertain", terminal: true });
  for (let i = 0; i < 3; i++) await taskStatus(profile, fresh.id);

  const other = await getProfile((await newProfile({}, { synthetic: true })).id);
  assert.equal(await taskStatus(other, fresh.id), null, "another user's task: nothing");
  assert.equal(await taskStatus(profile, randomUUID()), null);

  assert.equal(await snapshot(me.id), before, "polling wrote nothing");
  assertNoExternal();
});

test("live status endpoint: read-only session lookup (no profile creation, no event), the user's own task, nothing else", () => {
  const route = readFileSync("app/api/autopilot/tasks/[id]/route.ts", "utf8");
  assert.match(route, /getProfileReadOnly\(\)/);
  assert.doesNotMatch(route, /requireProfile|runTask|track\(|createDraft|export async function (POST|PUT|PATCH|DELETE)/);
  assert.match(route, /status: 401/);
  assert.match(route, /status: 404/);
  assert.match(route, /no-store/);
  const session = readFileSync("lib/auth/session.ts", "utf8");
  const readOnly = session.slice(session.indexOf("export async function getProfileReadOnly"));
  assert.doesNotMatch(readOnly, /getOrCreateProfile|track\(|redirect\(/);
});

test("the status the page polls ends with the task: running, then the stored result", async () => {
  const { profile, planId } = await setup();
  const run = await runTask(profile, ask("research_brief", `plan:${planId}`, planId));
  assert.ok(run.ok);
  assert.deepEqual(await taskStatus(profile, run.task.id), { id: run.task.id, display: "succeeded", statusLabel: "Succeeded", terminal: true });
});

test("history: own tasks only, newest first, bounded pages with Show more", async () => {
  const { me, profile, planId } = await setup();
  const base = Date.now() - HOUR;
  await db.insert(s.agentTasksTable).values(
    Array.from({ length: 23 }, (_, i) => ({
      profileId: me.id,
      type: "research_brief" as const,
      role: "research" as const,
      planId,
      sourceKey: `plan:${planId}`,
      requestId: randomUUID(),
      paid: false,
      status: "failed" as const,
      error: `run ${i}`,
      startedAt: new Date(base + i * 1000),
      createdAt: new Date(base + i * 1000),
    })),
  );
  const other = await setup();
  await runTask(other.profile, ask("research_brief", `plan:${other.planId}`, other.planId));

  const first = await loadTasks(profile, undefined, new Date(), 10);
  assert.equal(first.history.length, 10);
  assert.equal(first.historyMore, 20);
  assert.deepEqual(first.history.map((h) => h.error), Array.from({ length: 10 }, (_, i) => `run ${22 - i}`), "newest first");
  const second = await loadTasks(profile, undefined, new Date(), 20);
  assert.equal(second.history.length, 20);
  assert.equal(second.historyMore, 30);
  const all = await loadTasks(profile, undefined, new Date(), 30);
  assert.equal(all.history.length, 23);
  assert.equal(all.historyMore, null);
  assert.ok(all.history.every((h) => h.planId === planId), "no other user's task");
  assert.equal((await loadTasks(other.profile, first.history[0].id)).selected, null, "deep link to another user's task: nothing");

  const h = all.history[0];
  assert.deepEqual([h.sourceLabel, h.plan?.label, h.plan?.href, h.paid, h.label], ["The whole plan", "Find potential customers", "/autopilot", false, "Prepare research brief"]);
});

test("deleted sources: a gone trend isn't named and can't be retried; a deleted draft has no working link", async () => {
  const { me, profile, planId, trend } = await setup();
  ai.incompleteFormats.push("content_draft");
  const failed = await runTask(profile, ask("prepare_content", `trend:${trend.id}`, planId));
  assert.ok(failed.ok && failed.task.display === "failed" && failed.task.canRetry);
  assert.equal(failed.task.sourceLabel, "Trend: SaaS pricing pages");
  await db.update(s.aiUsageTable).set({ createdAt: new Date(Date.now() - HOUR) }).where(eq(s.aiUsageTable.profileId, me.id));
  const made = await runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId));
  assert.ok(made.ok && made.task.display === "succeeded");
  assert.deepEqual(made.task.module, { label: "Open draft", href: made.task.draftHref });

  await db.delete(s.trendsTable).where(eq(s.trendsTable.id, trend.id));
  await db.delete(s.contentDraftsTable).where(eq(s.contentDraftsTable.profileId, me.id));
  const { history } = await loadTasks(profile, undefined);
  const gone = history.find((h) => h.id === failed.task.id)!;
  assert.deepEqual([gone.sourceLabel, gone.sourceAvailable, gone.canRetry], ["A trend that's no longer available", false, false]);
  assert.ok(!JSON.stringify(gone).includes("SaaS pricing pages"));
  const deleted = history.find((h) => h.id === made.task.id)!;
  assert.deepEqual([deleted.draftHref, deleted.draftGone, deleted.module], [null, true, { label: "Open Content Studio", href: "/studio" }]);
});

test("compliance-removed lead: nothing of it in the result, the history or the live status; no retry", async () => {
  const { profile, planId, lead } = await setup();
  const run = await runTask(profile, ask("lead_brief", `lead:${lead.id}`, planId));
  assert.ok(run.ok && run.task.display === "succeeded");
  assert.deepEqual(run.task.module, { label: "Open lead", href: `/crm/${lead.id}` });
  assert.equal(run.task.sourceLabel, "Possible customer @buyer55");
  await removeXContent({ postIds: [lead.platformPostId] }, "deleted");

  const data = await loadAutopilot(profile, { taskId: run.task.id });
  for (const view of [data.tasks.selected!, data.tasks.history[0]]) {
    assert.deepEqual([view.display, view.statusLabel, view.brief, view.module, view.canRetry], ["unavailable", "Source unavailable", null, null, false]);
    assert.ok(!JSON.stringify(view).includes("buyer55"), "the handle isn't exposed");
    assert.ok(!JSON.stringify(view).includes("PRIVATE"));
  }
  assert.deepEqual(await taskStatus(profile, run.task.id), { id: run.task.id, display: "unavailable", statusLabel: "Source unavailable", terminal: true });
  assert.equal((await runTask(profile, ask("lead_brief", `lead:${lead.id}`, planId, { again: true }))).ok, false);
});

test("uncertain paid outcome: explained, Content Studio linked, a new attempt only with the server-checked acknowledgement; closed once it's resolved", async () => {
  const { me, profile, planId } = await setup();
  ai.failFormats.push("content_draft", "content_draft", "content_draft");
  const run = await runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId));
  assert.ok(run.ok);
  const view = run.task;
  assert.deepEqual([view.display, view.statusLabel, view.uncertain, view.canRetry], ["uncertain", "Outcome uncertain", true, true]);
  assert.deepEqual(view.module, { label: "Open Content Studio", href: "/studio" });
  assert.match(view.costNote, /May have used your AI writing budget even though no draft/);

  ai.failFormats.length = 0;
  await db.update(s.aiUsageTable).set({ createdAt: new Date(Date.now() - HOUR) }).where(eq(s.aiUsageTable.profileId, me.id));
  const calls = ai.calls.length;
  assert.equal((await runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId))).ok, false, "no acknowledgement: refused");
  assert.equal((await runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId, { resolve: view.id, acceptCost: undefined }))).ok, false, "no budget acknowledgement: refused");
  assert.equal(ai.calls.length, calls, "no paid request");

  // Two tabs acknowledging at once: one new paid request
  const [a, b] = await Promise.all([
    runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId, { resolve: view.id })),
    runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId, { resolve: view.id })),
  ]);
  assert.ok(a.ok || b.ok);
  assert.equal(ai.calls.length, calls + 1);
  const closed = (await loadTasks(profile, view.id)).selected!;
  assert.deepEqual([closed.display, closed.uncertain, closed.canRetry], ["uncertain", false, false], "still unknown, nothing left to resolve");
});

test("views never retry: reopening the page or polling a failed or uncertain task calls nothing", async () => {
  const { me, profile, planId } = await setup();
  ai.incompleteFormats.push("content_draft");
  const failed = await runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId));
  assert.ok(failed.ok && failed.task.display === "failed");
  ai.calls.length = 0;
  const stuck = await running(me.id, planId, "topic:SaaS pricing", STALE_RUNNING_SECONDS + 30);
  const before = await snapshot(me.id);
  for (let i = 0; i < 3; i++) {
    await loadAutopilot(profile, { taskId: failed.task.id });
    await loadAutopilot(profile, { taskId: stuck.id, historyLimit: 50 });
    await taskStatus(profile, failed.task.id);
    await taskStatus(profile, stuck.id);
  }
  assert.equal(await snapshot(me.id), before);
  assertNoExternal();
});

test("budget: an exhausted budget still refuses before anything is recorded; the plan sees a draft as created, not published", async () => {
  const { me, planId } = await setup();
  await setOverrides(me.id, { monthlyReplyUsd: 0 });
  let profile = await getProfile(me.id);
  assert.equal((await runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId))).ok, false);
  assert.deepEqual(await tasksOf(me.id), []);
  await setOverrides(me.id, {});
  profile = await getProfile(me.id);
  const made = await runTask(profile, ask("prepare_content", "topic:SaaS pricing", planId));
  assert.ok(made.ok && made.task.display === "succeeded");
  assert.match(made.task.statusNote, /isn't approved or posted/);
  const data = await loadAutopilot(profile, { taskId: made.task.id });
  const studio = data.plan!.steps.find((step) => step.kind === "studio");
  if (studio) assert.deepEqual([studio.status, studio.via], ["completed", "created"]);
  assert.notEqual(data.team?.stages.find((st) => st.role === "analytics")?.status, "completed");
  assert.deepEqual(await db.select().from(s.xPublicationsTable).where(eq(s.xPublicationsTable.profileId, me.id)), []);
});

test("Autopilot and Scout Team unchanged around tasks; nothing runs by itself", async () => {
  const { me, profile, planId } = await setup();
  const run = await runTask(profile, ask("research_brief", `plan:${planId}`, planId));
  assert.ok(run.ok);
  const data = await loadAutopilot(profile, { taskId: run.task.id });
  assert.equal(data.plan?.id, planId);
  assert.equal(data.plan?.status, "active");
  assert.ok(data.team && data.team.planId === planId);
  assert.ok(data.team.chief);
  assert.deepEqual(Object.keys(data.tasks).sort(), ["history", "historyMore", "options", "selected"]);
  assert.equal(data.tasks.selected?.plan?.href, "/autopilot");
  assert.equal((await tasksOf(me.id)).length, 1, "one approval, one task: nothing chained");
  await planAction(profile, planId, "archive");
  const archived = (await loadTasks(profile, run.task.id)).selected!;
  assert.equal(archived.plan?.href, `/autopilot?plan=${planId}`, "a past plan opens read only");
});
