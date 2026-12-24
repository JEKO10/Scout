import "server-only";

import { claimGrant, getOpenGrant } from "@/db/queries/betaGrants";
import { getOrCreateProfile, getStoredProfileByUserId } from "@/db/queries/profiles";
import type { Profile } from "@/db/schema";
import { grantState, resolveAccess } from "@/lib/beta/access";

/**
 * The one way into Scout (Day 65): a signed-in user gets a profile only with
 * a valid grant, read from the database on every request, so a revoked or
 * expired one also ends sessions that are already open. The grant is claimed
 * on the first visit, by the email the sign-in server verified.
 */
export type EntryResult = { ok: true; profile: Profile } | { ok: false; reason: "no_access" | "deleting" };

export async function enterScout(
  user: { id: string; email?: string | null; emailVerified?: boolean | null },
  now = new Date(),
): Promise<EntryResult> {
  let grant = await getOpenGrant(user.id);
  if (!grant && user.email && user.emailVerified === true) {
    // Read again when nothing was claimed: the user's other request may just have claimed it
    grant = (await claimGrant(user.id, user.email, now)) ?? (await getOpenGrant(user.id));
  }
  if (!grant) return { ok: false, reason: "no_access" };

  // An ended invitation never creates a profile
  const stored = (await getStoredProfileByUserId(user.id)) ?? (grantState(grant, now) === "active" ? await getOrCreateProfile(user.id) : undefined);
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
