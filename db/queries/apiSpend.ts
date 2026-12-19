import "server-only";

// Day 47.1: the spend ledgers (per user per month, Scout-wide per day) and
// AI generation leases. Every write that decides "may this be spent?" is a
// single conditional statement, so concurrent requests on any number of
// server instances can't pass a cap together. Amounts are integer
// micro-USD (1e-6 USD).
import { and, eq, gt, isNull, sql } from "drizzle-orm";

import db from "@/db";
import { aiDailySpendTable, aiGenerationLeasesTable, apiSpendMonthsTable, betaGrantsTable, type Profile, profilesTable } from "@/db/schema";
import { resolveAccess } from "@/lib/beta/access";

// ---- Per user, per month -----------------------------------------------------

/**
 * Adds `micros` to the user's month when the total stays within `capMicros`.
 * Returns the new total, or null when it would pass the cap (then nothing
 * is added and the refusal is counted).
 */
export async function reserveUserSpend(profileId: string, month: string, micros: number, capMicros: number): Promise<number | null> {
  const t = apiSpendMonthsTable;
  const result = await db.execute<{ committedMicros: string }>(sql`
    insert into ${t} ("profileId", "month", "committedMicros", "calls")
    select ${profileId}::uuid, ${month}::date, ${micros}::bigint, 1
    where ${micros}::bigint <= ${capMicros}::bigint
    on conflict ("profileId", "month") do update
      set "committedMicros" = ${t}."committedMicros" + excluded."committedMicros", "calls" = ${t}."calls" + 1, "updatedAt" = now()
      where ${t}."committedMicros" + excluded."committedMicros" <= ${capMicros}::bigint
    returning "committedMicros"
  `);
  if (result.rows.length > 0) return Number(result.rows[0].committedMicros);
  await db.execute(sql`
    insert into ${t} ("profileId", "month", "refused") values (${profileId}::uuid, ${month}::date, 1)
    on conflict ("profileId", "month") do update set "refused" = ${t}."refused" + 1, "updatedAt" = now()
  `);
  return null;
}

/** Replaces part of a reservation with what the call cost: delta = actual − reserved (never below 0 in total) */
export async function adjustUserSpend(profileId: string, month: string, deltaMicros: number): Promise<void> {
  if (deltaMicros === 0) return;
  const t = apiSpendMonthsTable;
  await db
    .update(t)
    .set({ committedMicros: sql`greatest(0, ${t.committedMicros} + ${deltaMicros}::bigint)`, updatedAt: new Date() })
    .where(and(eq(t.profileId, profileId), eq(t.month, month)));
}

export async function userSpendMicros(profileId: string, month: string): Promise<number> {
  const t = apiSpendMonthsTable;
  const [row] = await db.select({ micros: t.committedMicros }).from(t).where(and(eq(t.profileId, profileId), eq(t.month, month))).limit(1);
  return row?.micros ?? 0;
}

/**
 * The plan fields the cap needs, without loading the whole profile. The plan
 * in effect (Day 65); null without a valid beta grant, and then no paid
 * request is sent, whatever started it.
 */
export async function getSpendPlan(profileId: string): Promise<Pick<Profile, "plan" | "usageLimitOverrides"> | null> {
  const [row] = await db
    .select({ userId: profilesTable.userId, plan: profilesTable.plan, usageLimitOverrides: profilesTable.usageLimitOverrides, grant: betaGrantsTable })
    .from(profilesTable)
    .innerJoin(betaGrantsTable, and(eq(betaGrantsTable.userId, profilesTable.userId), isNull(betaGrantsTable.revokedAt)))
    .where(eq(profilesTable.id, profileId))
    .limit(1);
  if (!row) return null;
  const access = resolveAccess(row.grant, row.userId, row.plan, new Date());
  return access.allowed ? { plan: access.plan, usageLimitOverrides: row.usageLimitOverrides } : null;
}

/** Claims one of the month's paid own-post syncs; false when the plan's are used */
export async function claimOwnPostSync(profileId: string, month: string, max: number): Promise<boolean> {
  if (max <= 0) return false;
  const t = apiSpendMonthsTable;
  const result = await db.execute(sql`
    insert into ${t} ("profileId", "month", "ownPostSyncs") values (${profileId}::uuid, ${month}::date, 1)
    on conflict ("profileId", "month") do update
      set "ownPostSyncs" = ${t}."ownPostSyncs" + 1, "updatedAt" = now()
      where ${t}."ownPostSyncs" < ${max}::int
    returning "id"
  `);
  return result.rows.length > 0;
}

