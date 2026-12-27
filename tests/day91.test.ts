// Day 91: how long Scout waits for OpenAI (docs/owner-decisions.md, B8). One
// attempt gets 80 seconds, building the Scout Brain 140, and both attempts of
// a call fit in what surrounds it: the generation lease and the time Vercel
// gives the request. OpenAI never answers here (mocked at fetch); the
// database is the local scout_test. What a timeout does to the reservation
// and the alert is in tests/day66b2.test.ts and tests/day87b.test.ts.
import "./setup/env";

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { eq, like } from "drizzle-orm";
import OpenAI from "openai";

import db from "@/db";
import * as s from "@/db/schema";
import { OPENAI_BRAIN_TIMEOUT_MS, OPENAI_MAX_RETRIES, OPENAI_TIMEOUT_MS } from "@/lib/ai/client";
import { TASK_MAX_SECONDS } from "@/lib/autopilot/tasks";
import { LEASE_SECONDS } from "@/services/ai/lease";
import { suggestKeywords } from "@/services/discovery/suggest";
import { analyzeUser } from "@/services/scout-brain/analyzeUser";
import { BrainBuildFailedError } from "@/services/scout-brain/buildAttempt";
import { buildColdStartBrain } from "@/services/scout-brain/buildColdStartBrain";
import { generateTrendInsight } from "@/services/trends/insight";

import { cleanup, getProfile, newProfile, rememberXUsage } from "./helpers/db";
import { trend, xAccount } from "./helpers/fixtures";
import { installMocks, nextId } from "./helpers/mocks";

let mocked: typeof fetch;
const realSetTimeout = globalThis.setTimeout;
/** How long each attempt was allowed to take, in seconds: the delays of the SDK's own timers */
let waits: number[] = [];
/** Runs while a request is waiting for its answer */
let onAsk: (() => Promise<void>) | null = null;

before(async () => {
  await rememberXUsage();
  installMocks();
  mocked = globalThis.fetch;
  // OpenAI never answers: only the SDK's timer ends an attempt
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (new URL(url).hostname !== "api.openai.com") return mocked(input, init);
    const silence = new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("This operation was aborted", "AbortError"))));
    await Promise.all([onAsk?.(), silence]);
    return silence;
  }) as typeof fetch;
  // A timer of a minute or more is noted and runs at once, so nobody waits for it
  globalThis.setTimeout = ((callback: () => void, delay = 0, ...args: []) => {
    if (delay < 60_000) return realSetTimeout(callback, delay, ...args);
    waits.push(delay / 1000);
    return realSetTimeout(callback, 100);
  }) as typeof setTimeout;
});
beforeEach(() => {
  onAsk = null;
  waits = [];
});
after(async () => {
  globalThis.setTimeout = realSetTimeout;
  globalThis.fetch = mocked;
  await db.delete(s.publicRateLimitsTable).where(like(s.publicRateLimitsTable.key, "ops:%"));
  await cleanup();
});

/** Both attempts, with room for the pause between them and the database */
const bothAttempts = (timeoutMs: number) => ((OPENAI_MAX_RETRIES + 1) * timeoutMs) / 1000 + 10;

const noAnswer = (error: unknown) => error instanceof BrainBuildFailedError && /didn't answer in time/.test(error.message);

test("an ordinary call gives up after 80 seconds, twice, not after the SDK's 10 minutes", async () => {
  assert.equal(OPENAI_TIMEOUT_MS, 80_000);
  const me = await getProfile((await newProfile()).id);
  await assert.rejects(suggestKeywords(me, { name: "Customers", description: "Finding first customers" }), OpenAI.APIConnectionTimeoutError);
  assert.deepEqual(waits, [80, 80]);
});

test("building the Brain from onboarding answers waits longer; without an answer nothing is saved", async () => {
  assert.equal(OPENAI_BRAIN_TIMEOUT_MS, 140_000);
  const me = await newProfile();
  const { voiceBrain } = await getProfile(me.id);
  await assert.rejects(buildColdStartBrain(me.id), noAnswer);
  assert.deepEqual(waits, [140, 140]);
  assert.deepEqual((await getProfile(me.id)).voiceBrain, voiceBrain);
});

