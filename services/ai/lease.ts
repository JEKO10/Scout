import "server-only";

// Day 47.1: one paid generation per (user, operation, target) at a time,
// across tabs, double clicks and server instances. A request that finds the
// lease held is refused before any AI call. A holder that crashed or hung
// loses the lease when it expires; if it then finishes anyway, stillHeld()
// is false and its result is dropped, so it can't overwrite the newer one.
// Regenerating stays possible: it is a new request once the lease is free.
import { randomUUID } from "node:crypto";

import { acquireGenerationLease, holdsGenerationLease, releaseGenerationLease } from "@/db/queries/apiSpend";
import { AiLimitError } from "@/lib/billing/limitError";
import { safeErrorMessage } from "@/lib/logging/safeError";

/**
 * How long a lease lasts: longer than the slowest call it covers (the
 * OpenAI SDK's retries included: OPENAI_TIMEOUT_MS and OPENAI_MAX_RETRIES in
 * lib/ai/client.ts), short enough that a crash doesn't block the user for long.
 */
export const LEASE_SECONDS = {
  reply: 180,
  content: 180,
  // Day 91: was 120, less than two attempts of 80 seconds
  revision: 180,
  // Held on the trend's own row (lockTrendInsight), not as a lease. Day 91: was 90
  insight: 180,
  brain: 600,
} as const;

export const BUSY_MESSAGE = "Scout is already writing this, in another tab or window. Wait a moment and try again.";

/** Thrown where a flow reports limits as errors; its message is safe to show */
export class GenerationBusyError extends AiLimitError {
  constructor() {
    super(BUSY_MESSAGE);
    this.name = "GenerationBusyError";
  }
}

export type GenerationLease = {
  /** False once the lease expired and someone else may have taken it: don't save */
  stillHeld: () => Promise<boolean>;
  release: () => Promise<void>;
};

/** The lease, or null when another request holds it */
export async function acquireLease(profileId: string, operation: string, target: string, ttlSeconds: number): Promise<GenerationLease | null> {
  const owner = randomUUID();
  if (!(await acquireGenerationLease(profileId, operation, target, owner, ttlSeconds))) return null;
  return {
    stillHeld: () => holdsGenerationLease(profileId, operation, target, owner),
    release: () => releaseGenerationLease(profileId, operation, target, owner).catch((error: unknown) => {
      // Not fatal: the lease expires on its own
      console.error("Releasing a generation lease failed", operation, safeErrorMessage(error));
    }),
  };
}

/**
 * Runs `fn` under the lease. Throws GenerationBusyError when another
 * request holds it. The lease is always released afterwards.
 */
export async function withLease<T>(
  profileId: string,
  operation: string,
  target: string,
  ttlSeconds: number,
  fn: (lease: GenerationLease) => Promise<T>,
): Promise<T> {
  const lease = await acquireLease(profileId, operation, target, ttlSeconds);
  if (!lease) throw new GenerationBusyError();
  try {
    return await fn(lease);
  } finally {
    await lease.release();
  }
}

/** Thrown when a holder's lease expired before it could save: the result is dropped */
export class StaleGenerationError extends AiLimitError {
  constructor() {
    super("This took too long and a newer request replaced it. Nothing was overwritten.");
    this.name = "StaleGenerationError";
  }
}

/** Throws StaleGenerationError when the lease was lost: call right before saving */
export async function assertStillHeld(lease: GenerationLease): Promise<void> {
  if (!(await lease.stillHeld())) throw new StaleGenerationError();
}
