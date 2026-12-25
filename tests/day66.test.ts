// Day 66 operational monitoring: alerts carry codes and counts only, repeat
// at most once per cooldown, and never change what they report on; missed
// scheduler runs are noticed; the health endpoint says only ok or not.
import "./setup/env";

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { and, count, eq, isNull, like } from "drizzle-orm";

import { POST as eventsPost } from "@/app/api/events/route";
import db from "@/db";
import { countInvitations, getTesterRows } from "@/db/queries/betaOverview";
import { getLastTick, getOpsCounts, type OpsCounts, recordTick } from "@/db/queries/monitoring";
import * as s from "@/db/schema";
import { getOpenAI } from "@/lib/ai/client";
import { activation, blockerOf, commonBlockers, ofText, retention, type TesterRow } from "@/lib/beta/overview";
import { encryptToken } from "@/lib/crypto/tokens";
import { alertFacts, OPS_ALERTS } from "@/lib/monitoring/alerts";
import { reportXFailure } from "@/lib/x/client";
import { PUBLIC_EVENT_LIMITS, recordPublicEvent } from "@/services/analytics/publicEvents";
import { trackDaily } from "@/services/analytics/track";
import { MAX_ALERTS_PER_HOUR, opsAlert } from "@/services/monitoring/alerts";
import { alertsFor, runMonitoredTick } from "@/services/monitoring/checks";
import { readHealth } from "@/services/monitoring/health";

import { cleanup, newProfile, rememberXUsage } from "./helpers/db";
import { installMocks, slack } from "./helpers/mocks";

const clear = () => db.delete(s.publicRateLimitsTable).where(like(s.publicRateLimitsTable.key, "ops:%"));
const logged: string[] = [];
const realError = console.error;

before(async () => {
  installMocks();
  await rememberXUsage();
});
beforeEach(async () => {
  await clear();
  slack.calls.length = 0;
  logged.length = 0;
  console.error = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
});
afterEach(() => {
  console.error = realError;
});
after(cleanup);

/** An internal account with an active Slack channel: where alerts go */
async function operator() {
  const p = await newProfile();
  await db.update(s.profilesTable).set({ plan: "internal" }).where(eq(s.profilesTable.id, p.id));
  await db.insert(s.slackConnectionsTable).values({
    profileId: p.id,
    teamId: "T66",
    teamName: "Ops",
    botUserId: "B66",
    scopes: "chat:write",
    encryptedBotToken: encryptToken("xoxb-day66"),
    channelId: "C66",
    channelName: "ops",
    status: "active",
  } as typeof s.slackConnectionsTable.$inferInsert);
  return p;
}
const alerts = () => logged.filter((l) => l.startsWith("[ops-alert]"));
const sentTo66 = () => slack.calls.filter((c) => JSON.stringify(c).includes("C66"));

test("an alert is one Slack message per cooldown, every time in the log, with a cap across kinds", async () => {
  await operator();
  const at = new Date("2026-12-19T10:10:00Z");
  assert.equal(await opsAlert("x_credits", { status: 402 }, at), "sent");
  assert.equal(await opsAlert("x_credits", { status: 402 }, new Date(at.getTime() + 60_000)), "logged");
  assert.equal(sentTo66().length, 1);
  assert.equal(alerts().length, 2);
  assert.match(JSON.stringify(sentTo66()[0]), /X API credits are used up/);
  // Past its cooldown it's a new message
  assert.equal(await opsAlert("x_credits", { status: 402 }, new Date(at.getTime() + OPS_ALERTS.x_credits.cooldownHours * 3_600_000)), "sent");

  const kinds = Object.keys(OPS_ALERTS) as (keyof typeof OPS_ALERTS)[];
  const later = new Date("2026-12-20T13:00:00Z");
  slack.calls.length = 0;
  for (const kind of kinds) await opsAlert(kind, {}, later);
  assert.equal(sentTo66().length, MAX_ALERTS_PER_HOUR, "a bad hour is a handful of messages");
});

