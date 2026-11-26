import "server-only";

import { claimOwnPostSync, releaseOwnPostSync } from "@/db/queries/apiSpend";
import { saveAccountSnapshot } from "@/db/queries/growth";
import { countPostsBySocialAccount, savePosts } from "@/db/queries/posts";
import { getProfileById, updateProfileXHandle } from "@/db/queries/profiles";
import {
  claimSocialAccountSync,
  getLastXSyncAt,
  getSocialAccountByHandle,
  linkCsvSocialAccount,
  releaseSocialAccountSync,
  upsertSocialAccount,
} from "@/db/queries/socialAccounts";
import { getXConnection } from "@/db/queries/xConnections";
import type { SocialAccount } from "@/db/schema";
import { effectiveLimits } from "@/lib/billing/plans";
import { monthKey, spendAs } from "@/lib/billing/spend";
import { getXUserPosts, getXUserWithCounts, type XRequestStats } from "@/lib/x/client";
import { isXOAuthEnabled } from "@/lib/x/oauth";
import { X_PRICING } from "@/lib/x/pricing";
import { getUsageBudget } from "@/services/billing/budget";

// Every post read is billed by X; enough history for a first Brain test.
// Day 43: the plan's maxInitialImportPosts (25/50/100) caps it further.
const SYNC_POST_LIMIT = 100;

/**
 * Day 42: one paid read of the user's own posts per profile per day (any
 * handle). A sync costs up to $0.51 (user read + 100 post reads; Day 43:
 * counted in the plan's monthly X reads), so retyping handles or
 * re-clicking must not repeat it. Failed syncs don't start the cooldown. The 100-post read
 * happens only after an atomic claim on the account row, so two requests
 * at once can't both pay for it.
 */
export const SYNC_COOLDOWN_MS = 24 * 3_600_000;

export type SyncXAccountResult =
  | { status: "no_handle" }
  /** X sign-in is available but this handle isn't the account the user connected */
  | { status: "not_verified" }
  | { status: "cooldown"; nextAt: Date }
  /** Day 43: the plan's monthly X reads can't cover a sync right now (nothing was sent) */
  | { status: "budget"; remaining: number }
  /** Day 47.1: the plan's paid own-post syncs for this month are used (or not included); nothing was sent */
  | { status: "plan_limit"; max: number }
  | { status: "not_found"; handle: string }
  | { status: "synced"; account: SocialAccount; postCount: number };

/**
 * profile.xHandle → X user → recent posts → social_accounts + posts.
 * Safe to run repeatedly: both writes are upserts on unique keys.
 */
