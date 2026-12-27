// Day 47: what one user can cost Scout in provider fees, per month, from the
// plan limits Scout enforces. Day 47.1: every paid request reserves its
// worst case against the plan's overall monthly cap (monthlyApiCapUsd)
// before it is sent, atomically, so the worst case is the smaller of that
// cap and the sum of the allowances; concurrency and retries can't add to it. Pure and deterministic (no I/O): used by the
// financial stress tests and the cost report. Every price is an estimate
// from lib/ai/pricing.ts and lib/x/pricing.ts; the provider consoles are
// the truth. Payment fees and infrastructure are inputs, never guessed here.

import { MAX_OUTPUT_TOKENS } from "@/lib/ai/limits";
import { X_PRICING } from "@/lib/x/pricing";

import { type PlanId, PLANS, type UsageLimits } from "./plans";

/** gpt-5.5 list prices, USD per token (lib/ai/pricing.ts) */
const INPUT_USD = 5 / 1_000_000;
const OUTPUT_USD = 30 / 1_000_000;

/**
 * Input sizes for the workflows priced here (not measured in production). A
 * Brain build from 100 posts of 240 characters sends 42,561 bytes, and a
 * reservation counts one byte as one token (Day 72, docs/cost-model.md).
 */
const BRAIN_INPUT_TOKENS = 43_000;
/** Cold start: onboarding answers and writing samples, no posts */
const COLD_START_INPUT_TOKENS = 4_000;
const EVAL_INPUT_TOKENS = 3_000;
const EVAL_CASES_PER_RUN = 20;

/** One Brain build from posts at its output cap (Day 47.1: 10,000 tokens) */
export const BRAIN_BUILD_WORST_USD = BRAIN_INPUT_TOKENS * INPUT_USD + MAX_OUTPUT_TOKENS.brain * OUTPUT_USD;
/** One cold-start build at its output cap (6,000 tokens) */
export const COLD_START_BUILD_WORST_USD = COLD_START_INPUT_TOKENS * INPUT_USD + MAX_OUTPUT_TOKENS.coldStartBrain * OUTPUT_USD;
/** One paid own-post sync: the profile lookup plus the plan's import size in post reads */
export function ownPostSyncWorstUsd(limits: Pick<UsageLimits, "maxInitialImportPosts">): number {
  return X_PRICING.userRead + Math.min(100, limits.maxInitialImportPosts) * X_PRICING.postRead;
}
/** One full eval run: two capped calls per test post */
export const EVAL_RUN_WORST_USD =
  EVAL_CASES_PER_RUN * (2 * EVAL_INPUT_TOKENS * INPUT_USD + (MAX_OUTPUT_TOKENS.evalDecision + MAX_OUTPUT_TOKENS.evalReply) * OUTPUT_USD);

export type CostBreakdown = {
  xReadsUsd: number;
  ownPostSyncUsd: number;
  scoringUsd: number;
  /** Replies, Content Studio, Inbox edits and automatic preparation share it */
  writingUsd: number;
  publishingUsd: number;
  brainUsd: number;
  evalUsd: number;
  /** Every allowance used to the end, before the overall cap */
  allowancesUsd: number;
  /** The plan's overall monthly cap (OpenAI + X) */
  capUsd: number;
  /** What Scout can actually spend: the smaller of the two */
  totalUsd: number;
};

/**
 * The most a user on these limits can make Scout spend in a month. The
 * feature allowances are checked before calls from recorded spend and can
 * each pass by one call, but the overall cap is reserved atomically per
 * request (worst case first), so the total never passes capUsd, whatever
 * runs at the same time or is retried. Estimates at list prices.
 */
