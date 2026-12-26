// Day 72 API cost audit: what each AI operation really sends (measured from
// the requests, with realistic amounts of synthetic data) against the
// estimates in the code, the shared cache of X handle lookups, and the small
// model for low-risk steps. OpenAI and X are mocked.
//
// The first test prints the table in docs/cost-model.md:
//   npx tsx scripts/autopilot/guard.ts test-file tests/day72.test.ts
import "./setup/env";

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { eq, inArray } from "drizzle-orm";

import db from "@/db";
import { userSpendMicros } from "@/db/queries/apiSpend";
import { removeXContent } from "@/db/queries/compliance";
import { getTrends } from "@/db/queries/trends";
import { deleteOldCachedHandles, getCachedHandle, saveCachedHandle } from "@/db/queries/xHandleCache";
import * as s from "@/db/schema";
import { costCeilingUsd } from "@/lib/ai/ceiling";
import { AI_MODELS, lightStepModel } from "@/lib/ai/client";
import { pricingFor } from "@/lib/ai/pricing";
import { PLANS } from "@/lib/billing/plans";
import { monthKey, spendAs, SpendCapError, toMicros } from "@/lib/billing/spend";
import { HANDLE_CACHE_HOURS } from "@/lib/compliance/retention";
import { MAX_SOURCE_CHARS } from "@/lib/content/repurpose";
import { lightModelEnabled, sharedHandleCacheEnabled } from "@/lib/features";
import { xReadCeilingUsd } from "@/lib/x/client";
import { X_PRICING } from "@/lib/x/pricing";
import { generateHooks } from "@/services/content/hooks";
import { repurpose } from "@/services/content/repurpose";
import { CONTENT_USD, createDraft, generateIdeas, reviewDraft } from "@/services/content/studio";
import { writeVideoScript } from "@/services/content/video";
import { suggestKeywords } from "@/services/discovery/suggest";
import { reviseText,REVISION_USD } from "@/services/inbox/inbox";
import { classifyLeads, LEAD_CHECK_USD } from "@/services/leads/classify";
import { saveIcp, suggestIcp } from "@/services/leads/icp";
import { selfCheckDraft } from "@/services/quality/gate";
import { generateReplies } from "@/services/replies/generateReply";
import { runHourlyRetention } from "@/services/scheduler/cleanup";
import { runScout } from "@/services/scout/runScout";
import { analyzeUser } from "@/services/scout-brain/analyzeUser";
import { buildColdStartBrain } from "@/services/scout-brain/buildColdStartBrain";
import { generateStrategy, STRATEGY_USD } from "@/services/strategy/strategist";
import { generateTrendInsight, INSIGHT_USD } from "@/services/trends/insight";
import { addWatchlistAccount } from "@/services/watchlist/addAccount";
import { lookupXHandleCharged } from "@/services/x/lookupHandle";

import { cleanup, getProfile, newProfile, rememberXUsage, watch } from "./helpers/db";
import { RETENTION_EPOCH } from "./helpers/fixtures";
import { ai, installMocks, MOCK_BRAIN, nextId, x } from "./helpers/mocks";

const FLAGS = ["SHARED_HANDLE_CACHE_ENABLED", "LIGHT_MODEL_ENABLED", "OPENAI_LIGHT_MODEL", "CONTENT_QUALITY_GATE_ENABLED", "CONTENT_QUALITY_AI_CHECK_ENABLED", "HOOK_GENERATOR_ENABLED", "CONTENT_REPURPOSING_ENABLED", "VIDEO_SCRIPT_ENABLED"];
const clearFlags = () => FLAGS.forEach((name) => delete process.env[name]);
/** Handles this file made X answer about: their cache rows are deleted at the end */
const handles: string[] = [];

before(async () => {
  // The request the code sends by default, whatever a local .env overrides
  delete process.env.OPENAI_SCORING_REASONING_EFFORT;
  installMocks();
  await rememberXUsage();
});
beforeEach(() => {
  clearFlags();
  ai.calls.length = 0;
  ai.requests.length = 0;
  x.calls.length = 0;
});
afterEach(clearFlags);
after(async () => {
  if (handles.length) await db.delete(s.xHandleCacheTable).where(inArray(s.xHandleCacheTable.handle, handles));
  await cleanup();
});

// ---- Realistic amounts of synthetic data ---------------------------------------------------

