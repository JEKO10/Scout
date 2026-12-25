"use server";

import OpenAI from "openai";

import { requireProfile } from "@/lib/auth/session";
import { safeErrorMessage } from "@/lib/logging/safeError";
import { draftCheckSchema, selfCheckDraft } from "@/services/quality/gate";

/** Day 69 "Check with AI": one paid call on the user's click, from the writing budget; off unless its flag is on */
export async function selfCheckDraftAction(key: string, texts: string[]): ReturnType<typeof selfCheckDraft> {
  const { profile } = await requireProfile();
  const input = draftCheckSchema.safeParse({ key, texts });
  if (!input.success) return { ok: false, message: "Check the draft." };
  try {
    return await selfCheckDraft(profile, input.data);
  } catch (error) {
    // Never the draft text a failed query carries
    console.error("Draft self-check failed", safeErrorMessage(error));
    return {
      ok: false,
      message: error instanceof OpenAI.APIError && error.status === 429 ? "The AI service is busy. Try again shortly." : "Something went wrong. Try again.",
    };
  }
}
