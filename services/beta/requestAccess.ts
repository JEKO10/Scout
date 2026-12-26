import "server-only";

import { createHmac, hkdfSync } from "node:crypto";

import { hitRateLimit, insertBetaRequest } from "@/db/queries/betaRequests";
import { isMissingSchemaError, missingSchemaMessage } from "@/db/schemaErrors";
import {
  BETA_LIMITS,
  BETA_MESSAGES,
  BETA_SUCCESS_MESSAGE,
  type BetaRequestResult,
  betaRequestSchema,
} from "@/lib/beta/request";
import { safeErrorMessage } from "@/lib/logging/safeError";
import { track } from "@/services/analytics/track";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/**
 * A keyed hash, so the counters never hold an IP address or an email (and a
 * leaked table can't be reversed by hashing guesses). The key is derived from
 * TOKEN_ENCRYPTION_KEY for this purpose only. Without it: null (fail closed).
 */
export function keyedHash(kind: "ip" | "email" | "user", value: string): string | null {
  const secret = process.env.TOKEN_ENCRYPTION_KEY;
  if (!secret) return null;
  const key = Buffer.from(hkdfSync("sha256", secret, "", "scout:public-rate-limit:v1", 32));
  return createHmac("sha256", key).update(`${kind}:${value}`).digest("base64url").slice(0, 32);
}

/**
 * The client's network address for rate limiting, from a header only the
 * platform can set. On Vercel (VERCEL=1, Scout's only deployment, with no
 * proxy in front) `x-vercel-forwarded-for` is written by Vercel itself; a
 * value a client sends is not passed through. Anywhere else (local, another
 * host) request headers are untrusted, so the address is unknown and every
 * such request shares one "unknown" bucket: a forged header can never pick
 * a fresh per-network allowance.
 */
export function clientIpFrom(list: Headers, env: Record<string, string | undefined> = process.env): string | null {
  if (env.VERCEL !== "1") return null;
  const value = list.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
  return value && value.length <= 64 ? value : null;
}

const windowStart =(now: Date, size: number) => new Date(Math.floor(now.getTime() / size) * size);

export type BetaRequestContext = {
  /** The client's IP address as the platform reports it; null when unknown */
  ip: string | null;
  /** The hidden honeypot field: filled in only by bots */
  honeypot?: string | null;
  now?: Date;
};

/**
 * Records a request for private beta access. Never creates an account,
 * approves anyone or sends anything. Validation runs before any database
 * write; the rate limits count every valid attempt, new or repeated.
 */
export async function requestBetaAccess(
  input: unknown,
  { ip, honeypot, now = new Date() }: BetaRequestContext,
): Promise<BetaRequestResult> {
  // A bot that filled the hidden field gets the normal answer; nothing is stored
  if (honeypot) return { status: "success", message: BETA_SUCCESS_MESSAGE };

  const parsed = betaRequestSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path[0];
    return {
      status: "error",
      message: issue?.message ?? "Check the form and try again.",
      field: field === "email" || field === "xHandle" || field === "useCase" ? field : undefined,
    };
  }
  const { email, xHandle, useCase } = parsed.data;

  const ipKey = keyedHash("ip", ip?.trim() || "unknown");
  const emailKey = keyedHash("email", email);
  if (!ipKey || !emailKey) {
    console.error("beta requests: TOKEN_ENCRYPTION_KEY is missing, refusing requests");
    return { status: "error", message: BETA_MESSAGES.unavailable };
  }

  try {
    if ((await hitRateLimit(`beta:ip:${ipKey}`, windowStart(now, HOUR))) > BETA_LIMITS.perIpPerHour) {
      return { status: "error", message: BETA_MESSAGES.rateLimited };
    }
    if ((await hitRateLimit("beta:all", windowStart(now, HOUR))) > BETA_LIMITS.globalPerHour) {
      return { status: "error", message: BETA_MESSAGES.busy };
    }
    // Past the per-email limit: the usual answer, and nothing changes
    if ((await hitRateLimit(`beta:email:${emailKey}`, windowStart(now, DAY))) > BETA_LIMITS.perEmailPerDay) {
      return { status: "success", message: BETA_SUCCESS_MESSAGE };
    }

    const outcome = await insertBetaRequest({ email, xHandle: xHandle ?? null, useCase: useCase ?? null });
    // The event name only: never the email, handle or note
    if (outcome === "created") await track("beta_request_created");
    return { status: "success", message: BETA_SUCCESS_MESSAGE };
  } catch (error) {
    if (isMissingSchemaError(error)) console.error(missingSchemaMessage("Beta requests", "beta_requests"));
    else console.error("beta requests: couldn't store a request", safeErrorMessage(error));
    return { status: "error", message: BETA_MESSAGES.unavailable };
  }
}
