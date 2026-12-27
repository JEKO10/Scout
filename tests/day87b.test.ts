// Day 87b: the owner's accepted decisions in code. One SDK retry instead of
// two, so an OpenAI outage holds at most two reservations per click; an alert
// when the SDK gives up waiting, never when the caller cancelled; the smaller
// scoring cap; and planning estimates that match what docs/cost-model.md
// expects. OpenAI is mocked at fetch; the database is the local scout_test.
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { like } from "drizzle-orm";

import db from "@/db";
import { userSpendMicros } from "@/db/queries/apiSpend";
import * as s from "@/db/schema";
import { costCeilingUsd } from "@/lib/ai/ceiling";
import { getOpenAI, OPENAI_MAX_RETRIES } from "@/lib/ai/client";
import { MAX_OUTPUT_TOKENS } from "@/lib/ai/limits";
import { ceilMicros, monthKey } from "@/lib/billing/spend";
import { getUsageBudget } from "@/services/billing/budget";
import { CONTENT_USD } from "@/services/content/studio";
import { REVISION_USD } from "@/services/inbox/inbox";
import { brainForRanking } from "@/services/opportunities/scoreOpportunity";
import { affordableBatch, planScan } from "@/services/opportunities/scoringBudget";
import { getScoringStrategy } from "@/services/opportunities/scoringStrategy";
import { resolveScoutBrain } from "@/services/scout-brain/resolveBrain";
import { STRATEGY_USD } from "@/services/strategy/strategist";
import { INSIGHT_USD } from "@/services/trends/insight";

import { cleanup, getProfile, newProfile, rememberXUsage, setOverrides } from "./helpers/db";
import { installMocks } from "./helpers/mocks";

const MODEL = "gpt-5.5";
const MAX_OUTPUT = 500;

let mocked: typeof fetch;
let handler: ((init: RequestInit) => Promise<Response>) | null = null;
let bodies: string[] = [];
const logged: string[] = [];
const realError = console.error;
const clearAlerts = () => db.delete(s.publicRateLimitsTable).where(like(s.publicRateLimitsTable.key, "ops:%"));

before(async () => {
  installMocks();
  await rememberXUsage();
  mocked = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (handler && new URL(url).hostname === "api.openai.com") {
      bodies.push(String(init?.body ?? ""));
      return handler(init ?? {});
    }
    return mocked(input, init);
  }) as typeof fetch;
});
beforeEach(async () => {
  await clearAlerts();
  bodies = [];
  logged.length = 0;
  console.error = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
});
afterEach(() => {
  console.error = realError;
  handler = null;
});
after(async () => {
  globalThis.fetch = mocked;
  await clearAlerts();
  await cleanup();
});

const alerts = () => logged.filter((line) => line.startsWith("[ops-alert]"));
const call = (profileId: string, options?: { timeout?: number; signal?: AbortSignal; maxRetries?: number }) =>
  getOpenAI(profileId).responses.create({ model: MODEL, input: "private prompt", max_output_tokens: MAX_OUTPUT }, options);
const spent = (profileId: string) => userSpendMicros(profileId, monthKey(new Date()));
const reservedFor = (body: string) => ceilMicros(costCeilingUsd(MODEL, [body], MAX_OUTPUT)!);

/** A request that never answers until its signal is aborted */
const hangs = (init: RequestInit) =>
  new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("This operation was aborted", "AbortError"))));

test("a failing request is tried twice in all, and holds two reservations, not three", async () => {
  assert.equal(OPENAI_MAX_RETRIES, 1);
  const me = await newProfile();
  handler = async () => Response.json({ error: { message: "oops" } }, { status: 500, headers: { "retry-after-ms": "1" } });
  await assert.rejects(call(me.id));
  assert.equal(bodies.length, 2);
  assert.equal(await spent(me.id), 2 * reservedFor(bodies[0]));
});

test("a caller can still ask for no retry at all, as automatic work does", async () => {
  const me = await newProfile();
  handler = async () => Response.json({ error: { message: "oops" } }, { status: 500 });
  await assert.rejects(call(me.id, { maxRetries: 0 }));
  assert.equal(bodies.length, 1);
});

test("the SDK's timeout raises an alert, with codes only, and the reservation stays", async () => {
  const me = await newProfile();
  handler = hangs;
  await assert.rejects(call(me.id, { timeout: 50, maxRetries: 0 }));
  assert.equal(alerts().length, 1);
  assert.match(alerts()[0], /openai_unavailable: .*reason timeout/);
  assert.doesNotMatch(logged.join("\n"), /private prompt/);
  assert.equal(await spent(me.id), reservedFor(bodies[0]));
});

