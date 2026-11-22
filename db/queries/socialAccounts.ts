import "server-only";

import { and, count, eq, isNull, lt, or, sql } from "drizzle-orm";

import db from "@/db";
import { postsTable, type SocialAccount, socialAccountsTable } from "@/db/schema";
import type { NormalizedProfile } from "@/lib/posts/types";

export async function upsertSocialAccount(
  profileId: string,
  platform: SocialAccount["platform"],
  profile: NormalizedProfile,
): Promise<SocialAccount> {
  const [account] = await db
    .insert(socialAccountsTable)
    .values({ profileId, platform, ...profile })
    .onConflictDoUpdate({
      target: [
        socialAccountsTable.profileId,
        socialAccountsTable.platform,
        socialAccountsTable.platformUserId,
      ],
      // Handle, name and avatar can change on X; the user ID never does
      set: {
        handle: profile.handle,
        displayName: profile.displayName,
        avatarUrl: profile.avatarUrl,
        updatedAt: new Date(),
      },
    })
    .returning();
  return account;
}

/** Exports have no X user ID, so CSV imports use this until X confirms the real one. */
export function csvPlatformUserId(handle: string): string {
  return `csv:${handle.toLowerCase()}`;
}

/**
 * Gives a CSV-imported account its real X user ID, so a later sync updates that
 * account instead of creating a second one holding the same posts.
 */
export async function linkCsvSocialAccount(
  profileId: string,
  platform: SocialAccount["platform"],
  profile: NormalizedProfile,
): Promise<void> {
  await db
    .update(socialAccountsTable)
    .set({ platformUserId: profile.platformUserId })
    .where(
      and(
        eq(socialAccountsTable.profileId, profileId),
        eq(socialAccountsTable.platform, platform),
        eq(socialAccountsTable.platformUserId, csvPlatformUserId(profile.handle)),
      ),
    );
}

export async function markSocialAccountSynced(
  socialAccountId: string,
): Promise<void> {
  await db
    .update(socialAccountsTable)
    .set({ lastSyncedAt: new Date() })
    .where(eq(socialAccountsTable.id, socialAccountId));
}

/** When the profile last read its own posts from X (any handle): the paid-sync cooldown */
export async function getLastXSyncAt(profileId: string): Promise<Date | null> {
  const [row] = await db
    .select({ last: sql<Date | null>`max(${socialAccountsTable.lastSyncedAt})` })
    .from(socialAccountsTable)
    .where(and(eq(socialAccountsTable.profileId, profileId), eq(socialAccountsTable.platform, "x")));
  return row?.last ? new Date(row.last) : null;
}

/**
 * Claims the paid read of this account's posts: one conditional UPDATE, so
 * of two concurrent requests only one gets the row (the other re-checks the
 * value the first one wrote). Returns false while the account was read
 * within `windowMs`.
 */
export async function claimSocialAccountSync(socialAccountId: string, now: Date, windowMs: number): Promise<boolean> {
  const rows = await db
    .update(socialAccountsTable)
    .set({ lastSyncedAt: now })
    .where(
      and(
        eq(socialAccountsTable.id, socialAccountId),
        or(
          isNull(socialAccountsTable.lastSyncedAt),
          lt(socialAccountsTable.lastSyncedAt, new Date(now.getTime() - windowMs)),
        ),
      ),
    )
    .returning({ id: socialAccountsTable.id });
  return rows.length === 1;
}

/** Gives a claim back after a failed read (only if nothing newer replaced it) */
export async function releaseSocialAccountSync(socialAccountId: string, claimedAt: Date, previous: Date | null): Promise<void> {
  await db
    .update(socialAccountsTable)
    .set({ lastSyncedAt: previous })
    .where(and(eq(socialAccountsTable.id, socialAccountId), eq(socialAccountsTable.lastSyncedAt, claimedAt)));
}

/** The profile's synced account for a handle (X handles are case-insensitive). */
export async function getSocialAccountByHandle(
  profileId: string,
  platform: SocialAccount["platform"],
  handle: string,
): Promise<SocialAccount | undefined> {
  const [account] = await db
    .select()
    .from(socialAccountsTable)
    .where(
      and(
        eq(socialAccountsTable.profileId, profileId),
        eq(socialAccountsTable.platform, platform),
        sql`lower(${socialAccountsTable.handle}) = lower(${handle})`,
      ),
    )
    .limit(1);
  return account;
}

/**
 * X OAuth: whether this X user is already one of the profile's accounts
 * (same account, handle renamed), and how many posts Scout holds from the
 * account behind the profile's current handle.
 */
export async function getXAccountUsage(
  profileId: string,
  platformUserId: string,
  currentHandle: string,
): Promise<{ sameAccountLinked: boolean; postsFromCurrentHandle: number }> {
  const [linked, posts] = await Promise.all([
    db
      .select({ id: socialAccountsTable.id })
      .from(socialAccountsTable)
      .where(
        and(
          eq(socialAccountsTable.profileId, profileId),
          eq(socialAccountsTable.platform, "x"),
          eq(socialAccountsTable.platformUserId, platformUserId),
        ),
      )
      .limit(1),
    db
      .select({ n: count() })
      .from(postsTable)
      .innerJoin(socialAccountsTable, eq(socialAccountsTable.id, postsTable.socialAccountId))
      .where(
        and(
          eq(socialAccountsTable.profileId, profileId),
          eq(socialAccountsTable.platform, "x"),
          sql`lower(${socialAccountsTable.handle}) = lower(${currentHandle})`,
        ),
      ),
  ]);
  return { sameAccountLinked: linked.length > 0, postsFromCurrentHandle: posts[0]?.n ?? 0 };
}

/** One of the profile's accounts by ID (never another profile's) */
export async function getSocialAccountById(profileId: string, id: string): Promise<SocialAccount | undefined> {
  const [account] = await db
    .select()
    .from(socialAccountsTable)
    .where(and(eq(socialAccountsTable.profileId, profileId), eq(socialAccountsTable.id, id)))
    .limit(1);
  return account;
}
