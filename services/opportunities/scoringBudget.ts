import "server-only";

// Day 64: can a scan's posts be scored with what's left right now? Asked
// before X is paid for posts, and again right before scoring (a scan's own X
// reads, another tab or another user may have used it up in between). It
// only plans: nothing is promised or held here. The request itself is still
// reserved atomically when it is sent (lib/ai/client, lib/billing/spend).
import { dailyAiSpendMicros, userSpendMicros } from "@/db/queries/apiSpend";
import type { Profile } from "@/db/schema";
import { costCeilingUsd } from "@/lib/ai/ceiling";
import { MAX_OUTPUT_TOKENS } from "@/lib/ai/limits";
import { effectiveLimits } from "@/lib/billing/plans";
import { dailyAiCapMicros, dayKey, fromMicros, monthKey } from "@/lib/billing/spend";
import type { BudgetExhausted } from "@/lib/scout/types";
import { X_PRICING } from "@/lib/x/pricing";
import { scanBlockedBy, scoringAllowance, type UsageBudget } from "@/services/billing/budget";
import { resolveScoutBrain } from "@/services/scout-brain/resolveBrain";

import { brainForRanking, buildJudgmentRequest, type RankingBrain, type ScoringStage } from "./scoreOpportunity";
import { getScoringStrategy } from "./scoringStrategy";

/**
 * Bytes one candidate adds to the request: the post, what it quotes, three of
 * the user's posts (280 characters each) and JSON around them. Ordinary
 * posts stay well under it; a batch of unusually long ones may still be
 * refused when it is sent, and waits for the next scan.
 */
const CANDIDATE_BYTES = 3_000;

/** The least a watched account's page can reserve: X's minimum of 5 posts, each possibly with the post it quotes */
const SMALLEST_X_READ_USD = 5 * 2 * X_PRICING.postRead;

/**
 * A smaller batch's output cap, used only when a full batch doesn't fit what
 * is left: 10 posts were measured at 2,953 output tokens at most, reasoning
 * (up to 1,728) included, so this leaves about twice what a batch needs.
 */
export function outputCapFor(batchSize: number, fullBatch: number): number {
  return batchSize >= fullBatch ? MAX_OUTPUT_TOKENS.scoring : Math.min(MAX_OUTPUT_TOKENS.scoring, 2_000 + 600 * batchSize);
}

export type ScoringBatch = { size: number; maxOutputTokens: number; ceilingUsd: number };

/** The largest batch (up to `wanted` posts) whose worst case fits `availableUsd`; null when not even one post does */
export function affordableBatch(stage: ScoringStage, brain: RankingBrain, wanted: number, availableUsd: number): ScoringBatch | null {
  const empty = JSON.stringify(buildJudgmentRequest(stage, brain, []));
  const ceiling = (size: number, maxOutputTokens: number) => costCeilingUsd(stage.model, [empty, " ".repeat(size * CANDIDATE_BYTES)], maxOutputTokens);
  const most = Math.min(wanted, stage.batchSize);
  // Everything wanted at the usual output cap: nothing needs to change
  const usual = ceiling(most, MAX_OUTPUT_TOKENS.scoring);
  if (most > 0 && usual !== null && usual <= availableUsd) return { size: stage.batchSize, maxOutputTokens: MAX_OUTPUT_TOKENS.scoring, ceilingUsd: usual };
  for (let size = most; size > 0; size--) {
    const maxOutputTokens = outputCapFor(size, stage.batchSize);
    const usd = ceiling(size, maxOutputTokens);
    if (usd !== null && usd <= availableUsd) return { size, maxOutputTokens, ceilingUsd: usd };
  }
  return null;
}

/** What one more AI request may reserve now: the user's month and Scout's day, whichever is less */
export async function aiUsdLeft(profile: Pick<Profile, "id" | "plan" | "usageLimitOverrides">, now = new Date()): Promise<{ userUsd: number; dailyUsd: number }> {
  const cap = dailyAiCapMicros();
  const [user, daily] = await Promise.all([userSpendMicros(profile.id, monthKey(now)), cap === null ? 0 : dailyAiSpendMicros(dayKey(now))]);
  return {
    userUsd: Math.max(0, effectiveLimits(profile.plan, profile.usageLimitOverrides).monthlyApiCapUsd - fromMicros(user)),
    // Not configured: every OpenAI request is refused
    dailyUsd: cap === null ? 0 : Math.max(0, fromMicros(cap - daily)),
  };
}

export type ScanPlan =
  | { ok: false; reason: BudgetExhausted }
  | {
      ok: true;
      /** Posts this scan may score */
      candidates: number;
      /** USD of the user's month X may use, with one scoring batch kept free */
      xUsd: number;
    };

/**
 * Whether a scan is worth starting. A user without a Scout Brain can't have
 * anything scored at all; that scan is left to say so itself (rankCandidates)
 * but gets no money for X.
 */
export async function planScan(profile: Profile, budget: UsageBudget, now = new Date()): Promise<ScanPlan> {
  const blocked = scanBlockedBy(budget);
  if (blocked) return { ok: false, reason: blocked };
  const candidates = scoringAllowance(budget);
  // Some budget is left, but less than one post costs
  if (candidates <= 0) return { ok: false, reason: budget.monthRemaining.scoringUsd < budget.scoringUsdPerCandidate ? "scoring" : "scoring_today" };

  const brain = resolveScoutBrain(profile);
  if (!brain) return { ok: true, candidates, xUsd: 0 };
  const { userUsd, dailyUsd } = await aiUsdLeft(profile, now);
  const stage = getScoringStrategy().primary;
  const ranking = brainForRanking(brain);
  if (!affordableBatch(stage, ranking, candidates, dailyUsd)) return { ok: false, reason: "ai_today" };
  const batch = affordableBatch(stage, ranking, candidates, userUsd);
  if (!batch) return { ok: false, reason: "api_cap" };
  // Day 87b: the usual output cap would leave X less than one page, so the scan would read nothing.
  // The smaller cap (outputCapFor) is kept free instead, if every post wanted still fits in one batch
  const tight = userUsd - batch.ceilingUsd < SMALLEST_X_READ_USD ? affordableBatch(stage, ranking, candidates, userUsd - SMALLEST_X_READ_USD) : null;
  const kept = tight && tight.size >= Math.min(candidates, stage.batchSize) ? tight : batch;
  return { ok: true, candidates, xUsd: userUsd - kept.ceilingUsd };
}

/** Why a scan can't start now, for the pages that say so; null when it can */
export async function scanBlockedNow(profile: Profile, budget: UsageBudget): Promise<BudgetExhausted | null> {
  const plan = await planScan(profile, budget);
  return plan.ok ? null : plan.reason;
}