test("facts are codes and counts: text, ids, emails and tokens never get through", () => {
  assert.equal(alertFacts({ status: 429, route: "/studio/[id]", steps: "growth/cleanup", none: null }), "status 429 · route /studio/[id] · steps growth/cleanup");
  for (const value of [
    "someone@example.com",
    "I disagree with this post",
    "3f2b8c1e-1111-4222-8333-444455556666",
    `sk-${"a".repeat(40)}`,
    "postgres://u:p@host/db",
    "x".repeat(81),
  ]) assert.equal(alertFacts({ value }), "value ?", value.slice(0, 12));
});

test("a failed delivery never fails the operation", async (t) => {
  await operator();
  slack.replies.set("chat.postMessage", Array.from({ length: 10 }, () => ({ status: 500 })));
  t.after(() => void slack.replies.clear());
  assert.equal(await opsAlert("server_error", {}), "logged");
  assert.ok(alerts().some((l) => l.includes("Slack delivery failed")));
});

test("X failures: the app's own are reported, a user's token or limit isn't", async () => {
  for (const [status, user] of [[401, true], [403, true], [429, true], [404, false], [400, false]] as const) await reportXFailure(status, user);
  assert.deepEqual(alerts(), []);
  for (const status of [401, 402, 429, 503, 0]) await reportXFailure(status, false);
  assert.deepEqual(
    alerts().map((l) => l.split(" ")[1].replace(":", "")),
    ["x_auth", "x_credits", "x_rate_limited", "x_unavailable", "x_unavailable"],
  );
});

test("OpenAI failures: key, credits, limits and outages are told apart, and OpenAI's message isn't repeated", async () => {
  const p = await newProfile();
  const mocked = globalThis.fetch;
  const answers = [
    Response.json({ error: { message: "Incorrect key sk-secret", code: "invalid_api_key" } }, { status: 401 }),
    Response.json({ error: { message: "quota for org-123", code: "insufficient_quota" } }, { status: 429, headers: { "x-should-retry": "false" } }),
    Response.json({ error: { message: "slow down", code: "rate_limit_exceeded" } }, { status: 429, headers: { "x-should-retry": "false" } }),
    Response.json({ error: { message: "oops" } }, { status: 500, headers: { "x-should-retry": "false" } }),
  ];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input instanceof Request ? input.url : input).includes("openai.com") ? answers.shift()! : mocked(input, init)) as typeof fetch;
  try {
    for (let i = 0; i < 4; i++) {
      await assert.rejects(getOpenAI(p.id).responses.create({ model: "gpt-5.5", input: "private prompt", max_output_tokens: 50 }));
    }
  } finally {
    globalThis.fetch = mocked;
  }
  assert.deepEqual(
    alerts().map((l) => l.split(" ")[1].replace(":", "")),
    ["openai_auth", "openai_quota", "openai_rate_limited", "openai_unavailable"],
  );
  assert.doesNotMatch(logged.join("\n"), /sk-secret|org-123|private prompt/);
});

test("a paid request nobody can bound is refused and reported; a used-up allowance isn't an emergency", async () => {
  const p = await newProfile();
  await db.delete(s.betaGrantsTable).where(eq(s.betaGrantsTable.userId, p.userId));
  await assert.rejects(getOpenAI(p.id).responses.create({ model: "gpt-5.5", input: "x", max_output_tokens: 50 }));
  assert.ok(alerts().some((l) => l.includes("spend_unsafe: provider openai")));
  logged.length = 0;
  const broke = await newProfile({ monthlyApiCapUsd: 0.000001 });
  await assert.rejects(getOpenAI(broke.id).responses.create({ model: "gpt-5.5", input: "x", max_output_tokens: 50 }));
  assert.deepEqual(alerts(), []);
});

