import "server-only";

import { learningSignals } from "@/db/queries/inbox";
import type { Profile } from "@/db/schema";
import { styleLearningEnabled } from "@/lib/features";
import { type InboxSignal, LEARNING, learnPreferences, preferenceGuidance } from "@/lib/inbox/learning";
import { type InboxPreferences, NO_PREFERENCES } from "@/lib/inbox/types";
import { type ExplicitPreferences, replyLearningDimension, ruleCovering, topicConflict } from "@/lib/personalization/explicit";
import { duringPause } from "@/lib/personalization/pauses";
import type { LearnedItem, LearningProfile } from "@/lib/scout/learning";
import { normalizeReplyPreferences } from "@/lib/scout/replyPreferences";

// Day 50 Personalization 2.0: one place every engine asks "what did this
// user teach Scout?". Reads stored records only: no AI, no X, nothing
// written. The Scout Brain stays who the user is; this is a small, bounded
// layer of what their behavior shows, always below their own words.

export type PersonalizationProfile = Pick<
  Profile,
  "id" | "inboxLearningResetAt" | "personalizationEnabled" | "learnedRejectedKeys" | "learningPauses" | "replyRules" | "replyPreferences" | "avoidTopics"
>;

/** What the user said themselves: their rules, wanted and avoided topics */
export function explicitPreferences(profile: Pick<Profile, "replyRules" | "replyPreferences" | "avoidTopics">): ExplicitPreferences {
  const prefs = normalizeReplyPreferences(profile.replyPreferences);
  const onboardingAvoid = (profile.avoidTopics ?? "")
    .split(/[,\n;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  return { rules: profile.replyRules ?? [], want: prefs.want, avoid: [...prefs.avoid, ...onboardingAvoid] };
}

/**
 * Everything learned from Inbox behavior, whether or not it's applied:
 * what Settings shows. Signals before the user's reset, older than the
 * learning window, or from a period personalization was off are not used.
 */
export async function learnedPreferences(profile: PersonalizationProfile, now = new Date()): Promise<InboxPreferences> {
  const windowStart = new Date(now.getTime() - LEARNING.windowDays * 86_400_000);
  const since = profile.inboxLearningResetAt && profile.inboxLearningResetAt > windowStart ? profile.inboxLearningResetAt : windowStart;
  const { decisions, revisions } = await learningSignals(profile.id, since);
  const signals: InboxSignal[] = [
    ...decisions.map((d) => ({
      kind: "decision" as const,
      itemType: d.itemType,
      decision: d.decision,
      reason: d.reason,
      topic: d.meta?.topic ?? null,
      goal: d.meta?.goal ?? null,
      originalLength: d.meta?.originalLength ?? null,
      finalLength: d.meta?.finalLength ?? null,
      patterns: d.meta?.patterns ?? null,
      kept: d.meta?.kept ?? null,
      traits: d.meta?.traits ?? null,
      // A reason added later belongs to the decision's own time
      at: d.createdAt,
    })),
    ...revisions.map((r) => ({ kind: "revision" as const, instruction: r.instruction, outcome: r.outcome, at: r.createdAt })),
  ];
  // Nothing done while personalization was off is a signal, also after it's back on
  const learnable = signals.filter((signal) => !duringPause(signal.at, profile.learningPauses, now));
  return learnPreferences(learnable, { now, rejected: new Set(profile.learnedRejectedKeys ?? []), explicit: explicitPreferences(profile), style: styleLearningEnabled() });
}

/** What the engines apply: nothing learned when the user turned personalization off */
export async function appliedPreferences(profile: PersonalizationProfile, now = new Date()): Promise<InboxPreferences> {
  if (!profile.personalizationEnabled) return NO_PREFERENCES;
  return learnedPreferences(profile, now);
}

/** Prompt lines for a generation the user started (empty when off or nothing is learned) */
export async function writingGuidance(profile: PersonalizationProfile): Promise<string[]> {
  return preferenceGuidance(await appliedPreferences(profile));
}

/**
 * A reply Learning Profile with every conclusion the user's own words cover
 * taken out (their rule on emoji beats an emoji habit Scout noticed), plus
 * what was taken out and by which rule, for Settings.
 */
export function applyExplicit(learning: LearningProfile, explicit: ExplicitPreferences): { learning: LearningProfile; overridden: Map<string, string> } {
  const overridden = new Map<string, string>();
  const writing = (item: LearnedItem) => {
    const dimension = replyLearningDimension(item.key);
    const rule = dimension ? ruleCovering(dimension, explicit.rules) : null;
    if (rule) overridden.set(item.key, rule);
    return !rule;
  };
  const topic = (list: string[]) => (item: LearnedItem & { topic: string }) => {
    const match = topicConflict(item.topic, list);
    if (match) overridden.set(item.key, match);
    return !match;
  };
  return {
    learning: {
      ...learning,
      preferredReplyLength: learning.preferredReplyLength && writing(learning.preferredReplyLength) ? learning.preferredReplyLength : null,
      stylePreferences: learning.stylePreferences.filter(writing),
      styleAvoidances: learning.styleAvoidances.filter(writing),
      preferredTopics: learning.preferredTopics.filter(topic(explicit.avoid)),
      avoidedTopics: learning.avoidedTopics.filter(topic(explicit.want)),
    },
    overridden,
  };
}
