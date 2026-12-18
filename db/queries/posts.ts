import "server-only";

import { and, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";

import db from "@/db";
import { type Post, postsTable, socialAccountsTable } from "@/db/schema";
import type { NormalizedPost } from "@/lib/posts/types";

/**
 * Idempotent: UNIQUE(socialAccountId, platformPostId) means syncing the same
 * account twice updates existing rows instead of duplicating them.
 */
export async function savePosts(
  socialAccountId: string,
  posts: NormalizedPost[],
): Promise<void> {
  if (posts.length === 0) return;

  const p = postsTable;
  // Day 62.5: a reading replaces the stored one only when it has a read time
  // and is newer, or is an X API reading replacing a CSV one (exact beats
  // approximate). A CSV export never replaces an X API reading: its numbers
  // are from whenever the export was made, not from the import time.
  const replaces = sql`excluded."metrics" is not null and excluded."metricsFetchedAt" is not null and (
    (excluded."metricsSource" = 'x_api' and ${p.metricsSource} is distinct from 'x_api')
    or (${p.metricsSource} is distinct from 'x_api' or excluded."metricsSource" = 'x_api')
      and (${p.metricsFetchedAt} is null or excluded."metricsFetchedAt" > ${p.metricsFetchedAt})
  )`;
  await db
    .insert(postsTable)
    .values(posts.map((post) => ({ socialAccountId, ...post })))
    .onConflictDoUpdate({
      target: [postsTable.socialAccountId, postsTable.platformPostId],
      // Text can be edited and metrics keep growing; refresh both (metrics: newer reading only)
      set: {
        content: sql`excluded."content"`,
        metrics: sql`case when ${replaces} then excluded."metrics" else ${p.metrics} end`,
        // Day 33: keep what was known when a source doesn't say
        kind: sql`coalesce(excluded."kind", ${postsTable.kind})`,
        replyToPostId: sql`coalesce(excluded."replyToPostId", ${postsTable.replyToPostId})`,
        metricsSource: sql`case when ${replaces} then excluded."metricsSource" else ${p.metricsSource} end`,
        metricsFetchedAt: sql`case when ${replaces} then excluded."metricsFetchedAt" else ${p.metricsFetchedAt} end`,
        // Returned again: it exists
        unavailableAt: null,
        updatedAt: new Date(),
      },
    });
}

export async function countPostsBySocialAccount(
  socialAccountId: string,
): Promise<number> {
  const [result] = await db
    .select({ value: count() })
    .from(postsTable)
    .where(eq(postsTable.socialAccountId, socialAccountId));
  return result.value;
}

/** A profile's most recent posts across all its connected accounts. */
export async function getRecentPostsForProfile(
  profileId: string,
  limit: number,
): Promise<Post[]> {
  const rows = await db
    .select({ post: postsTable })
    .from(postsTable)
    .innerJoin(
      socialAccountsTable,
      eq(postsTable.socialAccountId, socialAccountsTable.id),
    )
    // Day 40.1: posts X no longer returns aren't used (their text was removed)
    .where(and(eq(socialAccountsTable.profileId, profileId), isNull(postsTable.unavailableAt)))
    .orderBy(desc(postsTable.publishedAt))
    .limit(limit);
  return rows.map((row) => row.post);
}

/** A profile's posts by platform ID, e.g. a Scout Brain's holdout set. */
export async function getProfilePostsByPlatformIds(
  profileId: string,
  platformPostIds: string[],
): Promise<Post[]> {
  if (platformPostIds.length === 0) return [];

  const rows = await db
    .select({ post: postsTable })
    .from(postsTable)
    .innerJoin(
      socialAccountsTable,
      eq(postsTable.socialAccountId, socialAccountsTable.id),
    )
    .where(
      and(
        eq(socialAccountsTable.profileId, profileId),
        inArray(postsTable.platformPostId, platformPostIds),
        isNull(postsTable.unavailableAt),
      ),
    )
    .orderBy(desc(postsTable.publishedAt));
  return rows.map((row) => row.post);
}