const SENTENCES = [
  "Most early SaaS founders lose their first months building features nobody asked for.",
  "The pricing page is where people decide whether they trust you, not where they compare plans.",
  "Talk to ten customers before you write a single line of onboarding copy.",
  "Activation is a promise you made on the landing page and kept in the first five minutes.",
  "A smaller product that finishes one job beats a platform that starts six.",
];
/** An ordinary post of about 240 characters */
const longPost = (i: number) => `${SENTENCES[i % 5]} ${SENTENCES[(i + 2) % 5]} ${SENTENCES[(i + 3) % 5]}`.slice(0, 240);

/** As big as the largest stored production Brain (8.9 KB of JSON, lib/ai/limits.ts) */
function fullBrain() {
  const stored = <T>(data: T) => ({ data, edits: {}, analyzedAt: "2026-12-01T00:00:00.000Z", postCount: 80, holdoutPostIds: [], model: "test-synthetic", basis: "posts" as const });
  const ids = () => Array.from({ length: 4 }, nextId);
  return {
    voiceBrain: stored({ ...MOCK_BRAIN.voice, summary: longPost(0), vocabulary: longPost(1).slice(0, 140), postStyle: longPost(2).slice(0, 140), replyStyle: longPost(3).slice(0, 140) }),
    interestBrain: stored({
      topics: Array.from({ length: 10 }, (_, i) => ({ name: `SaaS topic ${i}`, tier: i < 4 ? "core" : "secondary", evidence: "observed", confidence: "high", postCount: 9, examplePostIds: ids() })),
      expertise: Array.from({ length: 6 }, (_, i) => ({ area: `Expertise area ${i}`, evidence: "observed", reasoning: longPost(i).slice(0, 180) })),
      recurringThemes: ["building in public", "pricing honestly", "talking to customers"],
      entities: Array.from({ length: 8 }, (_, i) => ({ name: `Product ${i}`, kind: "product" })),
      opinions: Array.from({ length: 10 }, (_, i) => ({ statement: longPost(i).slice(0, 160), topic: `SaaS topic ${i}`, examplePostIds: ids() })),
      lowConfidenceTopics: Array.from({ length: 4 }, (_, i) => ({ name: `Rare topic ${i}`, reason: "Mentioned once" })),
    }),
    goalBrain: stored({ ...MOCK_BRAIN.goals, targetAudience: ["Early-stage SaaS founders", "Solo developers", "Product marketers"], knownFor: ["pricing", "onboarding", "honest advice"] }),
  } as unknown as Pick<s.Profile, "voiceBrain" | "interestBrain" | "goalBrain">;
}

async function ownPosts(profileId: string, count: number) {
  const [account] = await db.insert(s.socialAccountsTable).values({ profileId, platform: "x", platformUserId: nextId(), handle: `own${nextId().slice(-6)}` }).returning();
  await db.insert(s.postsTable).values(
    Array.from({ length: count }, (_, i) => ({ socialAccountId: account.id, platformPostId: nextId(), content: longPost(i), publishedAt: new Date(Date.now() - (i + 1) * 3_600_000) })),
  );
}

function longTimeline(userId: string, count: number) {
  x.timelines.set(
    userId,
    Array.from({ length: count }, (_, i) => {
      const id = nextId();
      // The id keeps posts apart: copies of one text never make a trend
      return { id, text: `${id.slice(-5)} ${longPost(i)}`.slice(0, 240), created_at: new Date(Date.now() - 3_600_000).toISOString() };
    }),
  );
}

// ---- 1. What is really sent ----------------------------------------------------------------

/** English text is about four characters a token; the reservation counts one byte as one token */
const BYTES_PER_TOKEN = 4;

type Shape = { operation: string; bytes: number; cap: number; ceilingUsd: number; expectedUsd: number; planUsd: number | null };

/**
 * Output tokens a call is expected to use, reasoning included. "measured":
 * from stored live runs or production usage noted in the code; the rest are
 * estimates and marked so in docs/cost-model.md.
 */
