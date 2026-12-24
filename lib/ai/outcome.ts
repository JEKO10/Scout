// Day 66b2: what happened to one OpenAI request, and so what happens to its
// reservation (lib/billing/spend.ts). The rule: a reservation is released
// (or replaced by the reported cost) only when it is certain what OpenAI
// billed. When the outcome is unknown, the reservation stays, so spending can
// never go over a cap (Day 47.1).
//
//   not_sent   the request never reached OpenAI           → released (0)
//   rejected   OpenAI refused it before doing any work    → released (0)
//   completed  OpenAI answered and reported its usage     → settled to that cost
//   uncertain  anything else: timeout, dropped connection,
//              5xx, 408/409, an answer without usage      → kept in full

import { estimateCostUsd } from "./pricing";

export type OpenAIOutcome =
  | { kind: "not_sent"; reason: "aborted_before_send" | "connect_failed" }
  | { kind: "rejected"; status: number }
  | { kind: "completed"; actualUsd: number }
  | { kind: "uncertain"; reason: "aborted_in_flight" | "network" | "status" | "no_usage" };

/**
 * Statuses where OpenAI refuses a request before generating anything:
 * malformed or invalid request, bad key or permissions, unknown model,
 * too large, rate limit or quota. An allowlist: any other 4xx (or a status
 * a proxy invented) is treated as uncertain.
 */
export const REJECTED_BEFORE_PROCESSING: ReadonlySet<number> = new Set([400, 401, 403, 404, 413, 415, 422, 429]);

/**
 * Network errors that happen before a connection exists, so no request
 * bytes left this machine: the name didn't resolve, the connection was
 * refused, or the connection couldn't be opened in time. A reset or a
 * closed socket can happen after the request was sent, so they aren't here.
 */
export const CONNECT_FAILURE_CODES: ReadonlySet<string> = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"]);

function codeOf(value: unknown): string | null {
  const code = (value as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
}

/**
 * True only when every underlying cause is a connect failure. fetch wraps
 * the socket error in `cause`; trying several addresses (IPv4 and IPv6)
 * gives an AggregateError whose attempts must all have failed to connect.
 */
function failedToConnect(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const cause = error.cause;
  if (cause instanceof AggregateError) {
    return cause.errors.length > 0 && cause.errors.every((inner) => CONNECT_FAILURE_CODES.has(codeOf(inner) ?? ""));
  }
  const code = codeOf(cause) ?? codeOf(error);
  return code !== null && CONNECT_FAILURE_CODES.has(code);
}

/** The outcome when fetch threw instead of returning a response */
export function outcomeOfNetworkError(error: unknown, signal?: AbortSignal | null): OpenAIOutcome {
  // Cancelled (by the caller or the SDK's timeout) while under way: OpenAI may have the request
  if (signal?.aborted) return { kind: "uncertain", reason: "aborted_in_flight" };
  if (failedToConnect(error)) return { kind: "not_sent", reason: "connect_failed" };
  return { kind: "uncertain", reason: "network" };
}

type ResponseBody = {
  model?: unknown;
  usage?: { input_tokens?: unknown; output_tokens?: unknown; input_tokens_details?: { cached_tokens?: unknown } | null } | null;
} | null;

function errorCode(body: unknown): string | null {
  const code = (body as { error?: { code?: unknown } | null } | null | undefined)?.error?.code;
  return typeof code === "string" ? code : null;
}

/**
 * The outcome of a response. `body` is its parsed JSON (undefined when it
 * couldn't be read); `requestModel` prices it when the answer doesn't name
 * its model.
 */
export function outcomeOfResponse(status: number, body: unknown, requestModel: string | null): OpenAIOutcome {
  if (status >= 200 && status < 300) {
    const json = (body ?? null) as ResponseBody;
    const usage = json?.usage;
    if (!usage || typeof usage.input_tokens !== "number" || typeof usage.output_tokens !== "number") {
      return { kind: "uncertain", reason: "no_usage" };
    }
    const cached = usage.input_tokens_details?.cached_tokens;
    const model = typeof json.model === "string" ? json.model : (requestModel ?? "");
    const actualUsd = estimateCostUsd(model, {
      inputTokens: usage.input_tokens,
      cachedInputTokens: typeof cached === "number" ? cached : 0,
      outputTokens: usage.output_tokens,
    });
    // An unpriced model: the cost can't be known
    if (actualUsd === null || !Number.isFinite(actualUsd)) return { kind: "uncertain", reason: "no_usage" };
    return { kind: "completed", actualUsd };
  }
  // A prompt flagged by OpenAI's safety checks also comes back as 400; it can't be confirmed unbilled
  if (status === 400 && errorCode(body) === "invalid_prompt") return { kind: "uncertain", reason: "status" };
  if (REJECTED_BEFORE_PROCESSING.has(status)) return { kind: "rejected", status };
  return { kind: "uncertain", reason: "status" };
}

/** What the reservation becomes: a cost in USD to settle to, or null to keep it as reserved */
export function settlementUsd(outcome: OpenAIOutcome): number | null {
  switch (outcome.kind) {
    case "not_sent":
    case "rejected":
      return 0;
    case "completed":
      return outcome.actualUsd;
    case "uncertain":
      return null;
  }
}
