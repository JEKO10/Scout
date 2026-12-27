// Day 47 usage limits & profit protection: the two AI workflows that had no
// limit (Scout Brain builds, Brain eval) are capped per month and refused
// before any AI call; every recorded AI operation is under a budget or a
// cap; and the plan economics are computed from the enforced limits.
// OpenAI and X are mocked; the database is the isolated test branch.
import "./setup/env";

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import * as s from "@/db/schema";
import { BRAIN_BUILD_WORST_USD, cohortEconomics, planEconomics, worstCaseMonthly } from "@/lib/billing/economics";
import { PLANS } from "@/lib/billing/plans";
import { AiLimitError, assertBrainBuildAllowed, evalCasesAllowed, MAX_EVAL_CASES_PER_RUN } from "@/services/billing/aiCaps";
import { getUsageBudget } from "@/services/billing/budget";
import { runBrainEval } from "@/services/brain-eval/runEval";
import { buildColdStartBrain } from "@/services/scout-brain/buildColdStartBrain";

import { cleanup, getProfile, newProfile, rememberXUsage } from "./helpers/db";
import { ai, installMocks } from "./helpers/mocks";

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  ai.calls.length = 0;
});

async function usage(profileId: string, operation: s.AiOperation, count: number, at = new Date()) {
  await db.insert(s.aiUsageTable).values(
    Array.from({ length: count }, () => ({ profileId, operation, model: "gpt-5.5-2026-04-23", inputTokens: 1000, cachedInputTokens: 0, outputTokens: 500, reasoningTokens: 0, costUsd: 0.02, createdAt: at })),
  );
}

const lastMonth = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
};

test("Brain builds: refused before the AI call once the month's are used; last month's don't count", async () => {
  const me = await newProfile({ maxBrainBuildsPerMonth: 2 });
  await usage(me.id, "brain_creation", 5, lastMonth());
  await assertBrainBuildAllowed(me);
  await usage(me.id, "brain_creation", 2);
  await assert.rejects(buildColdStartBrain(me.id), (error) => error instanceof AiLimitError && /2 times this month/.test(error.message));
  assert.equal(ai.calls.length, 0, "no AI call");
  assert.equal((await getUsageBudget(await getProfile(me.id))).brainBuilds, 2, "shown in Settings");
});

test("Brain builds: counted per user; another user's builds don't use mine", async () => {
  const me = await newProfile({ maxBrainBuildsPerMonth: 1 });
  const other = await newProfile({ maxBrainBuildsPerMonth: 1 });
  await usage(other.id, "brain_creation", 3);
  await assertBrainBuildAllowed(me);
  await assert.rejects(assertBrainBuildAllowed(other), AiLimitError);
});

test("Brain eval: not on customer plans; internal runs are bounded to 20 posts and the month's allowance", async () => {
  for (const plan of ["free", "starter", "pro"] as const) assert.equal(PLANS[plan].limits.maxBrainEvalRunsPerMonth, 0, `${plan}: development tool only`);

  const free = await newProfile({ maxBrainEvalRunsPerMonth: 0 });
  await db.insert(s.evalCasesTable).values({ profileId: free.id, authorHandle: "a", content: "A post to judge", category: "very_relevant" });
  await assert.rejects(runBrainEval(free.id), AiLimitError);
  assert.equal(ai.calls.length, 0, "refused before any call");

  const me = await newProfile({ maxBrainEvalRunsPerMonth: 1 });
  assert.equal(await evalCasesAllowed(me), MAX_EVAL_CASES_PER_RUN);
  await usage(me.id, "brain_eval", 2 * MAX_EVAL_CASES_PER_RUN - 6);
  assert.equal(await evalCasesAllowed(me), 3, "what's left of the allowance");
  await usage(me.id, "brain_eval", 6);
  await assert.rejects(evalCasesAllowed(me), AiLimitError);
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

test("every AI operation Scout records is under a monthly budget or a monthly cap", () => {
  const root = join(__dirname, "..");
  const recorded = new Set<string>();
  for (const file of sourceFiles(join(root, "services"))) {
    for (const match of readFileSync(file, "utf8").matchAll(/operation: "([a-z_]+)"/g)) recorded.add(match[1]);
  }
  const budget = readFileSync(join(root, "services", "billing", "budget.ts"), "utf8");
  const budgeted = new Set([...budget.matchAll(/cost\("([a-z_]+)"\)/g)].map((m) => m[1]));
  const capped = new Set(["brain_creation", "brain_eval"]);
  for (const operation of recorded) assert.ok(budgeted.has(operation) || capped.has(operation), `${operation} has no limit`);
  assert.ok(recorded.has("brain_creation") && recorded.has("reply_generation"));
});

test("economics: worst case per user is the overall cap (Day 47.1); contribution after fees meets the targets", () => {
  assert.ok(Math.abs(BRAIN_BUILD_WORST_USD - 0.515) < 1e-9, "43k input + 10k output tokens (Day 87b: what a build really reserves)");
  const caps = { free: 0.5, starter: 4, pro: 10 } as const;
  for (const plan of ["free", "starter", "pro"] as const) {
    const worst = worstCaseMonthly(PLANS[plan].limits);
    assert.equal(worst.capUsd, caps[plan]);
    assert.ok(worst.totalUsd <= caps[plan] + 1e-9, `${plan}: worst $${worst.totalUsd}`);
  }
  const inputs = { paymentFeeShare: 0.05, paymentFeeFixedUsd: 0.5, infraUsdPerUser: 0 };
  assert.ok(planEconomics("starter", "heavy", inputs).afterFeesUsd >= 6.9, "Starter: at least $6.90 before infrastructure");
  assert.ok(planEconomics("pro", "heavy", inputs).afterFeesUsd >= 12.3, "Pro: at least $12.30 before infrastructure");
});

test("stress: 100 users per plan, everyone at their limits, costs bounded and deterministic", () => {
  const inputs = { paymentFeeShare: 0.05, paymentFeeFixedUsd: 0.5, infraUsdPerUser: 0 };
  const heavy = cohortEconomics({ free: 100, starter: 100, pro: 100 }, "heavy", inputs);
  assert.ok(Math.abs(heavy.apiCostUsd - 100 * (0.5 + 4 + 10)) < 1e-6, `${heavy.apiCostUsd}`);
  assert.equal(heavy.revenueUsd, 3600);
  assert.deepEqual(cohortEconomics({ free: 100, starter: 100, pro: 100 }, "heavy", inputs), heavy, "the same every time");
  assert.ok(cohortEconomics({ free: 100 }, "heavy", inputs).apiCostUsd <= 50, "100 Free users at their caps: $50");
});

test("a deleted profile's usage goes with it (cascade)", async () => {
  const me = await newProfile();
  await usage(me.id, "reply_generation", 2);
  await db.delete(s.profilesTable).where(eq(s.profilesTable.id, me.id));
  assert.equal((await db.select().from(s.aiUsageTable).where(eq(s.aiUsageTable.profileId, me.id))).length, 0);
});
