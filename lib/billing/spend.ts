import "server-only";

// Day 47.1: one gate in front of every paid OpenAI and X request.
//
// Before a request is sent, its worst-case cost is reserved atomically:
//   - against the user's overall monthly cap (plan.monthlyApiCapUsd: OpenAI
//     and X together, every operation, onboarding, background jobs,
//     retries, lookups and syncs included), and
//   - for OpenAI, against Scout's daily OpenAI cap (OPENAI_DAILY_USD_LIMIT).
// Afterwards the reservation is settled to the estimated actual cost; when
// the outcome can't be known (network error, timeout, 5xx) it is kept.
// When safety can't be established (no cap configured, no user to charge,
// an unpriced model, the ledger unreachable) nothing is sent: fail closed.
//
// The caller says whose request it is with spendAs(profileId, fn); the
// OpenAI and X clients read it here, so no call site can forget to count.
import { AsyncLocalStorage } from "node:async_hooks";

import {
  adjustDailyAiSpend,
  adjustUserSpend,
  getSpendPlan,
  reserveDailyAiSpend,
  reserveUserSpend,
} from "@/db/queries/apiSpend";
import { safeErrorMessage } from "@/lib/logging/safeError";
import { opsAlert } from "@/services/monitoring/alerts";

import { AiLimitError } from "./limitError";
import { effectiveLimits } from "./plans";

export const MICROS_PER_USD = 1_000_000;

/** USD → integer micro-USD, rounded to the nearest micro (sub-micro noise from float prices is dropped) */
export function toMicros(usd: number): number {
  return Math.round(usd * MICROS_PER_USD);
}

/** A worst case is rounded up, so a reservation never undercounts */
export function ceilMicros(usd: number): number {
  return Math.ceil(usd * MICROS_PER_USD - 1e-6);
}

export function fromMicros(micros: number): number {
  return micros / MICROS_PER_USD;
}

export type SpendScope = "user" | "daily" | "unsafe";

/** A paid request refused before it was sent. The message is safe to show. */
export class SpendCapError extends AiLimitError {
  constructor(
    message: string,
    readonly scope: SpendScope,
  ) {
    super(message);
    this.name = "SpendCapError";
  }
}

const MESSAGES: Record<SpendScope, string> = {
  user: "This would go over your plan's monthly AI and X allowance, so Scout didn't send it. It opens again on the 1st (UTC).",
  daily: "Scout's AI capacity for today is used up. Try again tomorrow (after 00:00 UTC).",
  unsafe: "Scout couldn't confirm its spending limits, so nothing was sent. Try again in a few minutes.",
};

type Spender = {
  profileId: string | null;
  label: string;
  /** An offline evaluation: no database by design, bounded by its own budget (lib/evals) */
  offline?: boolean;
  /** The last refusal inside this run, so a client can rethrow it as itself */
  refusal?: SpendCapError;
};

const spenders = new AsyncLocalStorage<Spender>();

/** Runs `fn` with its paid requests charged to this user */
export function spendAs<T>(profileId: string, fn: () => Promise<T>): Promise<T> {
  return spenders.run({ profileId, label: "user" }, fn);
}

/**
 * Runs `fn` as a Scout-wide request no single user pays for (a lookup
 * cache shared by everyone, whose caller charged the user itself). Still
 * under Scout's daily OpenAI cap and X caps.
 */
export function spendShared<T>(label: string, fn: () => Promise<T>): Promise<T> {
  return spenders.run({ profileId: null, label }, fn);
}

/**
 * Runs `fn` as an offline scoring evaluation: a developer tool that runs
 * outside the app with the database blocked and its own required dollar
 * budget (lib/evals/scoring). Its requests can't use the ledgers, so they
 * skip them; refused on Vercel, where nothing may skip them.
 */
export function spendOffline<T>(fn: () => Promise<T>): Promise<T> {
  return spenders.run({ profileId: null, label: "offline-eval", offline: true }, fn);
}

export type Reservation = {
  profileId: string | null;
  month: string;
  /** Set when it also holds part of Scout's daily OpenAI cap */
  day: string | null;
  micros: number;
};

export function monthKey(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
}