const QUIET: OpsCounts = {
  scansFailed: 0, runsFailed: 0, stuckJobs: 0, stuckRuns: 0, stuckTasks: 0, stuckLeases: 0, stuckPreparations: 0,
  preparationsFailed: 0, automationsFailed: 0, deliveriesFailed: 0, unknownPublications: 0, complianceFailed: 0,
  complianceAppliedHoursAgo: null, deletionsStuck: 0, usersRefused: 0, aiMicrosToday: 0, aiRefusedToday: 0, xRequestsToday: 0, xPostsToday: 0,
};
const CAPS = { aiDailyMicros: 1_000_000, xRequests: 100, xPosts: 500, compliance: true };
const kindsFor = (c: Partial<OpsCounts>, caps = {}) => alertsFor({ ...QUIET, ...c }, { ...CAPS, ...caps }).map((a) => a.kind);

test("thresholds: quiet when nothing is wrong, one alert per problem", () => {
  assert.deepEqual(kindsFor({}), []);
  assert.deepEqual(kindsFor({ runsFailed: 1 }), ["scans_failed"]);
  assert.deepEqual(kindsFor({ stuckLeases: 2 }), ["stuck_work"]);
  assert.deepEqual(kindsFor({ unknownPublications: 1, deletionsStuck: 1 }), ["outcome_unknown", "deletion_stuck"]);
  assert.deepEqual(kindsFor({ aiMicrosToday: 799_000 }), []);
  assert.deepEqual(kindsFor({ aiMicrosToday: 800_000 }), ["openai_daily_near"]);
  assert.deepEqual(kindsFor({ aiMicrosToday: 1_000_000, aiRefusedToday: 3 }), ["openai_daily_limit"]);
  assert.deepEqual(kindsFor({ xRequestsToday: 100 }), ["x_daily_limit"]);
  assert.deepEqual(kindsFor({ xRequestsToday: 9_999 }, { xRequests: null }), []);
  assert.deepEqual(kindsFor({ complianceAppliedHoursAgo: 60 }), ["compliance_late"]);
  assert.deepEqual(kindsFor({ complianceAppliedHoursAgo: 60 }, { compliance: false }), [], "jobs off: nothing to be late");
});

test("the counts see failed and stuck work, and let go of it once it's old", async () => {
  const p = await newProfile();
  const base = await getOpsCounts();
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  await db.insert(s.scanJobsTable).values({ profileId: p.id, status: "failed", finishedAt: ago(5) });
  await db.insert(s.scoutRunsTable).values({ profileId: p.id, status: "running", createdAt: ago(40) });
  await db.insert(s.aiGenerationLeasesTable).values([
    { profileId: p.id, operation: "a", target: "1", owner: crypto.randomUUID(), lockedUntil: ago(10) },
    { profileId: p.id, operation: "a", target: "2", owner: crypto.randomUUID(), lockedUntil: ago(600) },
    { profileId: p.id, operation: "a", target: "3", owner: crypto.randomUUID(), lockedUntil: ago(-2) },
  ]);
  const now = await getOpsCounts();
  assert.equal(now.scansFailed - base.scansFailed, 1);
  assert.equal(now.stuckRuns - base.stuckRuns, 1);
  assert.equal(now.stuckLeases - base.stuckLeases, 1, "not the one still held, not the old one");
});

test("the scheduler leaves a heartbeat only when a run finished, and reports missed and failed runs", async () => {
  const result = { workerId: "w", reaped: 0, enqueued: 0, outcomes: [], stoppedBy: "no_jobs" as const };
  assert.equal(await getLastTick(), null);
  assert.equal((await readHealth()).ok, false, "never ran: not healthy");

  await assert.rejects(runMonitoredTick(async () => Promise.reject(new Error("secret detail"))));
  assert.equal(await getLastTick(), null);
  assert.ok(alerts().some((l) => l.includes("scheduler_failed: error Error")));
  assert.doesNotMatch(logged.join("\n"), /secret detail/);

  await runMonitoredTick(async () => ({ ...result, failedSteps: ["growth", "cleanup"] }));
  assert.ok(alerts().some((l) => l.includes("scheduler_step_failed: steps growth/cleanup")));
  assert.ok(await getLastTick());
  assert.deepEqual(await readHealth(), { ok: true, database: "ok", scheduler: "ok" });
  assert.deepEqual(await readHealth(new Date(Date.now() + 30 * 60_000)), { ok: false, database: "ok", scheduler: "late" });

  await clear();
  await recordTick(new Date(Date.now() - 45 * 60_000));
  await runMonitoredTick(async () => result);
  assert.ok(alerts().some((l) => /scheduler_gap: minutes 4[456]/.test(l)));
});