test("building the Brain from posts waits longer too", async () => {
  const me = await newProfile();
  const account = await xAccount(me.id);
  await db.insert(s.postsTable).values(
    Array.from({ length: 20 }, (_, i) => ({
      socialAccountId: account.id,
      platformPostId: nextId(),
      content: `Talk to customer number ${i} before you write any onboarding copy.`,
      publishedAt: new Date(Date.now() - (i + 1) * 3_600_000),
    })),
  );
  await assert.rejects(analyzeUser(me.id), noAnswer);
  assert.deepEqual(waits, [140, 140]);
});

test("both attempts fit in the lock that covers them, in an Autopilot task and in a plan's stale limit", () => {
  for (const [kind, seconds] of Object.entries(LEASE_SECONDS)) {
    assert.ok(bothAttempts(kind === "brain" ? OPENAI_BRAIN_TIMEOUT_MS : OPENAI_TIMEOUT_MS) <= seconds, kind);
  }
  assert.ok(bothAttempts(OPENAI_TIMEOUT_MS) <= TASK_MAX_SECONDS);
  const staleMinutes = Number(readFileSync("db/queries/strategy.ts", "utf8").match(/staleMinutes = (\d+)/)?.[1]);
  assert.ok(bothAttempts(OPENAI_TIMEOUT_MS) <= staleMinutes * 60);
});

test("a trend insight that waits for OpenAI keeps its lock through the second attempt", async () => {
  const me = await getProfile((await newProfile()).id);
  const [run] = await db.insert(s.scoutRunsTable).values({ profileId: me.id, status: "completed" }).returning();
  const posts = await db
    .insert(s.scoutCandidatesTable)
    .values(
      [1, 2].map((n) => ({ runId: run.id, profileId: me.id, platform: "x" as const, platformPostId: nextId(), authorHandle: `founder${n}`, content: `How do you price a SaaS for teams of ${n}?`, url: `https://x.com/founder${n}/status/1`, kind: "post" as const, postedAt: new Date(), source: "x_api" as const })),
    )
    .returning();
  const row = await trend(me.id);
  await db.update(s.trendsTable).set({ representativeCandidateIds: posts.map((post) => post.id) }).where(eq(s.trendsTable.id, row.id));

  const started = Date.now();
  let lockedUntil: Date | null = null;
  onAsk = async () => {
    const [stored] = await db.select({ until: s.trendsTable.insightLockedUntil }).from(s.trendsTable).where(eq(s.trendsTable.id, row.id));
    lockedUntil = stored.until;
  };
  await assert.rejects(generateTrendInsight(me, row.id), OpenAI.APIConnectionTimeoutError);
  assert.deepEqual(waits, [80, 80]);
  assert.ok(lockedUntil !== null && (lockedUntil as Date).getTime() >= started + bothAttempts(OPENAI_TIMEOUT_MS) * 1000);
});

test("the pages that build a Brain let the request run long enough for both attempts", () => {
  for (const page of ["app/onboarding/page.tsx", "app/dashboard/overview/page.tsx"]) {
    const seconds = Number(readFileSync(page, "utf8").match(/^export const maxDuration = (\d+);\r?$/m)?.[1]);
    assert.ok(seconds >= bothAttempts(OPENAI_BRAIN_TIMEOUT_MS), page);
  }
});

test("only the two Brain builders ask for a different timeout", () => {
  const files = readdirSync("services", { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts"));
  const own = files.filter((file) => {
    const code = readFileSync(join("services", file), "utf8");
    return code.includes("getOpenAI(") && /\btimeout:/.test(code);
  });
  assert.deepEqual(own.map((file) => file.replaceAll("\\", "/")).sort(), ["scout-brain/analyzeUser.ts", "scout-brain/buildColdStartBrain.ts"]);
});
