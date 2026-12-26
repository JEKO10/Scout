"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import OpenAI from "openai";
import { z } from "zod";

import { getProfileById, updateProfileByUserId, updateProfileXHandle } from "@/db/queries/profiles";
import { replaceOnboardingSamples } from "@/db/queries/voiceSamples";
import { getXConnection } from "@/db/queries/xConnections";
import { requireProfile } from "@/lib/auth/session";
import { safeErrorMessage } from "@/lib/logging/safeError";
import { afterAnswersHref, answersChanged, canComplete } from "@/lib/onboarding/progress";
import { isXOAuthEnabled } from "@/lib/x/oauth";
import {
  onboardingFieldNames,
  onboardingSchema,
  xHandleSchema,
} from "@/schemas/onboarding";
import { track } from "@/services/analytics/track";
import { AiLimitError } from "@/services/billing/aiCaps";
import { ownPostSyncMessage } from "@/services/growth/collect";
import { getOnboardingFacts } from "@/services/onboarding/facts";
import { analyzeUser } from "@/services/scout-brain/analyzeUser";
import { buildColdStartBrain } from "@/services/scout-brain/buildColdStartBrain";
import { resolveScoutBrain } from "@/services/scout-brain/resolveBrain";
import { TOO_MANY, withinUserLimit } from "@/services/security/userLimits";
import { addWatchlistAccount } from "@/services/watchlist/addAccount";
import { importOwnPosts } from "@/services/x/importOwnPosts";
import { syncXAccount } from "@/services/x/syncAccount";

import type { ProfileFormState } from "./profile";

export type OnboardingMode = "posts" | "scratch";

const modeSchema = z.enum(["posts", "scratch"]);

export type ConnectState = { status: "idle" | "success" | "error"; message?: string };

/** Step 1: enter a handle and pull the user's posts, to see which path fits. */
export async function connectXHandleAction(
  _prev: ConnectState,
  formData: FormData,
): Promise<ConnectState> {
  const { profile } = await requireProfile();
  const handle = xHandleSchema.safeParse(String(formData.get("handle") ?? ""));
  if (!handle.success) {
    return { status: "error", message: handle.error.issues[0]?.message };
  }

  // Day 42: with X sign-in available, Scout pays to read only an account the
  // user proved is theirs. Checked before anything is saved or sent to X.
  if (isXOAuthEnabled()) {
    const connection = await getXConnection(profile.id);
    const verified =
      connection?.status === "active" && connection.handle.toLowerCase() === handle.data.toLowerCase();
    if (!verified) {
      return {
        status: "error",
        message: "Connect X first so Scout knows the account is yours. Or import a CSV, or start from scratch.",
      };
    }
  }

  // Saved first: a CSV import can still use the handle if X can't be reached
  await updateProfileXHandle(profile.id, handle.data);
  try {
    const result = await syncXAccount(profile.id);
    if (result.status === "not_verified") {
      return { status: "error", message: "Connect X first so Scout knows the account is yours." };
    }
    if (result.status === "budget") {
      return {
        status: "error",
        message: "Your plan's X reads for this month can't cover reading your posts right now. Import a CSV or start from scratch.",
      };
    }
    if (result.status === "cooldown") {
      return {
        status: "error",
        message: "Scout already read your posts from X today. Import a CSV, start from scratch, or try again tomorrow.",
      };
    }
    // Day 47.1: the plan's paid own-post reads (Free: none)
    if (result.status === "plan_limit") return { status: "error", message: `${ownPostSyncMessage(result.max)} Or import a CSV.` };
    if (result.status !== "synced") {
      return { status: "error", message: `We couldn't find @${handle.data} on X.` };
    }
    refresh();
    return { status: "success", message: `Found ${result.postCount} posts by @${result.account.handle}.` };
  } catch (error) {
    if (error instanceof AiLimitError) return { status: "error", message: error.message };
    console.error("Onboarding X sync failed", safeErrorMessage(error));
    return {
      status: "error",
      message:
        "We can't reach X right now. Import a CSV export of your posts below, or start from scratch.",
    };
  }
}

// Server Actions accept 1 MB bodies by default; that is hundreds of posts
const MAX_IMPORT_BYTES = 1024 * 1024;

/** Step 1 without X: the user's own posts from a CSV export. */
export async function importOwnPostsAction(
  _prev: ConnectState,
  formData: FormData,
): Promise<ConnectState> {
  const { profile } = await requireProfile();
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return { status: "error", message: "Choose a CSV export of your posts." };
  }
  if (file.size > MAX_IMPORT_BYTES) {
    return { status: "error", message: "That file is too large (max 1 MB)." };
  }
  if (!(await withinUserLimit("csv_import", profile.id))) return { status: "error", message: TOO_MANY };

  try {
    const result = await importOwnPosts(profile.id, await file.text());
    if (result.status === "no_posts") {
      return { status: "error", message: "No posts found in that file." };
    }
    if (result.status === "wrong_author") {
      return {
        status: "error",
        message: `This export is by @${result.found}, but your handle is @${result.handle}.`,
      };
    }
    refresh();
    return { status: "success", message: `Imported ${result.postCount} posts by @${result.handle}.` };
  } catch (error) {
    console.error("Own posts import failed", safeErrorMessage(error));
    return { status: "error", message: "Couldn't read that CSV. Is it a TwExtract export?" };
  }
}

