import "server-only";

import { and, desc, eq, gt, inArray, isNull, or, type SQL, sql } from "drizzle-orm";

import db from "@/db";
import { type BetaGrantRow, betaGrantsTable, profilesTable } from "@/db/schema";
import { normalizeEmail, SELF_SERVE } from "@/lib/beta/access";

// Day 65: private beta grants. The rules are in lib/beta/access.ts.

const t = betaGrantsTable;

/** The user's open grant (not revoked; it may have expired) */
export async function getOpenGrant(userId: string): Promise<BetaGrantRow | undefined> {
  const [row] = await db.select().from(t).where(and(eq(t.userId, userId), isNull(t.revokedAt))).limit(1);
  return row;
}

/**
 * Gives an unclaimed invitation to the user whose verified email it names.
 * One statement: two tabs or two accounts can't both get it. The caller
 * checks that the sign-in server verified the address.
 */
export async function claimGrant(userId: string, verifiedEmail: string, now: Date): Promise<BetaGrantRow | undefined> {
  const [row] = await db
    .update(t)
    .set({ userId, acceptedAt: now })
    .where(and(eq(t.email, normalizeEmail(verifiedEmail)), isNull(t.userId), isNull(t.revokedAt), or(isNull(t.expiresAt), gt(t.expiresAt, now))))
    .returning();
  return row;
}

/** Every grant of this account or address, ended ones included, newest first */
export async function getGrantsFor(userId: string, email: string): Promise<BetaGrantRow[]> {
  return db.select().from(t).where(or(eq(t.userId, userId), eq(t.email, normalizeEmail(email)))).orderBy(desc(t.createdAt));
}

/** Day 77: access on Free for someone new. An open grant for the same person or address wins: then nothing is added. */
export async function insertSelfServeGrant(userId: string, verifiedEmail: string, now: Date): Promise<void> {
  await db.insert(t).values({ email: normalizeEmail(verifiedEmail), userId, acceptedAt: now, grantedBy: SELF_SERVE }).onConflictDoNothing();
}

/**
 * Day 77: closes an invitation that ran out and opens access on Free for the
 * same person. One statement that starts from the row still being open and
 * expired: a second request, or a revocation in between, adds nothing.
 */
export async function renewAsSelfServe(id: string, userId: string, now: Date): Promise<void> {
  const at = sql`${now.toISOString()}::timestamptz`;
  await db.execute(sql`
    with ended as (
      update "beta_grants" set "revokedAt" = ${at}, "revokedReason" = 'replaced'
      where "id" = ${id} and "revokedAt" is null and "expiresAt" <= ${at} and ("userId" is null or "userId" = ${userId})
      returning "email"
    )
    insert into "beta_grants" ("email", "userId", "acceptedAt", "grantedBy")
    select "email", ${userId}, ${at}, ${SELF_SERVE} from ended`);
}

/**
 * SQL for "this profile may use Scout now", for queries that pick background
 * work: the same rule as resolveAccess (a paid plan outlives an expired
 * grant, nothing outlives a revoked one).
 */
export function hasAccessSql(profileId: SQL, now: Date = new Date()): SQL {
  return sql`exists (
    select 1 from "beta_grants" bg join "profiles" bp on bp."userId" = bg."userId"
    where bp."id" = ${profileId} and bg."revokedAt" is null
      and (bg."expiresAt" is null or bg."expiresAt" > ${now.toISOString()}::timestamptz or bp."plan" in ('starter', 'pro'))
  )`;
}

/** SQL for "stored plan Free, but on a grant's free Starter" (with hasAccessSql: while it lasts) */
export function onFreeStarterSql(profileId: SQL): SQL {
  return sql`exists (
    select 1 from "beta_grants" sg join "profiles" sp on sp."userId" = sg."userId"
    where sp."id" = ${profileId} and sp."plan" = 'free' and sg."revokedAt" is null and sg."plan" = 'starter'
  )`;
}

/** When the free Starter of this profile's grant ends; null when its Starter (if any) is paid */
export async function getFreeStarterEnd(profileId: string): Promise<Date | null> {
  const [row] = await db
    .select({ expiresAt: t.expiresAt })
    .from(profilesTable)
    .innerJoin(t, and(eq(t.userId, profilesTable.userId), isNull(t.revokedAt)))
    .where(and(eq(profilesTable.id, profileId), eq(profilesTable.plan, "free"), eq(t.plan, "starter")))
    .limit(1);
  return row?.expiresAt ?? null;
}

