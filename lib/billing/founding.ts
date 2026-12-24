import type { PaidTierId } from "./pricing";

/**
 * Day 67: the founding plan is an offer, not a plan of its own: a separate
 * Paddle price that buys an existing plan's limits. So there's one set of
 * limits to enforce, and nothing in the database knows about it. Whether it's
 * on sale is decided on the server: isFoundingOpen in lib/paddle/config.ts.
 *
 * To stop selling it, turn the flag off and leave the price ID configured
 * while it has subscribers: without the ID they keep the plan, but Scout can't
 * tell them they'd give up the founding price by switching.
 */
export const FOUNDING_PLAN: { label: string; plan: PaidTierId; monthlyPriceUsd: number | null } = {
  label: "Founding member",
  /** Whose limits it buys. PROPOSED: Starter, what beta testers already have */
  plan: "starter",
  /** PLACEHOLDER: the owner sets it. Until then it can't be sold for real money */
  monthlyPriceUsd: null,
};
