import "server-only";

import { getFreeStarterEnd, getOpenGrant } from "@/db/queries/betaGrants";
import { findGrantingSubscriptionSince, getSubscriptionsForProfile } from "@/db/queries/billing";
import type { BillingSubscription, Profile } from "@/db/schema";
import { registrationOpen } from "@/lib/auth/registration";
import { resolveAccess } from "@/lib/beta/access";
import type { PlanId } from "@/lib/billing/plans";
import type { OfferId, PaidTierId } from "@/lib/billing/pricing";
import {
  cancelSubscription as cancelInPaddle,
  createPortalSession,
  type ProrationMode,
  removeScheduledChange,
  updateSubscriptionPrice,
} from "@/lib/paddle/api";
import { createCheckoutBinding } from "@/lib/paddle/binding";
import { isCheckoutOpen, isFoundingOpen, readPaddleConfig } from "@/lib/paddle/config";
import { ACCESS_STATUSES, paddleSubscriptionSchema } from "@/lib/paddle/webhook";

import { applySubscriptionState, offerForPrice, PLAN_RANK } from "./paddleWebhook";

export type SubscriptionSummary = {
  id: string;
  plan: PlanId | null;
  /** Day 67: bought at the founding price; switching plans gives that price up */
  founding: boolean;
  status: string;
  /** Recurring price in minor units and its currency, as Paddle reported it */
  unitPrice: { amount: string; currencyCode: string } | null;
  currentPeriodEndsAt: Date | null;
  scheduledChange: { action: string; effectiveAt: Date } | null;
  /** Why the plan can't be switched right now; null when it can */
  changeBlockedBy: string | null;
};

/** Day 67: where the user lands once a paid subscription ends */
export type AfterPaid = "free" | "free_starter" | "no_access";

export type BillingOverview = {
  /** The plan in effect */
  plan: PlanId;
  /** Day 65: Starter comes free with the beta invitation, until then (null: it doesn't) */
  freeStarterUntil: Date | null;
  subscription: SubscriptionSummary | null;
  /** If the subscription ends with its current period: in the private beta that isn't always Free */
  afterPaid: AfterPaid;
  /** Whether there's a Paddle customer to open the billing portal for */
  hasBillingAccount: boolean;
};

/** The subscription that matters: the best one granting access, else a paused one */
function pickSubscription(subscriptions: BillingSubscription[]): BillingSubscription | null {
  const granting = subscriptions
    .filter((s) => ACCESS_STATUSES.has(s.status))
    .sort((a, b) => (b.plan ? PLAN_RANK[b.plan] : -1) - (a.plan ? PLAN_RANK[a.plan] : -1));
  if (granting[0]) return granting[0];
  return subscriptions.filter((s) => s.status === "paused").sort((a, b) => +b.lastEventAt - +a.lastEventAt)[0] ?? null;
}

function changeBlockedBy(subscription: BillingSubscription): string | null {
  if (!subscription.plan) return "This subscription isn't on a current Scout plan.";
  if (subscription.status === "past_due") return "Update your payment method in Manage billing first.";
  if (subscription.status === "paused") return "Resume your subscription in Manage billing first.";
  const change = subscription.scheduledChange;
  if (change) {
    const when = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(change.effectiveAt));
    if (change.action === "cancel") return `Your subscription ends ${when}. Keep it first, then switch.`;
    if (change.action === "pause") return `Your subscription pauses ${when}. Change that in Manage billing first.`;
    if (change.action === "resume") return `Your subscription resumes ${when}. You can switch after that.`;
    return "Your subscription has a scheduled change. Manage it in Manage billing first.";
  }
  return null;
}

export async function getBillingOverview(profile: Pick<Profile, "id" | "plan" | "userId">): Promise<BillingOverview> {
  const [subscriptions, freeStarterUntil, grant] = await Promise.all([
    getSubscriptionsForProfile(profile.id),
    profile.plan === "starter" ? getFreeStarterEnd(profile.id) : null,
    getOpenGrant(profile.userId),
  ]);
  const chosen = pickSubscription(subscriptions);
  const paidUntil = chosen?.scheduledChange ? new Date(chosen.scheduledChange.effectiveAt) : (chosen?.currentPeriodEndsAt ?? new Date());
  const next = resolveAccess(grant, profile.userId, "free", paidUntil);
  return {
    plan: profile.plan,
    freeStarterUntil,
    // Day 77: while registration is open, an invitation that ran out continues on Free (enterScout)
    afterPaid: next.allowed ? (next.plan === "starter" ? "free_starter" : "free") : next.reason === "expired" && registrationOpen() ? "free" : "no_access",
    hasBillingAccount: subscriptions.length > 0,
    subscription: chosen && {
      id: chosen.paddleSubscriptionId,
      plan: chosen.plan,
      founding: offerForPrice(chosen.priceId) === "founding",
      status: chosen.status,
      unitPrice: chosen.unitPrice,
      currentPeriodEndsAt: chosen.currentPeriodEndsAt,
      scheduledChange: chosen.scheduledChange
        ? { action: chosen.scheduledChange.action, effectiveAt: new Date(chosen.scheduledChange.effectiveAt) }
        : null,
      changeBlockedBy: changeBlockedBy(chosen),
    },
  };
}

