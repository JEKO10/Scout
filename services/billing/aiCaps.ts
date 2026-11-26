import "server-only";

// Day 47: the two AI workflows that had no limit at all. Scout Brain builds
// (posts or cold start) and Brain eval runs were recorded in ai_usage but
// neither checked nor counted against anything, so "Re-analyze" or a long
// eval list could be repeated without bound. Both are now capped per
// calendar month (UTC), counted from the ai_usage rows that already exist:
// no new table, no migration. The count check isn't atomic, so two
// simultaneous requests can each pass at the last free build; the overshoot
// is bounded by how many requests one user sends at the same moment (see
// the Day 43 lease proposal for the atomic version).
import { createHash } from "node:crypto";

import { getAiCostByOperation } from "@/db/queries/aiUsage";
import type { Profile } from "@/db/schema";
import { AiLimitError } from "@/lib/billing/limitError";
import { effectiveLimits } from "@/lib/billing/plans";
import { currentPeriodStart } from "@/services/billing/budget";

export { AiLimitError };

/** Test posts one eval run sends to the model (two calls each) */
export const MAX_EVAL_CASES_PER_RUN = 20;

async function callsThisMonth(profileId: string, operation: "brain_creation" | "brain_eval", now: Date): Promise<number> {
  const rows = await getAiCostByOperation(profileId, currentPeriodStart(now));
  return rows.find((row) => row.operation === operation)?.calls ?? 0;
}

/** Throws before the AI call when the month's Brain builds are used */
export async function assertBrainBuildAllowed(profile: Pick<Profile, "id" | "plan" | "usageLimitOverrides">, now = new Date()): Promise<void> {
  const max = effectiveLimits(profile.plan, profile.usageLimitOverrides).maxBrainBuildsPerMonth;
  if ((await callsThisMonth(profile.id, "brain_creation", now)) >= max) {
    throw new AiLimitError(`Your Scout Brain was rebuilt ${max} times this month, your plan's limit. Edit it by hand in Settings; rebuilding opens again next month.`);
  }
}

/**
 * How many test posts this eval run may send (two calls each), within the
 * plan's monthly eval allowance (that many full runs of
 * MAX_EVAL_CASES_PER_RUN). Throws when nothing is left.
 */
export async function evalCasesAllowed(profile: Pick<Profile, "id" | "plan" | "usageLimitOverrides">, now = new Date()): Promise<number> {
  const runs = effectiveLimits(profile.plan, profile.usageLimitOverrides).maxBrainEvalRunsPerMonth;
  if (runs <= 0) throw new AiLimitError("Brain eval isn't included in your plan.");
  const left = runs * 2 * MAX_EVAL_CASES_PER_RUN - (await callsThisMonth(profile.id, "brain_eval", now));
  const cases = Math.min(MAX_EVAL_CASES_PER_RUN, Math.floor(left / 2));
  if (cases <= 0) throw new AiLimitError("This month's Brain eval allowance is used. It opens again next month.");
  return cases;
}

/** Day 47.1: what a Brain build would send, as a fingerprint */
export function brainInputHash(parts: { model: string; instructions: string; input: string; maxOutputTokens: number }): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export const BRAIN_UNCHANGED_MESSAGE =
  "Your Scout Brain is already built from exactly this information, so rebuilding would cost the same and change nothing. Edit it in Settings, or rebuild after new posts or new answers.";

/** Throws before the AI call when nothing the Brain learns from changed since the last build */
export function assertBrainInputChanged(profile: Pick<Profile, "voiceBrain">, hash: string): void {
  if (profile.voiceBrain?.inputHash === hash) throw new AiLimitError(BRAIN_UNCHANGED_MESSAGE);
}
