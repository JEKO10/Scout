"use server";

import { refresh } from "next/cache";

import { requireProfile } from "@/lib/auth/session";
import { spendAs, SpendCapError } from "@/lib/billing/spend";
import { safeErrorMessage } from "@/lib/logging/safeError";
import type { NormalizedProfile } from "@/lib/posts/types";
import { XApiRequestError } from "@/lib/x/client";
import { xHandleSchema } from "@/schemas/onboarding";
import { ownPostSyncMessage } from "@/services/growth/collect";
import { lookupXHandleCharged } from "@/services/x/lookupHandle";
import { syncXAccount } from "@/services/x/syncAccount";

export type XHandleLookup =
  | { status: "found"; profile: NormalizedProfile }
  | { status: "not_found" | "invalid" }
  | { status: "error"; message: string };

/** Powers the handle picker; signed-in only, since every lookup is billed. */
export async function lookupXHandleAction(
  handle: string,
): Promise<XHandleLookup> {
  const { profile } = await requireProfile();

  const parsed = xHandleSchema.safeParse(handle);
  if (!parsed.success) return { status: "invalid" };

  let result: Awaited<ReturnType<typeof lookupXHandleCharged>>;
  try {
    // Day 47.1: charged to the user's monthly cap (given back on a cache hit)
    result = await spendAs(profile.id, () => lookupXHandleCharged(parsed.data));
  } catch (error) {
    if (error instanceof SpendCapError) return { status: "error", message: error.message };
    throw error;
  }
  if (result.status === "found") return { status: "found", profile: result.profile };
  if (result.status === "not_found") return { status: "not_found" };

  console.error("X handle lookup failed", result.message);
  return {
    status: "error",
    message:
      result.httpStatus === 429
        ? "X is rate limiting lookups. Try again shortly."
        : "Couldn't reach X to check this handle.",
  };
}

export type SyncXState = {
  status: "idle" | "success" | "error";
  message?: string;
};

const minuteFormat = new Intl.DateTimeFormat("en", {
  hour: "numeric",
  minute: "2-digit",
});

export async function syncXAccountAction(): Promise<SyncXState> {
  const { profile } = await requireProfile();

  try {
    const result = await syncXAccount(profile.id);

    if (result.status === "no_handle") {
      return { status: "error", message: "Add your X handle first." };
    }
    if (result.status === "not_verified") {
      return { status: "error", message: "Connect your X account in Settings first, so Scout knows it is yours." };
    }
    if (result.status === "budget") {
      return {
        status: "error",
        message: `Reading your posts needs at least 7 X reads; your plan has ${result.remaining} left right now. Import a CSV instead, or try next month.`,
      };
    }
    if (result.status === "cooldown") {
      return {
        status: "error",
        message: `Scout reads your posts from X at most once a day. Try again in ${Math.max(1, Math.ceil((result.nextAt.getTime() - Date.now()) / 3_600_000))} hours.`,
      };
    }
    if (result.status === "not_found") {
      return {
        status: "error",
        message: `We couldn't find @${result.handle} on X. Check the handle in settings.`,
      };
    }
    if (result.status === "plan_limit") return { status: "error", message: `${ownPostSyncMessage(result.max)} Or import a CSV.` };

    refresh();
    return {
      status: "success",
      message: `${result.postCount} posts imported.`,
    };
  } catch (error) {
    if (error instanceof SpendCapError) return { status: "error", message: error.message };
    console.error("X sync failed", safeErrorMessage(error));

    if (error instanceof XApiRequestError && error.status === 429) {
      const retryAt = error.rateLimitResetAt
        ? ` after ${minuteFormat.format(error.rateLimitResetAt)}`
        : " in a few minutes";
      return {
        status: "error",
        message: `X is rate limiting requests. Try again${retryAt}.`,
      };
    }
    return {
      status: "error",
      message: "We couldn't reach X right now. Try again in a moment.",
    };
  }
}
