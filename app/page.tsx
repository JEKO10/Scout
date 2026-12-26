import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { Suspense } from "react";

import { TrackedLink, TrackView } from "@/components/analytics/Track";
import { Logo } from "@/components/Logo";
import { BetaRequestForm } from "@/components/marketing/BetaRequestForm";
import { InstagramWaitlist } from "@/components/marketing/InstagramWaitlist";
import { MobileMenu } from "@/components/marketing/MobileMenu";
import { SiteFooter } from "@/components/marketing/SiteFooter";
import { BETA_REQUEST_HREF, registrationOpen, signUpCta } from "@/lib/auth/registration";
import { getOptionalUser } from "@/lib/auth/session";
import { PLANS } from "@/lib/billing/plans";
import { PRICING_TIERS } from "@/lib/billing/pricing";
import { foundingSectionEnabled, instagramWaitlistEnabled } from "@/lib/features";
import {
  FAQ,
  FEATURES,
  FINAL_CTA,
  foundingOffer,
  HERO,
  INSTAGRAM,
  NAV_LINKS,
  PROBLEMS,
  SITE_DESCRIPTION,
  SITE_TITLE,
  STEPS,
  WHY,
} from "@/lib/site/landing";

export const metadata: Metadata = {
  title: { absolute: SITE_TITLE },
  description: SITE_DESCRIPTION,
  alternates: { canonical: "/" },
  openGraph: { type: "website", siteName: "Scout", title: SITE_TITLE, description: SITE_DESCRIPTION, url: "/" },
  twitter: { card: "summary_large_image", title: SITE_TITLE, description: SITE_DESCRIPTION },
};

