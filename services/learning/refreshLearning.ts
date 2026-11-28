import "server-only";

import { rejectLearnedKey } from "@/db/queries/inbox";
import { getProfileById, saveLearningProfile } from "@/db/queries/profiles";
import { duringPause } from "@/lib/personalization/pauses";
import type { LearningProfile } from "@/lib/scout/learning";
import { buildUserMemory, type UserMemory } from "@/services/memory/buildUserMemory";
import { applyExplicit, explicitPreferences } from "@/services/personalization/personalization";

import { learnFromHistory, shouldRelearn } from "./learnFromHistory";

/** A learning profile without the conclusions the user removed */
export function withoutRejected(learning: LearningProfile, rejected: ReadonlySet<string>): LearningProfile {
  if (rejected.size === 0) return learning;
  const keep = <T extends { key: string }>(items: T[]) => items.filter((item) => !rejected.has(item.key));
  return {
    ...learning,
    preferredReplyLength: learning.preferredReplyLength && !rejected.has(learning.preferredReplyLength.key) ? learning.preferredReplyLength : null,
    variantPreference: learning.variantPreference && !rejected.has(learning.variantPreference.key) ? learning.variantPreference : null,
    stylePreferences: keep(learning.stylePreferences),
    styleAvoidances: keep(learning.styleAvoidances),
    preferredTopics: keep(learning.preferredTopics),
    avoidedTopics: keep(learning.avoidedTopics),
    overusedAngles: keep(learning.overusedAngles),
    preferredAccounts: keep(learning.preferredAccounts),
    rejectedKeys: [...new Set([...learning.rejectedKeys, ...rejected])],
  };
}

/**
 * Current Memory plus the Learning Profile, re-learned only when ~10 new
 * interactions have happened since the last update (or when forced by the
 * user's "Update learning"). Not after every click: preferences change slowly.
 *
 * Day 50: with personalization off, nothing learned is returned and nothing
 * is re-learned (Memory itself, what happened, is still returned: it keeps
 * Scout from replying to the same person too often). After a reset, only
 * what happened since counts; what happened while it was off never counts.
 */
export async function refreshLearning(
  profileId: string,
  { force = false }: { force?: boolean } = {},
): Promise<{
  memory: UserMemory;
  learning: LearningProfile | null;
  /** Real edits the Reply Engine may imitate: none while off, none from a pause or from before a reset */
  editExamples: UserMemory["editExamples"];
  updated: boolean;
  paused: boolean;
}> {
  const [profile, memory] = await Promise.all([getProfileById(profileId), buildUserMemory(profileId)]);
  if (!profile || !profile.personalizationEnabled) return { memory, learning: null, editExamples: [], updated: false, paused: Boolean(profile) };

  const rejected = new Set([...(profile.learningProfile?.rejectedKeys ?? []), ...(profile.learnedRejectedKeys ?? [])]);
  const reset = profile.inboxLearningResetAt;
  // What happened while personalization was off is never learned from
  const pauses = profile.learningPauses ?? [];
  const learningMemory =
    reset || pauses.length ? await buildUserMemory(profileId, { since: reset, exclude: (at) => duringPause(at, pauses) }) : memory;
  const current = profile.learningProfile ?? null;

  // What the engines get: without removed conclusions, and the user's own words win over habits
  const applied = (learning: LearningProfile) => applyExplicit(withoutRejected(learning, rejected), explicitPreferences(profile)).learning;

  if (!force && !shouldRelearn(learningMemory, current)) {
    return { memory, learning: current && applied(current), editExamples: learningMemory.editExamples, updated: false, paused: false };
  }
  const learning = learnFromHistory(learningMemory, { rejectedKeys: [...rejected] }, new Date());
  await saveLearningProfile(profileId, learning);
  return { memory, learning: applied(learning), editExamples: learningMemory.editExamples, updated: true, paused: false };
}

/**
 * "That's wrong": drop a conclusion now and never learn it again. Day 50:
 * also kept on the profile, so it holds after a reset.
 */
export async function rejectLearnedItem(profileId: string, key: string): Promise<void> {
  await rejectLearnedKey(profileId, key);
  const profile = await getProfileById(profileId);
  const current = profile?.learningProfile;
  if (!current) return;
  await saveLearningProfile(profileId, withoutRejected(current, new Set([key])));
}
