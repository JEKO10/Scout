// Day 47.1 cost & concurrency hardening: AI generation leases, the overall
// monthly cap per user (OpenAI + X, reserved atomically before every paid
// request), Scout's daily OpenAI cap, integer micro-USD accounting, Brain
// rebuilds refused when nothing changed, paid own-post syncs per month and
// Brain eval kept internal. OpenAI and X are mocked; the database is the
// isolated test branch.
import "./setup/env";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { and, eq, sql } from "drizzle-orm";

import db from "@/db";
import { getAiCostByOperation } from "@/db/queries/aiUsage";
import { acquireGenerationLease, reserveDailyAiSpend, reserveUserSpend, userSpendMicros } from "@/db/queries/apiSpend";
import { autoSpend, reserveAutoSpend, settleAutoSpend } from "@/db/queries/inbox";
import * as s from "@/db/schema";
import { MAX_OUTPUT_TOKENS } from "@/lib/ai/limits";
import { AiLimitError } from "@/lib/billing/limitError";
import { PLANS } from "@/lib/billing/plans";
import { ceilMicros, fromMicros, monthKey, SpendCapError, toMicros } from "@/lib/billing/spend";
import { xReadCeilingUsd } from "@/lib/x/client";
import { X_PRICING } from "@/lib/x/pricing";
import { acquireLease } from "@/services/ai/lease";
import { BRAIN_UNCHANGED_MESSAGE } from "@/services/billing/aiCaps";
import { regenerateDraft } from "@/services/content/studio";
import { generateReplies } from "@/services/replies/generateReply";
import { buildColdStartBrain } from "@/services/scout-brain/buildColdStartBrain";
import { syncXAccount } from "@/services/x/syncAccount";

import { cleanup, getProfile, newProfile, rememberXUsage } from "./helpers/db";
import { ai, installMocks, nextId, x } from "./helpers/mocks";

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  ai.calls.length = 0;
  x.calls.length = 0;
});

async function opportunity(profileId: string) {
  const [run] = await db.insert(s.scoutRunsTable).values({ profileId, status: "completed" }).returning();
  const [row] = await db
    .insert(s.opportunitiesTable)
    .values({ scoutRunId: run.id, profileId, platform: "x", platformPostId: nextId(), postUrl: "https://x.com/a/status/1", authorHandle: "founder", content: "How do you price a SaaS for small teams?", score: 85, topic: "SaaS pricing", reason: "You've priced SaaS before.", postedAt: new Date() })
    .returning();
  return row;
}

async function draft(profileId: string) {
  const [row] = await db
    .insert(s.contentDraftsTable)
    .values({ profileId, title: "D", goal: "build_authority", format: "post", tone: "conversational", length: "short", posts: ["Ship the smallest useful thing first."], origin: "studio", topic: "shipping" })
    .returning();
  return row;
}

const month = () => monthKey(new Date());

// ---- Leases ----------------------------------------------------------------------

test("leases: ten simultaneous requests, exactly one holds it; other users and targets are independent", async () => {
  const me = await newProfile();
  const other = await newProfile();
  const target = randomUUID();
  const results = await Promise.all(Array.from({ length: 10 }, () => acquireGenerationLease(me.id, "reply_generation", target, randomUUID(), 60)));
  assert.equal(results.filter(Boolean).length, 1);
  assert.ok(await acquireGenerationLease(other.id, "reply_generation", target, randomUUID(), 60), "another user's same target");
  assert.ok(await acquireGenerationLease(me.id, "content_studio", target, randomUUID(), 60), "another operation");
});

