import "server-only";

import { redirect } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";

import { getDeletionByUserId } from "@/db/queries/accountDeletions";
import { getProfileByUserId } from "@/db/queries/profiles";
import { isMissingSchemaError } from "@/db/schemaErrors";
import { auth } from "@/lib/auth/server";
import { track, trackDaily } from "@/services/analytics/track";
import { enterBilling, enterScout } from "@/services/beta/access";
import { opsAlert } from "@/services/monitoring/alerts";

/** The session, and whether the sign-in service failed to answer (then "no session" says nothing about the user) */
async function readSession() {
  const { data, error } = await auth.getSession();
  const status = error ? (error.status ?? 0) : null;
  const unavailable = status !== null && (status === 0 || status === 429 || status >= 500);
  if (unavailable) await opsAlert("auth_unavailable", { status });
  return { session: data, unavailable };
}

/** Current Neon Auth user, read from the session cookie on the server. */
export const requireUser = cache(async () => {
  // Defer to request time; otherwise Neon Auth logs prerender cookie errors
  await connection();
  const { session, unavailable } = await readSession();
  // Not a sign-out: the error page offers to try again, and the session is still there
  if (!session && unavailable) throw new Error("The sign-in service didn't answer.");
  if (!session) redirect("/auth/sign-in");
  return session.user;
});

/** Current user if signed in, null otherwise: for public pages (pricing). */
export const getOptionalUser = cache(async () => {
  await connection();
  const { session } = await readSession();
  return session?.user ?? null;
});

async function deletionStarted(userId: string): Promise<boolean> {
  try {
    return Boolean(await getDeletionByUserId(userId));
  } catch (error) {
    // Before the compliance migration there are no deletions to respect
    if (isMissingSchemaError(error)) return false;
    throw error;
  }
}

/**
 * Current user plus their Scout profile (created on first access). Day 65:
 * only with a valid beta grant, checked in the database on every request.
 */
export const requireProfile = cache(async () => {
  const user = await requireUser();
  // Day 40.1: a deleted (or being deleted) account is never recreated or used
  if (await deletionStarted(user.id)) redirect("/account-deleted");
  const entry = await enterScout(user);
  if (!entry.ok) redirect(entry.reason === "deleting" ? "/account-deleted" : "/no-access");
  const { profile } = entry;
  await trackDaily("app_active", profile.id);
  // A profile created in the last few minutes is a new sign-up (recorded once)
  if (Date.now() - profile.createdAt.getTime() < 10 * 60_000) {
    await track("signup_completed", { profileId: profile.id });
  }
  return { user, profile };
});

/**
 * Day 67: only for opening a checkout and the billing portal. Like
 * requireProfile, but also for someone whose access ended (lapsedBilling);
 * `mayBuy` says whether they may subscribe.
 */
export async function requireBillingProfile() {
  const user = await requireUser();
  if (await deletionStarted(user.id)) redirect("/account-deleted");
  const entry = await enterBilling(user);
  if (!entry.ok) redirect(entry.reason === "deleting" ? "/account-deleted" : "/no-access");
  return { user, profile: entry.profile, mayBuy: entry.mayBuy };
}

/**
 * Day 55: the signed-in user's existing profile, read only, for polling
 * endpoints: never creates a profile, never records an event, never
 * redirects. Null when signed out, without a profile, or being deleted.
 */
export async function getProfileReadOnly() {
  const user = await getOptionalUser();
  if (!user) return null;
  if (await deletionStarted(user.id)) return null;
  const profile = await getProfileByUserId(user.id);
  return profile && !profile.deletionRequestedAt ? profile : null;
}
