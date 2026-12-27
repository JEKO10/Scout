import "server-only";

import { count, desc, eq, inArray, lt, sql } from "drizzle-orm";

import db from "@/db";
import { type BetaRequest, betaRequestsTable, publicRateLimitsTable } from "@/db/schema";
import { normalizeEmail } from "@/lib/beta/access";

const DAY = 24 * 60 * 60 * 1000;

/**
 * Adds a beta request unless this email already has one. An existing request
 * is never changed (nobody can overwrite someone else's details by sending
 * their email again).
 */
export async function insertBetaRequest(values: {
  email: string;
  xHandle: string | null;
  useCase: string | null;
}): Promise<"created" | "exists"> {
  const rows = await db
    .insert(betaRequestsTable)
    .values(values)
    .onConflictDoNothing({ target: betaRequestsTable.email })
    .returning({ id: betaRequestsTable.id });
  return rows.length ? "created" : "exists";
}

/** Newest requests, for the internal dashboard only */
export async function getRecentBetaRequests(limit = 50): Promise<BetaRequest[]> {
  return db.select().from(betaRequestsTable).orderBy(desc(betaRequestsTable.createdAt)).limit(limit);
}

export async function countBetaRequests(): Promise<number> {
  const [row] = await db.select({ n: count() }).from(betaRequestsTable);
  return row?.n ?? 0;
}

/** Retention: requests older than `days`, in bounded batches */
export async function deleteOldBetaRequests(days: number, now: Date, batch: number): Promise<number> {
  const rows = await db
    .delete(betaRequestsTable)
    .where(
      inArray(
        betaRequestsTable.id,
        db
          .select({ id: betaRequestsTable.id })
          .from(betaRequestsTable)
          .where(lt(betaRequestsTable.createdAt, new Date(now.getTime() - days * DAY)))
          .limit(batch),
      ),
    )
    .returning({ id: betaRequestsTable.id });
  return rows.length;
}

/** Day 90: the request sent with this address, when its owner deletes their account (the caller checks the address is verified) */
export async function deleteBetaRequestOf(verifiedEmail: string): Promise<void> {
  await db.delete(betaRequestsTable).where(eq(betaRequestsTable.email, normalizeEmail(verifiedEmail)));
}

/** One more hit in this key's window, atomically; returns the window's total */
export async function hitRateLimit(key: string, windowStart: Date): Promise<number> {
  const [row] = await db
    .insert(publicRateLimitsTable)
    .values({ key, windowStart, hits: 1 })
    .onConflictDoUpdate({
      target: [publicRateLimitsTable.key, publicRateLimitsTable.windowStart],
      set: { hits: sql`${publicRateLimitsTable.hits} + 1` },
    })
    .returning({ hits: publicRateLimitsTable.hits });
  return row.hits;
}

/** Retention: counters whose window started before `before` */
export async function deleteOldRateLimits(before: Date): Promise<number> {
  const rows = await db
    .delete(publicRateLimitsTable)
    .where(lt(publicRateLimitsTable.windowStart, before))
    .returning({ key: publicRateLimitsTable.key });
  return rows.length;
}