/** A short-lived link to Paddle's customer portal for this user's subscriptions */
export async function openBillingPortal(profile: Pick<Profile, "id">): Promise<string | null> {
  const subscriptions = await getSubscriptionsForProfile(profile.id);
  if (subscriptions.length === 0) return null;
  const latest = [...subscriptions].sort((a, b) => +b.lastEventAt - +a.lastEventAt)[0];
  const active = subscriptions.filter((s) => s.status !== "canceled").map((s) => s.paddleSubscriptionId);
  return createPortalSession(latest.paddleCustomerId, active);
}

export type BillingResult<T = object> = ({ ok: true } & T) | { ok: false; message: string };

/** Applies a subscription entity Paddle returned from one of our own API calls */
async function applyFromApi(entity: unknown): Promise<void> {
  const state = paddleSubscriptionSchema.parse(entity);
  await applySubscriptionState(state, state.updated_at ? new Date(state.updated_at) : new Date(), null);
}

async function currentGranting(profileId: string): Promise<BillingSubscription | null> {
  const subscription = pickSubscription(await getSubscriptionsForProfile(profileId));
  return subscription && ACCESS_STATUSES.has(subscription.status) ? subscription : null;
}

/**
 * What the server allows before a checkout opens: the price comes from
 * Scout's configuration (never from the browser), and nobody who already
 * pays gets a second subscription. The webhook enforces the same rule.
 */
export async function prepareCheckout(
  profile: Pick<Profile, "id" | "plan" | "userId">,
  target: OfferId,
): Promise<BillingResult<{ priceId: string; binding: string }>> {
  const config = readPaddleConfig();
  if (!config.ok) return { ok: false, message: "Checkout isn't configured." };
  if (!isCheckoutOpen(config)) return { ok: false, message: "Paid plans are coming soon. Join the waitlist instead." };
  if (profile.plan === "internal") {
    return { ok: false, message: "Internal accounts aren't billed and can't subscribe." };
  }
  const current = pickSubscription(await getSubscriptionsForProfile(profile.id));
  if (current && ACCESS_STATUSES.has(current.status)) {
    return { ok: false, message: "You already have a subscription. Switch plans instead of subscribing again." };
  }
  // Day 67: a paused one can resume and bill again; two would then have to be untangled
  if (current) return { ok: false, message: "Your subscription is paused. Resume or cancel it in Manage billing instead of subscribing again." };
  const priceId = config.config.priceIds[target];
  if (!priceId || (target === "founding" && !isFoundingOpen(config))) {
    return { ok: false, message: "The founding plan isn't available right now." };
  }
  return {
    ok: true,
    priceId,
    // Signed and expiring: the webhook links the subscription only to this account
    binding: createCheckoutBinding({ userId: profile.userId, tier: target }),
  };
}

/**
 * Starter ↔ Pro on the existing subscription, never a second one. Upgrades
 * charge the prorated difference now; downgrades take effect now and the
 * credit goes to the next bill. Paddle's response is applied right away; the
 * webhook that follows confirms the same state.
 */
export async function changePlan(profile: Pick<Profile, "id" | "plan">, target: PaidTierId): Promise<BillingResult<{ plan: PlanId }>> {
  const config = readPaddleConfig();
  if (!config.ok) return { ok: false, message: "Billing isn't configured." };
  if (!isCheckoutOpen(config)) return { ok: false, message: "Plan changes open when paid plans launch." };

  const subscription = await currentGranting(profile.id);
  if (!subscription) return { ok: false, message: "You don't have an active subscription to change." };
  const blocked = changeBlockedBy(subscription);
  if (blocked) return { ok: false, message: blocked };
  if (subscription.plan === target) return { ok: false, message: "You're already on this plan." };

  const mode: ProrationMode =
    PLAN_RANK[target] > PLAN_RANK[subscription.plan!] ? "prorated_immediately" : "prorated_next_billing_period";
  await applyFromApi(await updateSubscriptionPrice(subscription.paddleSubscriptionId, config.config.priceIds[target], mode));
  return { ok: true, plan: target };
}

/** Cancels at the end of the billing period: the plan stays until then */
export async function cancelAtPeriodEnd(profile: Pick<Profile, "id">): Promise<BillingResult<{ endsAt: Date | null }>> {
  const subscription = await currentGranting(profile.id);
  if (!subscription) return { ok: false, message: "You don't have an active subscription." };
  if (subscription.scheduledChange?.action === "cancel") return { ok: false, message: "Your subscription is already set to end." };
  if (subscription.status === "past_due") {
    return { ok: false, message: "Your last payment failed. Cancel it in Manage billing." };
  }
  await applyFromApi(await cancelInPaddle(subscription.paddleSubscriptionId, "next_billing_period"));
  return { ok: true, endsAt: subscription.currentPeriodEndsAt };
}

/** Undoes a scheduled cancellation: the subscription renews as usual */
export async function keepSubscription(profile: Pick<Profile, "id">): Promise<BillingResult> {
  const subscription = await currentGranting(profile.id);
  if (subscription?.scheduledChange?.action !== "cancel") return { ok: false, message: "Your subscription isn't set to end." };
  await applyFromApi(await removeScheduledChange(subscription.paddleSubscriptionId));
  return { ok: true };
}

/** After checkout: has the verified webhook created the subscription yet? */
export async function checkoutConfirmation(
  profile: Pick<Profile, "id">,
  since: Date,
): Promise<{ status: "confirmed"; plan: PlanId | null } | { status: "pending" }> {
  const subscription = await findGrantingSubscriptionSince(profile.id, since);
  return subscription ? { status: "confirmed", plan: subscription.plan } : { status: "pending" };
}
