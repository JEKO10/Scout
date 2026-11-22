import "server-only";

import { saveAccountSnapshot } from "@/db/queries/growth";
import { countPostsBySocialAccount, savePosts } from "@/db/queries/posts";
import { getProfileById, updateProfileXHandle } from "@/db/queries/profiles";
import {
  claimSocialAccountSync,
  getLastXSyncAt,
  linkCsvSocialAccount,
  releaseSocialAccountSync,
  upsertSocialAccount,
} from "@/db/queries/socialAccounts";
import { getXConnection } from "@/db/queries/xConnections";
import type { SocialAccount } from "@/db/schema";
import { getXUserPosts, getXUserWithCounts } from "@/lib/x/client";
import { isXOAuthEnabled } from "@/lib/x/oauth";

// Every post read is billed by X; enough history for a first Brain test
const SYNC_POST_LIMIT = 100;

/**
 * Day 42: one paid read of the user's own posts per profile per day (any
 * handle). A sync costs up to $0.51 (user read + 100 post reads) and isn't
 * counted in the plan's X reads, so retyping handles or re-clicking must
 * not repeat it. Failed syncs don't start the cooldown. The 100-post read
 * happens only after an atomic claim on the account row, so two requests
 * at once can't both pay for it.
 */
export const SYNC_COOLDOWN_MS = 24 * 3_600_000;

export type SyncXAccountResult =
  | { status: "no_handle" }
  /** X sign-in is available but this handle isn't the account the user connected */
  | { status: "not_verified" }
  | { status: "cooldown"; nextAt: Date }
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
  const cooldown = (last: Date) => ({ status: "cooldown" as const, nextAt: new Date(last.getTime() + SYNC_COOLDOWN_MS) });

  // Day 42: with X sign-in available, Scout pays only for the account the
  // user connected (onboarding and Settings alike). No X request before this.
  if (isXOAuthEnabled()) {
    const connection = await getXConnection(profileId);
    if (connection?.status !== "active" || connection.handle.toLowerCase() !== profile.xHandle.toLowerCase()) {
      return { status: "not_verified" };
    }
  }
  // Checked before any X request: nothing is billed while cooling down
  const last = await getLastXSyncAt(profileId);
  if (last && now.getTime() - last.getTime() < SYNC_COOLDOWN_MS) return cooldown(last);

  const found = await getXUserWithCounts(profile.xHandle);
  if (!found) return { status: "not_found", handle: profile.xHandle };
  const xUser = found.profile;

  await linkCsvSocialAccount(profileId, "x", xUser);
  const account = await upsertSocialAccount(profileId, "x", xUser);
  // The expensive read only for whoever wins the claim (concurrent clicks, two tabs)
  if (!(await claimSocialAccountSync(account.id, now, SYNC_COOLDOWN_MS))) {
    return cooldown((await getLastXSyncAt(profileId)) ?? now);
  }
  let posts: Awaited<ReturnType<typeof getXUserPosts>>;
  try {
    posts = await getXUserPosts(xUser.platformUserId, xUser.handle, {
      limit: SYNC_POST_LIMIT,
    });
  } catch (error) {
    // Nothing was read: a failed sync doesn't start the cooldown
    await releaseSocialAccountSync(account.id, now, account.lastSyncedAt ?? null);
    throw error;
  }
  await savePosts(account.id, posts);
  // Day 33: the follower count came with the same lookup (no extra cost)
  await saveAccountSnapshot(profileId, account.id, found.counts);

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
