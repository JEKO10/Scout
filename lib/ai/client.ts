import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import OpenAI from "openai";

import { lastRefusal, type Reservation, reserveSpend, settleSpend, spendAs, SpendCapError, spendOffline, spendShared } from "@/lib/billing/spend";
import { lightModelEnabled } from "@/lib/features";
import { opsAlert } from "@/services/monitoring/alerts";

import { costCeilingUsd } from "./ceiling";
import { type OpenAIOutcome, outcomeOfNetworkError, outcomeOfResponse, settlementUsd } from "./outcome";

// Override with env vars without touching code. OPENAI_MODEL is the shared
// fallback; each operation can have its own model.
const DEFAULT_MODEL = process.env.OPENAI_MODEL ?? "gpt-5.5";

export const AI_MODELS = {
  scoring: process.env.OPENAI_SCORING_MODEL ?? DEFAULT_MODEL,
  reply: process.env.OPENAI_REPLY_MODEL ?? DEFAULT_MODEL,
  brain: process.env.OPENAI_BRAIN_MODEL ?? DEFAULT_MODEL,
  /** Day 6 Brain eval (development only) */
  eval: DEFAULT_MODEL,
};

/**
 * Day 72: the model for a low-risk step, one that drafts a short list the
 * user reviews and edits before anything uses it (discovery search terms,
 * the customer profile). With LIGHT_MODEL_ENABLED it is OPENAI_LIGHT_MODEL;
 * otherwise the scoring model, as before. Never for scoring, lead checks or
 * writing: against 67 posts rated by a person, a small model found 16% of
 * the conversations worth joining instead of 67% (docs/cost-model.md).
 */
export function lightStepModel(): string {
  return lightModelEnabled() ? process.env.OPENAI_LIGHT_MODEL || "gpt-5.4-mini" : AI_MODELS.scoring;
}

let client: OpenAI | undefined;

/**
 * Day 40.1: every Responses API call goes out with `store: false`, so OpenAI
 * doesn't keep the response for later retrieval (the API's default is to
 * store it). Scout never uses stored responses (no previous_response_id, no
 * files, vector stores or conversations), so nothing depends on storage.
 * Applied here, once, so no call site can forget it. This does not change
 * OpenAI's own abuse-monitoring retention or account-level data settings.
 */
export const OPENAI_STORE = false;

function withoutStorage(openai: OpenAI): OpenAI {
  const parse = openai.responses.parse.bind(openai.responses);
  const create = openai.responses.create.bind(openai.responses);
  openai.responses.parse = ((body: Parameters<typeof parse>[0], options?: Parameters<typeof parse>[1]) =>
    parse({ ...body, store: OPENAI_STORE }, options)) as typeof openai.responses.parse;
  openai.responses.create = ((body: Parameters<typeof create>[0], options?: Parameters<typeof create>[1]) =>
    create({ ...body, store: OPENAI_STORE } as Parameters<typeof create>[0], options)) as typeof openai.responses.create;
  return openai;
}

/**
 * Day 87b (approved, docs/owner-decisions.md B3): the SDK tries a failed
 * request once more, not twice (its default). Each attempt with an unknown
 * outcome keeps its whole reservation, so during an OpenAI outage this is what
 * a user's month pays for nothing. Automatic drafts pass 0.
 */
export const OPENAI_MAX_RETRIES = 1;

/**
 * Day 91 (approved, docs/owner-decisions.md B8): how long one attempt may
 * take, the whole answer included. The SDK's default is 10 minutes, longer
 * than Vercel lets a request run. Two attempts fit in the 3 minutes an
 * Autopilot task and a generation lease last. Scoring took 15 to 35 seconds a
 * call; writing was never measured, so confirm the number after the first
 * real calls. An attempt that times out keeps its whole reservation.
 */
export const OPENAI_TIMEOUT_MS = 80_000;

/**
 * Day 91: building the Scout Brain is the longest answer (up to 10,000 output
 * tokens, never measured). Two attempts fit in the 5 minutes set as
 * maxDuration on the pages that build one (app/onboarding, app/dashboard/overview).
 */
export const OPENAI_BRAIN_TIMEOUT_MS = 140_000;

/** Day 87b: the signal the caller passed in (null: none), to tell its cancellation from the SDK's timeout */
const callerSignals = new AsyncLocalStorage<{ signal: AbortSignal | null }>();

/**
 * Whether the SDK gave up waiting. Both abort the same signal; a request
 * outside getOpenAI can't be told apart, so it isn't one.
 */
function sdkTimedOut(init?: RequestInit): boolean {
  const caller = callerSignals.getStore();
  return Boolean(init?.signal?.aborted && caller && !caller.signal?.aborted);
}

/**
 * Day 47.1: every request to OpenAI goes through here. Its worst case
 * (prompt bytes at the input price + max_output_tokens at the output price,
 * see ./ceiling) is reserved against the user's monthly cap and Scout's
 * daily OpenAI cap before it is sent, retries included (each attempt is its
 * own request). Afterwards it is settled to the usage OpenAI reports. A
 * request with no max_output_tokens or an unpriced model can't be bounded,
 * so it is never sent.
 * Exported for tests only (tests/day66b2.test.ts); app code goes through getOpenAI.
 */
