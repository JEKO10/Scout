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

/** Day 77: `beta_grants.grantedBy` of access nobody handed out */
export const SELF_SERVE = "self-serve";

/**
 * Day 77: what a signed-in person without access gets while registration is
 * open (the caller checks that it is). `grants` are all those of their account
 * or verified email, newest first.
 *
 * - "create": someone new gets access on the Free plan.
 * - "renew": a tester whose invitation ran out continues on Free.
 * - null: everyone else. Access that was revoked stays revoked, and an account
 *   whose grant is gone (revoked long ago, or never let in) needs a person to
 *   decide (scripts/ops/beta-grants.ts). So does an internal one.
 *
 * `storedPlan` is null without a profile.
 */
export function selfServeStep<G extends BetaGrant>(
  grants: G[],
  user: { id: string; emailVerified?: boolean | null },
  storedPlan: PlanId | null,
  now: Date,
): { kind: "create" } | { kind: "renew"; grant: G } | null {
  if (user.emailVerified !== true || storedPlan === "internal") return null;
  if (grants.length === 0) return storedPlan === null ? { kind: "create" } : null;
  const own = grants.find((grant) => grant.userId === user.id) ?? grants[0];
  if (grants[0].revokedAt || own.revokedAt) return null;
  if (own.userId !== null && own.userId !== user.id) return null;
  return grantState(own, now) === "expired" ? { kind: "renew", grant: own } : null;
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
