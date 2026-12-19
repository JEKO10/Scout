import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { DeleteAccount } from "@/components/account/DeleteAccount";
import { VerifyEmail } from "@/components/account/VerifyEmail";
import { LegalPage } from "@/components/marketing/LegalPage";
import { getOpenGrant } from "@/db/queries/betaGrants";
import { getStoredProfileByUserId } from "@/db/queries/profiles";
import { requireUser } from "@/lib/auth/session";
import { grantState } from "@/lib/beta/access";

export const metadata: Metadata = { title: "Private beta", robots: { index: false } };

/** Day 65: where a signed-in person without a valid beta grant lands. Nothing runs for them. */
export default function NoAccessPage() {
  return (
    <Suspense fallback={null}>
      <Status />
    </Suspense>
  );
}

async function Status() {
  const user = await requireUser();
  const [grant, profile] = await Promise.all([getOpenGrant(user.id), getStoredProfileByUserId(user.id)]);
  if (grant && grantState(grant, new Date()) === "active") redirect("/dashboard");

  // Never says whether an address was invited: only its owner, once verified, finds out
  if (!grant && !profile && !user.emailVerified) {
    return (
      <LegalPage title="Verify your email first" updated={null}>
        <p>Scout is an invitation-only beta. Invitations work only for a verified email address, so confirm yours and open Scout again.</p>
        <VerifyEmail />
        <SignOut />
      </LegalPage>
    );
  }
  return (
    <LegalPage title={profile ? "Your access to Scout has ended" : "Scout is invitation-only right now"} updated={null}>
      {profile ? (
        <p>
          Nothing runs for your account meanwhile: no scans, drafts, automations or scheduled posts. Your data is still stored, and it&apos;s here if
          your access is renewed. <Link href="/contact">Contact us</Link> if you think this is a mistake.
        </p>
      ) : (
        <p>
          This email address doesn&apos;t have an invitation. If you were invited, sign in with the address the invitation was sent to, or{" "}
          <Link href="/contact">contact us</Link>.
        </p>
      )}
      {profile && (
        <>
          <p>You can also delete your account and everything stored with it. This can&apos;t be undone.</p>
          <DeleteAccount />
        </>
      )}
      <SignOut />
    </LegalPage>
  );
}

const SignOut = () => (
  <p>
    <Link href="/auth/sign-out" prefetch={false}>
      Sign out
    </Link>
  </p>
);
