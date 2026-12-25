import "server-only";

import { and, eq, gt, inArray, lt, sql } from "drizzle-orm";

import db from "@/db";
import { xHandleCacheTable } from "@/db/schema";
import type { NormalizedProfile } from "@/lib/posts/types";

// Day 72: X's answers to handle lookups, shared across users. Public profile
// data only; nothing here says who asked.

const t = xHandleCacheTable;

/** What X answered about a handle after `since`, and when; null if nobody asked */
export async function getCachedHandle(handle: string, since: Date): Promise<{ profile: NormalizedProfile; fetchedAt: Date } | null> {
  const [row] = await db
    .select()
    .from(t)
    .where(and(eq(t.handle, handle.toLowerCase()), gt(t.fetchedAt, since)))
    .limit(1);
  if (!row) return null;
  return {
    profile: { platformUserId: row.platformUserId, handle: row.canonicalHandle, displayName: row.displayName, avatarUrl: row.avatarUrl },
    fetchedAt: row.fetchedAt,
  };
}

/** Keeps X's answer; an older answer that arrives late never replaces a newer one */
export async function saveCachedHandle(handle: string, profile: NormalizedProfile, fetchedAt: Date): Promise<void> {
  const values = {
    platformUserId: profile.platformUserId,
    canonicalHandle: profile.handle,
    displayName: profile.displayName,
    avatarUrl: profile.avatarUrl,
    fetchedAt,
  };
  await db
    .insert(t)
    .values({ handle: handle.toLowerCase(), ...values })
    .onConflictDoUpdate({ target: t.handle, set: values, setWhere: sql`${t.fetchedAt} < excluded."fetchedAt"` });
}

/** Retention: answers from before `before` */
export async function deleteOldCachedHandles(before: Date, batch: number): Promise<number> {
  const old = db.select({ handle: t.handle }).from(t).where(lt(t.fetchedAt, before)).limit(batch);
  return (await db.delete(t).where(inArray(t.handle, old)).returning({ handle: t.handle })).length;
}

/** A removal request or an account gone from X: its cached profile goes too */
export async function deleteCachedHandlesOf(platformUserIds: string[]): Promise<number> {
  if (platformUserIds.length === 0) return 0;
  return (await db.delete(t).where(inArray(t.platformUserId, platformUserIds)).returning({ handle: t.handle })).length;
}
