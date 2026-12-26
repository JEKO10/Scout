import "server-only";

// Day 64: one paid Scout Brain build, shared by both builders (from posts and
// from onboarding answers). What counts and what doesn't:
//
// - A build counts against the plan only when its Brain was saved. Cut-off,
//   malformed and unanswered builds don't: the previous Brain stays as it was.
// - What OpenAI charged always counts: the spend ledger (lib/billing/spend)
//   reserves every request before it is sent and keeps the reservation when
//   the outcome is unknown, and ai_usage keeps the call's row.
// - Failed builds have their own bound (MAX_FAILED_BRAIN_BUILDS_PER_DAY), so
//   retrying is possible but never unlimited, on top of the monthly cap.
import OpenAI from "openai";
import type { ResponseUsage } from "openai/resources/responses/responses";

import { markBrainBuildFailed } from "@/db/queries/aiUsage";
import { getProfileById } from "@/db/queries/profiles";
import { outputOrNull } from "@/lib/ai/limits";
import type { ScoutBrainAnalysis } from "@/lib/ai/schemas/scoutBrain";
import { AiLimitError } from "@/lib/billing/limitError";
import { safeErrorMessage } from "@/lib/logging/safeError";
import { assertStillHeld, LEASE_SECONDS, withLease } from "@/services/ai/lease";
import { recordAiUsage } from "@/services/ai/usage";
import { assertBrainBuildAllowed, assertBrainInputChanged } from "@/services/billing/aiCaps";

/** A paid build that saved nothing. The message is safe to show. */
export class BrainBuildFailedError extends AiLimitError {
  constructor(reason: "cut_off" | "unusable" | "no_answer", hadBrain: boolean) {
    const what = {
      cut_off: "The AI's answer was cut off before it finished",
      unusable: "The AI's answer couldn't be used",
      no_answer: "The AI service didn't answer in time",
    }[reason];
    super(`${what}, so nothing was saved${hadBrain ? " and your current Scout Brain is unchanged" : ""}. This doesn't use one of your plan's builds. Try again.`);
    this.name = "BrainBuildFailedError";
  }
}

type BrainResponse = {
  model: string;
  usage?: ResponseUsage | null;
  status?: string | null;
  incomplete_details?: { reason?: string | null } | null;
  output_parsed: ScoutBrainAnalysis | null;
};

/** OpenAI turned the request down outright: nothing was generated or charged, so it isn't a failed build */
const refusedOutright = (error: unknown) =>
  error instanceof OpenAI.APIError && typeof error.status === "number" && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 409;

/**
 * Runs one build under the user's Brain lease: checks the allowance, sends
 * the request, and saves only a complete, valid analysis.
 */
export async function buildBrain<R>(
  profileId: string,
  inputHash: string,
  request: () => Promise<BrainResponse>,
  save: (analysis: ScoutBrainAnalysis, model: string) => Promise<R>,
): Promise<R> {
  // Day 47.1: one build per user at a time (two tabs, onboarding and Settings)
  return withLease(profileId, "brain_creation", "brain", LEASE_SECONDS.brain, async (lease) => {
    // Checked again now that nobody else is building: another request may have just finished
    const profile = await getProfileById(profileId);
    if (!profile) throw new Error(`Profile ${profileId} not found`);
    assertBrainInputChanged(profile, inputHash);
    await assertBrainBuildAllowed(profile);

    const failed = async (reason: "cut_off" | "unusable" | "no_answer", usageId: string | null) => {
      await markBrainBuildFailed(profileId, usageId);
      return new BrainBuildFailedError(reason, profile.voiceBrain !== null);
    };

    let response: BrainResponse;
    try {
      response = await request();
    } catch (error) {
      // A refusal (a cap, or OpenAI's own 4xx) cost nothing
      if (error instanceof AiLimitError || refusedOutright(error)) throw error;
      console.error("Scout Brain request failed", safeErrorMessage(error));
      // Timeouts, dropped connections and 5xx: unknown outcome, the reservation stays counted.
      // Anything else is the SDK failing to parse an answer that did arrive (and was charged).
      throw await failed(error instanceof OpenAI.APIError ? "no_answer" : "unusable", null);
    }
    const usageId = await recordAiUsage({ profileId, operation: "brain_creation" }, response);
    const analysis = outputOrNull(response, "brain_creation");
    if (!analysis) throw await failed(response.status === "incomplete" ? "cut_off" : "unusable", usageId);

    try {
      await assertStillHeld(lease);
      return await save(analysis, response.model);
    } catch (error) {
      // Paid for, not saved: it doesn't count as a build either
      await markBrainBuildFailed(profileId, usageId);
      throw error;
    }
  });
}
