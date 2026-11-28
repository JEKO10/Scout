"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { resetInboxLearning, setPersonalization } from "@/db/queries/inbox";
import { requireProfile } from "@/lib/auth/session";
import { track } from "@/services/analytics/track";
import { correctLearned, forgetLearned } from "@/services/personalization/settings";

// Day 50: Settings "What Scout has learned". Every action is the signed-in
// user's own profile (requireProfile); nothing here calls AI or X.

export type PersonalizationResult = { ok: boolean; message?: string };

const keySchema = z.string().min(1).max(200);

/** Behavioral personalization on or off. The user's own rules apply either way. */
export async function setPersonalizationAction(enabled: unknown): Promise<PersonalizationResult> {
  const { profile } = await requireProfile();
  const parsed = z.boolean().safeParse(enabled);
  if (!parsed.success) return { ok: false, message: "Invalid request." };
  await setPersonalization(profile.id, parsed.data);
  // No preference content, only the switch
  await track("personalization_toggled", { profileId: profile.id, props: { enabled: parsed.data } });
  refresh();
  return { ok: true };
}

/** "Remove": Scout drops this conclusion and doesn't learn it again */
export async function forgetLearnedAction(key: unknown): Promise<PersonalizationResult> {
  const { profile } = await requireProfile();
  const parsed = keySchema.safeParse(key);
  if (!parsed.success) return { ok: false, message: "Invalid request." };
  await forgetLearned(profile.id, parsed.data);
  refresh();
  return { ok: true };
}

const correctionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("rule"), text: z.string().trim().min(2, "Write how it should be.").max(300, "Keep it under 300 characters.") }),
  z.object({ type: z.literal("flip") }),
]);

/** "Correct": the conclusion is replaced by the user's own rule or topic preference */
export async function correctLearnedAction(key: unknown, correction: unknown): Promise<PersonalizationResult> {
  const { profile } = await requireProfile();
  const parsedKey = keySchema.safeParse(key);
  const parsed = correctionSchema.safeParse(correction);
  if (!parsedKey.success) return { ok: false, message: "Invalid request." };
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid request." };
  const result = await correctLearned(profile, parsedKey.data, parsed.data);
  if (result.ok) refresh();
  return result;
}

/**
 * "Reset": everything learned is forgotten and learning starts again from
 * now. The Scout Brain, goals, business, rules, preferences and content stay.
 */
export async function resetLearningAction(): Promise<PersonalizationResult> {
  const { profile } = await requireProfile();
  await resetInboxLearning(profile.id);
  refresh();
  return { ok: true };
}