/** Gives a claimed sync back (it failed before X read any post) */
export async function releaseOwnPostSync(profileId: string, month: string): Promise<void> {
  const t = apiSpendMonthsTable;
  await db
    .update(t)
    .set({ ownPostSyncs: sql`greatest(0, ${t.ownPostSyncs} - 1)` })
    .where(and(eq(t.profileId, profileId), eq(t.month, month)));
}

export async function ownPostSyncsThisMonth(profileId: string, month: string): Promise<number> {
  const t = apiSpendMonthsTable;
  const [row] = await db.select({ n: t.ownPostSyncs }).from(t).where(and(eq(t.profileId, profileId), eq(t.month, month))).limit(1);
  return row?.n ?? 0;
}

// ---- Scout-wide OpenAI, per UTC day ---------------------------------------------

/** Same contract as reserveUserSpend, for Scout's daily OpenAI total */
export async function reserveDailyAiSpend(day: string, micros: number, capMicros: number): Promise<number | null> {
  const t = aiDailySpendTable;
  const result = await db.execute<{ committedMicros: string }>(sql`
    insert into ${t} ("day", "committedMicros", "calls")
    select ${day}::date, ${micros}::bigint, 1
    where ${micros}::bigint <= ${capMicros}::bigint
    on conflict ("day") do update
      set "committedMicros" = ${t}."committedMicros" + excluded."committedMicros", "calls" = ${t}."calls" + 1, "updatedAt" = now()
      where ${t}."committedMicros" + excluded."committedMicros" <= ${capMicros}::bigint
    returning "committedMicros"
  `);
  if (result.rows.length > 0) return Number(result.rows[0].committedMicros);
  await db.execute(sql`
    insert into ${t} ("day", "refused") values (${day}::date, 1)
    on conflict ("day") do update set "refused" = ${t}."refused" + 1, "updatedAt" = now()
  `);
  return null;
}

export async function adjustDailyAiSpend(day: string, deltaMicros: number): Promise<void> {
  if (deltaMicros === 0) return;
  const t = aiDailySpendTable;
  await db
    .update(t)
    .set({ committedMicros: sql`greatest(0, ${t.committedMicros} + ${deltaMicros}::bigint)`, updatedAt: new Date() })
    .where(eq(t.day, day));
}

export async function dailyAiSpendMicros(day: string): Promise<number> {
  const [row] = await db.select({ micros: aiDailySpendTable.committedMicros }).from(aiDailySpendTable).where(eq(aiDailySpendTable.day, day)).limit(1);
  return row?.micros ?? 0;
}

// ---- AI generation leases ----------------------------------------------------------

/**
 * Takes (profile, operation, target) for `owner` until now + ttlSeconds,
 * unless another owner holds an unexpired lease. Database time decides
 * expiry, so instance clocks don't matter. True when this owner holds it.
 */
export async function acquireGenerationLease(profileId: string, operation: string, target: string, owner: string, ttlSeconds: number): Promise<boolean> {
  const t = aiGenerationLeasesTable;
  const result = await db.execute(sql`
    insert into ${t} ("profileId", "operation", "target", "owner", "lockedUntil")
    values (${profileId}::uuid, ${operation}, ${target}, ${owner}::uuid, now() + make_interval(secs => ${ttlSeconds}))
    on conflict ("profileId", "operation", "target") do update
      set "owner" = excluded."owner", "lockedUntil" = excluded."lockedUntil"
      where ${t}."lockedUntil" <= now()
    returning "id"
  `);
  return result.rows.length > 0;
}

/** Whether `owner` still holds the lease (it wasn't taken over after expiring) */
export async function holdsGenerationLease(profileId: string, operation: string, target: string, owner: string): Promise<boolean> {
  const t = aiGenerationLeasesTable;
  const [row] = await db
    .select({ id: t.id })
    .from(t)
    .where(and(eq(t.profileId, profileId), eq(t.operation, operation), eq(t.target, target), eq(t.owner, owner), gt(t.lockedUntil, sql`now()`)))
    .limit(1);
  return Boolean(row);
}

/** Ends the lease, only for its owner: a newer holder's lease is never touched */
export async function releaseGenerationLease(profileId: string, operation: string, target: string, owner: string): Promise<void> {
  const t = aiGenerationLeasesTable;
  await db.delete(t).where(and(eq(t.profileId, profileId), eq(t.operation, operation), eq(t.target, target), eq(t.owner, owner)));
}
