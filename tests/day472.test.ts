// Day 47.2 final plan limits: the approved combined caps and allowances,
// the economics and month simulations computed from them, Free keeping CSV
// import and start-from-scratch onboarding inside $0.50, and the combined
// cap holding for background scans too. OpenAI and X are mocked; the
// database is the isolated test branch.
import "./setup/env";

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { reserveUserSpend, userSpendMicros } from "@/db/queries/apiSpend";
import * as s from "@/db/schema";
import { planEconomics, worstCaseMonthly } from "@/lib/billing/economics";
import { PLANS } from "@/lib/billing/plans";
import { monthlyCapacity } from "@/lib/billing/pricing";
import { SIMULATED_PACING_UPFRONT_SHARE, simulateMonth, USAGE_PROFILES } from "@/lib/billing/simulation";
import { monthKey, toMicros } from "@/lib/billing/spend";
import { PACING_UPFRONT_SHARE } from "@/services/billing/budget";
import { runScout } from "@/services/scout/runScout";
import { analyzeUser } from "@/services/scout-brain/analyzeUser";
import { buildColdStartBrain } from "@/services/scout-brain/buildColdStartBrain";

import { cleanup, newProfile, rememberXUsage, watch } from "./helpers/db";
import { addTweets, ai, installMocks, nextId, x } from "./helpers/mocks";

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  ai.calls.length = 0;
  x.calls.length = 0;
});

const FEES = { paymentFeeShare: 0.05, paymentFeeFixedUsd: 0.5, infraUsdPerUser: 0 };

test("plans: the final approved caps and allowances (Day 47.2); Internal separate", () => {
  const expected = {
    free: { monthlyApiCapUsd: 0.5, maxBrainBuildsPerMonth: 1, monthlyXPostReads: 50, monthlyScoringUsd: 0.15, maxOwnPostSyncsPerMonth: 0, monthlyReplyUsd: 0.1, maxAutoPrepareUsdPerMonth: 0, maxPublishingUsdPerMonth: 0 },
    starter: { monthlyApiCapUsd: 4, maxBrainBuildsPerMonth: 2, monthlyXPostReads: 350, monthlyScoringUsd: 1.5, maxOwnPostSyncsPerMonth: 1, monthlyReplyUsd: 0.8, maxAutoPrepareUsdPerMonth: 0.2, maxPublishingUsdPerMonth: 0.3 },
    pro: { monthlyApiCapUsd: 10, maxBrainBuildsPerMonth: 3, monthlyXPostReads: 900, monthlyScoringUsd: 4, maxOwnPostSyncsPerMonth: 2, monthlyReplyUsd: 2, maxAutoPrepareUsdPerMonth: 0.6, maxPublishingUsdPerMonth: 0.75 },
  } as const;
  for (const plan of ["free", "starter", "pro"] as const) {
    for (const [key, value] of Object.entries(expected[plan])) assert.equal(PLANS[plan].limits[key as keyof (typeof expected)[typeof plan]], value, `${plan}.${key}`);
  }
  assert.equal(PLANS.free.limits.maxAutoPosts, 0);
  assert.equal(PLANS.free.limits.maxPublishedPosts, 0);
  assert.ok(PLANS.internal.limits.monthlyApiCapUsd > PLANS.pro.limits.monthlyApiCapUsd);
});

test("economics: the worst case is the cap; contribution before infrastructure after 5% + $0.50", () => {
  for (const [plan, cap] of [["free", 0.5], ["starter", 4], ["pro", 10]] as const) {
    const worst = worstCaseMonthly(PLANS[plan].limits);
    assert.equal(worst.totalUsd, Math.min(cap, worst.allowancesUsd));
    assert.ok(worst.allowancesUsd > cap, `${plan}: the cap, not the allowances, is what binds at the limit`);
  }
  assert.equal(planEconomics("starter", "heavy", FEES).afterFeesUsd, 6.9);
  assert.equal(planEconomics("pro", "heavy", FEES).afterFeesUsd, 12.3);
});