test("a timeout is recognised when the caller passed a signal it never used", async () => {
  const me = await newProfile();
  handler = hangs;
  await assert.rejects(call(me.id, { timeout: 50, maxRetries: 0, signal: new AbortController().signal }));
  assert.match(alerts().join("\n"), /reason timeout/);
});

test("an answer that starts and never finishes is a timeout too", async () => {
  const me = await newProfile();
  handler = async (init) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"id":'));
          init.signal?.addEventListener("abort", () => controller.error(new DOMException("This operation was aborted", "AbortError")));
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  await assert.rejects(call(me.id, { timeout: 50, maxRetries: 0 }));
  assert.match(alerts().join("\n"), /reason timeout/);
  assert.equal(await spent(me.id), reservedFor(bodies[0]));
});

test("a connection that breaks in the middle of an answer raises an alert, and the reservation stays", async () => {
  const me = await newProfile();
  handler = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"id":'));
          controller.error(new TypeError("terminated"));
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  await assert.rejects(call(me.id, { maxRetries: 0 }));
  assert.match(alerts().join("\n"), /openai_unavailable/);
  assert.doesNotMatch(alerts().join("\n"), /reason timeout/);
  assert.equal(await spent(me.id), reservedFor(bodies[0]));
});

test("a request the caller cancelled isn't OpenAI's failure: no alert", async () => {
  const me = await newProfile();
  const controller = new AbortController();
  handler = (init) => {
    const answer = hangs(init);
    controller.abort();
    return answer;
  };
  await assert.rejects(call(me.id, { signal: controller.signal }));
  assert.equal(bodies.length, 1);
  assert.deepEqual(alerts(), []);
});

test("a nearly spent month keeps a page of X reads free when a smaller answer still scores every post", async () => {
  const stage = getScoringStrategy().primary;
  const me = await newProfile();
  const brain = brainForRanking(resolveScoutBrain(await getProfile(me.id))!);
  const planWith = async (posts: number, monthlyApiCapUsd: number) => {
    await setOverrides(me.id, { monthlyApiCapUsd, maxCandidatesPerRun: posts });
    const profile = await getProfile(me.id);
    const plan = await planScan(profile, await getUsageBudget(profile));
    assert.ok(plan.ok);
    return plan.xUsd;
  };
  const page = 0.05;

  // Four posts: the usual cap would leave 4 cents, less than one page
  const four = affordableBatch(stage, brain, 4, 1_000)!.ceilingUsd;
  const xUsd = await planWith(4, four + 0.04);
  assert.ok(xUsd >= page, `${xUsd}`);
  const smaller = affordableBatch(stage, brain, 4, four + 0.04 - xUsd + 1e-9)!;
  assert.ok(smaller.size === 4 && smaller.maxOutputTokens < MAX_OUTPUT_TOKENS.scoring, "all four are still scored");
  // Enough for a page anyway: the usual cap stays
  assert.ok(Math.abs((await planWith(4, four + 0.06)) - 0.06) < 1e-9);
  // A full batch has no smaller cap: nothing is read that couldn't be scored
  const full = affordableBatch(stage, brain, stage.batchSize, 1_000)!.ceilingUsd;
  assert.ok(Math.abs((await planWith(stage.batchSize, full + 0.04)) - 0.04) < 1e-9);
});

test("the approved numbers, in the code and in docs/cost-model.md", () => {
  assert.equal(MAX_OUTPUT_TOKENS.scoring, 5_000);
  assert.deepEqual([CONTENT_USD, REVISION_USD, INSIGHT_USD, STRATEGY_USD], [0.025, 0.015, 0.035, 0.07]);
  const doc = readFileSync("docs/cost-model.md", "utf8");
  const planned = (operation: string) => doc.split("\n").find((line) => line.startsWith(`| ${operation} |`))?.split("|")[5].trim();
  assert.equal(planned("Content draft"), "$0.025");
  assert.equal(planned("Inbox edit"), "$0.015");
  assert.equal(planned("Trend insight"), "$0.035");
  assert.equal(planned("Growth strategy"), "$0.070");
  assert.match(doc, /\| Scoring, batch of 10 \| [\d,]+ \| 5,000 \|/);
});