// ---- Administration (scripts/ops/beta-grants.ts, the internal overview) -----------------

export async function listGrants(): Promise<BetaGrantRow[]> {
  return db.select().from(t).orderBy(desc(t.createdAt));
}

export async function getOpenGrantByEmail(email: string): Promise<BetaGrantRow | undefined> {
  const [row] = await db.select().from(t).where(and(eq(t.email, normalizeEmail(email)), isNull(t.revokedAt))).limit(1);
  return row;
}

export async function getGrant(id: string): Promise<BetaGrantRow | undefined> {
  const [row] = await db.select().from(t).where(eq(t.id, id)).limit(1);
  return row;
}

type NewGrant = Pick<BetaGrantRow, "email" | "userId" | "plan" | "grantedBy" | "note" | "expiresAt" | "acceptedAt">;

/** A new grant; the unique indexes refuse a second open one for the same email or user */
export async function insertGrant(values: NewGrant): Promise<BetaGrantRow> {
  const [row] = await db.insert(t).values({ ...values, email: normalizeEmail(values.email) }).returning();
  return row;
}

/** Closes a grant and opens its successor together, so the person never loses access in between */
export async function replaceGrant(id: string, values: NewGrant, now: Date): Promise<void> {
  await db.batch([
    db.update(t).set({ revokedAt: now, revokedReason: "replaced" }).where(and(eq(t.id, id), isNull(t.revokedAt))),
    db.insert(t).values({ ...values, email: normalizeEmail(values.email) }),
  ]);
}

export async function revokeGrant(id: string, reason: string, now: Date): Promise<boolean> {
  const rows = await db.update(t).set({ revokedAt: now, revokedReason: reason }).where(and(eq(t.id, id), isNull(t.revokedAt))).returning({ id: t.id });
  return rows.length > 0;
}

/** Profiles nobody gave access to: after the Day 65 deploy they can't get in */
export async function profilesWithoutOpenGrant() {
  return db
    .select({ id: profilesTable.id, plan: profilesTable.plan, createdAt: profilesTable.createdAt, onboardingCompleted: profilesTable.onboardingCompleted })
    .from(profilesTable)
    .leftJoin(t, and(eq(t.userId, profilesTable.userId), isNull(t.revokedAt)))
    .where(isNull(t.id))
    .orderBy(profilesTable.createdAt);
}

/** Internal accounts that can get in right now: revoking the last one would lock the owner out */
export async function internalUsersWithAccess(now: Date): Promise<string[]> {
  const rows = await db
    .select({ userId: profilesTable.userId })
    .from(profilesTable)
    .innerJoin(t, eq(t.userId, profilesTable.userId))
    .where(and(eq(profilesTable.plan, "internal"), isNull(t.revokedAt), or(isNull(t.expiresAt), gt(t.expiresAt, now))));
  return rows.map((row) => row.userId);
}

/**
 * Retention: grants that ended more than `days` ago (they hold an email).
 * An expired grant whose owner pays is what still lets them in: kept, also
 * while their subscription is paused (it can resume, and is billed again).
 */
export async function deleteEndedGrants(days: number, now: Date, batch: number): Promise<number> {
  const before = new Date(now.getTime() - days * 86_400_000).toISOString();
  const ended = db
    .select({ id: t.id })
    .from(t)
    .where(
      sql`coalesce(${t.revokedAt}, ${t.expiresAt}) < ${before}::timestamptz
        and (${t.revokedAt} is not null or not exists (select 1 from "profiles" p where p."userId" = ${t.userId} and p."plan" in ('starter', 'pro')))
        and (${t.revokedAt} is not null or not exists (
          select 1 from "billing_subscriptions" b join "profiles" bp on bp."id" = b."profileId"
          where bp."userId" = ${t.userId} and b."status" <> 'canceled'
        ))`,
    )
    .limit(batch);
  const rows = await db.delete(t).where(inArray(t.id, ended)).returning({ id: t.id });
  return rows.length;
}
