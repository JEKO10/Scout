// Day 66b2: an OpenAI reservation is released (or replaced by the reported
// cost) only when it is certain what OpenAI billed. Uncertain outcomes
// (timeouts, dropped connections, 5xx, 408/409, answers without usage) keep
// the full reservation, as Day 47.1 intends. OpenAI is mocked at fetch; the
// database is the local scout_test.
import "./setup/env";

import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";

import { userSpendMicros } from "@/db/queries/apiSpend";
import { costCeilingUsd } from "@/lib/ai/ceiling";
import { getOpenAI, guardedFetch } from "@/lib/ai/client";
import { CONNECT_FAILURE_CODES, outcomeOfNetworkError, outcomeOfResponse, REJECTED_BEFORE_PROCESSING, settlementUsd } from "@/lib/ai/outcome";
import { estimateCostUsd } from "@/lib/ai/pricing";
import { ceilMicros, monthKey, spendAs, toMicros } from "@/lib/billing/spend";

import { cleanup, newProfile, rememberXUsage } from "./helpers/db";
import { installMocks } from "./helpers/mocks";

const MODEL = "gpt-5.5";
const MAX_OUTPUT = 500;

type Handler = (init: RequestInit) => Promise<Response>;

let mocked: typeof fetch;
let handler: Handler | null = null;
let requests: string[] = [];

before(async () => {
  await rememberXUsage();
  installMocks();
  mocked = globalThis.fetch;
  // OpenAI answers come from the current test's handler; everything else goes to the shared mocks
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (handler && new URL(url).hostname === "api.openai.com") {
      requests.push(String(init?.body ?? ""));
      return handler(init ?? {});
    }
    return mocked(input, init);
  }) as typeof fetch;
});
afterEach(() => {
  handler = null;
  requests = [];
});
after(async () => {
  globalThis.fetch = mocked;
  await cleanup();
});

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function usage(input: number, output: number, cached = 0) {
  return { input_tokens: input, output_tokens: output, input_tokens_details: { cached_tokens: cached } };
}

function answer(extra: Record<string, unknown> = {}) {
  return {
    id: "resp_test",
    object: "response",
    created_at: 0,
    status: "completed",
    model: "gpt-5.5-2026-04-23",
    output: [{ type: "message", id: "msg_test", status: "completed", role: "assistant", content: [{ type: "output_text", text: "ok", annotations: [] }] }],
    ...extra,
  };
}

function networkError(code: string): TypeError {
  return new TypeError("fetch failed", { cause: Object.assign(new Error(`connect ${code}`), { code }) });
}

/** One request through the real client (no SDK retries), charged to `profileId`. Returns whether it succeeded. */
async function call(profileId: string, options: { timeout?: number; signal?: AbortSignal } = {}): Promise<boolean> {
  try {
    await getOpenAI(profileId).responses.create({ model: MODEL, input: "Say ok.", max_output_tokens: MAX_OUTPUT }, { maxRetries: 0, ...options });
    return true;
  } catch {
    return false;
  }
}

/** The reservation the last request held: its worst case, from the body it actually sent */
function lastCeilingMicros(): number {
  const body = requests.at(-1)!;
  return ceilMicros(costCeilingUsd(MODEL, [body], MAX_OUTPUT)!);
}

const spent = (profileId: string) => userSpendMicros(profileId, monthKey(new Date()));

// ---- Classification (no database) -----------------------------------------------------------

test("classification: a usage report is a completed call, priced by the answer's model", () => {
  const outcome = outcomeOfResponse(200, { model: "gpt-5.5-2026-04-23", usage: usage(1000, 200, 400) }, "gpt-5.4");
  assert.equal(outcome.kind, "completed");
  const expected = estimateCostUsd("gpt-5.5", { inputTokens: 1000, cachedInputTokens: 400, outputTokens: 200 });
  assert.equal(settlementUsd(outcome), expected);
  // No model in the answer: the requested one prices it
  assert.equal(settlementUsd(outcomeOfResponse(200, { usage: usage(1000, 200) }, "gpt-5.4")), estimateCostUsd("gpt-5.4", { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 200 }));
});