// ---- Analytics and the beta overview ---------------------------------------------------------

test("a visit counts once per account and UTC day", async () => {
  const p = await newProfile();
  const day = new Date("2026-12-01T23:50:00Z");
  for (const at of [day, new Date("2026-12-01T00:00:00Z"), day, new Date("2026-12-02T00:10:00Z")]) await trackDaily("app_active", p.id, at);
  const rows = await db.select().from(s.analyticsEventsTable).where(and(eq(s.analyticsEventsTable.profileId, p.id), eq(s.analyticsEventsTable.name, "app_active")));
  assert.equal(rows.length, 2);
});

test("public events: from Scout's own pages only, known names only, never tied to an account, and limited", async () => {
  const post = (body: unknown, origin: string | null = "https://scout.test") =>
    eventsPost(new Request("https://scout.test/api/events", { method: "POST", headers: origin ? { origin } : {}, body: JSON.stringify(body) }));
  const anonymous = async () =>
    (await db.select({ n: count() }).from(s.analyticsEventsTable).where(and(eq(s.analyticsEventsTable.name, "landing_view"), isNull(s.analyticsEventsTable.profileId))))[0].n;
  const start = await anonymous();
  assert.equal((await post({ name: "landing_view" }, "https://evil.test")).status, 403);
  assert.equal((await post({ name: "landing_view" }, null)).status, 403);
  assert.equal((await post({ name: "app_active" })).status, 400, "account events can't be sent");
  assert.equal((await post({ name: "landing_view", profileId: "x" })).status, 400, "nor an account named");
  assert.equal(await anonymous(), start);
  assert.equal((await post({ name: "landing_view" })).status, 204);
  assert.equal(await anonymous(), start + 1);

  const hour = new Date("2026-12-03T10:00:00Z");
  let stored = 0;
  for (let i = 0; i < PUBLIC_EVENT_LIMITS.perNetworkPerHour + 5; i++) if (await recordPublicEvent("pricing_view", new Headers(), hour)) stored++;
  assert.equal(stored, PUBLIC_EVENT_LIMITS.perNetworkPerHour);
  assert.equal(await recordPublicEvent("pricing_view", new Headers(), new Date("2026-12-03T11:00:00Z")), true, "a new hour");
});

const TESTER: TesterRow = {
  profileId: "p",
  acceptedAt: new Date("2026-12-10T22:00:00Z"),
  accessEnded: false,
  accessEndedAt: null,
  onboarded: true,
  hasBrain: true,
  watched: 5,
  topics: 0,
  scansCompleted: 2,
  scansFailed: 0,
  scansEmpty: 0,
  lastScanFailed: false,
  recommendations: 4,
  recommendationsUsed: 1,
  recommendationsDismissed: 1,
  drafts: 1,
  approved: 1,
  declined: 0,
  usedText: true,
  spentMicros: 0,
  refused: 0,
  activeDays: [],
  firstUsefulAt: null,
};

test("retention counts only testers whose day is over, and never dresses up tiny numbers", () => {
  const now = new Date("2026-12-14T09:00:00Z");
  const testers = [
    { ...TESTER, activeDays: ["2026-12-10", "2026-12-11"] },
    { ...TESTER, activeDays: ["2026-12-10", "2026-12-13"] },
    { ...TESTER, acceptedAt: new Date("2026-12-13T09:00:00Z"), activeDays: ["2026-12-13", "2026-12-14"] },
  ];
  assert.deepEqual(retention(testers, now), [
    { day: 1, returned: 1, eligible: 2 },
    { day: 3, returned: 1, eligible: 2 },
    { day: 7, returned: 0, eligible: 0 },
  ]);
  assert.equal(ofText(0, 0), "–");
  assert.equal(ofText(1, 2), "1 of 2");
  assert.equal(ofText(5, 10), "5 of 10 (50%)");
});