const EXPECTED_OUTPUT: Record<string, number> = {
  // Estimate that lands inside the measured cost with low effort: $0.050 to $0.066 for 10 posts
  // (40 posts in 5 calls cost $0.199, $0.205 and $0.264; evals/scoring, stability-low-repeat)
  scoring: 1_100,
  reply_two: 551, // measured (n=2)
  reply_one: 350,
  lead_checks: 2_500,
  lead_profile: 232, // measured (n=1)
  keywords: 300,
  insight: 900,
  strategy: 1_500,
  ideas: 700,
  hooks: 450,
  repurpose: 700,
  video: 900,
  draft: 300,
  review: 600,
  self_check: 400,
  revision: 250,
  brain: 4_000,
  brain_cold: 2_500,
};

test("every AI request is bounded, priced and unstored; planning estimates stay under the reserved worst case", async (t) => {
  process.env.CONTENT_QUALITY_GATE_ENABLED = "true";
  process.env.CONTENT_QUALITY_AI_CHECK_ENABLED = "true";
  process.env.HOOK_GENERATOR_ENABLED = "true";
  process.env.CONTENT_REPURPOSING_ENABLED = "true";
  process.env.VIDEO_SCRIPT_ENABLED = "true";
  const shapes: Shape[] = [];
  /** Runs an operation and measures the one request it sent */
  const measure = async (operation: string, planUsd: number | null, run: () => Promise<unknown>) => {
    ai.requests.length = 0;
    await run();
    // A scan sends several scoring batches: the largest one counts. Everything else is one request
    if (operation !== "scoring") assert.equal(ai.requests.length, 1, `${operation}: one request`);
    const [body] = [...ai.requests].sort((a, b) => JSON.stringify(b).length - JSON.stringify(a).length);
    assert.ok(body, `${operation} sent a request`);
    const { model, max_output_tokens: cap, store } = body as { model: string; max_output_tokens?: number; store?: boolean };
    assert.equal(store, false, `${operation}: not stored at OpenAI`);
    assert.ok(cap && cap > 0, `${operation}: has an output cap`);
    const price = pricingFor(model);
    assert.ok(price, `${operation}: ${model} is priced`);
    const json = JSON.stringify(body);
    const bytes = Buffer.byteLength(json);
    const ceilingUsd = costCeilingUsd(model, [json], cap)!;
    const expectedUsd = ((bytes / BYTES_PER_TOKEN) * price.input + EXPECTED_OUTPUT[operation] * price.output) / 1_000_000;
    assert.ok(EXPECTED_OUTPUT[operation] <= cap, `${operation}: the expected output fits its cap`);
    assert.ok(expectedUsd < ceilingUsd, `${operation}: the reservation covers the expected cost`);
    if (planUsd !== null) assert.ok(planUsd < ceilingUsd, `${operation}: the planning estimate isn't above the worst case`);
    shapes.push({ operation, bytes, cap, ceilingUsd, expectedUsd, planUsd });
  };
  /** The Studio's and the Inbox's pacing is real time: forget the previous call */
  const unpaced = (profileId: string) => db.update(s.aiUsageTable).set({ createdAt: new Date(Date.now() - 60_000) }).where(eq(s.aiUsageTable.profileId, profileId));

  const p = await newProfile({ maxLeadChecksPerRun: 5 });
  await db
    .update(s.profilesTable)
    .set({ ...fullBrain(), occupation: "Founder of a small SaaS", primaryGoal: "Find first customers", targetAudience: "Early SaaS founders", knownFor: "pricing", topics: "SaaS, pricing" })
    .where(eq(s.profilesTable.id, p.id));
  await ownPosts(p.id, 100);
  const watched = [nextId(), nextId()];
  for (const id of watched) longTimeline(id, 10);
  await watch(p.id, watched);

  await measure("scoring", 10 * 0.01, async () => assert.equal((await runScout(p.id)).status, "completed"));
  const me = await getProfile(p.id);
  const [run] = await db.select().from(s.scoutRunsTable).where(eq(s.scoutRunsTable.profileId, p.id));
  const [opportunity] = await db.select().from(s.opportunitiesTable).where(eq(s.opportunitiesTable.profileId, p.id));

  await measure("reply_two", null, () => generateReplies(p.id, opportunity.id, { styles: ["natural", "question"] }));
  await measure("reply_one", null, () => generateReplies(p.id, opportunity.id, { styles: ["natural", "question"], drafts: 1 }));
  await measure("revision", REVISION_USD, async () => {
    const result = await reviseText(me, `opportunity:${opportunity.id}`, { type: "quick", edit: "shorter" }, longPost(1));
    assert.ok(result.ok, result.ok ? "" : result.message);
  });

  await measure("keywords", null, async () => assert.ok((await suggestKeywords(me, { name: "First customers", description: longPost(2) })).ok));
  await measure("lead_profile", null, async () => assert.ok((await suggestIcp(me)).ok));
  await saveIcp(me, {
    product: longPost(0),
    audience: "Early-stage SaaS founders",
    problems: ["finding first customers", "no time for outreach", "low trial activation"],
    industries: ["SaaS"],
    buyingSignals: ["asking for customer acquisition advice", "any recommendations for"],
    excluded: ["job posts"],
  });
  await measure("lead_checks", 5 * LEAD_CHECK_USD, async () => assert.equal((await classifyLeads(await getProfile(p.id), run.id)).checked, 5));

  const [trend] = await getTrends(p.id, {});
  await measure("insight", INSIGHT_USD, async () => assert.ok((await generateTrendInsight(me, trend.id)).ok));
  await measure("strategy", STRATEGY_USD, async () => assert.ok((await generateStrategy(me, { objective: "find_customers", weeklyMinutes: 120 })).ok));

  await unpaced(p.id);
  await measure("ideas", CONTENT_USD, async () => assert.ok((await generateIdeas(me, { goal: "educate", topic: "first customers" })).ok));
  await unpaced(p.id);
  await measure("hooks", CONTENT_USD, async () => assert.ok((await generateHooks(me, { goal: "educate", topic: "first customers", trendId: trend.id })).ok));
  await unpaced(p.id);
  // The longest text a user may paste
  const longest = Array.from({ length: 60 }, (_, i) => longPost(i)).join("\n").slice(0, MAX_SOURCE_CHARS);
  // The caption writes no draft, and its request is the same size
  await measure("repurpose", CONTENT_USD, async () => assert.ok((await repurpose(me, { target: "caption", goal: "educate", text: longest })).ok));
  await unpaced(p.id);
  await measure("video", CONTENT_USD, async () => assert.ok((await writeVideoScript(me, { seconds: 90, setup: "voiceover", goal: "educate", text: longest })).ok));
  await unpaced(p.id);
  let draftId = "";
  await measure("draft", CONTENT_USD, async () => {
    const created = await createDraft(me, { goal: "educate", format: "post", tone: "educational", length: "medium", topic: "pricing" });
    assert.ok(created.ok);
    draftId = (await db.select().from(s.contentDraftsTable).where(eq(s.contentDraftsTable.profileId, p.id)))[0].id;
  });
  await unpaced(p.id);
  await measure("review", CONTENT_USD, async () => assert.ok((await reviewDraft(me, draftId)).ok));
  await unpaced(p.id);
  await measure("self_check", CONTENT_USD, async () => assert.ok((await selfCheckDraft(me, { key: `draft:${draftId}`, texts: [longPost(3)] })).ok));

  await measure("brain", null, async () => assert.equal((await analyzeUser(p.id)).status, "analyzed"));
  const fresh = await newProfile();
  await measure("brain_cold", null, () => buildColdStartBrain(fresh.id));

  assert.deepEqual(shapes.map((shape) => shape.operation).sort(), Object.keys(EXPECTED_OUTPUT).sort(), "every operation measured");
  const usd = (value: number | null) => (value === null ? "-" : `$${value.toFixed(4)}`);
  t.diagnostic("operation | request bytes | output cap | planned | expected | reserved");
  for (const shape of shapes) {
    t.diagnostic([shape.operation, shape.bytes, shape.cap, usd(shape.planUsd), usd(shape.expectedUsd), usd(shape.ceilingUsd)].join(" | "));
  }

  // What a tester's $4 has to hold at once: one scan's two scoring batches
  const scoring = shapes.find((shape) => shape.operation === "scoring")!;
  assert.ok(2 * scoring.ceilingUsd < PLANS.starter.limits.monthlyApiCapUsd, "two parallel batches fit Starter's month");
});

