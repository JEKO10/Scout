import "server-only";

import {
  getGrant,
  getOpenGrant,
  getOpenGrantByEmail,
  insertGrant,
  internalUsersWithAccess,
  replaceGrant,
  revokeGrant,
} from "@/db/queries/betaGrants";
import { getSubscriptionsForProfile } from "@/db/queries/billing";
import { getStoredProfileById, getStoredProfileByUserId } from "@/db/queries/profiles";
import { cancelActivePublications } from "@/db/queries/publications";
import type { BetaGrantRow } from "@/db/schema";
import { grantState, normalizeEmail } from "@/lib/beta/access";
import { ACCESS_STATUSES } from "@/lib/paddle/webhook";

/**
 * Day 65: giving, extending and ending private beta access. Called only by
 * scripts/ops/beta-grants.ts: there is no page, action or API route for it.
 */
export type GrantResult = { ok: true; grant: BetaGrantRow; warnings: string[] } | { ok: false; message: string };

const MAX_DAYS = 365;
const DAY = 86_400_000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type GrantInput = {
  email: string;
  /** An account that already exists: bound at once. Without it, the person's verified email claims the grant. */
  profileId?: string;
  /** Free Starter for `days`; false: access only, the stored plan stays */
  starter: boolean;
  /** Required for Starter; null: until revoked */
  days: number | null;
  grantedBy: string;
  note?: string;
};

function problemWith(input: Pick<GrantInput, "email" | "starter" | "days" | "grantedBy">): string | null {
  if (!EMAIL.test(normalizeEmail(input.email))) return "That isn't an email address.";
  if (!input.grantedBy.trim()) return "Say who grants it (--by).";
  if (input.starter && input.days === null) return "Temporary Starter needs an end (--days).";
  if (input.days !== null && (!Number.isInteger(input.days) || input.days < 1 || input.days > MAX_DAYS)) return `--days must be 1–${MAX_DAYS}.`;
  return null;
}

const endOf = (days: number | null, now: Date) => (days === null ? null : new Date(now.getTime() + days * DAY));

export async function grantAccess(input: GrantInput, now = new Date()): Promise<GrantResult> {
  const problem = problemWith(input);
  if (problem) return { ok: false, message: problem };
  const profile = input.profileId ? await getStoredProfileById(input.profileId) : undefined;
  if (input.profileId && !profile) return { ok: false, message: "There's no profile with that id." };
  if ((await getOpenGrantByEmail(input.email)) || (profile && (await getOpenGrant(profile.userId)))) {
    return { ok: false, message: "There's already an open grant for this person. Extend or revoke it instead." };
  }
  const grant = await insertGrant({
    email: input.email,
    userId: profile?.userId ?? null,
    acceptedAt: profile ? now : null,
    plan: input.starter ? "starter" : null,
    expiresAt: endOf(input.days, now),
    grantedBy: input.grantedBy.trim(),
    note: input.note?.trim() || null,
  });
  return { ok: true, grant, warnings: [] };
}

/** A new end date, counted from now (or none, for access only); the old grant is kept as history */
export async function extendGrant(
  id: string,
  { days, grantedBy, note }: { days: number | null; grantedBy: string; note?: string },
  now = new Date(),
): Promise<GrantResult> {
  const old = await getGrant(id);
  if (!old || old.revokedAt) return { ok: false, message: "There's no open grant with that id." };
  const problem = problemWith({ email: old.email, starter: old.plan === "starter", days, grantedBy });
  if (problem) return { ok: false, message: problem };
  await replaceGrant(
    id,
    {
      email: old.email,
      userId: old.userId,
      acceptedAt: old.acceptedAt,
      plan: old.plan,
      expiresAt: endOf(days, now),
      grantedBy: grantedBy.trim(),
      note: note?.trim() || old.note,
    },
    now,
  );
  const grant = await getOpenGrantByEmail(old.email);
  return grant ? { ok: true, grant, warnings: [] } : { ok: false, message: "The new grant couldn't be read back." };
}

/**
 * Ends access at once: open sessions, background work and paid requests all
 * read the grant. Anything still scheduled to be posted is canceled.
 */
export async function revokeAccess(
  id: string,
  { reason, allowLastOwner = false }: { reason: string; allowLastOwner?: boolean },
  now = new Date(),
): Promise<GrantResult> {
  const grant = await getGrant(id);
  if (!grant || grant.revokedAt) return { ok: false, message: "There's no open grant with that id." };
  if (!reason.trim()) return { ok: false, message: "Say why (--reason)." };
  if (grant.userId && grantState(grant, now) === "active" && !allowLastOwner) {
    const owners = await internalUsersWithAccess(now);
    if (owners.length === 1 && owners[0] === grant.userId) {
      return { ok: false, message: "This is the last internal account with access. Revoking it locks you out; add --last-owner if you mean it." };
    }
  }
  if (!(await revokeGrant(id, reason.trim(), now))) return { ok: false, message: "It was already revoked." };

  const warnings: string[] = [];
  const profile = grant.userId ? await getStoredProfileByUserId(grant.userId) : undefined;
  if (profile) {
    await cancelActivePublications(profile.id, "Your access to Scout ended.");
    if ((await getSubscriptionsForProfile(profile.id)).some((s) => ACCESS_STATUSES.has(s.status))) {
      warnings.push("This person has an active Paddle subscription. Revoking doesn't stop the billing: cancel it in Paddle.");
    }
  }
  return { ok: true, grant: { ...grant, revokedAt: now, revokedReason: reason.trim() }, warnings };
}