test("leases: a crashed holder's lease expires and is taken over; the stale holder can't save or release the new one", async () => {
  const me = await newProfile();
  const target = randomUUID();
  const first = (await acquireLease(me.id, "brain_creation", target, 60))!;
  assert.equal(await acquireLease(me.id, "brain_creation", target, 60), null, "held");
  // The first holder "crashes": its lease runs out
  // Expired by the database clock (the lease compares with now() there; this machine's clock may be ahead)
  await db.update(s.aiGenerationLeasesTable).set({ lockedUntil: sql`now() - interval '1 minute'` }).where(and(eq(s.aiGenerationLeasesTable.profileId, me.id), eq(s.aiGenerationLeasesTable.target, target)));
  const second = (await acquireLease(me.id, "brain_creation", target, 60))!;
  assert.ok(second, "recovered after expiry");
  assert.equal(await first.stillHeld(), false, "the stale holder sees it lost the lease");
  await first.release();
  assert.equal(await second.stillHeld(), true, "the stale release didn't remove the newer lease");
  await second.release();
  assert.ok(await acquireLease(me.id, "brain_creation", target, 60), "free again after release");
});

test("replies: a second request while one is writing is refused before any AI call; regenerating afterwards works", async () => {
  const me = await newProfile();
  const opp = await opportunity(me.id);
  const holder = (await acquireLease(me.id, "reply_generation", opp.id, 60))!;
  const busy = await generateReplies(me.id, opp.id, { styles: ["natural", "funny"], drafts: 1 });
  assert.equal(busy.status, "busy");
  assert.equal(ai.calls.length, 0, "nothing paid");
  await holder.release();
  assert.equal((await generateReplies(me.id, opp.id, { styles: ["natural", "funny"], drafts: 1 })).status, "generated");
  assert.equal((await generateReplies(me.id, opp.id, { styles: ["natural", "funny"], drafts: 1, instruction: "Shorter" })).status, "generated", "explicit regeneration");
  assert.equal(ai.calls.length, 2);
});

test("Studio: two tabs regenerating one draft: one writes, the other is told and pays nothing", async () => {
  const me = await getProfile((await newProfile()).id);
  const d = await draft(me.id);
  const holder = (await acquireLease(me.id, "content_studio", d.id, 60))!;
  const busy = await regenerateDraft(me, d.id);
  assert.equal(busy.ok, false);
  assert.match(!busy.ok ? busy.message : "", /already writing/);
  assert.equal(ai.calls.length, 0);
  await holder.release();
  assert.ok((await regenerateDraft(me, d.id)).ok);
});

// ---- Overall monthly cap ------------------------------------------------------------

test("overall cap: simultaneous reservations never pass it (integer micro-USD)", async () => {
  const me = await newProfile();
  const results = await Promise.all(Array.from({ length: 25 }, () => reserveUserSpend(me.id, month(), 100_000, 1_000_000)));
  assert.equal(results.filter((r) => r !== null).length, 10);
  assert.equal(await userSpendMicros(me.id, month()), 1_000_000, "exactly the cap");
  const [row] = await db.select().from(s.apiSpendMonthsTable).where(eq(s.apiSpendMonthsTable.profileId, me.id));
  assert.equal(row.refused, 15);
});

test("overall cap: an AI call whose worst case doesn't fit what's left is refused before it is sent", async () => {
  const me = await newProfile({ monthlyApiCapUsd: 0.05 });
  await assert.rejects(buildColdStartBrain(me.id), (error) => error instanceof SpendCapError && error.scope === "user");
  assert.equal(ai.calls.length, 0, "OpenAI never asked");
  assert.equal(await userSpendMicros(me.id, month()), 0, "nothing left reserved");
});

test("overall cap: a call is reserved at its worst case and settled to what OpenAI reported", async () => {
  const me = await newProfile();
  await buildColdStartBrain(me.id);
  const [usage] = await db.select().from(s.aiUsageTable).where(eq(s.aiUsageTable.profileId, me.id));
  assert.ok(usage.costMicros !== null && usage.costMicros === toMicros(usage.costUsd!), "dual-written");
  assert.equal(await userSpendMicros(me.id, month()), usage.costMicros, "settled to the recorded cost");
  const request = ai.requests.at(-1)!;
  assert.equal(request.max_output_tokens, MAX_OUTPUT_TOKENS.coldStartBrain);
});

