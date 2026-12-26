import "server-only";

import { claimGrant, getGrantsFor, getOpenGrant, insertSelfServeGrant, renewAsSelfServe } from "@/db/queries/betaGrants";
import { getOrCreateProfile, getStoredProfileByUserId } from "@/db/queries/profiles";
import type { BetaGrantRow, Profile } from "@/db/schema";
import { registrationOpen } from "@/lib/auth/registration";
import { canClaim, grantState, resolveAccess, selfServeStep } from "@/lib/beta/access";

type SignedIn = { id: string; email?: string | null; emailVerified?: boolean | null };

/** Day 77: whether open registration would let this person in now, and how. Null while it's closed. */
async function selfServeFor(user: SignedIn, now: Date) {
  if (!registrationOpen() || !user.email) return null;
  const [grants, profile] = await Promise.all([getGrantsFor(user.id, user.email), getStoredProfileByUserId(user.id)]);
  if (profile?.deletionRequestedAt) return null;
  return selfServeStep(grants, user, profile?.plan ?? null, now);
}

/** For /no-access: someone open registration lets in is sent on instead of being told no */
export async function maySelfServe(user: SignedIn, now = new Date()): Promise<boolean> {
  return (await selfServeFor(user, now)) !== null;
}

/**
 * Day 79: whether enterScout would let someone without a profile in now, read
 * only (nothing is claimed or created): for pages that offer them a button.
 * An unverified address learns nothing about invitations here either.
 */
export async function mayEnter(user: SignedIn, now = new Date()): Promise<boolean> {
  const email = user.email ?? "";
  const [stored, own, grants] = await Promise.all([getStoredProfileByUserId(user.id), getOpenGrant(user.id), getGrantsFor(user.id, email)]);
  if (stored?.deletionRequestedAt) return false;
  // As in enterScout: a grant of their own decides, an invitation counts only without one
  const open = own ? grantState(own, now) === "active" : grants.some((grant) => canClaim(grant, { email, emailVerified: user.emailVerified === true }, now));
  return open || maySelfServe(user, now);
}

/**
 * Gives that access. The database decides between requests that arrive
 * together, so what's stored is always read again, also when there is nothing
 * to give: the user's other request may just have given it.
 */
async function selfServeGrant(user: SignedIn, now: Date): Promise<BetaGrantRow | undefined> {
  if (!registrationOpen() || !user.email) return undefined;
  const step = await selfServeFor(user, now);
  if (step?.kind === "create") await insertSelfServeGrant(user.id, user.email, now);
  if (step?.kind === "renew") await renewAsSelfServe(step.grant.id, user.id, now);
  return getOpenGrant(user.id);
}

/**
 * The one way into Scout (Day 65): a signed-in user gets a profile only with
 * a valid grant, read from the database on every request, so a revoked or
 * expired one also ends sessions that are already open. The grant is claimed
 * on the first visit, by the email the sign-in server verified.
 *
 * Day 77: while registration is open, someone without an invitation gets a
 * grant of their own here (access on Free), so every other check of access
 * stays the same one.
 */
export type EntryResult = { ok: true; profile: Profile } | { ok: false; reason: "no_access" | "deleting" };

export async function enterScout(user: SignedIn, now = new Date()): Promise<EntryResult> {
  let grant = await getOpenGrant(user.id);
  if (!grant && user.email && user.emailVerified === true) {
    // Read again when nothing was claimed: the user's other request may just have claimed it
    grant = (await claimGrant(user.id, user.email, now)) ?? (await getOpenGrant(user.id));
  }
  grant ??= await selfServeGrant(user, now);
  if (!grant) return { ok: false, reason: "no_access" };

  const existing = await getStoredProfileByUserId(user.id);
  // Ran out, and nothing paid keeps it going: open registration continues it on Free
  if (!resolveAccess(grant, user.id, existing?.plan ?? "free", now).allowed) grant = (await selfServeGrant(user, now)) ?? grant;

  // An ended invitation never creates a profile
  const stored = existing ?? (grantState(grant, now) === "active" ? await getOrCreateProfile(user.id) : undefined);
  if (!stored) return { ok: false, reason: "no_access" };
  if (stored.deletionRequestedAt) return { ok: false, reason: "deleting" };

  const access = resolveAccess(grant, user.id, stored.plan, now);
  return access.allowed ? { ok: true, profile: { ...stored, plan: access.plan } } : { ok: false, reason: "no_access" };
}

/**
 * Day 67: someone who can't use Scout may still have to do with billing.
 * Their own Paddle portal stays within reach (nobody is charged without a way
 * to stop it), and if their free period simply ran out they may pay to stay.
 * A revoked person may not. This opens nothing else.
 */
export async function lapsedBilling(userId: string, now = new Date()): Promise<{ profile: Profile; mayBuy: boolean } | null> {
  const [stored, grant] = await Promise.all([getStoredProfileByUserId(userId), getOpenGrant(userId)]);
  if (!stored || stored.deletionRequestedAt) return null;
  return { profile: stored, mayBuy: grant !== undefined && grantState(grant, now) === "expired" };
}

export type BillingEntry = { ok: true; profile: Profile; mayBuy: boolean } | { ok: false; reason: "no_access" | "deleting" };

/** The way in for checkout and the billing portal only: enterScout first, then a lapsed account's own billing */
export async function enterBilling(user: Parameters<typeof enterScout>[0], now = new Date()): Promise<BillingEntry> {
  const entry = await enterScout(user, now);
  if (entry.ok) return { ...entry, mayBuy: true };
  if (entry.reason === "deleting") return entry;
  const lapsed = await lapsedBilling(user.id, now);
  return lapsed ? { ok: true, ...lapsed } : entry;
}
