import type { Metadata } from "next";
import Link from "next/link";

import { LegalPage } from "@/components/marketing/LegalPage";
import { BETA_REQUEST_HREF, betaStage, registrationOpen } from "@/lib/auth/registration";
import { CONTACT_X_HANDLE, contactEmail } from "@/lib/site/contact";

export const metadata: Metadata = {
  title: "Contact",
  description: "How to reach the people behind Scout.",
  alternates: { canonical: "/contact" },
};

/**
 * Only real channels are shown: no placeholders. Until the public address
 * is configured (lib/site/contact.ts) the page says so plainly, and beta
 * access is described as closed, not as an application that goes nowhere.
 */
export default function ContactPage() {
  const email = contactEmail();
  const handle = CONTACT_X_HANDLE;
  const hasChannel = Boolean(email || handle);
  const closed = !registrationOpen();

  return (
    <LegalPage title="Contact" updated="December 19, 2026">
      {hasChannel ? (
        <>
          <p>Questions, feedback, bugs, billing or data requests: we read everything during the beta.</p>
          <ul>
            {email && (
              <li>
                Email: <a href={`mailto:${email}`}>{email}</a>
              </li>
            )}
            {handle && (
              <li>
                On X:{" "}
                <a href={`https://x.com/${handle}`} target="_blank" rel="noreferrer">
                  @{handle}
                </a>
              </li>
            )}
          </ul>
        </>
      ) : (
        <p>Scout is in {betaStage()}. A public contact address isn&apos;t available yet.</p>
      )}

      {closed && (
        <>
          <h2 id="beta-access">Beta access</h2>
          <p>
            Beta access is currently closed to new sign-ups: Scout is invitation-only. You can request access on the home page; requests are reviewed by hand, and
            an invitation works only for the email address it was sent to.
          </p>
          <p>
            <Link href={BETA_REQUEST_HREF} className="primary-button">
              Request beta access
            </Link>
          </p>
        </>
      )}

      <h2>If you already have an account</h2>
      <ul>
        <li>
          <Link href="/auth/sign-in">Sign in</Link> as usual.
        </li>
        <li>
          You can delete your account in Settings; the <Link href="/privacy">Privacy Policy</Link> explains what happens.
        </li>
        <li>
          Refunds are described in the <Link href="/refund-policy">Refund Policy</Link>.
        </li>
        {email && <li>For billing, include the email address of your Scout account.</li>}
      </ul>
    </LegalPage>
  );
}
