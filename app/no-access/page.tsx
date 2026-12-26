import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { DeleteAccount } from "@/components/account/DeleteAccount";
import { VerifyEmail } from "@/components/account/VerifyEmail";
import { ManageBillingButton } from "@/components/billing/ManageBillingButton";
import { LegalPage } from "@/components/marketing/LegalPage";
import { getOpenGrant } from "@/db/queries/betaGrants";
import { getSubscriptionsForProfile } from "@/db/queries/billing";
import { getStoredProfileByUserId } from "@/db/queries/profiles";
import { registrationOpen } from "@/lib/auth/registration";
import { requireUser } from "@/lib/auth/session";
import { resolveAccess } from "@/lib/beta/access";
import { isCheckoutOpen, readPaddleConfig } from "@/lib/paddle/config";
import { lapsedBilling, maySelfServe } from "@/services/beta/access";

export const metadata: Metadata = { title: registrationOpen() ? "Your access" : "Private beta", robots: { index: false } };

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
  // The same rule as the way in: someone who pays outlives an expired invitation
  if (resolveAccess(grant, user.id, profile?.plan ?? "free", new Date()).allowed) redirect("/dashboard");
  // Day 77: open registration lets them in there (e.g. they have just confirmed their email)
  if (await maySelfServe(user)) redirect("/dashboard");
  const open = registrationOpen();
  const [billing, subscriptions] = profile ? await Promise.all([lapsedBilling(user.id), getSubscriptionsForProfile(profile.id)]) : [null, []];
  const hasSubscription = subscriptions.some((s) => s.status !== "canceled");
  // One that is paused is resumed, never doubled (prepareCheckout refuses it too)
  const canStay = Boolean(billing?.mayBuy) && !hasSubscription && isCheckoutOpen(readPaddleConfig());

  // Never says whether an address was invited: only its owner, once verified, finds out
  if (!grant && !profile && !user.emailVerified) {
    return (
      <LegalPage title="Verify your email first" updated={null}>
        <p>
          {open
            ? "Scout needs a confirmed email address before it starts. Open the link we sent you, or ask for a new one, and then open Scout again."
            : "Scout is an invitation-only beta. Invitations work only for a verified email address, so confirm yours and open Scout again."}
        </p>
        <VerifyEmail />
        <SignOut />
      </LegalPage>
    );
  }
  return (
    <LegalPage title={profile ? "Your access to Scout has ended" : open ? "This account can't use Scout" : "Scout is invitation-only right now"} updated={null}>
      {profile ? (
        <p>
          Nothing runs for your account meanwhile: no scans, drafts, automations or scheduled posts. Your data is still stored, and it&apos;s here if
          your access is renewed. <Link href="/contact">Contact us</Link> if you think this is a mistake.
        </p>
      ) : open ? (
        <p>
          Scout isn&apos;t available for this account. <Link href="/contact">Contact us</Link> if you think this is a mistake.
        </p>
      ) : (
        <p>
          This email address doesn&apos;t have an invitation. If you were invited, sign in with the address the invitation was sent to, or{" "}
          <Link href="/contact">contact us</Link>.
        </p>
      )}
      {canStay && (
        <p>
          Your invitation has ended. You can keep using Scout with a paid plan: <Link href="/pricing">see plans</Link>.
        </p>
      )}
      {billing && subscriptions.length > 0 && (
        <>
          <p>{hasSubscription ? "You still have a subscription. You can manage or cancel it in Paddle." : "Your past invoices and receipts are in Paddle."}</p>
          <ManageBillingButton />
        </>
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