test("a search reserves its authors too: three times the post price the plan counts", () => {
  const search = xReadCeilingUsd("/tweets/search/recent", { max_results: "10", expansions: "author_id" })!;
  assert.equal(toMicros(search), toMicros(10 * (X_PRICING.postRead + X_PRICING.userRead)));
  assert.equal(toMicros(search), 3 * toMicros(10 * X_PRICING.postRead), "docs/cost-model.md, proposal on discovery reads");
});

// ---- 2. The shared handle cache ------------------------------------------------------------

function onX(prefix = "cache"): string {
  const handle = `${prefix}_${nextId().slice(-8)}`;
  x.users.set(handle, nextId());
  handles.push(handle);
  return handle;
}
const lookups = (handle: string) => x.calls.filter((path) => path.toLowerCase().endsWith(`/by/username/${handle}`)).length;
const spent = (profileId: string) => userSpendMicros(profileId, monthKey(new Date()));
const lookup = (profileId: string, handle: string) => spendAs(profileId, () => lookupXHandleCharged(handle));

test("both switches are off unless exactly true", () => {
  for (const value of [undefined, "", "1", "TRUE", "false"]) {
    if (value !== undefined) process.env.SHARED_HANDLE_CACHE_ENABLED = process.env.LIGHT_MODEL_ENABLED = value;
    assert.equal(sharedHandleCacheEnabled(), false);
    assert.equal(lightModelEnabled(), false);
  }
});