test("blockers: the first thing in the way, most common first", () => {
  assert.equal(blockerOf(TESTER), null);
  assert.equal(blockerOf({ ...TESTER, onboarded: false, watched: 0 }), "Onboarding not finished");
  assert.equal(blockerOf({ ...TESTER, refused: 2 }), "Reached the monthly allowance");
  const list = commonBlockers([{ ...TESTER, watched: 0 }, { ...TESTER, usedText: false }, { ...TESTER, watched: 0 }, TESTER]);
  assert.deepEqual(list, [
    { blocker: "Nothing to scan (no active accounts or topics)", count: 2 },
    { blocker: "Nothing approved or copied yet", count: 1 },
  ]);
});

test("the overview reads testers only, from stored records, since they joined", async () => {
  const invitedBefore = await countInvitations();
  const owner = await newProfile();
  const tester = await newProfile();
  const joined = new Date(Date.now() - 2 * 86_400_000);
  await db
    .update(s.betaGrantsTable)
    .set({ plan: "starter", acceptedAt: joined, expiresAt: new Date(Date.now() + 86_400_000) })
    .where(eq(s.betaGrantsTable.userId, tester.userId));
  const early = new Date(joined.getTime() - 86_400_000);
  const [run] = await db
    .insert(s.scoutRunsTable)
    .values([
      { profileId: tester.id, status: "completed", opportunitiesFound: 1 },
      { profileId: tester.id, status: "completed", createdAt: early },
      { profileId: tester.id, status: "failed", createdAt: new Date(joined.getTime() + 1_000) },
    ])
    .returning();
  await db.insert(s.opportunitiesTable).values({ profileId: tester.id, scoutRunId: run.id, platform: "x", platformPostId: "6601", content: "private post", status: "saved" });
  await db.insert(s.inboxDecisionsTable).values({ profileId: tester.id, itemKey: "draft:1", itemType: "post", decision: "approved" });
  await trackDaily("app_active", tester.id, new Date(Date.now() - 86_400_000));

  const rows = await getTesterRows();
  assert.equal(rows.some((r) => r.profileId === owner.id), false, "access-only accounts aren't testers");
  const row = rows.find((r) => r.profileId === tester.id)!;
  assert.deepEqual([row.scansCompleted, row.scansFailed, row.scansEmpty, row.lastScanFailed], [1, 1, 0, false]);
  assert.deepEqual([row.recommendations, row.recommendationsUsed, row.recommendationsDismissed], [1, 1, 0]);
  assert.deepEqual([row.approved, row.declined, row.usedText, row.drafts], [1, 0, true, 0]);
  assert.deepEqual([row.accessEnded, row.onboarded, row.hasBrain, row.watched, row.spentMicros, row.refused], [false, false, true, 0, 0, 0]);
  assert.equal(retention([row], new Date())[0].returned, 1);
  assert.equal(activation([row]).at(-1)!.count, 1);
  assert.doesNotMatch(JSON.stringify(rows), /private post|@|example/);
  assert.equal((await countInvitations()).accepted, invitedBefore.accepted + 1);
});

test("every rollback script forgets its own migration, so a later migrate applies it again", () => {
  for (const file of readdirSync("drizzle/rollbacks")) {
    const name = file.replace(".down.sql", "");
    assert.ok(existsSync(`drizzle/${name}/migration.sql`), `${name}: no such migration`);
    assert.ok(readFileSync(`drizzle/rollbacks/${file}`, "utf8").includes(`DELETE FROM drizzle.__drizzle_migrations WHERE name = '${name}';`), name);
  }
});
