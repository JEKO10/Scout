import "server-only";

import { addReplyRule, saveReplyPreferences } from "@/db/queries/profiles";
import type { Profile } from "@/db/schema";
import { leadScoutEnabled } from "@/lib/features";
import type { LearnedPreference } from "@/lib/inbox/types";
import type { LearnedItem, LearningProfile } from "@/lib/scout/learning";
import { normalizeReplyPreferences, REPLY_PREFERENCE_LIMITS } from "@/lib/scout/replyPreferences";
import { rejectLearnedItem } from "@/services/learning/refreshLearning";
import { applyExplicit, explicitPreferences, learnedPreferences, type PersonalizationProfile } from "@/services/personalization/personalization";

// Day 50: Settings "What Scout has learned": view, remove, correct. Reads
// stored records and writes the user's own choices; no AI, no X.

/** One learned conclusion as Settings shows it, from Home decisions or reply history */
export type SettingsLearnedItem = LearnedPreference & { source: "home" | "replies" };

/** A reply Learning Profile conclusion in the Settings shape */
function fromReplyLearning(learning: LearningProfile, overridden: Map<string, string>): SettingsLearnedItem[] {
  const item = (learned: LearnedItem, kind: LearnedPreference["kind"], label: string): SettingsLearnedItem => ({
    key: learned.key,
    kind,
    label,
    evidence: learned.evidence,
    confidence: learned.strength === "strong" ? "consistent" : "emerging",
    overriddenBy: overridden.get(learned.key),
    source: "replies",
  });
  return [
    ...(learning.preferredReplyLength ? [item(learning.preferredReplyLength, "writing", learning.preferredReplyLength.label)] : []),
    ...(learning.variantPreference ? [item(learning.variantPreference, "writing", learning.variantPreference.label)] : []),
    ...learning.stylePreferences.map((l) => item(l, "writing", `Replies: ${l.label.toLowerCase()}`)),
    ...learning.styleAvoidances.map((l) => item(l, "writing", `Replies without: ${l.label.toLowerCase()}`)),
    ...learning.preferredTopics.map((l) => item(l, "topic", `More of: ${l.topic}`)),
    ...learning.avoidedTopics.map((l) => item(l, "topic", `Less of: ${l.topic}`)),
  ];
}

/**
 * Everything Scout concluded about this user, applied or not: Home decisions
 * plus the reply Learning Profile. Read-only, no AI. Shown even while
 * personalization is off, so the user sees what would come back.
 */
export async function learnedForSettings(profile: PersonalizationProfile & Pick<Profile, "learningProfile">, now = new Date()): Promise<SettingsLearnedItem[]> {
  const home = await learnedPreferences(profile, now);
  const rejected = new Set([...(profile.learnedRejectedKeys ?? []), ...(profile.learningProfile?.rejectedKeys ?? [])]);
  const replies = profile.learningProfile
    ? fromReplyLearning(profile.learningProfile, applyExplicit(profile.learningProfile, explicitPreferences(profile)).overridden).filter((item) => !rejected.has(item.key))
    : [];
  // Day 79: what it learned about leads isn't used or shown while Lead Scout is off; it's back with it
  const shown = home.items.filter((item) => item.kind !== "lead" || leadScoutEnabled());
  return [...shown.map((item) => ({ ...item, source: "home" as const })), ...replies];
}

/** "That's wrong": removed now and never learned again, also after a reset */
export const forgetLearned = rejectLearnedItem;

export type Correction = { type: "rule"; text: string } | { type: "flip" };
export type CorrectResult = { ok: true; message: string } | { ok: false; message: string };

/**
 * "Correct it": the learned conclusion is removed and the user's own words
 * take its place. Writing: a standing rule. A topic: the opposite explicit
 * preference ("Less of: X" wrong → "I want X"). Explicit always wins later.
 */
export async function correctLearned(
  profile: PersonalizationProfile & Pick<Profile, "learningProfile">,
  key: string,
  correction: Correction,
): Promise<CorrectResult> {
  const item = (await learnedForSettings(profile)).find((candidate) => candidate.key === key);
  if (!item) return { ok: false, message: "That's no longer something Scout learned. Refresh the page." };

  if (correction.type === "rule") {
    if (item.kind !== "writing" && item.kind !== "content") return { ok: false, message: "Invalid request." };
    const added = await addReplyRule(profile.id, correction.text);
    if (!added) return { ok: false, message: "That rule is already there, or you have the maximum number of rules. Remove one first." };
    await forgetLearned(profile.id, key);
    return { ok: true, message: "Saved as your own rule. Scout follows it from the next draft you ask for." };
  }

  if (item.kind !== "topic") return { ok: false, message: "Invalid request." };
  const topic = item.label.replace(/^(More|Less) of: /, "");
  const prefs = normalizeReplyPreferences(profile.replyPreferences);
  const list = item.label.startsWith("Less of: ") ? "want" : "avoid";
  if (prefs[list].length >= REPLY_PREFERENCE_LIMITS.items) {
    return { ok: false, message: `You already have ${REPLY_PREFERENCE_LIMITS.items} topics there. Remove one in Reply preferences first.` };
  }
  // The opposite list loses it, so the user's two lists never disagree
  const other = list === "want" ? "avoid" : "want";
  await saveReplyPreferences(
    profile.id,
    normalizeReplyPreferences({ [list]: [...prefs[list], topic], [other]: prefs[other].filter((t) => t.toLowerCase() !== topic.toLowerCase()) }),
  );
  await forgetLearned(profile.id, key);
  return { ok: true, message: list === "want" ? `Saved: you want "${topic}".` : `Saved: you'd rather avoid "${topic}".` };
}