test("off: every lookup asks X and nothing is stored", async () => {
  const p = await newProfile();
  const handle = onX();
  await lookup(p.id, handle);
  await lookup(p.id, handle);
  assert.equal(lookups(handle), 2);
  assert.equal(await getCachedHandle(handle, new Date(0)), null);
});

test("on: the first user pays for a handle, everyone else that day pays nothing", async () => {
  process.env.SHARED_HANDLE_CACHE_ENABLED = "true";
  const [first, second] = [await newProfile(), await newProfile()];
  const handle = onX();
  const paid = await lookup(first.id, handle);
  const free = await lookup(second.id, handle.toUpperCase());
  assert.equal(lookups(handle), 1, "X asked once, whatever the capitals");
  assert.equal(await spent(first.id), toMicros(X_PRICING.userRead));
  assert.equal(await spent(second.id), 0);
  assert.ok(paid.status === "found" && free.status === "found");
  assert.deepEqual(free.profile, paid.profile);

  // The real path: adding the account to a watchlist
  const added = await addWatchlistAccount(second.id, handle);
  assert.ok(added.status === "added" && added.verified);
  assert.equal(added.account.platformUserId, x.users.get(handle));
  assert.equal(lookups(handle), 1);

  // Nothing in the row says who asked
  const [row] = await db.select().from(s.xHandleCacheTable).where(eq(s.xHandleCacheTable.handle, handle));
  assert.deepEqual(Object.keys(row).sort(), ["avatarUrl", "canonicalHandle", "displayName", "fetchedAt", "handle", "platformUserId"]);
});

test("a stored answer reserves nothing: it works for a user whose month is spent", async () => {
  process.env.SHARED_HANDLE_CACHE_ENABLED = "true";
  const [payer, broke] = [await newProfile(), await newProfile({ monthlyApiCapUsd: 0 })];
  const [known, unknown] = [onX(), onX()];
  await lookup(payer.id, known);
  assert.equal((await lookup(broke.id, known)).status, "found");
  await assert.rejects(lookup(broke.id, unknown), SpendCapError);
  assert.equal(lookups(unknown), 0);
});

test("after a day X is asked again and the answer replaced; an unknown handle is never stored", async () => {
  process.env.SHARED_HANDLE_CACHE_ENABLED = "true";
  const p = await newProfile();
  const handle = onX();
  await lookup(p.id, handle);
  await db.update(s.xHandleCacheTable).set({ fetchedAt: new Date(Date.now() - (HANDLE_CACHE_HOURS * 60 + 1) * 60_000) }).where(eq(s.xHandleCacheTable.handle, handle));
  // The handle now belongs to another account
  const newOwner = nextId();
  x.users.set(handle, newOwner);
  const again = await lookup(p.id, handle);
  assert.equal(lookups(handle), 2);
  assert.ok(again.status === "found" && again.profile.platformUserId === newOwner);
  assert.equal((await getCachedHandle(handle, new Date(0)))?.profile.platformUserId, newOwner);

  const nobody = `nobody_${nextId().slice(-8)}`;
  assert.equal((await lookup(p.id, nobody)).status, "not_found");
  assert.equal(await getCachedHandle(nobody, new Date(0)), null);
});

