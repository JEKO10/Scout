import Link from "next/link";

import { Logo } from "@/components/Logo";
import { BETA_REQUEST_HREF, betaStage, registrationOpen } from "@/lib/auth/registration";

/** Public pages: product and legal links */
export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="site-footer-inner mk-shell">
        <div className="site-footer-brand">
          <Logo height={28} />
          <p>Scout does the work. You make the decisions.</p>
        </div>
        <nav aria-label="Product">
          <h2>Product</h2>
          <Link href="/#product">Features</Link>
          <Link href="/#how-it-works">How it works</Link>
          <Link href="/#pricing">Pricing</Link>
          <Link href="/#faq">FAQ</Link>
        </nav>
        <nav aria-label="Company">
          <h2>Company</h2>
          <Link href="/contact">Contact</Link>
          <Link href="/terms">Terms</Link>
          <Link href="/privacy">Privacy</Link>
          <Link href="/refund-policy">Refund policy</Link>
        </nav>
        <nav aria-label="Account">
          <h2>Account</h2>
          <Link href="/auth/sign-in">Sign in</Link>
          {registrationOpen() ? <Link href="/auth/sign-up">Create an account</Link> : <Link href={BETA_REQUEST_HREF}>Request beta access</Link>}
        </nav>
      </div>
      <p className="site-footer-note mk-shell">
        Scout is in {betaStage()}. X is a trademark of X Corp.; Scout isn&apos;t affiliated with X.
      </p>
    </footer>
  );
}
