// Day 47.2: a month of realistic Scout use per plan, simulated day by day
// against the enforced limits: each feature's allowance and the overall
// monthly cap (OpenAI + X). Pure and deterministic, no I/O. Unit costs are
// production measurements where Scout has them and labelled estimates
// where it doesn't; usage levels are assumptions, not measurements.

import { X_PRICING } from "@/lib/x/pricing";

import { type PlanId, PLANS, type UsageLimits } from "./plans";

/** What one unit of each kind of work costs Scout (USD) */
export const UNIT_COSTS = {
  /** X list price per post returned */
  postRead: X_PRICING.postRead,
  /** Measured Day 23 (production ai_usage): scoring per scored post */
  scoredPost: 0.0104,
  /** Share of read posts that reach the AI (the rest are prefiltered for free): an assumption */
  scoredShare: 0.7,
  /** Measured: a two-draft reply generation ($0.028); Home's single draft costs less, so this is conservative */
  reply: 0.028,
  /** Measured: Content Studio calls (generation $0.011, review ~$0.02, ideas ~$0.024): an average */
  studioAction: 0.018,
  /** Estimate: a Brain build from posts (~13k input, ~4k output tokens); its worst case is $0.515 (./economics) */
  brainFromPosts: 0.185,
  /** Estimate: a cold-start Brain (~3k input, ~2.5k output tokens); its cap is $0.20 */
  brainColdStart: 0.09,
  /** A growth refresh: 20 posts + one profile lookup */
  growthRefresh: 20 * X_PRICING.postRead + X_PRICING.userRead,
  /** Measured: one Growth Strategist plan ($0.056) */
  strategy: 0.056,
} as const;

export type UsageProfile = {
  /** New posts read per day by scans (watchlist + discovery) */
  postsReadPerDay: number;
  repliesPerDay: number;
  studioActionsPerDay: number;
  brainBuilds: number;
  ownPostSyncs: number;
  growthRefreshesPerMonth: number;
  strategiesPerMonth: number;
};

/** Assumed kinds of users (not measured: Scout has three beta profiles) */
export const USAGE_PROFILES: Record<"light" | "average" | "heavy", UsageProfile> = {
  light: { postsReadPerDay: 3, repliesPerDay: 0.2, studioActionsPerDay: 0.1, brainBuilds: 1, ownPostSyncs: 0, growthRefreshesPerMonth: 0, strategiesPerMonth: 0 },
  average: { postsReadPerDay: 10, repliesPerDay: 1, studioActionsPerDay: 0.3, brainBuilds: 1, ownPostSyncs: 1, growthRefreshesPerMonth: 2, strategiesPerMonth: 1 },
  heavy: { postsReadPerDay: 30, repliesPerDay: 3, studioActionsPerDay: 1, brainBuilds: 3, ownPostSyncs: 2, growthRefreshesPerMonth: 4, strategiesPerMonth: 2 },
};

export type Feature = "x_reads" | "scoring" | "writing" | "brain" | "own_post_sync" | "overall_cap";

/**
 * Daily pacing as services/billing/budget.ts enforces it (that module is
 * server-only): 20% of the month's X reads and scoring up front, the rest
 * accrued evenly, unused days carried forward. Writing isn't paced.
 */
export const SIMULATED_PACING_UPFRONT_SHARE = 0.2;

function accruedShare(day: number, days: number): number {
  return Math.min(1, SIMULATED_PACING_UPFRONT_SHARE + (1 - SIMULATED_PACING_UPFRONT_SHARE) * (day / days));
}

export type MonthSimulation = {
  plan: PlanId;
  profile: keyof typeof USAGE_PROFILES;
  /** What was actually spent per area, USD */
  spentUsd: { xReads: number; scoring: number; writing: number; brain: number; ownPostSync: number; total: number };
  capUsd: number;
  /** The first day (1–30) each limit stopped some work; absent = never reached. A paced (today's share) stop counts too. */
  firstBlocked: Partial<Record<Feature, number>>;
  /** The day each MONTHLY allowance (or the overall cap) was used up: nothing more of that kind until the 1st */
  exhaustedOn: Partial<Record<"scoring" | "writing" | "overall_cap", number>>;
  /** Work done vs wanted over the month */
  postsRead: number;
  postsWanted: number;
  replies: number;
  repliesWanted: number;
};

const DAYS = 30;

/**
 * Day by day: the month's one-off work on day 1 (Brain, sync), then each
 * day's scans, scoring, replies and Studio calls, each only while its own
 * allowance (paced per day for X reads and scoring, as in production) AND
 * the overall cap have room.
 */
