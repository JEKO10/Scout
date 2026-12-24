import "server-only";

import OpenAI from "openai";

import { lastRefusal, type Reservation, reserveSpend, settleSpend, spendAs, SpendCapError, spendOffline, spendShared } from "@/lib/billing/spend";
import { opsAlert } from "@/services/monitoring/alerts";

import { costCeilingUsd } from "./ceiling";
import { estimateCostUsd } from "./pricing";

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
 * Day 47.1: every request to OpenAI goes through here. Its worst case
 * (prompt bytes at the input price + max_output_tokens at the output price,
 * see ./ceiling) is reserved against the user's monthly cap and Scout's
 * daily OpenAI cap before it is sent, retries included (each attempt is its
 * own request). Afterwards it is settled to the usage OpenAI reports. A
 * request with no max_output_tokens or an unpriced model can't be bounded,
 * so it is never sent.
 */
async function guardedFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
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

  // A network error or timeout propagates with the reservation kept: OpenAI may have done the work
  let response: Response;
  try {
    response = await globalThis.fetch(input, init);
  } catch (error) {
    // A request the caller cancelled isn't OpenAI's failure
    if (!init?.signal?.aborted) await reportFailure(null);
    throw error;
  }
  if (!response.ok) await reportFailure(response);
  if (response.ok) {
    try {
      const json = (await response.clone().json()) as { model?: string; usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } } };
      const usage = json.usage;
      const actual =
        usage && typeof usage.input_tokens === "number" && typeof usage.output_tokens === "number"
          ? estimateCostUsd(json.model ?? model ?? "", {
              inputTokens: usage.input_tokens,
              cachedInputTokens: usage.input_tokens_details?.cached_tokens ?? 0,
              outputTokens: usage.output_tokens,
            })
          : null;
      // No usage or no price: the reservation stays (the safe side)
      if (actual !== null) await settleSpend(reservation, actual);
    } catch {
      // Unreadable body: the reservation stays
    }
  } else if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 409) {
    // OpenAI refused the request outright (bad request, auth, rate limit): nothing was generated
    await settleSpend(reservation, 0);
  }
  // 408, 409 and 5xx: the outcome is unknown, the reservation stays
  return response;
}

/** Day 66: OpenAI failures a person has to fix or know about; the status and OpenAI's own code only, never its message */
async function reportFailure(response: Response | null): Promise<void> {
  const status = response?.status ?? 0;
  if (status === 401 || status === 403) await opsAlert("openai_auth", { status });
  else if (status === 429) {
    const body = (await response!.clone().json().catch(() => null)) as { error?: { code?: unknown } } | null;
    await opsAlert(body?.error?.code === "insufficient_quota" ? "openai_quota" : "openai_rate_limited", { status });
  } else if (status === 0 || status >= 500) await opsAlert("openai_unavailable", { status });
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
  client ??= withoutStorage(new OpenAI({ apiKey: process.env.OPENAI_API_KEY, fetch: guardedFetch }));
  const base = client;
  const charged = <T>(call: () => Promise<T>): Promise<T> => {
    const run = async () => {
      try {
        return await call();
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
        charged(() => base.responses.parse(body, options))) as Responses["parse"],
      create: ((body: Parameters<Responses["create"]>[0], options?: Parameters<Responses["create"]>[1]) =>
        charged(() => base.responses.create(body as never, options) as Promise<unknown>)) as unknown as Responses["create"],
    },
  };
}