test("simulation: no plan or usage level ever spends past its cap; deterministic", () => {
  for (const plan of ["free", "starter", "pro"] as const) {
    for (const profile of Object.keys(USAGE_PROFILES) as (keyof typeof USAGE_PROFILES)[]) {
      const month = simulateMonth(plan, profile);
      assert.ok(month.spentUsd.total <= month.capUsd + 1e-9, `${plan}/${profile}: $${month.spentUsd.total}`);
      assert.deepEqual(simulateMonth(plan, profile), month);
    }
  }
  // A light user is never stopped on paid plans; an average Pro user isn't either
  assert.deepEqual(simulateMonth("starter", "light").firstBlocked, {});
  assert.deepEqual(simulateMonth("pro", "light").firstBlocked, {});
  assert.deepEqual(simulateMonth("pro", "average").firstBlocked, {});
  // Day 47.3: writing runs out first; with scans paced, the overall cap is reached only in the last days, and only by heavy use
  for (const plan of ["starter", "pro"] as const) {
    assert.equal(simulateMonth(plan, "average").exhaustedOn.overall_cap ?? 30, 30, `${plan}/average: the cap lasts the month`);
    const heavy = simulateMonth(plan, "heavy");
    assert.ok(heavy.exhaustedOn.writing! < (heavy.exhaustedOn.overall_cap ?? 31), `${plan}/heavy: writing first`);
    assert.ok((heavy.exhaustedOn.overall_cap ?? 31) >= 25, `${plan}/heavy: the cap isn't used up early (day ${heavy.exhaustedOn.overall_cap})`);
  }
});

test("simulation paces scans exactly as production does", () => {
  assert.equal(SIMULATED_PACING_UPFRONT_SHARE, PACING_UPFRONT_SHARE);
});

test("Day 47.3 allowances: more work done on every paid usage level, never less", () => {
  const before = { starter: { monthlyScoringUsd: 1, monthlyReplyUsd: 0.4 }, pro: { monthlyScoringUsd: 2.5, monthlyReplyUsd: 1.2 } } as const;
  for (const plan of ["starter", "pro"] as const) {
    for (const profile of Object.keys(USAGE_PROFILES) as (keyof typeof USAGE_PROFILES)[]) {
      const now = simulateMonth(plan, profile);
      const old = simulateMonth(plan, profile, { ...PLANS[plan].limits, ...before[plan] });
      assert.ok(now.postsRead >= old.postsRead && now.replies >= old.replies, `${plan}/${profile}`);
    }
  }
});

test("pricing copy follows the approved allowances", () => {
  assert.deepEqual(monthlyCapacity(PLANS.starter.limits), { scoredPosts: 144, replies: 28 });
  assert.deepEqual(monthlyCapacity(PLANS.pro.limits), { scoredPosts: 384, replies: 71 });
});

/** A Free profile on the real Free limits (no test overrides) */
async function freeProfile() {
  const p = await newProfile();
  await db.update(s.profilesTable).set({ plan: "free", usageLimitOverrides: null }).where(eq(s.profilesTable.id, p.id));
  return p;
}

async function csvPosts(profileId: string, count: number, length = 280) {
  const [account] = await db
    .insert(s.socialAccountsTable)
    .values({ profileId, platform: "x", platformUserId: `csv:${nextId()}`, handle: `csv_${nextId().slice(-6)}` })
    .returning();
  await db.insert(s.postsTable).values(
    Array.from({ length: count }, (_, i) => ({
      socialAccountId: account.id,
      platformPostId: nextId(),
      content: `Post ${i}: ${"pricing for small SaaS teams is mostly about saying no to features ".repeat(10)}`.slice(0, length),
      publishedAt: new Date(Date.now() - (i + 1) * 3_600_000),
    })),
  );
}

test("Free keeps CSV import: a Brain from the longest 40 posts fits inside $0.50 (worst case reserved first)", async () => {
  const me = await freeProfile();
  await csvPosts(me.id, 60);
  const result = await analyzeUser(me.id);
  assert.equal(result.status, "analyzed");
  assert.ok(result.status === "analyzed" && result.postCount + result.holdoutCount <= 40, "the plan's post count");
  assert.equal(x.calls.length, 0, "CSV posts cost no X request");
  assert.ok((await userSpendMicros(me.id, monthKey(new Date()))) <= toMicros(0.5));
});

test("Free keeps start-from-scratch: a cold-start Brain fits too", async () => {
  const me = await freeProfile();
  await buildColdStartBrain(me.id);
  assert.equal(ai.calls.length, 1);
  assert.ok((await userSpendMicros(me.id, monthKey(new Date()))) < toMicros(0.5));
});

test("background scans respect the combined cap: a user at the cap reads nothing from X and asks OpenAI nothing", async () => {
  const me = await newProfile({ monthlyApiCapUsd: 1 });
  const userId = nextId();
  addTweets(userId, 5);
  await watch(me.id, [userId]);
  // The month is already at the cap (other work, earlier today)
  assert.notEqual(await reserveUserSpend(me.id, monthKey(new Date()), toMicros(1), toMicros(1)), null);
  await runScout(me.id, { trigger: "auto", lockWaitMs: 0 });
  assert.equal(x.calls.length, 0, "no X request");
  assert.equal(ai.calls.length, 0, "no OpenAI request");
  assert.equal(await userSpendMicros(me.id, monthKey(new Date())), toMicros(1), "nothing added past the cap");
});