export async function syncXAccount(
  profileId: string,
  now = new Date(),
): Promise<SyncXAccountResult> {
  const profile = await getProfileById(profileId);
  if (!profile?.xHandle) return { status: "no_handle" };
  const handle = profile.xHandle;
  const cooldown = (last: Date) => ({ status: "cooldown" as const, nextAt: new Date(last.getTime() + SYNC_COOLDOWN_MS) });

  // Day 42: with X sign-in available, Scout pays only for the account the
  // user connected (onboarding and Settings alike). No X request before this.
  if (isXOAuthEnabled()) {
    const connection = await getXConnection(profileId);
    if (connection?.status !== "active" || connection.handle.toLowerCase() !== handle.toLowerCase()) {
      return { status: "not_verified" };
    }
  }
  // Checked before any X request: nothing is billed while cooling down
  const last = await getLastXSyncAt(profileId);
  if (last && now.getTime() - last.getTime() < SYNC_COOLDOWN_MS) return cooldown(last);

  // Day 43: paid from the plan's monthly X reads, checked before anything is
  // sent. The lookup is counted at its price in post reads; the posts read
  // are the plan's approved import size, never more than what's left.
  const budget = await getUsageBudget(profile, now);
  const postLimit = syncPostLimit(budget.remaining.xPostReads, effectiveLimits(profile.plan, profile.usageLimitOverrides).maxInitialImportPosts);
  if (postLimit === null) return { status: "budget", remaining: budget.remaining.xPostReads };

  // The account row Scout already has (X sign-in or an earlier sync) is
  // claimed before the lookup, so concurrent requests don't even pay for that
  const existing = await getSocialAccountByHandle(profileId, "x", handle);
  let claimed: { id: string; previous: Date | null } | null = null;
  if (existing) {
    if (!(await claimSocialAccountSync(existing.id, now, SYNC_COOLDOWN_MS))) return cooldown((await getLastXSyncAt(profileId)) ?? now);
    claimed = { id: existing.id, previous: existing.lastSyncedAt };
  }
  // Day 47.1: one of the month's paid syncs (the plan's maxOwnPostSyncsPerMonth),
  // claimed atomically before any X request and given back if no post is read
  const maxSyncs = effectiveLimits(profile.plan, profile.usageLimitOverrides).maxOwnPostSyncsPerMonth;
  if (!(await claimOwnPostSync(profileId, monthKey(now), maxSyncs))) {
    if (claimed) await releaseSocialAccountSync(claimed.id, now, claimed.previous);
    return { status: "plan_limit", max: maxSyncs };
  }
  let syncCounted = true;
  const giveBackSync = async () => {
    if (syncCounted) await releaseOwnPostSync(profileId, monthKey(now));
    syncCounted = false;
  };
  const release = async () => {
    if (claimed) await releaseSocialAccountSync(claimed.id, now, claimed.previous);
    await giveBackSync();
  };

  let found: Awaited<ReturnType<typeof getXUserWithCounts>>;
  try {
    found = await spendAs(profileId, () => getXUserWithCounts(handle));
  } catch (error) {
    await release();
    throw error;
  }
  if (!found) {
    // The lookup was billed: counted on the account Scout has, if any
    if (existing) await saveAccountSnapshot(profileId, existing.id, NO_COUNTS, { xPostReads: LOOKUP_READS, now });
    await release();
    return { status: "not_found", handle };
  }
  const xUser = found.profile;

  await linkCsvSocialAccount(profileId, "x", xUser);
  const account = await upsertSocialAccount(profileId, "x", xUser);
  if (claimed && claimed.id !== account.id) {
    // The handle now belongs to another X account: claim that one instead
    await release();
    claimed = null;
  }
  // The expensive read only for whoever wins the claim (concurrent clicks, two tabs)
  if (!claimed) {
    if (!(await claimSocialAccountSync(account.id, now, SYNC_COOLDOWN_MS))) {
      await saveAccountSnapshot(profileId, account.id, found.counts, { xPostReads: LOOKUP_READS, now });
      await giveBackSync();
      return cooldown((await getLastXSyncAt(profileId)) ?? now);
    }
    claimed = { id: account.id, previous: account.lastSyncedAt ?? null };
  }
  const stats: XRequestStats = { requests: 0, failed: 0, retried: 0, postsReturned: 0 };
  let posts: Awaited<ReturnType<typeof getXUserPosts>>;
  try {
    posts = await spendAs(profileId, () => getXUserPosts(xUser.platformUserId, xUser.handle, { limit: postLimit }, stats));
  } catch (error) {
    // No posts read: the cooldown doesn't start, but the lookup was billed
    await saveAccountSnapshot(profileId, account.id, found.counts, { xPostReads: LOOKUP_READS + stats.postsReturned, now });
    if (stats.postsReturned > 0) syncCounted = false;
    await release();
    throw error;
  }
  await savePosts(account.id, posts);
  // Day 33: the follower count came with the same lookup. Day 43: what this
  // sync cost, in post reads, counts toward the plan's month (once, here)
  await saveAccountSnapshot(profileId, account.id, found.counts, { xPostReads: LOOKUP_READS + stats.postsReturned, now });

  // Store X's canonical casing so the profile and account always match
  if (profile.xHandle !== xUser.handle) {
    await updateProfileXHandle(profileId, xUser.handle);
  }

  return {
    status: "synced",
    account,
    postCount: await countPostsBySocialAccount(account.id),
  };
}

const NO_COUNTS = { followers: null, following: null, postCount: null };

/** An account lookup, in the plan's unit (post reads) at X's prices: $0.01 / $0.005 = 2 */
export const LOOKUP_READS = Math.ceil(X_PRICING.userRead / X_PRICING.postRead);
/** X returns (and bills) at least 5 posts per request */
const MIN_SYNC_POSTS = 5;

/**
 * Posts a sync may read: the plan's approved import size, capped by the
 * month's remaining reads after the lookup. Null when that's under X's
 * minimum page: then nothing is sent at all.
 */
export function syncPostLimit(remainingReads: number, planImportCap: number): number | null {
  const limit = Math.min(SYNC_POST_LIMIT, planImportCap, remainingReads - LOOKUP_READS);
  return limit >= MIN_SYNC_POSTS ? limit : null;
}