test("classification: a 2xx without usage, with an unreadable body or an unpriced model is uncertain", () => {
  for (const [body, model] of [
    [{}, MODEL],
    [undefined, MODEL],
    [null, MODEL],
    [{ usage: { input_tokens: 10 } }, MODEL],
    [{ usage: usage(10, 10), model: "some-unpriced-model" }, MODEL],
    [{ usage: usage(10, 10) }, null],
  ] as const) {
    const outcome = outcomeOfResponse(200, body, model);
    assert.deepEqual(outcome, { kind: "uncertain", reason: "no_usage" }, JSON.stringify(body));
    assert.equal(settlementUsd(outcome), null);
  }
});

test("classification: only listed 4xx statuses are refusals before any work; everything else is uncertain", () => {
  for (const status of [400, 401, 403, 404, 413, 415, 422, 429]) {
    assert.ok(REJECTED_BEFORE_PROCESSING.has(status));
    assert.equal(settlementUsd(outcomeOfResponse(status, undefined, MODEL)), 0, String(status));
  }
  for (const status of [402, 408, 409, 410, 499, 500, 502, 503, 504, 520, 302]) {
    assert.deepEqual(outcomeOfResponse(status, undefined, MODEL), { kind: "uncertain", reason: "status" }, String(status));
  }
  // A safety-flagged prompt is a 400 too, but it can't be confirmed unbilled
  assert.deepEqual(outcomeOfResponse(400, { error: { code: "invalid_prompt" } }, MODEL), { kind: "uncertain", reason: "status" });
  assert.equal(outcomeOfResponse(400, { error: { code: "invalid_value" } }, MODEL).kind, "rejected");
});