export default function Home() {
  return (
    <main className="mk-page">
      <TrackView name="landing_view" />
      <header className="mk-nav-wrap">
        <nav className="mk-nav mk-shell" aria-label="Main navigation">
          <Logo height={30} />
          <div className="mk-nav-links">
            {NAV_LINKS.map((link) => (
              <a key={link.href} href={link.href}>
                {link.label}
              </a>
            ))}
          </div>
          <Suspense fallback={<NavActions signedIn={false} />}>
            <SessionNavActions />
          </Suspense>
          <MobileMenu>
            <nav aria-label="Mobile navigation">
              {NAV_LINKS.map((link) => (
                <a key={link.href} href={link.href}>
                  {link.label}
                </a>
              ))}
              <Link href="/auth/sign-in">Sign In</Link>
              <TrackedLink href={signUpCta().href} event="beta_cta_click" className="primary-button">
                {signUpCta().label}
              </TrackedLink>
            </nav>
          </MobileMenu>
        </nav>
      </header>

      <section className="mk-hero mk-shell" aria-labelledby="hero-title">
        <div className="mk-hero-copy enter-content">
          <p className="mk-badge">
            <span aria-hidden="true" /> {registrationOpen() ? "Open beta" : "Private beta"} · Built for X
          </p>
          <h1 id="hero-title">{HERO.title}</h1>
          <p className="mk-lede">{HERO.lede}</p>
          <p className="mk-brand-line">{HERO.brand}</p>
          <Suspense fallback={<HeroActions signedIn={false} />}>
            <SessionHeroActions />
          </Suspense>
          <ul className="mk-checks">
            <li>Drafts, never auto-posts</li>
            <li>No X password</li>
            <li>No card needed</li>
          </ul>
        </div>
        <InboxPreview />
      </section>

      <section className="mk-section mk-shell" aria-labelledby="problem-title">
        <div className="mk-section-head">
          <p className="mk-eyebrow">The problem</p>
          <h2 id="problem-title">Replying is the easy part. Finding where isn&apos;t.</h2>
          <p>Joining the right conversations takes time every single day, and that&apos;s what makes it hard to keep up.</p>
        </div>
        <div className="mk-problems">
          {PROBLEMS.map((item) => (
            <article key={item.title} className="mk-problem">
              <span className="mk-icon mk-icon-soft">
                <Icon name={item.icon} />
              </span>
              <h3>{item.title}</h3>
              <p>{item.body}</p>
            </article>
          ))}
        </div>
      </section>

      <section id="how-it-works" className="mk-section mk-shell" aria-labelledby="how-title">
        <div className="mk-section-head">
          <p className="mk-eyebrow">How it works</p>
          <h2 id="how-title">Scout does the legwork. You stay in charge.</h2>
          <p>No X password needed: Scout reads public posts through the official X API.</p>
        </div>
        <ol className="mk-steps">
          {STEPS.map((step, i) => (
            <li key={step.title} data-you={i === STEPS.length - 1 || undefined}>
              <span aria-hidden="true">{i + 1}</span>
              <h3>{step.title}</h3>
              <p>{step.body}</p>
            </li>
          ))}
        </ol>
        <p className="mk-draft-note">
          <strong>Drafts, not autopilot.</strong> Everything Scout writes is a suggestion waiting for your review.
          Publishing to X from Scout isn&apos;t switched on in the beta.
        </p>
      </section>

      <section id="product" className="mk-section mk-shell" aria-labelledby="features-title">
        <div className="mk-section-head">
          <p className="mk-eyebrow">Product</p>
          <h2 id="features-title">Built around your daily shortlist</h2>
          <p>Everything works from one understanding of you: your Scout Brain.</p>
        </div>
        <div className="mk-features">
          {FEATURES.map((feature) => (
            <article key={feature.title} className="mk-feature">
              <span className="mk-icon">
                <Icon name={feature.icon} />
              </span>
              <h3>{feature.title}</h3>
              <p>{feature.body}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="mk-section mk-shell" aria-labelledby="why-title">
        <div className="mk-why">
          <div>
            <p className="mk-eyebrow">Why Scout</p>
            <h2 id="why-title">A few good replies, not another hour of scrolling.</h2>
            <p className="mk-lede">
              Scout won&apos;t promise you followers. It takes the searching and the first draft off your plate, so
              the time you spend on X goes to the conversations that matter to you.
            </p>
          </div>
          <ul className="mk-why-list">
            {WHY.map((item) => (
              <li key={item.title}>
                <strong>{item.title}</strong>
                <span>{item.body}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section id="pricing" className="mk-section mk-shell" aria-labelledby="pricing-title">
        <div className="mk-section-head">
          <p className="mk-eyebrow">Pricing</p>
          <h2 id="pricing-title">Planned pricing</h2>
          <p>
            Paid plans aren&apos;t on sale yet: these are the prices we plan for after the beta. Every plan has monthly
            limits; none is unlimited.
          </p>
        </div>
        <div className="mk-pricing">
          {PRICING_TIERS.map((tier) => {
            const plan = PLANS[tier.id];
            const paid = tier.id !== "free";
            return (
              <article key={tier.id} className="mk-plan" data-recommended={tier.recommended || undefined}>
                <div className="mk-plan-head">
                  <h3>{tier.name}</h3>
                  <span className={paid ? "mk-plan-soon" : "mk-plan-tag"}>{paid ? "Planned pricing" : "Beta"}</span>
                </div>
                <p className="mk-plan-price">
                  <strong>${plan.monthlyPriceUsd}</strong> / month
                </p>
                <p className="mk-plan-desc">{tier.description}</p>
                <ul className="mk-ticks mk-ticks-small">
                  {planHighlights(tier.id, tier.features).map((feature) => (
                    <li key={feature}>{feature}</li>
                  ))}
                </ul>
                <TrackedLink
                  href={signUpCta().href}
                  event="pricing_cta_click"
                  className={tier.recommended ? "primary-button" : "secondary-button"}
                >
                  {signUpCta().label}
                </TrackedLink>
              </article>
            );
          })}
        </div>
        <p className="mk-pricing-note">
          Limits are counted in AI and X usage, shown above as approximate posts scored and reply drafts per month,
          and paced so they last the month. <Link href="/pricing">Full plan details</Link>
        </p>
      </section>

      {foundingSectionEnabled() && <FoundingOffer />}

      {instagramWaitlistEnabled() && (
        <section id="instagram" className="mk-section mk-shell" aria-labelledby="instagram-title">
          <div className="mk-instagram">
            <h2 id="instagram-title">{INSTAGRAM.title}</h2>
            <p>{INSTAGRAM.body}</p>
            <InstagramWaitlist requestHref={registrationOpen() ? null : BETA_REQUEST_HREF} />
          </div>
        </section>
      )}

      <section id="faq" className="mk-section mk-shell" aria-labelledby="faq-title">
        <div className="mk-section-head">
          <p className="mk-eyebrow">FAQ</p>
          <h2 id="faq-title">Questions, answered</h2>
        </div>
        <div className="mk-faq">
          {FAQ.map((item) => (
            <details key={item.q}>
              <summary>{item.q}</summary>
              <p>{item.a}</p>
            </details>
          ))}
        </div>
      </section>

      <section id="request-access" className="mk-final mk-shell" aria-labelledby="final-title">
        <div className="mk-final-copy">
          <h2 id="final-title">{FINAL_CTA.title}</h2>
          <p>{FINAL_CTA.note}</p>
          <ul className="mk-final-points">
            {FINAL_CTA.points.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        </div>
        <div className="mk-final-form">
          {registrationOpen() ? (
            <Link href="/auth/sign-up" className="primary-button mk-big">
              {signUpCta().label}
            </Link>
          ) : (
            <BetaRequestForm />
          )}
        </div>
      </section>

      <SiteFooter />
    </main>
  );
}

/** The plan's allowances in plain words: Free's own limits, paid tiers' first lines */
function planHighlights(id: string, features: string[]): string[] {
  return id === "free" ? features.slice(4, 8) : features.slice(0, 5);
}

/**
 * Day 75: the founding offer, behind FOUNDING_SECTION_ENABLED. Nothing is sold
 * here: the button leads to the beta request. This page is prerendered, so
 * switching the section on or off needs a redeploy.
 */
function FoundingOffer() {
  const offer = foundingOffer();
  return (
    <section id="founding" className="mk-section mk-shell" aria-labelledby="founding-title">
      <div className="mk-founding">
        <div>
          <p className="mk-eyebrow">Founding members</p>
          <h2 id="founding-title">{offer.title}</h2>
          <p className="mk-lede">{offer.lede}</p>
          <ul className="mk-ticks">
            {offer.points.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        </div>
        <div className="mk-founding-side">
          {offer.price ? (
            <p className="mk-plan-price">
              <strong>{offer.price}</strong> / month
            </p>
          ) : (
            <p className="mk-founding-placeholder">{offer.pricePlaceholder}</p>
          )}
          <TrackedLink href={signUpCta().href} event="founding_cta_click" className="primary-button mk-big">
            {signUpCta().label}
          </TrackedLink>
          <p className="mk-founding-note">{offer.note}</p>
        </div>
      </div>
    </section>
  );
}

/**
 * The hero visual: Scout's Home inbox (the real card types, labels and
 * actions), drawn in markup with example content. No numbers, scores or
 * results: there's nothing real to show yet, so nothing is invented.
 */
function InboxPreview() {
  return (
    <figure className="mk-preview" aria-label="Illustration of Scout's Home inbox with example content">
      <div className="mk-window">
        <div className="mk-window-bar" aria-hidden="true">
          <i />
          <i />
          <i />
          <span>Home</span>
        </div>
        <div className="mk-inbox" aria-hidden="true">
          <p className="mk-inbox-title">Ready for your review</p>
          <article className="mk-inbox-card">
            <p className="mk-inbox-label">
              <span className="mk-dot" data-kind="reply" /> Reply ready
            </p>
            <p className="mk-inbox-source">
              <b>@example_founder</b> · Anyone found a way to keep up with their niche on X without living on it all
              day?
            </p>
            <p className="mk-inbox-why">Why Scout picked this: a question you&apos;ve answered before, in your niche.</p>
            <p className="mk-inbox-draft">
              I keep a short list of accounts and check them once a day. Replying only where I have a real opinion
              beats scrolling for an hour.
            </p>
            <div className="mk-inbox-actions">
              <span data-primary>Approve</span>
              <span>Edit</span>
              <span>Regenerate</span>
              <span>Decline</span>
            </div>
          </article>
          <article className="mk-inbox-card">
            <p className="mk-inbox-label">
              <span className="mk-dot" data-kind="conversation" /> Worth joining
            </p>
            <p className="mk-inbox-source">
              <b>@example_studio</b> · How do you onboard new clients without endless back and forth?
            </p>
            <p className="mk-inbox-why">Why Scout picked this: client onboarding is one of your topics.</p>
            <div className="mk-inbox-actions">
              <span data-primary>Prepare reply</span>
              <span>Save</span>
              <span>Dismiss</span>
            </div>
          </article>
          <article className="mk-inbox-card mk-inbox-card-faded">
            <p className="mk-inbox-label">
              <span className="mk-dot" data-kind="post" /> Post ready
            </p>
            <p className="mk-inbox-draft">Three things I stopped doing this year that made client work calmer…</p>
          </article>
        </div>
      </div>
      <figcaption>Illustration with example content. You approve; you post.</figcaption>
    </figure>
  );
}

const iconPaths: Record<string, ReactNode> = {
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14a6.5 6.5 0 0 1 3.5 6" />
    </>
  ),
  pen: <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16zM13.5 6.5l4 4" />,
  chart: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  inbox: (
    <>
      <path d="M3 13h5l1.5 3h5L16 13h5" />
      <path d="M5.5 5h13L21 13v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6z" />
    </>
  ),
  brain: (
    <>
      <path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 0V7a3 3 0 0 0-3-3z" />
      <path d="M15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 0" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  layers: <path d="m12 3 9 5-9 5-9-5zM3 13l9 5 9-5M3 17.5l9 5 9-5" />,
};

function Icon({ name }: { name: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {iconPaths[name]}
    </svg>
  );
}

// The landing page stays static; only these links read the session, so a
// signed-in visitor goes straight to the app instead of the sign-in form.
async function SessionNavActions() {
  return <NavActions signedIn={Boolean(await getOptionalUser())} />;
}

async function SessionHeroActions() {
  return <HeroActions signedIn={Boolean(await getOptionalUser())} />;
}

function NavActions({ signedIn }: { signedIn: boolean }) {
  return signedIn ? (
    <div className="mk-nav-actions">
      <Link href="/dashboard" className="primary-button">
        Open dashboard
      </Link>
    </div>
  ) : (
    <div className="mk-nav-actions">
      <Link href="/auth/sign-in" className="secondary-button">
        Sign In
      </Link>
      <TrackedLink href={signUpCta().href} event="beta_cta_click" className="primary-button">
        {signUpCta().label}
      </TrackedLink>
    </div>
  );
}

function HeroActions({ signedIn }: { signedIn: boolean }) {
  return (
    <div className="mk-hero-actions">
      {signedIn ? (
        <Link href="/dashboard" className="primary-button mk-big">
          Open your dashboard <span aria-hidden="true">→</span>
        </Link>
      ) : (
        <TrackedLink href={signUpCta().href} event="hero_cta_click" className="primary-button mk-big">
          {signUpCta().label} <span aria-hidden="true">→</span>
        </TrackedLink>
      )}
      <TrackedLink href="#how-it-works" event="see_how_click" className="secondary-button mk-big">
        See How Scout Works
      </TrackedLink>
    </div>
  );
}