export function worstCaseMonthly(limits: UsageLimits): CostBreakdown {
  const parts = {
    // Scans, growth collection, peers, publish checks: the plan's X reads
    xReadsUsd: limits.monthlyXPostReads * X_PRICING.postRead,
    // Day 47.1: paid own-post syncs and the X history import, counted apart
    ownPostSyncUsd: limits.maxOwnPostSyncsPerMonth * ownPostSyncWorstUsd(limits),
    scoringUsd: limits.monthlyScoringUsd,
    writingUsd: limits.monthlyReplyUsd,
    publishingUsd: limits.maxPublishingUsdPerMonth,
    brainUsd: limits.maxBrainBuildsPerMonth * BRAIN_BUILD_WORST_USD,
    evalUsd: limits.maxBrainEvalRunsPerMonth * EVAL_RUN_WORST_USD,
  };
  const allowancesUsd = Object.values(parts).reduce((sum, usd) => sum + usd, 0);
  return { ...parts, allowancesUsd, capUsd: limits.monthlyApiCapUsd, totalUsd: Math.min(allowancesUsd, limits.monthlyApiCapUsd) };
}

/**
 * The largest single call that can pass a nearly-spent feature budget (a
 * scoring batch at its cap). Day 47.1: it can't pass the overall cap: a
 * call whose worst case doesn't fit what's left is never sent.
 */
export const OVERSHOOT_PER_BUDGET_USD = 10 * 400 * INPUT_USD + MAX_OUTPUT_TOKENS.scoring * OUTPUT_USD;

/** How much of each allowance a kind of user uses (assumptions, not measurements) */
export const USAGE_SCENARIOS = { light: 0.1, average: 0.3, heavy: 1 } as const;
export type Scenario = keyof typeof USAGE_SCENARIOS;

export type MarginInputs = {
  /** Payment provider fee per paid transaction: a share of the price plus a fixed amount (verify with the provider) */
  paymentFeeShare: number;
  paymentFeeFixedUsd: number;
  /** Infrastructure allocated per active user per month (an input: Scout has no measured figure) */
  infraUsdPerUser: number;
};

export type PlanEconomics = {
  plan: PlanId;
  priceUsd: number;
  apiCostUsd: number;
  apiMarginUsd: number;
  feesUsd: number;
  /** Contribution before infrastructure */
  afterFeesUsd: number;
  afterInfraUsd: number;
};

export function planEconomics(plan: PlanId, scenario: Scenario, inputs: MarginInputs): PlanEconomics {
  const { monthlyPriceUsd: price, limits } = PLANS[plan];
  const worst = worstCaseMonthly(limits);
  const apiCostUsd = Math.min(worst.capUsd, worst.allowancesUsd * USAGE_SCENARIOS[scenario]);
  const fees = price > 0 ? price * inputs.paymentFeeShare + inputs.paymentFeeFixedUsd : 0;
  const round = (usd: number) => Math.round(usd * 100) / 100;
  return {
    plan,
    priceUsd: price,
    apiCostUsd: round(apiCostUsd),
    apiMarginUsd: round(price - apiCostUsd),
    feesUsd: round(fees),
    afterFeesUsd: round(price - apiCostUsd - fees),
    afterInfraUsd: round(price - apiCostUsd - fees - inputs.infraUsdPerUser),
  };
}

/** A cohort: users per plan, all in one scenario */
export function cohortEconomics(users: Partial<Record<PlanId, number>>, scenario: Scenario, inputs: MarginInputs) {
  let revenueUsd = 0;
  let apiCostUsd = 0;
  let afterInfraUsd = 0;
  for (const [plan, count] of Object.entries(users) as [PlanId, number][]) {
    const one = planEconomics(plan, scenario, inputs);
    revenueUsd += one.priceUsd * count;
    apiCostUsd += one.apiCostUsd * count;
    afterInfraUsd += one.afterInfraUsd * count;
  }
  const round = (usd: number) => Math.round(usd * 100) / 100;
  return { revenueUsd: round(revenueUsd), apiCostUsd: round(apiCostUsd), afterInfraUsd: round(afterInfraUsd) };
}