export async function guardedFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const body = typeof init?.body === "string" ? init.body : null;
  let model: string | null = null;
  let maxOutputTokens: number | null = null;
  try {
    const parsed = body ? (JSON.parse(body) as { model?: unknown; max_output_tokens?: unknown }) : {};
    if (typeof parsed.model === "string") model = parsed.model;
    if (typeof parsed.max_output_tokens === "number" && parsed.max_output_tokens > 0) maxOutputTokens = parsed.max_output_tokens;
  } catch {
    // Not JSON: unbounded, refused below
  }
  const ceiling = body && model && maxOutputTokens ? costCeilingUsd(model, [body], maxOutputTokens) : null;

  let reservation: Reservation;
  try {
    reservation = await reserveSpend("openai", ceiling);
  } catch (error) {
    if (!(error instanceof SpendCapError)) throw error;
    // A 400 the SDK won't retry; the wrapper below rethrows the refusal itself
    return new Response(JSON.stringify({ error: { message: error.message, type: "scout_spend_cap", code: "scout_spend_cap" } }), {
      status: 400,
      headers: { "content-type": "application/json", "x-should-retry": "false" },
    });
  }

  // Day 66b2: the reservation is released or settled only when the outcome is certain (./outcome)
  // Cancelled while the reservation was being made: nothing goes out
  if (init?.signal?.aborted) {
    await settle(reservation, { kind: "not_sent", reason: "aborted_before_send" });
    throw init.signal.reason ?? new DOMException("This operation was aborted", "AbortError");
  }

  let response: Response;
  try {
    response = await globalThis.fetch(input, init);
  } catch (error) {
    await reportNoAnswer(init);
    await settle(reservation, outcomeOfNetworkError(error, init?.signal));
    throw error;
  }
  if (!response.ok) await reportFailure(response);
  // Unreadable body: undefined (an answer without usage is then uncertain)
  const json: unknown = await response.clone().json().catch(() => undefined);
  // The answer started and never finished, or can't be read
  if (response.ok && json === undefined) await reportNoAnswer(init);
  await settle(reservation, outcomeOfResponse(response.status, json, model));
  return response;
}

/** Applies an outcome to its reservation; an uncertain one stays reserved in full */
async function settle(reservation: Reservation, outcome: OpenAIOutcome): Promise<void> {
  const usd = settlementUsd(outcome);
  if (usd !== null) await settleSpend(reservation, usd);
}

/** No usable answer: the SDK's timeout or the network. A request the caller cancelled isn't OpenAI's failure */
async function reportNoAnswer(init?: RequestInit): Promise<void> {
  if (sdkTimedOut(init)) await reportFailure(null, "timeout");
  else if (!init?.signal?.aborted) await reportFailure(null);
}

/** Day 66: OpenAI failures a person has to fix or know about; the status and OpenAI's own code only, never its message */
async function reportFailure(response: Response | null, reason?: "timeout"): Promise<void> {
  const status = response?.status ?? 0;
  if (status === 401 || status === 403) await opsAlert("openai_auth", { status });
  else if (status === 429) {
    const body = (await response!.clone().json().catch(() => null)) as { error?: { code?: unknown } } | null;
    await opsAlert(body?.error?.code === "insufficient_quota" ? "openai_quota" : "openai_rate_limited", { status });
  } else if (status === 0 || status >= 500) await opsAlert("openai_unavailable", { status, reason });
}

type Responses = OpenAI["responses"];

/**
 * The only place that creates an OpenAI client; the key never leaves the
 * server. Day 47.1: every call names the user it is for; its cost is
 * reserved against their monthly cap (and Scout's daily cap) before it is
 * sent. A refusal is thrown as SpendCapError (an AiLimitError).
 * `{ shared }`: Scout-wide work no single user pays for (Scout's daily cap only).
 * `{ offlineEval }`: the offline scoring evaluation (own budget, no database; see spendOffline).
 */
export function getOpenAI(spender: string | { shared: string } | { offlineEval: true }): { responses: Pick<Responses, "parse" | "create"> } {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is not set.");
  }
  client ??= withoutStorage(new OpenAI({ apiKey: process.env.OPENAI_API_KEY, fetch: guardedFetch, maxRetries: OPENAI_MAX_RETRIES, timeout: OPENAI_TIMEOUT_MS }));
  const base = client;
  const charged = <T>(signal: AbortSignal | null | undefined, call: () => Promise<T>): Promise<T> => {
    const run = async () => {
      try {
        return await callerSignals.run({ signal: signal ?? null }, async () => await call());
      } catch (error) {
        throw lastRefusal() ?? error;
      }
    };
    if (typeof spender === "string") return spendAs(spender, run);
    if ("shared" in spender) return spendShared(spender.shared, run);
    return spendOffline(run);
  };
  return {
    responses: {
      parse: ((body: Parameters<Responses["parse"]>[0], options?: Parameters<Responses["parse"]>[1]) =>
        charged(options?.signal, () => base.responses.parse(body, options))) as Responses["parse"],
      create: ((body: Parameters<Responses["create"]>[0], options?: Parameters<Responses["create"]>[1]) =>
        charged(options?.signal, () => base.responses.create(body as never, options) as Promise<unknown>)) as unknown as Responses["create"],
    },
  };
}
