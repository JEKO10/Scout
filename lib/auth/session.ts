import "server-only";

import { redirect } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";

import { getDeletionByUserId } from "@/db/queries/accountDeletions";
import { getProfileByUserId } from "@/db/queries/profiles";
import { isMissingSchemaError } from "@/db/schemaErrors";
import { auth } from "@/lib/auth/server";
import { track } from "@/services/analytics/track";
import { enterScout } from "@/services/beta/access";

/** Current Neon Auth user, read from the session cookie on the server. */
export const requireUser = cache(async () => {
  // Defer to request time; otherwise Neon Auth logs prerender cookie errors
  await connection();
  const { data: session } = await auth.getSession();
  if (!session) redirect("/auth/sign-in");
  return session.user;
});

/** Current user if signed in, null otherwise: for public pages (pricing). */
export const getOptionalUser = cache(async () => {
  await connection();
  const { data: session } = await auth.getSession();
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
  // A profile created in the last few minutes is a new sign-up (recorded once)
  if (Date.now() - profile.createdAt.getTime() < 10 * 60_000) {
    await track("signup_completed", { profileId: profile.id });
  }
  return { user, profile };
});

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