export function simulateMonth(plan: PlanId, profileName: keyof typeof USAGE_PROFILES, limits: UsageLimits = PLANS[plan].limits): MonthSimulation {
  const use = USAGE_PROFILES[profileName];
  const spent = { xReads: 0, scoring: 0, writing: 0, brain: 0, ownPostSync: 0 };
  const firstBlocked: Partial<Record<Feature, number>> = {};
  const exhaustedOn: MonthSimulation["exhaustedOn"] = {};
  const total = () => spent.xReads + spent.scoring + spent.writing + spent.brain + spent.ownPostSync;
  const block = (feature: Feature, day: number) => {
    firstBlocked[feature] ??= day;
  };
  /** Whether `usd` fits the overall cap now; records the cap as the blocker otherwise */
  const fitsCap = (usd: number, day: number) => {
    if (total() + usd <= limits.monthlyApiCapUsd + 1e-9) return true;
    block("overall_cap", day);
    return false;
  };

  let reads = 0;
  let postsRead = 0;
  let replies = 0;
  let replyCarry = 0;
  let studioCarry = 0;
  let builds = 0;

  for (let day = 1; day <= DAYS; day++) {
    if (day === 1) {
      for (let i = 0; i < use.brainBuilds; i++) {
        const usd = limits.maxOwnPostSyncsPerMonth > 0 ? UNIT_COSTS.brainFromPosts : UNIT_COSTS.brainColdStart;
        if (builds >= limits.maxBrainBuildsPerMonth) block("brain", day);
        else if (fitsCap(usd, day)) {
          spent.brain += usd;
          builds++;
        }
      }
      for (let i = 0; i < use.ownPostSyncs; i++) {
        const usd = X_PRICING.userRead + Math.min(100, limits.maxInitialImportPosts) * X_PRICING.postRead;
        if (i >= limits.maxOwnPostSyncsPerMonth) block("own_post_sync", day);
        else if (fitsCap(usd, day)) spent.ownPostSync += usd;
      }
    }
    // Growth refreshes and strategist plans, spread evenly
    const refreshDue = use.growthRefreshesPerMonth > 0 && day % Math.max(1, Math.floor(DAYS / use.growthRefreshesPerMonth)) === 0;
    if (refreshDue) {
      if (reads + 21 > limits.monthlyXPostReads) block("x_reads", day);
      else if (fitsCap(UNIT_COSTS.growthRefresh, day)) {
        reads += 21;
        spent.xReads += UNIT_COSTS.growthRefresh;
      }
    }
    const strategyDue = use.strategiesPerMonth > 0 && day % Math.max(1, Math.floor(DAYS / use.strategiesPerMonth)) === 0;
    if (strategyDue && spent.scoring + UNIT_COSTS.strategy <= limits.monthlyScoringUsd && fitsCap(UNIT_COSTS.strategy, day)) spent.scoring += UNIT_COSTS.strategy;

    // Scans: each post read, then (most of them) scored; a post is read only if it can be scored
    const share = limits.dailyPacing ? accruedShare(day, DAYS) : 1;
    for (let i = 0; i < use.postsReadPerDay; i++) {
      const scoringUsd = UNIT_COSTS.scoredPost * UNIT_COSTS.scoredShare;
      if (reads + 1 > Math.floor(limits.monthlyXPostReads * share)) {
        block("x_reads", day);
        break;
      }
      if (spent.scoring + scoringUsd > limits.monthlyScoringUsd * share + 1e-9) {
        block("scoring", day);
        break;
      }
      if (!fitsCap(UNIT_COSTS.postRead + scoringUsd, day)) break;
      reads++;
      postsRead++;
      spent.xReads += UNIT_COSTS.postRead;
      spent.scoring += scoringUsd;
    }

    // Writing: replies and Studio share the writing budget
    replyCarry += use.repliesPerDay;
    while (replyCarry >= 1) {
      replyCarry -= 1;
      if (spent.writing + UNIT_COSTS.reply > limits.monthlyReplyUsd + 1e-9) block("writing", day);
      else if (fitsCap(UNIT_COSTS.reply, day)) {
        spent.writing += UNIT_COSTS.reply;
        replies++;
      }
    }
    studioCarry += use.studioActionsPerDay;
    while (studioCarry >= 1) {
      studioCarry -= 1;
      if (spent.writing + UNIT_COSTS.studioAction > limits.monthlyReplyUsd + 1e-9) block("writing", day);
      else if (fitsCap(UNIT_COSTS.studioAction, day)) spent.writing += UNIT_COSTS.studioAction;
    }

    // What can't fit any more this month (the cheapest unit of each kind)
    const scoredRead = UNIT_COSTS.postRead + UNIT_COSTS.scoredPost * UNIT_COSTS.scoredShare;
    if (spent.scoring + UNIT_COSTS.scoredPost * UNIT_COSTS.scoredShare > limits.monthlyScoringUsd + 1e-9) exhaustedOn.scoring ??= day;
    if (spent.writing + UNIT_COSTS.studioAction > limits.monthlyReplyUsd + 1e-9) exhaustedOn.writing ??= day;
    if (total() + Math.min(scoredRead, UNIT_COSTS.studioAction) > limits.monthlyApiCapUsd + 1e-9) exhaustedOn.overall_cap ??= day;
  }

  const round = (usd: number) => Math.round(usd * 1000) / 1000;
  return {
    plan,
    profile: profileName,
    spentUsd: {
      xReads: round(spent.xReads),
      scoring: round(spent.scoring),
      writing: round(spent.writing),
      brain: round(spent.brain),
      ownPostSync: round(spent.ownPostSync),
      total: round(total()),
    },
    capUsd: limits.monthlyApiCapUsd,
    firstBlocked,
    exhaustedOn,
    postsRead,
    postsWanted: use.postsReadPerDay * DAYS,
    replies,
    repliesWanted: Math.floor(use.repliesPerDay * DAYS),
  };
}
