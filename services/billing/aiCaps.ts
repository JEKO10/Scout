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

import { countBrainBuilds, getAiCostByOperation } from "@/db/queries/aiUsage";
import type { Profile } from "@/db/schema";
import { AiLimitError } from "@/lib/billing/limitError";
import { effectiveLimits } from "@/lib/billing/plans";
import { currentPeriodStart } from "@/services/billing/budget";

export { AiLimitError };

/** Test posts one eval run sends to the model (two calls each) */
export const MAX_EVAL_CASES_PER_RUN = 20;

async function callsThisMonth(profileId: string, operation: "brain_eval", now: Date): Promise<number> {
  const rows = await getAiCostByOperation(profileId, currentPeriodStart(now));
  return rows.find((row) => row.operation === operation)?.calls ?? 0;
}

/** Day 64: paid builds that may fail in 24 hours before the user has to wait */
export const MAX_FAILED_BRAIN_BUILDS_PER_DAY = 3;

/**
 * Throws before the AI call when the month's Brain builds are used. Day 64:
 * only builds whose Brain was saved count; failed ones are bounded on their
 * own. A user without a Brain never had a build saved, whatever was
 * recorded (a crash between the answer and saving it, or a cut-off build
 * from before Day 64), so those count as failures: onboarding can't stay
 * blocked by them.
 */
export async function assertBrainBuildAllowed(profile: Pick<Profile, "id" | "plan" | "usageLimitOverrides" | "voiceBrain">, now = new Date()): Promise<void> {
  const max = effectiveLimits(profile.plan, profile.usageLimitOverrides).maxBrainBuildsPerMonth;
  const dayAgo = new Date(now.getTime() - 24 * 3_600_000);
  const { saved, failed } = await countBrainBuilds(profile.id, currentPeriodStart(now), dayAgo);
  const unsaved = profile.voiceBrain === null ? (await countBrainBuilds(profile.id, dayAgo, dayAgo)).saved : 0;
  if (failed + unsaved >= MAX_FAILED_BRAIN_BUILDS_PER_DAY) {
    throw new AiLimitError(
      `Building your Scout Brain didn't work ${MAX_FAILED_BRAIN_BUILDS_PER_DAY} times in the last 24 hours, so Scout is pausing to protect your allowance. None of them used a build from your plan: your answers are kept, and you can try again tomorrow.`,
    );
  }
  if (profile.voiceBrain !== null && saved >= max) {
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
