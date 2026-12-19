import { type PlanId } from "@/lib/billing/plans";

/**
 * Day 65 private beta: who may use Scout, and on which plan. Pure, so the
 * rules are tested on their own; db/queries/betaGrants.ts reads the stored
 * grants (migration 54) and passes them in. Nothing here trusts the browser.
 */

export type BetaGrant = {
  /** Lowercased */
  email: string;
  /** The Neon Auth user it belongs to, once their verified email claimed it */
  userId: string | null;
  /** "starter": free Starter while it lasts; null: access only (the owner, existing accounts) */
  plan: PlanId | null;
  /** Null: until revoked (access-only grants) */
  expiresAt: Date | null;
  revokedAt: Date | null;
};

export type GrantState = "active" | "unclaimed" | "expired" | "revoked";

export function grantState(grant: BetaGrant, now: Date): GrantState {
  if (grant.revokedAt) return "revoked";
  // The moment it ends it's over: never one request more
  if (grant.expiresAt && grant.expiresAt <= now) return "expired";
  return grant.userId ? "active" : "unclaimed";
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

/** Whether this signed-in user may claim an invitation: only its own address, and only once the sign-in server verified it */
export function canClaim(grant: BetaGrant, user: { email: string; emailVerified: boolean }, now: Date): boolean {
  return user.emailVerified === true && grantState(grant, now) === "unclaimed" && normalizeEmail(user.email) === normalizeEmail(grant.email);
}

export type Access = { allowed: true; plan: PlanId } | { allowed: false; reason: "not_invited" | "expired" | "revoked" };

/**
 * Access and the plan it comes with. `storedPlan` is profiles.plan, which
 * only billing writes: a paid plan (or Internal) wins over the free Starter
 * of a grant, and a grant never raises anyone above Starter.
 *
 * A paying user whose free period ends keeps what they pay for; a revoked
 * one doesn't (revoking is a decision about access, also for payers).
 */
export function resolveAccess(grant: BetaGrant | undefined, userId: string, storedPlan: PlanId, now: Date): Access {
  if (!grant || grant.userId !== userId) return { allowed: false, reason: "not_invited" };
  const state = grantState(grant, now);
  if (state === "revoked") return { allowed: false, reason: "revoked" };
  const paid = storedPlan === "starter" || storedPlan === "pro";
  if (state === "expired") return paid ? { allowed: true, plan: storedPlan } : { allowed: false, reason: "expired" };
  return { allowed: true, plan: storedPlan === "free" && grant.plan === "starter" ? "starter" : storedPlan };
}