test("overall cap: a request OpenAI never confirmed (500) stays counted; the retry is reserved on its own", async () => {
  const me = await newProfile();
  ai.failFormats.push("scout_brain");
  await buildColdStartBrain(me.id);
  const [usage] = await db.select().from(s.aiUsageTable).where(eq(s.aiUsageTable.profileId, me.id));
  const committed = await userSpendMicros(me.id, month());
  assert.ok(committed > (usage.costMicros ?? 0), "the unconfirmed attempt keeps its reservation");
  const [row] = await db.select().from(s.apiSpendMonthsTable).where(eq(s.apiSpendMonthsTable.profileId, me.id));
  assert.equal(row.calls, 2, "both attempts reserved");
});

test("overall cap: X requests are reserved too; a sync the cap can't cover sends nothing", async () => {
  const me = await newProfile({ monthlyApiCapUsd: 0.005 });
  const userId = nextId();
  x.users.set("capped_user", userId);
  await db.update(s.profilesTable).set({ xHandle: "capped_user" }).where(eq(s.profilesTable.id, me.id));
  await assert.rejects(syncXAccount(me.id), SpendCapError);
  assert.equal(x.calls.length, 0, "X never asked");
});

test("X read ceilings: what a request can return at most, expansions included; unknown paths can't be bounded", () => {
  assert.equal(xReadCeilingUsd("/users/by/username/a", {}), X_PRICING.userRead);
  assert.ok(Math.abs(xReadCeilingUsd("/users/1/tweets", { max_results: "20" })! - 0.1) < 1e-9);
  assert.ok(Math.abs(xReadCeilingUsd("/users/1/tweets", { max_results: "20", expansions: "referenced_tweets.id" })! - 0.2) < 1e-9);
  assert.ok(Math.abs(xReadCeilingUsd("/tweets/search/recent", { max_results: "10", expansions: "author_id" })! - 0.15) < 1e-9);
  assert.equal(xReadCeilingUsd("/tweets/1/liking_users", { max_results: "10" }), null);
});

// ---- Scout's daily OpenAI cap ----------------------------------------------------------

test("daily OpenAI cap: simultaneous reservations across 'instances' stop exactly at the cap", async () => {
  const day = `2099-0${1 + Math.floor(Math.random() * 9)}-${String(10 + Math.floor(Math.random() * 18))}`;
  await db.delete(s.aiDailySpendTable).where(eq(s.aiDailySpendTable.day, day));
  try {
    const results = await Promise.all(Array.from({ length: 30 }, () => reserveDailyAiSpend(day, 250_000, 5_000_000)));
    assert.equal(results.filter((r) => r !== null).length, 20);
    const [row] = await db.select().from(s.aiDailySpendTable).where(eq(s.aiDailySpendTable.day, day));
    assert.equal(row.committedMicros, 5_000_000);
  } finally {
    await db.delete(s.aiDailySpendTable).where(eq(s.aiDailySpendTable.day, day));
  }
});

test("daily OpenAI cap: fails closed when it isn't configured or is used up; never touches the user's allowance", async () => {
  const me = await newProfile();
  const overridesBefore = (await getProfile(me.id)).usageLimitOverrides;
  const saved = process.env.OPENAI_DAILY_USD_LIMIT;
  try {
    delete process.env.OPENAI_DAILY_USD_LIMIT;
    await assert.rejects(buildColdStartBrain(me.id), (error) => error instanceof SpendCapError && error.scope === "unsafe");
    process.env.OPENAI_DAILY_USD_LIMIT = "0.000001";
    await assert.rejects(buildColdStartBrain(me.id), (error) => error instanceof SpendCapError && error.scope === "daily");
    assert.equal(ai.calls.length, 0);
    assert.equal(await userSpendMicros(me.id, month()), 0, "the user's month isn't charged for a refused call");
    assert.deepEqual((await getProfile(me.id)).usageLimitOverrides, overridesBefore, "allowances never raised or changed");
  } finally {
    process.env.OPENAI_DAILY_USD_LIMIT = saved;
  }
});

