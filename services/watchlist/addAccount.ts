import "server-only";

import { getProfileById } from "@/db/queries/profiles";
import {
  countActiveWatchlist,
  countWatchlist,
  findWatchlistAccountByHandle,
  insertWatchlistAccount,
} from "@/db/queries/watchlist";
import type { WatchlistAccount } from "@/db/schema";
import { spendAs } from "@/lib/billing/spend";
import type { NormalizedProfile } from "@/lib/posts/types";
import { track } from "@/services/analytics/track";
import { maxActiveWatchlist } from "@/services/billing/budget";
import { PostSourceUnavailableError } from "@/services/post-sources/types";
import { xApiSource } from "@/services/post-sources/xApi";

export const WATCHLIST_LIMIT = 20;

const UNVERIFIED_PREFIX = "unverified:";

/**
 * Accounts added while the source can't verify them (e.g. X credits are
 * out) get a placeholder platformUserId. Day 8 resolves them before scanning.
 */
export function isUnverified(account: Pick<WatchlistAccount, "platformUserId">) {
  return account.platformUserId.startsWith(UNVERIFIED_PREFIX);
}

export type AddWatchlistAccountResult =
  /** paused: added inactive because the active-account limit is reached */
  | {
      status: "added";
      account: WatchlistAccount;
      verified: boolean;
      paused: boolean;
      /** Active accounts the user's plan allows */
      maxActive: number;
    }
  | { status: "duplicate"; handle: string }
  | { status: "not_found"; handle: string }
  | { status: "limit_reached" };

export async function addWatchlistAccount(
  profileId: string,
  handle: string,
): Promise<AddWatchlistAccountResult> {
  if ((await countWatchlist(profileId)) >= WATCHLIST_LIMIT) {
    return { status: "limit_reached" };
  }

  const existing = await findWatchlistAccountByHandle(profileId, "x", handle);
  if (existing) return { status: "duplicate", handle: existing.handle };

  let profile: NormalizedProfile | null;
  let verified = true;
  try {
    profile = await spendAs(profileId, () => xApiSource.resolveAccount(handle));
  } catch (error) {
    if (!(error instanceof PostSourceUnavailableError)) throw error;
    // The source is down, not the account: keep the handle, verify later
    verified = false;
    profile = {
      platformUserId: `${UNVERIFIED_PREFIX}${handle.toLowerCase()}`,
      handle,
      displayName: null,
      avatarUrl: null,
    };
  }
  if (!profile) return { status: "not_found", handle };

  // The UNIQUE(profileId, platform, platformUserId) constraint is the final
  // guard, e.g. when the same X account was saved under its old handle
  const owner = await getProfileById(profileId);
  if (!owner) throw new Error(`Profile ${profileId} not found`);
  const maxActive = maxActiveWatchlist(owner);
  const paused = (await countActiveWatchlist(profileId)) >= maxActive;
  const account = await insertWatchlistAccount(profileId, "x", profile, { isActive: !paused });
  if (!account) return { status: "duplicate", handle: profile.handle };
  await track("first_watchlist_added", { profileId });

  return { status: "added", account, verified, paused, maxActive };
}