export function dayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Scout's daily OpenAI cap in micro-USD, or null when it isn't configured (then nothing is sent) */
export function dailyAiCapMicros(): number | null {
  const raw = process.env.OPENAI_DAILY_USD_LIMIT;
  if (!raw) return null;
  const usd = Number(raw);
  return Number.isFinite(usd) && usd > 0 ? toMicros(usd) : null;
}

/** The database's own reason (a failed Drizzle query wraps it in `cause`), never the query's values */
function describe(error: unknown): string {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : null;
  return cause ?? (error instanceof Error ? error.message.split("\n")[0] : String(error));
}

function refuse(scope: SpendScope, detail: string): never {
  if (scope !== "user") console.error("Paid request refused", scope, detail);
  const error = new SpendCapError(MESSAGES[scope], scope);
  const spender = spenders.getStore();
  if (spender) spender.refusal = error;
  throw error;
}

/** The refusal recorded in the current spendAs run, if a request was refused */
export function lastRefusal(): SpendCapError | undefined {
  return spenders.getStore()?.refusal;
}

/**
 * Reserves a request's worst case, or throws SpendCapError without
 * reserving anything. `ceilingUsd` null means the cost can't be bounded.
 */
export async function reserveSpend(kind: "openai" | "x", ceilingUsd: number | null, now = new Date()): Promise<Reservation> {
  try {
    return await reserve(kind, ceilingUsd, now);
  } catch (error) {
    // Day 66: not a budget that ran out (the scheduler's checks report those) but a limit nobody could confirm
    if (error instanceof SpendCapError && error.scope === "unsafe" && !spenders.getStore()?.offline) await opsAlert("spend_unsafe", { provider: kind });
    throw error;
  }
}

async function reserve(kind: "openai" | "x", ceilingUsd: number | null, now: Date): Promise<Reservation> {
  const spender = spenders.getStore();
  if (!spender) refuse("unsafe", `${kind} request with no user to charge`);
  if (ceilingUsd === null || !Number.isFinite(ceilingUsd) || ceilingUsd < 0) refuse("unsafe", `${kind} request whose cost can't be bounded`);
  const micros = ceilMicros(ceilingUsd);
  const reservation: Reservation = { profileId: spender.profileId, month: monthKey(now), day: null, micros };
  if (spender.offline) {
    if (process.env.VERCEL) refuse("unsafe", "offline evaluation on Vercel");
    return reservation;
  }

  if (kind === "openai") {
    const cap = dailyAiCapMicros();
    if (cap === null) refuse("unsafe", "OPENAI_DAILY_USD_LIMIT is not set");
    let total: number | null;
    try {
      total = await reserveDailyAiSpend(dayKey(now), micros, cap);
    } catch (error) {
      refuse("unsafe", `daily ledger unreachable: ${describe(error)}`);
    }
    if (total === null) refuse("daily", `daily OpenAI cap ${cap} micros reached`);
    reservation.day = dayKey(now);
  }

  if (spender.profileId) {
    let total: number | null = null;
    let failure: string | null = null;
    try {
      const plan = await getSpendPlan(spender.profileId);
      if (!plan) failure = "no profile";
      else total = await reserveUserSpend(spender.profileId, reservation.month, micros, toMicros(effectiveLimits(plan.plan, plan.usageLimitOverrides).monthlyApiCapUsd));
    } catch (error) {
      failure = `user ledger unreachable: ${describe(error)}`;
    }
    if (failure !== null || total === null) {
      // Nothing is sent: the daily share goes back
      if (reservation.day) await adjustDailyAiSpend(reservation.day, -micros).catch(() => undefined);
      if (failure !== null) refuse("unsafe", failure);
      refuse("user", "monthly cap");
    }
  }
  return reservation;
}

/**
 * Replaces a reservation with what the request cost (0: X or OpenAI
 * refused it outright, nothing billed). Never throws: a settlement that
 * fails leaves the full reservation counted, which is the safe side.
 */
export async function settleSpend(reservation: Reservation, actualUsd: number): Promise<void> {
  const delta = toMicros(Math.max(0, actualUsd)) - reservation.micros;
  if (delta === 0) return;
  try {
    if (reservation.profileId) await adjustUserSpend(reservation.profileId, reservation.month, delta);
    if (reservation.day) await adjustDailyAiSpend(reservation.day, delta);
  } catch (error) {
    console.error("Settling a reservation failed; it stays counted", safeErrorMessage(error));
  }
}