// ---- Brain rebuilds -------------------------------------------------------------------

test("Brain: a rebuild from exactly the same inputs is refused for free; new answers allow it", async () => {
  const me = await newProfile();
  await buildColdStartBrain(me.id);
  await assert.rejects(buildColdStartBrain(me.id), (error) => error instanceof AiLimitError && error.message === BRAIN_UNCHANGED_MESSAGE);
  assert.equal(ai.calls.length, 1);
  await db.update(s.profilesTable).set({ occupation: "Founder of a pricing tool" }).where(eq(s.profilesTable.id, me.id));
  await buildColdStartBrain(me.id);
  assert.equal(ai.calls.length, 2);
});

// ---- Own-post syncs ---------------------------------------------------------------------

async function xHandle(profileId: string) {
  const userId = nextId();
  const handle = `s${userId.slice(-8)}`;
  x.users.set(handle.toLowerCase(), userId);
  await db.update(s.profilesTable).set({ xHandle: handle }).where(eq(s.profilesTable.id, profileId));
  return handle;
}

test("own-post sync: not included means no X request at all; one a month means the second waits", async () => {
  const free = await newProfile({ maxOwnPostSyncsPerMonth: 0 });
  await xHandle(free.id);
  const refused = await syncXAccount(free.id);
  assert.equal(refused.status, "plan_limit");
  assert.equal(x.calls.length, 0);

  const starter = await newProfile({ maxOwnPostSyncsPerMonth: 1 });
  await xHandle(starter.id);
  const now = new Date();
  assert.equal((await syncXAccount(starter.id, now)).status, "synced");
  const later = new Date(now.getTime() + 25 * 3_600_000);
  const again = await syncXAccount(starter.id, later.getUTCMonth() === now.getUTCMonth() ? later : now);
  assert.ok(again.status === "plan_limit" || again.status === "cooldown");
});

// ---- Micro-USD -------------------------------------------------------------------------------

test("micro-USD: conversion rounds once, sums exactly, and matches the SQL backfill", async () => {
  assert.equal(toMicros(0.1 + 0.2), 300_000);
  assert.equal(ceilMicros(0.0000011), 2);
  assert.equal(ceilMicros(0.015), 15_000, "a price that is exact in micros isn't rounded up");
  assert.equal(fromMicros(Array.from({ length: 1000 }, () => toMicros(0.1)).reduce((a, b) => a + b, 0)), 100);
  const samples = [0.012345678, 0.0000004, 0.0000005, 0.555, 1.23456789, 0.05625, 1e-9];
  const result = await db.execute<{ v: string }>(sql`select round((v * 1000000)::numeric)::bigint::text as v from unnest(${`{${samples.join(",")}}`}::float8[]) with ordinality as sample(v, position) order by position`);
  assert.deepEqual(result.rows.map((r) => Number(r.v)), samples.map(toMicros), "the migration's rounding = the app's");
  // Rows written before the migration (costUsd only) count the same
  const me = await newProfile();
  await db.insert(s.aiUsageTable).values([
    { profileId: me.id, operation: "reply_generation", model: "gpt-5.5", inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, reasoningTokens: 0, costUsd: 0.1 },
    { profileId: me.id, operation: "reply_generation", model: "gpt-5.5", inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, reasoningTokens: 0, costUsd: 0.2, costMicros: 200_000 },
  ]);
  const [row] = await getAiCostByOperation(me.id);
  assert.equal(row.costUsd, 0.3);
});

