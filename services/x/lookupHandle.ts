import "server-only";

import { cacheLife } from "next/cache";

import { getCachedHandle, saveCachedHandle } from "@/db/queries/xHandleCache";
import { isMissingSchemaError, missingSchemaMessage } from "@/db/schemaErrors";
import { reserveSpend, settleSpend, spendShared } from "@/lib/billing/spend";
import { HANDLE_CACHE_HOURS } from "@/lib/compliance/retention";
import { sharedHandleCacheEnabled } from "@/lib/features";
import { safeErrorMessage } from "@/lib/logging/safeError";
import type { NormalizedProfile } from "@/lib/posts/types";
import { getXUserByHandle, XApiRequestError } from "@/lib/x/client";
import { X_PRICING } from "@/lib/x/pricing";

export type XHandleLookupResult = (
  | { status: "found"; profile: NormalizedProfile }
  | { status: "not_found" }
  /** httpStatus is null when the request never reached X (e.g. no token) */
  | { status: "error"; httpStatus: number | null; message: string }
) & {
  /** Day 47.1: when X was asked (ms); older than the request means a cache hit, which cost nothing */
  fetchedAt: number;
};

/**
 * Cached handle → X profile lookup. Every lookup is billed and profiles rarely
 * change, so answers are shared across users for hours.
 *
 * Failures are returned, not thrown: an error thrown inside "use cache" loses
 * its class and status on the way out, so callers couldn't tell "out of
 * credits" from a bug. They're cached only for seconds.
 */
export async function lookupXHandle(
  handle: string,
): Promise<XHandleLookupResult> {
  "use cache";

  const fetchedAt = Date.now();
  try {
    // The user was charged by lookupXHandleCharged before this cache was asked
    const profile = await spendShared("x-handle-lookup", () => getXUserByHandle(handle.toLowerCase()));
    cacheLife("hours");
    return profile ? { status: "found", profile, fetchedAt } : { status: "not_found", fetchedAt };
  } catch (error) {
    cacheLife("seconds");
    return {
      fetchedAt,
      status: "error",
      httpStatus: error instanceof XApiRequestError ? error.status : null,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Day 47.1: the same lookup, charged to the user it is for (the current
 * spendAs). The cache is shared, so the user's worst case ($0.01) is
 * reserved before asking it and given back when the answer came from the
 * cache or X refused the request outright. Throws SpendCapError (nothing
 * asked) when the user's monthly cap can't cover it.
 *
 * Day 72: "use cache" keeps its entries in one instance's memory, which on
 * serverless may not be reused between requests, so the same handle may be
 * paid for more than once. With SHARED_HANDLE_CACHE_ENABLED the answer is
 * kept in the database for a day; a stored one costs and reserves nothing.
 */
export async function lookupXHandleCharged(handle: string): Promise<XHandleLookupResult> {
  const shared = sharedHandleCacheEnabled();
  if (shared) {
    const stored = await storedAnswer(handle);
    if (stored) return { status: "found", profile: stored.profile, fetchedAt: stored.fetchedAt.getTime() };
  }
  const reservation = await reserveSpend("x", X_PRICING.userRead);
  const askedAt = Date.now();
  const result = await lookupXHandle(handle);
  const fromCache = result.fetchedAt < askedAt;
  const refused = result.status === "error" && result.httpStatus !== null && result.httpStatus >= 400 && result.httpStatus < 500;
  if (fromCache || refused) await settleSpend(reservation, 0);
  // Only a fresh answer: one from this instance's memory could put back a row
  // that was deleted at its author's request
  if (shared && !fromCache && result.status === "found") {
    // Paid for and answered: failing to keep it must not lose it
    await saveCachedHandle(handle, result.profile, new Date(result.fetchedAt)).catch((error: unknown) => cacheFailed("save", error));
  }
  return result;
}

/** A cache that can't be read is a miss: X is asked, as without it */
async function storedAnswer(handle: string) {
  try {
    return await getCachedHandle(handle, new Date(Date.now() - HANDLE_CACHE_HOURS * 3_600_000));
  } catch (error) {
    cacheFailed("read", error);
    return null;
  }
}

function cacheFailed(what: "read" | "save", error: unknown): void {
  if (isMissingSchemaError(error)) console.error(missingSchemaMessage("The shared handle cache", "20261225121454_x_handle_cache"));
  else console.error(`Shared handle cache: ${what} failed`, safeErrorMessage(error));
}