test("classification: failures to connect were never sent; resets, closed sockets and unknown errors are uncertain", () => {
  for (const code of CONNECT_FAILURE_CODES) {
    assert.deepEqual(outcomeOfNetworkError(networkError(code)), { kind: "not_sent", reason: "connect_failed" }, code);
  }
  for (const code of ["ECONNRESET", "EPIPE", "ETIMEDOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]) {
    assert.deepEqual(outcomeOfNetworkError(networkError(code)), { kind: "uncertain", reason: "network" }, code);
  }
  assert.equal(outcomeOfNetworkError(new TypeError("fetch failed")).kind, "uncertain", "no cause");
  assert.equal(outcomeOfNetworkError("not an error").kind, "uncertain");
  // Several addresses tried: not sent only when every attempt failed to connect
  const refused = (code: string) => Object.assign(new Error(code), { code });
  const allRefused = new TypeError("fetch failed", { cause: new AggregateError([refused("ECONNREFUSED"), refused("ECONNREFUSED")]) });
  assert.equal(outcomeOfNetworkError(allRefused).kind, "not_sent");
  const oneReset = new TypeError("fetch failed", { cause: new AggregateError([refused("ECONNREFUSED"), refused("ECONNRESET")]) });
  assert.equal(outcomeOfNetworkError(oneReset).kind, "uncertain");
  assert.equal(outcomeOfNetworkError(new TypeError("fetch failed", { cause: new AggregateError([]) })).kind, "uncertain");
});

test("classification: a request cancelled in flight is uncertain, even if the error looks like a connect failure", () => {
  const controller = new AbortController();
  controller.abort();
  assert.deepEqual(outcomeOfNetworkError(networkError("ECONNREFUSED"), controller.signal), { kind: "uncertain", reason: "aborted_in_flight" });
  assert.equal(settlementUsd({ kind: "uncertain", reason: "aborted_in_flight" }), null);
  assert.equal(settlementUsd({ kind: "not_sent", reason: "aborted_before_send" }), 0);
});

// ---- Through the client: what stays on the user's monthly ledger -------------------------------

test("completed: the reservation is replaced by the cost OpenAI reported", async () => {
  const me = await newProfile();
  handler = async () => json(200, answer({ usage: usage(1200, 300, 200) }));
  assert.equal(await call(me.id), true);
  const expected = toMicros(estimateCostUsd("gpt-5.5", { inputTokens: 1200, cachedInputTokens: 200, outputTokens: 300 })!);
  assert.equal(await spent(me.id), expected);
  assert.notEqual(expected, lastCeilingMicros(), "settled, not left at the worst case");
});

test("completed without usage: the full reservation stays", async () => {
  const me = await newProfile();
  handler = async () => json(200, answer());
  await call(me.id);
  assert.equal(await spent(me.id), lastCeilingMicros());
});

test("rejected before processing (400, 401, 429): released, nothing counted", async () => {
  for (const status of [400, 401, 429]) {
    const me = await newProfile();
    handler = async () => json(status, { error: { message: "refused", type: "invalid_request_error", code: status === 429 ? "rate_limit_exceeded" : null } });
    assert.equal(await call(me.id), false);
    assert.equal(requests.length, 1, `${status}: sent once`);
    assert.equal(await spent(me.id), 0, String(status));
    requests = [];
  }
});

test("a 400 for a safety-flagged prompt: the full reservation stays", async () => {
  const me = await newProfile();
  handler = async () => json(400, { error: { message: "flagged", type: "invalid_request_error", code: "invalid_prompt" } });
  assert.equal(await call(me.id), false);
  assert.equal(await spent(me.id), lastCeilingMicros());
});

test("uncertain statuses (500, 503, 408, 409, 402): the full reservation stays", async () => {
  for (const status of [500, 503, 408, 409, 402]) {
    const me = await newProfile();
    handler = async () => json(status, { error: { message: "unknown" } });
    assert.equal(await call(me.id), false);
    assert.equal(await spent(me.id), lastCeilingMicros(), String(status));
    requests = [];
  }
});

test("connection refused or name not found: never reached OpenAI, released", async () => {
  for (const code of ["ECONNREFUSED", "ENOTFOUND", "UND_ERR_CONNECT_TIMEOUT"]) {
    const me = await newProfile();
    handler = async () => {
      throw networkError(code);
    };
    assert.equal(await call(me.id), false);
    assert.equal(requests.length, 1);
    assert.equal(await spent(me.id), 0, code);
    requests = [];
  }
});

test("dropped connection (reset, or no known cause): the full reservation stays", async () => {
  for (const error of [networkError("ECONNRESET"), new TypeError("fetch failed")]) {
    const me = await newProfile();
    handler = async () => {
      throw error;
    };
    assert.equal(await call(me.id), false);
    assert.equal(await spent(me.id), lastCeilingMicros(), error.message);
    requests = [];
  }
});

test("timeout: the SDK gives up while OpenAI may still be working, so the full reservation stays", async () => {
  const me = await newProfile();
  handler = (init) =>
    new Promise((_, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("This operation was aborted", "AbortError")));
    });
  assert.equal(await call(me.id, { timeout: 50 }), false);
  assert.equal(requests.length, 1);
  assert.equal(await spent(me.id), lastCeilingMicros());
});

test("cancelled by the caller mid-request: the full reservation stays", async () => {
  const me = await newProfile();
  const controller = new AbortController();
  handler = (init) =>
    new Promise((_, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("This operation was aborted", "AbortError")));
      controller.abort();
    });
  assert.equal(await call(me.id, { signal: controller.signal }), false);
  assert.equal(await spent(me.id), lastCeilingMicros());
});

test("cancelled before sending: nothing goes to OpenAI and nothing stays reserved", async () => {
  const me = await newProfile();
  let reached = false;
  handler = async () => {
    reached = true;
    return json(200, answer({ usage: usage(1, 1) }));
  };
  const controller = new AbortController();
  controller.abort();
  const body = JSON.stringify({ model: MODEL, input: "Say ok.", max_output_tokens: MAX_OUTPUT });
  // The guard itself: it reserves, sees the cancellation, releases and throws
  await assert.rejects(spendAs(me.id, () => guardedFetch("https://api.openai.com/v1/responses", { method: "POST", body, signal: controller.signal })));
  assert.equal(reached, false, "never sent");
  assert.equal(await spent(me.id), 0);
});
