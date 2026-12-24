// Paddle.js settings, read on the server and passed to the client components
// that need them. Only public values: the client-side token and price IDs are
// meant for the browser. The server API key (PADDLE_API_KEY) never goes here.

import { FOUNDING_PLAN } from "@/lib/billing/founding";
import { foundingPlanEnabled } from "@/lib/features";

export type PaddleEnvironment = "sandbox" | "production";

export type PaddleClientConfig = {
  environment: PaddleEnvironment;
  token: string;
  /** `founding` is optional: null when it isn't set, or isn't a price of its own */
  priceIds: { starter: string; pro: string; founding: string | null };
};

export type PaddleConfigResult =
  | { ok: true; config: PaddleClientConfig }
  | { ok: false; problems: string[] };

/**
 * Never defaults the environment: a missing or unknown value is an error, so a
 * misconfigured deploy can't quietly talk to the wrong Paddle account.
 */
export function readPaddleConfig(): PaddleConfigResult {
  const environment = process.env.NEXT_PUBLIC_PADDLE_ENVIRONMENT;
  const token = process.env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN;
  const starter = process.env.NEXT_PUBLIC_PADDLE_STARTER_PRICE_ID;
  const pro = process.env.NEXT_PUBLIC_PADDLE_PRO_PRICE_ID;

  const problems: string[] = [];
  if (environment !== "sandbox" && environment !== "production") {
    problems.push(
      environment
        ? `NEXT_PUBLIC_PADDLE_ENVIRONMENT must be "sandbox" or "production", got "${environment}"`
        : "NEXT_PUBLIC_PADDLE_ENVIRONMENT is not set",
    );
  }
  if (!token) problems.push("NEXT_PUBLIC_PADDLE_CLIENT_TOKEN is not set");
  // Paddle prefixes client tokens by environment: test_ (sandbox), live_ (production)
  else if (environment === "sandbox" && !token.startsWith("test_")) {
    problems.push("NEXT_PUBLIC_PADDLE_CLIENT_TOKEN is not a sandbox token (test_…)");
  } else if (environment === "production" && !token.startsWith("live_")) {
    problems.push("NEXT_PUBLIC_PADDLE_CLIENT_TOKEN is not a live token (live_…)");
  }
  if (!starter?.startsWith("pri_")) problems.push("NEXT_PUBLIC_PADDLE_STARTER_PRICE_ID is missing or not a price ID (pri_…)");
  if (!pro?.startsWith("pri_")) problems.push("NEXT_PUBLIC_PADDLE_PRO_PRICE_ID is missing or not a price ID (pri_…)");

  if (problems.length) return { ok: false, problems };
  // Day 67: a wrong founding price only closes that offer, never the other plans
  const founding = process.env.NEXT_PUBLIC_PADDLE_FOUNDING_PRICE_ID;
  const foundingValid = founding?.startsWith("pri_") && founding !== starter && founding !== pro;
  return {
    ok: true,
    config: {
      environment: environment as PaddleEnvironment,
      token: token!,
      priceIds: { starter: starter!, pro: pro!, founding: foundingValid ? founding! : null },
    },
  };
}

/**
 * Two-letter country from Vercel's geo header, or undefined so Paddle detects
 * the visitor's location from their IP. Vercel uses "XX"-style codes for
 * unknown locations; those are dropped, never sent to Paddle.
 */
export function countryFromHeader(value: string | null): string | undefined {
  if (!value) return undefined;
  const code = value.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || code === "XX" || code === "T1") return undefined;
  return code;
}

/**
 * Whether paid plans can be bought. Real payments need live Paddle billing;
 * Sandbox checkout is a developer tool, so on a deployed app it stays closed
 * (paid plans show as "coming soon") and only local development can use it.
 *
 * Day 67: live keys alone don't open it. Taking real money also needs
 * PADDLE_LIVE_ENABLED=true (owner gate G5). Webhooks, the billing portal and
 * cancellation never look at this: who already pays can always manage it.
 */
export function isCheckoutOpen(config: PaddleConfigResult): boolean {
  if (!config.ok) return false;
  if (config.config.environment === "production") return process.env.PADDLE_LIVE_ENABLED === "true";
  return process.env.NODE_ENV !== "production";
}

/**
 * Day 67: whether the founding plan can be bought now. People who already
 * bought it keep it whatever this says: the webhook goes by the price alone.
 * Real money needs a price the owner has set, not the placeholder.
 */
export function isFoundingOpen(config: PaddleConfigResult, monthlyPriceUsd: number | null = FOUNDING_PLAN.monthlyPriceUsd): boolean {
  if (!foundingPlanEnabled() || !config.ok || !config.config.priceIds.founding || !isCheckoutOpen(config)) return false;
  return config.config.environment === "sandbox" || monthlyPriceUsd !== null;
}