/** Step 2: the guided questions. Both modes answer them (goals come from here). */
export async function saveOnboardingAnswersAction(
  mode: OnboardingMode,
  _prev: ProfileFormState,
  formData: FormData,
): Promise<ProfileFormState> {
  const { user, profile } = await requireProfile();
  const result = onboardingSchema.safeParse(
    Object.fromEntries(
      onboardingFieldNames.map((field) => [field, String(formData.get(field) ?? "")]),
    ),
  );
  if (!result.success) {
    return {
      status: "error",
      message: result.error.issues[0]?.message ?? "Check your answers.",
    };
  }

  // Answers only; onboardingCompleted is set at the very end
  await updateProfileByUserId(user.id, result.data);
  // Unchanged answers keep the Brain as it is (no second AI call); changed ones offer a rebuild
  redirect(
    afterAnswersHref(modeSchema.parse(mode), {
      changed: answersChanged(profile, result.data),
      hasBrain: resolveScoutBrain(profile) !== null,
    }),
  );
}

const samplesSchema = z
  .array(
    z.object({
      promptPost: z.string().trim().min(1).max(1000),
      userReply: z.string().trim().min(1, "Write a reply or skip this step.").max(500),
    }),
  )
  .max(5);

/** Step 3: voice calibration replies. Re-calibrating replaces the old ones. */
export async function saveVoiceSamplesAction(
  samples: { promptPost: string; userReply: string }[],
): Promise<{ ok: boolean; message?: string }> {
  const { profile } = await requireProfile();
  const parsed = samplesSchema.safeParse(samples);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Check your replies." };
  }
  await replaceOnboardingSamples(profile.id, parsed.data);
  return { ok: true };
}

/** Step 4: the Scout Brain, from X history or from onboarding. Same schema either way. */
export async function buildOnboardingBrainAction(
  mode: OnboardingMode,
): Promise<{ ok: boolean; message?: string; tryScratch?: boolean }> {
  const { profile } = await requireProfile();

  try {
    if (modeSchema.parse(mode) === "posts") {
      const result = await analyzeUser(profile.id);
      if (result.status === "not_enough_posts") {
        return {
          ok: false,
          message: `Scout found only ${result.postCount} posts with enough text to learn from.`,
          tryScratch: true,
        };
      }
    } else {
      await buildColdStartBrain(profile.id);
    }
    return { ok: true };
  } catch (error) {
    if (error instanceof AiLimitError) return { ok: false, message: error.message };
    console.error("Onboarding brain failed", safeErrorMessage(error));
    return {
      ok: false,
      message:
        error instanceof OpenAI.APIError && error.status === 429
          ? "The AI service is busy or out of credits. Try again shortly."
          : "Couldn't build your Scout Brain. Try again.",
    };
  }
}

const handlesSchema = z
  .array(z.string().trim().regex(/^[A-Za-z0-9_]{1,15}$/))
  .max(20);

/**
 * Accounts step: add the picked suggestions (each verified on X, as the
 * watchlist does). Duplicates and a full watchlist are skipped, not fatal.
 */
export async function addSuggestedAccountsAction(
  handles: string[],
): Promise<{ ok: boolean; added: number; skipped: string[] }> {
  const { profile } = await requireProfile();
  const parsed = handlesSchema.safeParse(handles);
  if (!parsed.success) return { ok: false, added: 0, skipped: [] };
  let added = 0;
  const skipped: string[] = [];
  for (const handle of parsed.data) {
    try {
      const result = await addWatchlistAccount(profile.id, handle);
      if (result.status === "added") added++;
      else skipped.push(handle);
    } catch {
      skipped.push(handle);
    }
  }
  refresh();
  return { ok: true, added, skipped };
}

/**
 * Accounts step → first scan. Onboarding is complete only once the essentials
 * are saved: a Scout Brain and at least one active account to watch.
 */
export async function completeOnboardingAction(): Promise<{ ok: boolean; message?: string }> {
  const { user, profile } = await requireProfile();
  const fresh = (await getProfileById(profile.id)) ?? profile;
  const facts = await getOnboardingFacts(fresh);
  if (!canComplete(facts)) {
    return {
      ok: false,
      message: facts.hasBrain ? "Add at least one account to watch first." : "Build your Scout Brain first.",
    };
  }
  await updateProfileByUserId(user.id, { onboardingCompleted: true });
  await track("onboarding_completed", { profileId: profile.id });
  redirect("/onboarding?step=scan");
}
