import "server-only";

import { cacheLife } from "next/cache";

import { reserveSpend, settleSpend, spendShared } from "@/lib/billing/spend";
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
 */
export async function lookupXHandleCharged(handle: string): Promise<XHandleLookupResult> {
  const reservation = await reserveSpend("x", X_PRICING.userRead);
  const askedAt = Date.now();
  const result = await lookupXHandle(handle);
  const fromCache = result.fetchedAt < askedAt;
  const refused = result.status === "error" && result.httpStatus !== null && result.httpStatus >= 400 && result.httpStatus < 500;
  if (fromCache || refused) await settleSpend(reservation, 0);
  return result;
}