test("an older answer that lands late never replaces a newer one", async () => {
  const handle = onX();
  const profile = (platformUserId: string) => ({ platformUserId, handle, displayName: null, avatarUrl: null });
  await saveCachedHandle(handle, profile("2"), new Date());
  await saveCachedHandle(handle, profile("1"), new Date(Date.now() - 60_000));
  assert.equal((await getCachedHandle(handle, new Date(0)))?.profile.platformUserId, "2");
});

test("cached profiles go with retention and with their author's removal, also while the switch is off", async () => {
  const [old, removed, kept] = [onX(), onX(), onX()];
  const profile = (handle: string) => ({ platformUserId: x.users.get(handle)!, handle, displayName: "Name", avatarUrl: null });
  await saveCachedHandle(old, profile(old), new Date(RETENTION_EPOCH.getTime() - 25 * 3_600_000));
  await saveCachedHandle(removed, profile(removed), new Date());
  await saveCachedHandle(kept, profile(kept), new Date(RETENTION_EPOCH.getTime() - 23 * 3_600_000));

  const result = (await runHourlyRetention(RETENTION_EPOCH, { force: true })) as { cachedHandles?: number };
  assert.equal(result.cachedHandles, 1);
  const counts = await removeXContent({ authorIds: [x.users.get(removed)!] }, "suspended");
  assert.equal(counts.handles, 1);
  assert.equal(await getCachedHandle(old, new Date(0)), null);
  assert.equal(await getCachedHandle(removed, new Date(0)), null);
  assert.ok(await getCachedHandle(kept, new Date(0)));
  assert.equal(await deleteOldCachedHandles(new Date(0), 10), 0);
});

// ---- 3. The small model for low-risk steps -------------------------------------------------

const requestOf = (format: string) => ai.requests.findLast((body) => (body as { text?: { format?: { name?: string } } }).text?.format?.name === format) as { model: string };

test("off: the low-risk steps use the scoring model, as before", async () => {
  const p = await newProfile();
  await suggestKeywords(p, { name: "Customers", description: "Finding first customers" });
  await suggestIcp(p);
  assert.equal(requestOf("discovery_keywords").model, AI_MODELS.scoring);
  assert.equal(requestOf("lead_profile").model, AI_MODELS.scoring);
});

test("on: only the two steps the user reviews move; the cost is recorded at the small model's price", async () => {
  process.env.LIGHT_MODEL_ENABLED = "true";
  const p = await newProfile();
  const result = await suggestKeywords(p, { name: "Customers", description: "Finding first customers" });
  assert.ok(result.ok && result.keywords.length === 2);
  await suggestIcp(p);
  assert.equal(requestOf("discovery_keywords").model, "gpt-5.4-mini");
  assert.equal(requestOf("lead_profile").model, "gpt-5.4-mini");
  const usage = await db.select().from(s.aiUsageTable).where(eq(s.aiUsageTable.profileId, p.id));
  const keywords = usage.find((row) => row.operation === "discovery_keywords")!;
  // The mock's 1,000 input and 100 output tokens
  assert.equal(keywords.costMicros, toMicros((1000 * 0.75 + 100 * 4.5) / 1_000_000));

  const user = nextId();
  longTimeline(user, 3);
  await watch(p.id, [user]);
  assert.equal((await runScout(p.id)).status, "completed");
  assert.equal(requestOf("candidate_judgments").model, AI_MODELS.scoring, "scoring never moves");
  const [opportunity] = await db.select().from(s.opportunitiesTable).where(eq(s.opportunitiesTable.profileId, p.id));
  await generateReplies(p.id, opportunity.id, { styles: ["natural", "question"], drafts: 1 });
  assert.equal(requestOf("reply_draft").model, AI_MODELS.reply, "writing never moves");
});

test("OPENAI_LIGHT_MODEL picks the model; one without a price is never called", async () => {
  process.env.LIGHT_MODEL_ENABLED = "true";
  process.env.OPENAI_LIGHT_MODEL = "gpt-5.4-nano";
  assert.equal(lightStepModel(), "gpt-5.4-nano");
  process.env.OPENAI_LIGHT_MODEL = "";
  assert.equal(lightStepModel(), "gpt-5.4-mini", "an empty value is the default");
  process.env.OPENAI_LIGHT_MODEL = "some-unpriced-model";
  const p = await newProfile();
  await assert.rejects(suggestKeywords(p, { name: "Customers", description: "Finding first customers" }), (error) => error instanceof SpendCapError && error.scope === "unsafe");
  assert.equal(ai.calls.length, 0);
});
