import "server-only";

import { hitRateLimit } from "@/db/queries/betaRequests";
import { safeErrorMessage } from "@/lib/logging/safeError";
import { keyedHash } from "@/services/beta/requestAccess";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * Day 76: how often one signed-in person may do things that send an email or a
 * Slack message, call Paddle, or store another row each time. Generous for
 * real use, tight enough to stop a script. Not here: AI and X calls (the
 * plan's budgets and the spending caps limit those), and on purpose
 * cancelling or keeping a subscription and opening the billing portal.
 */
export const USER_LIMITS = {
  verification_email: { windowMs: HOUR, max: 5 },
  slack: { windowMs: HOUR, max: 40 },
  billing: { windowMs: HOUR, max: 30 },
  csv_import: { windowMs: HOUR, max: 20 },
  /** Drafts copied, opinions, test posts, notes, observations and logged contacts */
  new_rows: { windowMs: HOUR, max: 120 },
  /** Checks run 0.7 s after typing stops, and once per visible draft */
  draft_checks: { windowMs: MINUTE, max: 120 },
} as const;

export type UserLimit = keyof typeof USER_LIMITS;

export const TOO_MANY = "That's a lot in a short time. Try again a bit later.";

/**
 * Counts this attempt and says whether it's within the limit. `id` is the
 * profile's (or, before there is one, the sign-in's) id, always taken from
 * the session; only its keyed hash is stored, for two days at most. Fixed
 * windows, in the counters of the public forms. Without counters: refused.
 */
export async function withinUserLimit(limit: UserLimit, id: string, now = new Date()): Promise<boolean> {
  const { windowMs, max } = USER_LIMITS[limit];
  const key = keyedHash("user", id);
  if (!key) {
    console.error("user limits: TOKEN_ENCRYPTION_KEY is missing, refusing");
    return false;
  }
  try {
    return (await hitRateLimit(`user:${limit}:${key}`, new Date(Math.floor(now.getTime() / windowMs) * windowMs))) <= max;
  } catch (error) {
    console.error("user limits: couldn't count", safeErrorMessage(error));
    return false;
  }
}
