"use server";

import { getDeletionByUserId } from "@/db/queries/accountDeletions";
import { getStoredProfileByUserId } from "@/db/queries/profiles";
import { auth } from "@/lib/auth/server";
import { requireUser } from "@/lib/auth/session";
import { safeErrorMessage } from "@/lib/logging/safeError";
import { deleteAccount, type DeleteAccountResult } from "@/services/account/deleteAccount";
import { TOO_MANY, withinUserLimit } from "@/services/security/userLimits";

/**
 * Neon Auth deletes the signed-in user (Better Auth's delete-user). True
 * only when Neon Auth says the user was deleted: if the project requires an
 * email confirmation or doesn't allow self-deletion, the login stays and the
 * deletion is reported as not finished.
 */
async function deleteNeonAuthUser(): Promise<boolean> {
  const result = (await auth.deleteUser({})) as { data?: { success?: boolean; message?: string } | null; error?: unknown };
  if (result.error || !result.data) return false;
  return result.data.success === true && /deleted/i.test(result.data.message ?? "");
}

/**
 * "Delete my account" (Settings), also used to retry a deletion that
 * stopped half way. The user types DELETE to confirm.
 */
export async function deleteAccountAction(confirmation: string): Promise<DeleteAccountResult | { ok: false; status: "invalid"; message: string; dataDeleted: false }> {
  const user = await requireUser();
  if (confirmation !== "DELETE") return { ok: false, status: "invalid", message: "Type DELETE to confirm.", dataDeleted: false };
  // Also for someone whose access ended: their data is still theirs to delete
  const profile = await getStoredProfileByUserId(user.id);
  // The data may already be gone (a retry of the sign-in step)
  const target = profile ?? (await getDeletionByUserId(user.id).then((record) => (record ? { id: record.profileId, userId: user.id } : null)));
  if (!target) return { ok: false, status: "invalid", message: "There's no account to delete.", dataDeleted: false };
  try {
    const result = await deleteAccount({ id: target.id, userId: user.id }, {
      deleteLogin: deleteNeonAuthUser,
      // Unverified, the address may be someone else's
      verifiedEmail: user.emailVerified ? user.email : null,
    });
    // The sign-in is gone: end the session cookie too (best effort; the deletion record blocks access either way)
    if (result.ok) await auth.signOut().catch(() => undefined);
    return result;
  } catch (error) {
    console.error("Account deletion failed", safeErrorMessage(error));
    return { ok: false, status: "needs_attention", message: "Something went wrong. Nothing more was deleted; try again.", dataDeleted: false };
  }
}

/** /no-access: asks Neon Auth to send its verification email again, only to the signed-in user's own address */
export async function resendVerificationAction(): Promise<string> {
  const user = await requireUser();
  if (user.emailVerified) return "Your email is already verified. Sign out and sign in again.";
  if (!(await withinUserLimit("verification_email", user.id))) return TOO_MANY;
  const { error } = await auth.sendVerificationEmail({ email: user.email, callbackURL: "/dashboard" });
  return error ? "The email couldn't be sent right now. Try again in a few minutes." : "Sent. Open the link in the email, then sign in again.";
}
