"use client";

import { CheckoutEventNames } from "@paddle/paddle-js";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { changePlanAction, joinWaitlistAction, prepareCheckoutAction } from "@/actions/billing";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { LiveRegion } from "@/components/ui/LiveRegion";
import { betaStage, registrationOpen, signUpCta } from "@/lib/auth/registration";
import { FOUNDING_PLAN } from "@/lib/billing/founding";
import { PLANS } from "@/lib/billing/plans";
import { canSubscribe, type OfferId, type PaidTierId, type PricingAccount, type PricingTier } from "@/lib/billing/pricing";
import { closeCheckout, loadPaddle, onPaddleEvent } from "@/lib/paddle/client";
import type { PaddleConfigResult } from "@/lib/paddle/config";

type PaidPrice = { total: string; interval: string | null };

type Prices =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; byTier: Partial<Record<OfferId, PaidPrice>> };

const INTERVAL_LABEL = { day: "day", week: "week", month: "month", year: "year" } as const;
const date = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export function PricingPlans({
  tiers,
  paddle,
  country,
  email,
  userId,
  account,
  resumePlan,
  checkoutOpen,
  foundingOpen,
}: {
  tiers: PricingTier[];
  paddle: PaddleConfigResult;
  /** From the request's geo header; undefined lets Paddle detect it */
  country: string | undefined;
  /** Signed-in user's email (prefilled in checkout); null when signed out */
  email: string | null;
  /** Neon Auth user ID, sent as customData so the webhook knows whose subscription it is */
  userId: string | null;
  /** Signed-in user's plan and subscription; null when signed out */
  account: PricingAccount | null;
  resumePlan: OfferId | null;
  /**
   * Paid plans can be bought: only with live Paddle billing (or locally, for
   * Sandbox testing). Otherwise they're shown as coming soon, with a waitlist.
   */
  checkoutOpen: boolean;
  /** Day 67: the founding price is on sale too (its flag and its own Paddle price) */
  foundingOpen: boolean;
}) {
  const router = useRouter();
  const config = paddle.ok ? paddle.config : null;
  const [prices, setPrices] = useState<Prices>(
    paddle.ok ? { status: "loading" } : { status: "error", message: "Checkout isn't configured." },
  );
  const [opening, setOpening] = useState<OfferId | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  // State updates are async; the ref stops a double click opening two checkouts
  const openRef = useRef(false);
  const resumed = useRef(false);
  const [switching, setSwitching] = useState<PaidTierId | null>(null);
  const [joining, setJoining] = useState<PaidTierId | null>(null);
  const [confirming, setConfirming] = useState<PaidTierId | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const subscription = account?.subscription ?? null;

  // Localized prices, exactly as Paddle formats them (not loaded before launch)
  useEffect(() => {
    if (!config || !checkoutOpen) return;
    let active = true;
    const { starter, pro } = config.priceIds;
    const founding = foundingOpen ? config.priceIds.founding : null;
    loadPaddle(config)
      .then((instance) =>
        instance.PricePreview({
          items: [
            { priceId: starter, quantity: 1 },
            { priceId: pro, quantity: 1 },
            ...(founding ? [{ priceId: founding, quantity: 1 }] : []),
          ],
          ...(country ? { address: { countryCode: country } } : {}),
        }),
      )
      .then((result) => {
        if (!active) return;
        const byTier: Partial<Record<OfferId, PaidPrice>> = {};
        for (const item of result.data.details.lineItems) {
          const tier = item.price.id === starter ? "starter" : item.price.id === pro ? "pro" : item.price.id === founding ? "founding" : null;
          if (!tier) continue;
          const cycle = item.price.billingCycle;
          byTier[tier] = {
            total: item.formattedTotals.total,
            interval: cycle ? (cycle.frequency === 1 ? INTERVAL_LABEL[cycle.interval] : `${cycle.frequency} ${cycle.interval}s`) : null,
          };
        }
        setPrices({ status: "ready", byTier });
      })
      .catch((error: unknown) => {
        console.error("Paddle price preview failed", error);
        if (active) setPrices({ status: "error", message: "Couldn't load prices. Refresh to try again." });
      });
    return () => {
      active = false;
    };
  }, [config, country, checkoutOpen, foundingOpen]);

  // Checkout lifecycle: unlock on close/error, confirmation page on completion.
  // Completion here is only what the browser saw; plans change via webhooks.
  useEffect(
    () =>
      onPaddleEvent((event) => {
        if (event.name === CheckoutEventNames.CHECKOUT_CLOSED) {
          openRef.current = false;
          setOpening(null);
        } else if (event.name === CheckoutEventNames.CHECKOUT_ERROR) {
          console.error("Paddle checkout error", event);
          setCheckoutError(event.detail || "Checkout ran into a problem. Try again.");
        } else if (event.name === CheckoutEventNames.CHECKOUT_COMPLETED) {
          const transaction = event.data?.transaction_id;
          closeCheckout();
          router.push(transaction ? `/checkout/success?transaction=${encodeURIComponent(transaction)}` : "/checkout/success");
        }
      }),
    [router],
  );

  const subscribe = useCallback(
    (tier: OfferId) => {
      if (!config) return;
      if (!email || !userId) {
        router.push(`/auth/sign-in?redirectTo=${encodeURIComponent(`/pricing?plan=${tier}`)}`);
        return;
      }
      // One subscription per user: an existing one is switched, never doubled
      if (!canSubscribe(account, tier)) return;
      if (openRef.current) return;
      openRef.current = true;
      setOpening(tier);
      setCheckoutError(null);
      // The server checks the account and picks the price; the browser only says which tier
      Promise.all([prepareCheckoutAction(tier), loadPaddle(config)])
        .then(([prepared, instance]) => {
          if (!prepared.ok) {
            openRef.current = false;
            setOpening(null);
            setCheckoutError(prepared.message);
            return;
          }
          // Remembered for /checkout/success: confirmations count from here
          try {
            sessionStorage.setItem("scout-checkout-started", new Date().toISOString());
          } catch {}
          instance.Checkout.open({
            items: [{ priceId: prepared.priceId, quantity: 1 }],
            customer: { email: prepared.email },
            customData: { scoutBinding: prepared.binding },
            settings: { displayMode: "overlay", variant: "one-page" },
          });
        })
        .catch((error: unknown) => {
          console.error("Paddle checkout failed to open", error);
          openRef.current = false;
          setOpening(null);
          setCheckoutError("Couldn't open checkout. Try again in a moment.");
        });
    },
    [config, email, userId, account, router],
  );

  async function confirmSwitch() {
    if (!confirming) return;
    const tier = confirming;
    setSwitching(tier);
    setSwitchError(null);
    setNotice(null);
    const result = await changePlanAction(tier);
    setSwitching(null);
    if (!result.ok) {
      // Kept in the dialog, next to what the user just tried
      setSwitchError(result.message);
      return;
    }
    setConfirming(null);
    setNotice({ ok: true, text: result.message ?? "Plan changed." });
    router.refresh();
  }

  const joinWaitlist = useCallback(
    async (tier: PaidTierId) => {
      if (!email) {
        // Closed beta: the private beta request, not a sign-up form that would refuse them
        router.push(registrationOpen() ? `/auth/sign-up?redirectTo=${encodeURIComponent(`/pricing?plan=${tier}`)}` : signUpCta().href);
        return;
      }
      setJoining(tier);
      const result = await joinWaitlistAction(tier);
      setJoining(null);
      setNotice({ ok: result.ok, text: result.message });
    },
    [email, router],
  );

  // Back from sign-in with a plan picked: its checkout (or the waitlist) continues
  useEffect(() => {
    if (!resumePlan || resumed.current) return;
    if (checkoutOpen && (prices.status !== "ready" || !prices.byTier[resumePlan])) return;
    resumed.current = true;
    // Plain history update: a router navigation would re-render the server page
    window.history.replaceState(null, "", "/pricing");
    if (checkoutOpen) subscribe(resumePlan);
    // After this render: joining updates state
    else if (resumePlan !== "founding") void Promise.resolve().then(() => joinWaitlist(resumePlan));
  }, [resumePlan, prices, subscribe, checkoutOpen, joinWaitlist]);

  return (
    <>
      {!checkoutOpen && (
        <p className="pricing-test-note">Scout is in {betaStage()}. Paid plans aren&apos;t on sale yet: the prices shown are planned for after the beta.</p>
      )}
      {checkoutOpen && !paddle.ok && (
        <div className="form-message pricing-alert" data-status="error" role="alert">
          <strong>Paid plans are unavailable: checkout isn&apos;t configured.</strong>
          <ul>
            {paddle.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}
      {checkoutOpen && paddle.ok && paddle.config.environment === "sandbox" && (
        <p className="pricing-test-note">Test environment: payments use Paddle Sandbox and no real money is charged.</p>
      )}
      <LiveRegion>
        {notice && (
          <p className="form-message pricing-alert" data-status={notice.ok ? "success" : "error"}>
            {notice.text}
          </p>
        )}
      </LiveRegion>
      {checkoutError && (
        <p className="form-message pricing-alert" data-status="error" role="alert">
          {checkoutError}
        </p>
      )}

      {foundingOpen && canSubscribe(account, "founding") && (
        <article className="pricing-card pricing-founding">
          <header>
            <div className="pricing-card-title">
              <h2>{FOUNDING_PLAN.label}</h2>
              <span className="pricing-badge">For early users</span>
            </div>
            <p>Everything in {PLANS[FOUNDING_PLAN.plan].label}, with the same limits, at the founding price.</p>
          </header>
          <div className="pricing-price" aria-live="polite">
            <PaidPriceView prices={prices} tier="founding" />
          </div>
          <button
            type="button"
            className="primary-button pricing-cta"
            disabled={prices.status !== "ready" || !prices.byTier.founding || opening !== null}
            onClick={() => subscribe("founding")}
          >
            {opening === "founding" ? "Opening checkout…" : email ? "Become a founding member" : "Sign in to subscribe"}
          </button>
          {account?.freeStarterUntil && <InvitationNote until={account.freeStarterUntil} />}
        </article>
      )}

      <div className="pricing-grid">
        {tiers.map((tier) => (
          <article key={tier.id} className="pricing-card" data-recommended={tier.recommended || undefined}>
            <header>
              <div className="pricing-card-title">
                <h2>{tier.name}</h2>
                {!checkoutOpen && tier.id !== "free" ? (
                  <span className="pricing-badge pricing-badge-soon">Planned pricing</span>
                ) : (
                  tier.recommended && <span className="pricing-badge">Recommended</span>
                )}
              </div>
              <p>{tier.description}</p>
            </header>

            <div className="pricing-price" aria-live="polite">
              {tier.id === "free" ? (
                <>
                  <strong>$0</strong>
                  <span>/month</span>
                </>
              ) : (
                <PaidPriceView prices={prices} tier={tier.id} listPriceUsd={checkoutOpen ? undefined : PLANS[tier.id].monthlyPriceUsd} />
              )}
            </div>

            {/* The free Starter of an invitation can be bought once checkout is open */}
            {account?.currentTier === tier.id && !(checkoutOpen && account.freeStarterUntil) ? (
              <span className="pricing-current pricing-cta">Your plan</span>
            ) : account?.internal && tier.id !== "free" ? (
              <span className="pricing-current pricing-cta">Internal account: not billed</span>
            ) : account?.neverAdmitted ? (
              <Link href="/no-access" className="secondary-button pricing-cta">
                Check your access
              </Link>
            ) : account && !account.mayBuy ? (
              // Their own billing, if they still pay, is reachable from there
              <Link href="/no-access" className="secondary-button pricing-cta">
                Your beta access has ended
              </Link>
            ) : account?.paused ? (
              // Resumed where it's managed, never bought a second time
              <>
                <Link href={account.accessEnded ? "/no-access" : "/account/settings"} className="secondary-button pricing-cta">
                  Manage your subscription
                </Link>
                <p className="pricing-card-note">Your subscription is paused. Resume or cancel it there.</p>
              </>
            ) : account?.accessEnded && (tier.id === "free" || !checkoutOpen) ? (
              <Link href="/no-access" className="secondary-button pricing-cta">
                Your invitation has ended
              </Link>
            ) : tier.id === "free" ? (
              subscription ? (
                <>
                  <Link href="/account/settings" className="secondary-button pricing-cta">
                    Cancel in Settings
                  </Link>
                  <p className="pricing-card-note">Plan &amp; billing → Manage billing.</p>
                </>
              ) : (
                <Link href={email ? "/dashboard" : signUpCta().href} className="secondary-button pricing-cta">
                  {email ? "Open dashboard" : registrationOpen() ? "Start free" : signUpCta().label}
                </Link>
              )
            ) : !checkoutOpen ? (
              subscription ? (
                <p className="pricing-card-note">Plan changes open when paid plans launch.</p>
              ) : (
                <button
                  type="button"
                  className="secondary-button pricing-cta"
                  disabled={joining !== null}
                  onClick={() => joinWaitlist(tier.id as PaidTierId)}
                >
                  {joining === tier.id ? "Joining…" : !email && !registrationOpen() ? signUpCta().label : "Join the waitlist"}
                </button>
              )
            ) : subscription ? (
              <>
                <button
                  type="button"
                  className={`${tier.recommended ? "primary-button" : "secondary-button"} pricing-cta`}
                  disabled={switching !== null || subscription.changeBlockedBy !== null}
                  onClick={() => {
                    setSwitchError(null);
                    setConfirming(tier.id as PaidTierId);
                  }}
                >
                  {switching === tier.id ? "Switching…" : `Switch to ${tier.name}`}
                </button>
                <p className="pricing-card-note">
                  {subscription.changeBlockedBy ??
                    (tier.id === "pro"
                      ? "Takes effect immediately. You pay the difference for the rest of this billing period."
                      : "Takes effect immediately. Unused time on your current plan is credited to your next bill.")}
                </p>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className={`${tier.recommended ? "primary-button" : "secondary-button"} pricing-cta`}
                  disabled={prices.status !== "ready" || !prices.byTier[tier.id] || opening !== null}
                  onClick={() => subscribe(tier.id as PaidTierId)}
                >
                  {opening === tier.id ? "Opening checkout…" : email ? "Subscribe" : "Sign in to subscribe"}
                </button>
                {account?.freeStarterUntil && <InvitationNote until={account.freeStarterUntil} />}
              </>
            )}

            <ul className="pricing-features">
              {tier.features.map((feature) => (
                <li key={feature}>{feature}</li>
              ))}
            </ul>
          </article>
        ))}
      </div>

      <ConfirmDialog
        open={confirming !== null}
        title={confirming === "pro" ? "Upgrade to Pro?" : "Switch to Starter?"}
        confirmLabel={confirming === "pro" ? "Upgrade to Pro" : "Switch to Starter"}
        pending={switching !== null}
        error={switchError}
        onConfirm={confirmSwitch}
        onCancel={() => setConfirming(null)}
      >
        {confirming && (
          <SwitchSummary
            tier={confirming}
            founding={subscription?.founding ?? false}
            price={prices.status === "ready" ? prices.byTier[confirming] : undefined}
          />
        )}
      </ConfirmDialog>
    </>
  );
}

/** An invitation already includes Starter for free: say when paying starts */
function InvitationNote({ until }: { until: Date }) {
  return (
    <p className="pricing-card-note">
      Your invitation includes Starter for free until {date.format(until)}. If you subscribe now, billing starts today.
    </p>
  );
}

/** What changes when the plan is switched; amounts are Paddle's own strings */
function SwitchSummary({ tier, founding, price }: { tier: PaidTierId; founding: boolean; price: PaidPrice | undefined }) {
  const upgrade = tier === "pro";
  return (
    <ul className="confirm-dialog-list">
      <li>
        <strong>{upgrade ? "Pro" : "Starter"} limits apply right away.</strong>
      </li>
      <li>
        {upgrade
          ? "The price difference for the rest of this billing period is charged now to the payment method on file."
          : "The unused part of this period is credited to your next bill. Nothing is charged now."}
      </li>
      {founding && (
        <li>
          <strong>You give up your founding price.</strong> Switching back later is at the regular price.
        </li>
      )}
      {price && (
        <li>
          From your next renewal:{" "}
          <strong>
            {price.total}
            {price.interval && `/${price.interval}`}
          </strong>
          .
        </li>
      )}
    </ul>
  );
}

function PaidPriceView({ prices, tier, listPriceUsd }: { prices: Prices; tier: OfferId; listPriceUsd?: number }) {
  if (listPriceUsd !== undefined) {
    // Before launch: the planned list price in USD (Paddle localizes it at checkout)
    return (
      <>
        <strong>${listPriceUsd}</strong>
        <span>/month</span>
      </>
    );
  }
  if (prices.status === "loading") return <span className="pricing-price-loading">Loading price…</span>;
  const price = prices.status === "ready" ? prices.byTier[tier] : undefined;
  if (!price) return <span className="pricing-price-error">{prices.status === "error" ? prices.message : "Price unavailable"}</span>;
  return (
    <>
      <strong>{price.total}</strong>
      {price.interval && <span>/{price.interval}</span>}
    </>
  );
}
