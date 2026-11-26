import "server-only";

import { zodTextFormat } from "openai/helpers/zod";

import { getRecentPostsForProfile } from "@/db/queries/posts";
import { getProfileById, updateProfileBrain } from "@/db/queries/profiles";
import { AI_MODELS, getOpenAI } from "@/lib/ai/client";
import { MAX_OUTPUT_TOKENS, outputOrNull } from "@/lib/ai/limits";
import {
  type ScoutBrainAnalysis,
  scoutBrainAnalysisSchema,
} from "@/lib/ai/schemas/scoutBrain";
import { effectiveLimits } from "@/lib/billing/plans";
import { assertStillHeld, LEASE_SECONDS, withLease } from "@/services/ai/lease";
import { recordAiUsage } from "@/services/ai/usage";
import { assertBrainBuildAllowed, assertBrainInputChanged, brainInputHash } from "@/services/billing/aiCaps";

import { splitHoldout } from "./holdout";
import { measureVoice, phraseFrequency } from "./measureVoice";
import {
  buildScoutBrainInput,
  hasTextBeyondLinks,
  SCOUT_BRAIN_INSTRUCTIONS,
} from "./prompt";

const ANALYSIS_POST_LIMIT = 100;
export const MIN_POSTS_FOR_ANALYSIS = 5;

export type AnalyzeUserResult =
  | { status: "not_enough_posts"; postCount: number }
  | { status: "analyzed"; postCount: number; holdoutCount: number };

/**
 * profile + recent X posts → OpenAI structured output → Zod → profile brains.
 * Re-running replaces the AI analysis but keeps the user's edits.
 */
export async function analyzeUser(
  profileId: string,
): Promise<AnalyzeUserResult> {
  const [profile, recentPosts] = await Promise.all([
    getProfileById(profileId),
    getRecentPostsForProfile(profileId, ANALYSIS_POST_LIMIT),
  ]);
  if (!profile) throw new Error(`Profile ${profileId} not found`);

  // Day 47.1: the plan's post count bounds the input (and so the build's cost)
  const postLimit = effectiveLimits(profile.plan, profile.usageLimitOverrides).maxBrainAnalysisPosts;
  const { training, holdout } = splitHoldout(
    recentPosts.filter((post) => hasTextBeyondLinks(post.content)).slice(0, postLimit),
  );

  if (training.length < MIN_POSTS_FOR_ANALYSIS) {
    return { status: "not_enough_posts", postCount: training.length };
  }
  // Holdout posts never reach the model; evals compare against them later
  const input = buildScoutBrainInput(profile, training);
  // Day 47.1: the same inputs would buy the same Brain again: refused for free
  const inputHash = brainInputHash({ model: AI_MODELS.brain, instructions: SCOUT_BRAIN_INSTRUCTIONS, input, maxOutputTokens: MAX_OUTPUT_TOKENS.brain });
  assertBrainInputChanged(profile, inputHash);
  // Day 47: the plan's monthly Brain builds, checked before the call
  await assertBrainBuildAllowed(profile);

  // Day 47.1: one build per user at a time (two tabs, onboarding and Settings)
  return withLease(profileId, "brain_creation", "brain", LEASE_SECONDS.brain, async (lease) => {
    const response = await getOpenAI(profileId).responses.parse({
      model: AI_MODELS.brain,
      instructions: SCOUT_BRAIN_INSTRUCTIONS,
      input,
      max_output_tokens: MAX_OUTPUT_TOKENS.brain,
      text: { format: zodTextFormat(scoutBrainAnalysisSchema, "scout_brain") },
  });

  // zodTextFormat already validated the JSON against the schema
  await recordAiUsage({ profileId, operation: "brain_creation" }, response);
  // An incomplete (cut-off) analysis is never saved: the previous Brain stays
  const analysis = outputOrNull(response, "brain_creation");
  if (!analysis) {
    throw new Error("OpenAI returned no structured Scout Brain output.");
  }

  // The model picks the phrases; code counts how often they're really used
  analysis.voice.signaturePhrases = analysis.voice.signaturePhrases.map(
    ({ phrase }) => ({ phrase, frequency: phraseFrequency(phrase, training) }),
  );

  const knownPostIds = new Set(training.map((post) => post.platformPostId));
  await assertStillHeld(lease);
  await updateProfileBrain(profileId, {
    analysis: dropUnknownPostIds(analysis, knownPostIds),
    measured: measureVoice(training),
    postCount: training.length,
    holdoutPostIds: holdout.map((post) => post.platformPostId),
    model: response.model,
    inputHash,
  });

  return {
    status: "analyzed" as const,
    postCount: training.length,
    holdoutCount: holdout.length,
  };
  });
}

/** The model can hallucinate IDs; keep only ones that were actually sent. */
function dropUnknownPostIds(
  analysis: ScoutBrainAnalysis,
  known: Set<string>,
): ScoutBrainAnalysis {
  const keep = (ids: string[]) => ids.filter((id) => known.has(id)).slice(0, 5);

  return {
    ...analysis,
    voice: {
      ...analysis.voice,
      examplePostIds: keep(analysis.voice.examplePostIds),
    },
    interests: {
      ...analysis.interests,
      topics: analysis.interests.topics.map((topic) => ({
        ...topic,
        examplePostIds: keep(topic.examplePostIds),
      })),
      opinions: analysis.interests.opinions.map((opinion) => ({
        ...opinion,
        examplePostIds: keep(opinion.examplePostIds),
      })),
    },
  };
}