test("micro-USD: the automatic-preparation ledger decides in integers and keeps USD in step for rollback", async () => {
  const me = await newProfile();
  const m = month();
  for (let i = 0; i < 3; i++) assert.ok(await reserveAutoSpend(me.id, m, 0.1, 0.3));
  assert.equal(await reserveAutoSpend(me.id, m, 0.000001, 0.3), false, "0.1 × 3 is exactly the cap (no float drift)");
  await settleAutoSpend(me.id, m, -0.05);
  assert.equal(await autoSpend(me.id, m), 0.25);
  const [row] = await db.select().from(s.inboxAutoBudgetsTable).where(eq(s.inboxAutoBudgetsTable.profileId, me.id));
  assert.equal(row.committedMicros, 250_000);
  assert.equal(row.committedUsd, 0.25);
});

// ---- Plans, Brain eval ---------------------------------------------------------------------------

test("plans: the approved caps and allowances; Internal stays separate", () => {
  const expected = {
    free: { monthlyApiCapUsd: 0.5, maxBrainBuildsPerMonth: 1, monthlyReplyUsd: 0.1, maxAutoPrepareUsdPerMonth: 0, maxPublishingUsdPerMonth: 0, maxOwnPostSyncsPerMonth: 0 },
    starter: { monthlyApiCapUsd: 4, maxBrainBuildsPerMonth: 2, monthlyReplyUsd: 0.8, maxAutoPrepareUsdPerMonth: 0.2, maxPublishingUsdPerMonth: 0.3, maxOwnPostSyncsPerMonth: 1 },
    pro: { monthlyApiCapUsd: 10, maxBrainBuildsPerMonth: 3, monthlyReplyUsd: 2, maxAutoPrepareUsdPerMonth: 0.6, maxPublishingUsdPerMonth: 0.75, maxOwnPostSyncsPerMonth: 2 },
  } as const;
  for (const [plan, limits] of Object.entries(expected) as [keyof typeof expected, (typeof expected)[keyof typeof expected]][]) {
    for (const [key, value] of Object.entries(limits)) assert.equal(PLANS[plan].limits[key as keyof typeof limits], value, `${plan}.${key}`);
    assert.ok(PLANS[plan].limits.reservedManualWritingUsd + PLANS[plan].limits.maxAutoPrepareUsdPerMonth <= PLANS[plan].limits.monthlyReplyUsd + 1e-9, `${plan}: automatic + kept-for-you fit the writing budget`);
  }
  assert.equal(PLANS.free.limits.maxAutoPosts, 0, "Free: automatic preparation off");
  assert.ok(PLANS.internal.limits.monthlyApiCapUsd > PLANS.pro.limits.monthlyApiCapUsd);
});

test("Brain eval: hidden from customer navigation and pages; the server still refuses it", () => {
  const root = join(__dirname, "..");
  const nav = readFileSync(join(root, "components", "AppNav.tsx"), "utf8");
  assert.match(nav, /href: "\/eval".*internalOnly: true/);
  const header = readFileSync(join(root, "components", "AppHeader.tsx"), "utf8");
  assert.match(header, /maxBrainEvalRunsPerMonth > 0/);
  const page = readFileSync(join(root, "app", "eval", "page.tsx"), "utf8");
  assert.match(page, /maxBrainEvalRunsPerMonth <= 0\) notFound\(\)/);
  const caps = readFileSync(join(root, "services", "billing", "aiCaps.ts"), "utf8");
  assert.match(caps, /isn't included in your plan/);
});

test("every OpenAI call names who pays; no X call site runs without a user (or a shared lookup)", () => {
  const root = join(__dirname, "..");
  const client = readFileSync(join(root, "lib", "ai", "client.ts"), "utf8");
  assert.match(client, /fetch: guardedFetch/);
  assert.match(client, /export function getOpenAI\(spender: string \| \{ shared: string \} \| \{ offlineEval: true \}\)/);
  const x = readFileSync(join(root, "lib", "x", "client.ts"), "utf8");
  assert.equal((x.match(/reserveSpend\("x"/g) ?? []).length, 3, "reads (every attempt), posts and deletes");
});
