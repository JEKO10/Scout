import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { Suspense } from "react";

import { TrackView } from "@/components/analytics/Track";
import { Logo } from "@/components/Logo";
import { SiteFooter } from "@/components/marketing/SiteFooter";
import { PricingPlans } from "@/components/pricing/PricingPlans";
import { getProfileByUserId } from "@/db/queries/profiles";
import { betaStage } from "@/lib/auth/registration";
import { getOptionalUser } from "@/lib/auth/session";
import { canSubscribe, isOffer, isPaidTier, PRICING_TIERS, type PricingAccount } from "@/lib/billing/pricing";
import { countryFromHeader, isCheckoutOpen, isFoundingOpen, readPaddleConfig } from "@/lib/paddle/config";
import { ACCESS_STATUSES } from "@/lib/paddle/webhook";
import { PRICING_FAQ } from "@/lib/site/landing";
import { lapsedBilling, mayEnter } from "@/services/beta/access";
import { getBillingOverview } from "@/services/billing/account";

export const metadata: Metadata = {
  title: "Pricing",
  description: `Planned pricing for Scout: Free, Starter and Pro, each with clear monthly limits. Scout is in ${betaStage()}; paid plans aren't on sale yet.`,
  alternates: { canonical: "/pricing" },
};

// Public: the Subscribe buttons ask for sign-in, the page itself doesn't
export default function PricingPage({ searchParams }: PageProps<"/pricing">) {
  return (
    <main className="landing-page pricing-page">
      <TrackView name="pricing_view" />
      <nav className="landing-nav shell" aria-label="Main navigation">
        <Logo />
        <div>
          <Link href="/dashboard" className="nav-text-link">Dashboard</Link>
        </div>
      </nav>

      <section className="shell pricing-hero enter-content">
        <p className="eyebrow">Pricing</p>
        <h1>Pick how much Scout reads for you.</h1>
        <p>Every plan finds conversations worth joining and drafts replies in your voice. Bigger plans watch more accounts, more often.</p>
      </section>

      <section className="shell">
        <Suspense fallback={<PricingSkeleton />}>
          <Pricing searchParams={searchParams} />
        </Suspense>
      </section>

      <section className="shell pricing-faq" aria-labelledby="pricing-faq-title">
        <h2 id="pricing-faq-title">Questions about plans</h2>
        <div className="mk-faq">
          {PRICING_FAQ.map((item) => (
            <details key={item.q}>
              <summary>{item.q}</summary>
              <p>{item.a}</p>
            </details>
          ))}
        </div>
        <p className="pricing-faq-more">
          Something else? See the <Link href="/#faq">main FAQ</Link> or the <Link href="/refund-policy">refund policy</Link>.
        </p>
      </section>
      <SiteFooter />
    </main>
  );
}

async function Pricing({ searchParams }: { searchParams: PageProps<"/pricing">["searchParams"] }) {
  const [{ plan }, requestHeaders, user] = await Promise.all([searchParams, headers(), getOptionalUser()]);
  const paddle = readPaddleConfig();
  const account = user ? await pricingAccount(user) : null;
  const foundingOpen = isFoundingOpen(paddle);
  const checkoutOpen = isCheckoutOpen(paddle);
  // A plan picked before sign-in continues on return: its checkout or, while that's closed, the
  // waitlist (which needs access to Scout)
  const picked = user && isOffer(plan) && (plan !== "founding" || foundingOpen) && canSubscribe(account, plan) ? plan : null;

  return (
    <PricingPlans
      tiers={PRICING_TIERS}
      paddle={paddle}
      country={countryFromHeader(requestHeaders.get("x-vercel-ip-country"))}
      email={user?.email ?? null}
      userId={user?.id ?? null}
      account={account}
      checkoutOpen={checkoutOpen}
      foundingOpen={foundingOpen}
      resumePlan={checkoutOpen || !account?.accessEnded ? picked : null}
    />
  );
}

/** Read only: a signed-in user without a profile yet is simply on Free; one whose access ended is on no plan */
async function pricingAccount(user: Parameters<typeof mayEnter>[0]): Promise<PricingAccount> {
  const profile = await getProfileByUserId(user.id);
  if (!profile) {
    const lapsed = await lapsedBilling(user.id);
    // Without a profile: about to get in (Free), or someone the server would send to /no-access from every button
    const welcome = lapsed === null && (await mayEnter(user));
    return {
      currentTier: welcome ? "free" : null,
      subscription: null,
      freeStarterUntil: null,
      internal: false,
      mayBuy: lapsed?.mayBuy ?? welcome,
      accessEnded: lapsed !== null,
      neverAdmitted: lapsed === null && !welcome,
      paused: lapsed !== null && (await getBillingOverview(lapsed.profile)).subscription?.status === "paused",
    };
  }
  const billing = await getBillingOverview(profile);
  const granting = billing.subscription && ACCESS_STATUSES.has(billing.subscription.status) ? billing.subscription : null;
  const subscriptionTier = granting?.plan && isPaidTier(granting.plan) ? granting.plan : null;
  return {
    currentTier: subscriptionTier ?? (profile.plan === "internal" ? null : profile.plan),
    subscription: granting && { plan: subscriptionTier, founding: granting.founding, changeBlockedBy: granting.changeBlockedBy },
    freeStarterUntil: billing.freeStarterUntil,
    internal: profile.plan === "internal",
    mayBuy: true,
    accessEnded: false,
    paused: billing.subscription?.status === "paused",
  };
}

function PricingSkeleton() {
  return (
    <div className="pricing-grid" aria-hidden="true">
      {PRICING_TIERS.map((tier) => (
        <div key={tier.id} className="pricing-card skeleton" />
      ))}
    </div>
  );
}
