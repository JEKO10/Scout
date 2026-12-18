// Day 62.1 Lead Intelligence cost & safety: the larger lead-classification
// request is reserved at its true worst case (prompt bytes + 6,000 output
// tokens) against the user's monthly cap and Scout's daily cap before it is
// sent; concurrent checks can't pass a cap together; failures keep or
// release the reservation as the spend ledger says; Lead Scout's advice
// (monitor, don't engage, no product mention) and the user's exclusions hold
// in every reply path; a dismissal pauses a person everywhere for 30 days,
// not forever; and a removed post is never rebuilt from stored quotes.
// X and OpenAI are mocked; the database is the local test database.
import "./setup/env";

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { and, desc, eq, like } from "drizzle-orm";

import db from "@/db";
import { leadIntentTotals } from "@/db/queries/agentTasks";
import { userSpendMicros } from "@/db/queries/apiSpend";
import { removeXContent } from "@/db/queries/compliance";
import { authorHistory, ensureLeadOpportunity, getLead, getLeads } from "@/db/queries/leads";
import { getStrategyModuleCounts } from "@/db/queries/strategy";
import * as s from "@/db/schema";
import { costCeilingUsd } from "@/lib/ai/ceiling";
import { MAX_OUTPUT_TOKENS } from "@/lib/ai/limits";
import { pricingFor } from "@/lib/ai/pricing";
import { monthKey, reserveSpend, settleSpend, spendAs, SpendCapError, toMicros } from "@/lib/billing/spend";
import { REMOVED_POST_TEXT } from "@/lib/compliance/retention";
import { advisesAgainstOutreach, APPROACH_DETAIL, assessmentOf, type LeadAssessment, leadFacts, leadReading } from "@/lib/leads/intent";
import { runAutomations } from "@/services/automations/engine";
import { createAutomation } from "@/services/automations/manage";
import { loadDailyBriefing } from "@/services/briefing/dailyBriefing";
import { actOnItem, loadInbox, prepareInbox } from "@/services/inbox/inbox";
import { classifyLeads, toLead } from "@/services/leads/classify";
import { saveIcp } from "@/services/leads/icp";
import { generateReplies } from "@/services/replies/generateReply";
import { runScout } from "@/services/scout/runScout";

import { ageRuns, cleanup, createdProfileIds, getProfile, newProfile, rememberXUsage, watch } from "./helpers/db";
import { addTweets, ai, installMocks, nextId } from "./helpers/mocks";

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(async () => {
  ai.leadJudgment = {};
  await cleanup();
});
beforeEach(() => {
  ai.leadJudgment = {};
});

const icp = {
  product: "An AI tool that helps SaaS founders find their first customers on X.",
  audience: "Early-stage SaaS founders",
  problems: ["finding first customers"],
  industries: ["SaaS"],
  buyingSignals: ["asking for customer acquisition advice"],
  excluded: ["job posts", "agencyhq"],
};

const month = () => monthKey(new Date());
const leadCalls = () => ai.calls.filter((c) => c === "lead_judgments").length;
const lastLeadRequest = () => ai.requests.findLast((r) => (r as { text?: { format?: { name?: string } } }).text?.format?.name === "lead_judgments")!;
/** The mocked response's usage: 1,000 input + 100 output tokens on gpt-5.5 */
const MOCK_CALL_MICROS = toMicros((1000 * 5 + 100 * 30) / 1_000_000);
const OUTPUT_ONLY_MAX_USD = (MAX_OUTPUT_TOKENS.leadClassify * pricingFor("gpt-5.5")!.output) / 1_000_000;

/**
 * A profile whose posts were scanned and scored but not lead-checked yet (no
 * customer profile during the scan), then given one: the next classifyLeads
 * call is the only paid request left.
 */
async function readyToCheck(overrides: Record<string, unknown> = {}, posts = 3) {
  const p = await newProfile({ monthlyApiCapUsd: 1, ...overrides });
  const user = `d621${nextId()}`;
  addTweets(user, posts);
  await watch(p.id, [user]);
  await runScout(p.id);
  await saveIcp(p, icp);
  const [run] = await db.select().from(s.scoutRunsTable).where(eq(s.scoutRunsTable.profileId, p.id)).orderBy(desc(s.scoutRunsTable.createdAt)).limit(1);
  return { profile: await getProfile(p.id), runId: run.id };
}

/** Leaves exactly `usd` of the user's monthly cap ($1 in these tests) */
async function leaveRemaining(profileId: string, usd: number) {
  await db
    .update(s.apiSpendMonthsTable)
    .set({ committedMicros: 1_000_000 - toMicros(usd) })
    .where(and(eq(s.apiSpendMonthsTable.profileId, profileId), eq(s.apiSpendMonthsTable.month, month())));
}

// ---- Reservation accuracy ------------------------------------------------------------------

test("1. the worst case includes the prompt: room for 6,000 output tokens alone isn't enough, nothing is sent or kept", async () => {
  const { profile, runId } = await readyToCheck();
  // $0.185 covers 6,000 output tokens ($0.18) but not the prompt on top
  await leaveRemaining(profile.id, OUTPUT_ONLY_MAX_USD + 0.005);
  const before = await userSpendMicros(profile.id, month());
  const calls = leadCalls();
  await assert.rejects(classifyLeads(profile, runId), (e) => e instanceof SpendCapError && e.scope === "user");
  assert.equal(leadCalls(), calls, "OpenAI never asked");
  assert.equal(await userSpendMicros(profile.id, month()), before, "nothing left reserved");
  const candidates = await db.select().from(s.scoutCandidatesTable).where(eq(s.scoutCandidatesTable.profileId, profile.id));
  assert.ok(candidates.every((c) => !c.leadCheckedAt), "refused checks stay unchecked (and cost nothing)");

  // With room for the whole worst case: sent, then settled to what OpenAI reported (the rest released)
  await leaveRemaining(profile.id, 0.4);
  const reserved = await userSpendMicros(profile.id, month());
  const stats = await classifyLeads(profile, runId);
  assert.equal(stats.checked, 3);
  assert.equal(await userSpendMicros(profile.id, month()), reserved + MOCK_CALL_MICROS, "settled exactly; the reservation is gone");
  const body = lastLeadRequest() as { model: string; max_output_tokens: number };
  assert.equal(body.max_output_tokens, 6_000);
  const ceiling = costCeilingUsd(body.model, [JSON.stringify(body)], body.max_output_tokens)!;
  assert.ok(ceiling > OUTPUT_ONLY_MAX_USD + 0.005 && ceiling < 0.4, `ceiling ${ceiling}`);
});

test("2. Scout's daily OpenAI cap: a lead check that doesn't fit is refused, the user's month untouched", async () => {
  const { profile, runId } = await readyToCheck();
  const today = new Date().toISOString().slice(0, 10);
  const [row] = await db.select().from(s.aiDailySpendTable).where(eq(s.aiDailySpendTable.day, today));
  const saved = process.env.OPENAI_DAILY_USD_LIMIT;
  const month0 = await userSpendMicros(profile.id, month());
  try {
    process.env.OPENAI_DAILY_USD_LIMIT = String(((row?.committedMicros ?? 0) + toMicros(OUTPUT_ONLY_MAX_USD + 0.005)) / 1_000_000);
    const calls = leadCalls();
    await assert.rejects(classifyLeads(profile, runId), (e) => e instanceof SpendCapError && e.scope === "daily");
    assert.equal(leadCalls(), calls);
    assert.equal(await userSpendMicros(profile.id, month()), month0);
  } finally {
    process.env.OPENAI_DAILY_USD_LIMIT = saved;
  }
});

test("3. concurrent lead checks for one user: room for one worst case means exactly one request", async () => {
  const { profile, runId } = await readyToCheck();
  await leaveRemaining(profile.id, 0.35);
  const before = await userSpendMicros(profile.id, month());
  const calls = leadCalls();
  // OpenAI answers slowly here, so every request reserves while the first is still in flight
  const mock = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input instanceof Request ? input.url : input).includes("api.openai.com")) await new Promise((r) => setTimeout(r, 300));
    return mock(input, init);
  }) as typeof fetch;
  let results: PromiseSettledResult<unknown>[];
  try {
    results = await Promise.allSettled(Array.from({ length: 4 }, () => classifyLeads(profile, runId)));
  } finally {
    globalThis.fetch = mock;
  }
  assert.equal(leadCalls() - calls, 1, "one request sent");
  assert.equal(results.filter((r) => r.status === "rejected" && r.reason instanceof SpendCapError).length, 3, "the others refused before sending");
  const after = await userSpendMicros(profile.id, month());
  assert.ok(after <= 1_000_000, "never past the cap");
  assert.equal(after, before + MOCK_CALL_MICROS);
});

test("4. the batch never exceeds the plan's checks per scan, and the request carries the approved output cap", async () => {
  const { profile, runId } = await readyToCheck({ maxLeadChecksPerRun: 3 }, 5);
  await classifyLeads(profile, runId);
  const body = lastLeadRequest() as { input: string; max_output_tokens: number };
  assert.equal((JSON.parse(body.input) as { posts: unknown[] }).posts.length, 3);
  assert.equal(body.max_output_tokens, MAX_OUTPUT_TOKENS.leadClassify);
});

test("5. failures: an unconfirmed attempt (500) keeps its worst case, a cut-off answer is settled and saves nothing", async () => {
  const a = await readyToCheck();
  await leaveRemaining(a.profile.id, 0.9);
  const before = await userSpendMicros(a.profile.id, month());
  ai.failFormats.push("lead_judgments");
  const calls = leadCalls();
  await classifyLeads(a.profile, a.runId);
  assert.equal(leadCalls() - calls, 2, "the SDK's retry is its own reserved request");
  const kept = (await userSpendMicros(a.profile.id, month())) - before - MOCK_CALL_MICROS;
  assert.ok(kept > toMicros(OUTPUT_ONLY_MAX_USD), "the 500's full worst case stays counted (OpenAI may have done the work)");

  const b = await readyToCheck();
  await leaveRemaining(b.profile.id, 0.9);
  const beforeB = await userSpendMicros(b.profile.id, month());
  ai.incompleteFormats.push("lead_judgments");
  const stats = await classifyLeads(b.profile, b.runId);
  assert.equal(stats.leads, 0);
  assert.equal((await getLeads(b.profile.id, {})).length, 0, "no lead from half an answer");
  assert.equal(await userSpendMicros(b.profile.id, month()), beforeB + MOCK_CALL_MICROS, "settled to the reported usage");
});

test("6. an answer that uses far more tokens than typical is settled at its real cost, within the reservation", async () => {
  const me = await newProfile({ monthlyApiCapUsd: 1 });
  const before = await userSpendMicros(me.id, month());
  const ceiling = costCeilingUsd("gpt-5.5", ["x".repeat(10_000)], MAX_OUTPUT_TOKENS.leadClassify)!;
  const heavy = (10_000 * 5 + 5_900 * 30) / 1_000_000;
  assert.ok(heavy <= ceiling);
  await spendAs(me.id, async () => {
    const reservation = await reserveSpend("openai", ceiling);
    assert.equal(await userSpendMicros(me.id, month()), before + reservation.micros, "held at the worst case while running");
    await settleSpend(reservation, heavy);
  });
  assert.equal(await userSpendMicros(me.id, month()), before + toMicros(heavy));
});

// ---- Compact output -------------------------------------------------------------------------

test("7. compact answers: the brevity rule is sent, the schema keeps every safety field, an empty next step falls back to the approach", async () => {
  const { profile, runId } = await readyToCheck();
  await classifyLeads(profile, runId);
  const body = lastLeadRequest() as { instructions: string; text: { format: { schema: { properties: { judgments: { items: { properties: Record<string, unknown> } } } } } } };
  assert.match(body.instructions, /Be brief: reason and suggestedAction at most 20 words/);
  const fields = Object.keys(body.text.format.schema.properties.judgments.items.properties).sort();
  for (const field of ["signal", "speaker", "sarcastic", "resolved", "declinesHelp", "evidenceQuote", "problemQuote", "requestQuote", "approach", "icpFit", "problemFit"]) {
    assert.ok(fields.includes(field), field);
  }
  const candidate = { id: "c", content: "Any recommendations for a CRM for a tiny SaaS team?", postedAt: new Date(), authorHandle: "a" } as s.ScoutCandidate;
  const lead = toLead("p", candidate, {
    candidateId: "c",
    intent: "high",
    icpFit: 25,
    intentStrength: 30,
    problemFit: 15,
    evidence: 9,
    evidenceQuote: "recommendations for a CRM",
    signal: "recommendation",
    speaker: "self",
    sarcastic: false,
    resolved: false,
    declinesHelp: false,
    problemQuote: "",
    requestQuote: "recommendations for a CRM",
    currentSolution: "",
    constraintQuotes: [],
    approach: "helpful_answer",
    reason: "Asks for a CRM.",
    suggestedAction: "",
  });
  assert.equal(lead?.suggestedAction, APPROACH_DETAIL.helpful_answer);
});

// ---- Engagement approach in every reply path ---------------------------------------------

async function leadWithReply(approach: LeadAssessment["approach"]) {
  ai.leadJudgment = { approach };
  const p = await newProfile({ maxLeadChecksPerRun: 1 });
  await saveIcp(p, icp);
  const user = `d621r${nextId()}`;
  addTweets(user, 1);
  await watch(p.id, [user]);
  await runScout(p.id);
  ai.leadJudgment = {};
  const [lead] = await getLeads(p.id, {});
  return { profileId: p.id, lead, opportunityId: (await ensureLeadOpportunity(p.id, lead))! };
}

const replyInput = () => String(ai.requests.findLast((r) => (r as { text?: { format?: { name?: string } } }).text?.format?.name === "reply_drafts")?.input ?? "");

test("8. a non-product approach stays non-promotional: first drafts and regenerations alike", async () => {
  const { profileId, lead, opportunityId } = await leadWithReply("practical_suggestion");
  assert.equal(assessmentOf(lead)?.approach, "practical_suggestion");
  for (let i = 0; i < 2; i++) {
    const result = await generateReplies(profileId, opportunityId, { styles: ["natural", "stronger_take"], instruction: i ? "Shorter" : null });
    assert.equal(result.status, "generated");
    assert.match(replyInput(), /Approach: Share a technique or resource/);
    assert.match(replyInput(), /Don't mention what the user offers/);
    assert.doesNotMatch(replyInput(), /Mention what the user offers at most once/);
  }
  // Only a product_intro (strong fit, their own commercial request) allows one brief mention
  const intro = await leadWithReply("product_intro");
  await generateReplies(intro.profileId, intro.opportunityId, { styles: ["natural", "stronger_take"] });
  assert.match(replyInput(), /Mention what the user offers at most once/);
});

async function automatedLead(profileId: string, assessment: LeadAssessment | null, content = "Looking for a tool to find customers on X") {
  const [run] = await db.insert(s.scoutRunsTable).values({ profileId, status: "completed" }).returning();
  const [opp] = await db
    .insert(s.opportunitiesTable)
    .values({ scoutRunId: run.id, profileId, platform: "x", platformPostId: nextId(), postUrl: "https://x.com/a/status/1", authorHandle: "buyer", content, score: 70, topic: "SaaS", postedAt: new Date() })
    .returning();
  const [row] = await db
    .insert(s.leadsTable)
    .values({
      profileId,
      opportunityId: opp.id,
      platform: "x",
      platformPostId: opp.platformPostId,
      authorPlatformUserId: nextId(),
      authorHandle: "buyer",
      postUrl: "https://x.com/buyer/status/1",
      content,
      postedAt: new Date(),
      intent: "high",
      score: 90,
      scoreBreakdown: { icpFit: 25, intentStrength: 30, problemFit: 15, evidence: 9, recency: 5, ...(assessment ? { assessment } : {}) },
      evidence: "Looking for a tool",
      reason: "They ask for a tool.",
      suggestedAction: "Help first.",
    })
    .returning();
  return row;
}

const assessment = (over: Partial<LeadAssessment> = {}): LeadAssessment => ({
  version: 1,
  signal: "buying",
  speaker: "self",
  resolved: false,
  stated: { problem: null, request: "Looking for a tool to find customers", currentSolution: null, constraints: [] },
  approach: "helpful_answer",
  lowered: null,
  ...over,
});

test("9. automations never prepare reply drafts where Lead Scout advised against it or the user excluded the post", async () => {
  const p = await newProfile();
  await saveIcp(p, icp);
  const profile = await getProfile(p.id);
  assert.ok((await createAutomation(profile, { name: "Customers", trigger: "high_intent_lead", conditions: { intents: ["high"] }, actions: ["review", "ai_reply_draft"] })).ok);
  await automatedLead(p.id, assessment({ approach: "monitor" }));
  await automatedLead(p.id, assessment({ approach: "do_not_engage" }));
  await automatedLead(p.id, assessment({ resolved: true, approach: "do_not_engage" }));
  await automatedLead(p.id, assessment(), "Looking for a tool to find customers on X, we are agencyhq");
  const before = ai.calls.filter((c) => c === "reply_drafts").length;
  await runAutomations({ now: new Date(), maxAutomations: 200, timeBudgetMs: 60_000, onlyProfileIds: [p.id] });
  assert.equal(ai.calls.filter((c) => c === "reply_drafts").length, before, "no drafts written");
  const runs = await db.select().from(s.automationRunsTable).where(eq(s.automationRunsTable.profileId, p.id));
  const results = JSON.stringify(runs.map((r) => r.actionResults));
  assert.equal((results.match(/Lead Scout advises not reaching out/g) ?? []).length, 3);
  assert.match(results, /matches your exclusions/);

  // An open lead still gets its drafts (the opt-in automation keeps working)
  await automatedLead(p.id, assessment());
  await runAutomations({ now: new Date(), maxAutomations: 200, timeBudgetMs: 60_000, onlyProfileIds: [p.id] });
  assert.equal(ai.calls.filter((c) => c === "reply_drafts").length, before + 1);
  assert.equal(advisesAgainstOutreach({ scoreBreakdown: { icpFit: 1, intentStrength: 1, problemFit: 1, evidence: 1, recency: 1 }, contentRemovedAt: null }), false, "older leads aren't blocked");
  void createdProfileIds;
});

test("10. Home applies exclusions added after a post was checked", async () => {
  const p = await newProfile();
  await saveIcp(p, { ...icp, excluded: [] });
  const kept = await automatedLead(p.id, assessment());
  const later = await automatedLead(p.id, assessment(), "Looking for a tool to find customers on X — agencyhq team");
  let keys = (await loadInbox(await getProfile(p.id))).items.filter((i) => i.type === "lead").map((i) => i.key);
  assert.ok(keys.includes(`lead:${later.id}`));
  await saveIcp(p, icp);
  keys = (await loadInbox(await getProfile(p.id))).items.filter((i) => i.type === "lead").map((i) => i.key);
  assert.ok(!keys.includes(`lead:${later.id}`) && keys.includes(`lead:${kept.id}`));
});

// ---- Dismissed people: history stays, recommendations pause for 30 days ----------------------

test("11. a dismissal pauses that person in Home, the Convert lane, Autopilot, Strategy and Lead Scout's open mark — for 30 days, not forever", async () => {
  const me = await newProfile();
  const author = nextId();
  const insert = (who = author) => automatedLead(me.id, assessment()).then(async (row) => {
    await db.update(s.leadsTable).set({ authorPlatformUserId: who }).where(eq(s.leadsTable.id, row.id));
    return { ...row, authorPlatformUserId: who };
  });
  const first = await insert();
  const unrelated = await insert(nextId());
  const profile = await getProfile(me.id);
  assert.ok((await actOnItem(profile, `lead:${first.id}`, "dismiss")).ok);
  const fresh = await insert();

  const now = new Date();
  const homeKeys = async () => (await loadInbox(profile)).items.filter((i) => i.type === "lead").map((i) => i.key);
  let keys = await homeKeys();
  assert.deepEqual(keys, [`lead:${unrelated.id}`], "only the unrelated person");
  const inbox = await loadInbox(profile);
  const mission = await loadDailyBriefing(profile, inbox);
  const convert = mission.lanes.find((l) => l.lane === "convert");
  assert.ok(!convert?.priority || !JSON.stringify(convert.priority).includes(fresh.id), "not in the Convert lane");
  assert.equal((await leadIntentTotals(me.id, now)).high, 1);
  assert.equal((await getStrategyModuleCounts(me.id, now)).leads.highIntentNew, 1);
  const history = await authorHistory(me.id, [fresh], now);
  const reading = leadReading((await getLead(me.id, fresh.id))!, now, { history: history.get(fresh.id) });
  assert.equal(reading.actionable, false, "still listed in Lead Scout for history, not marked open");
  assert.equal(history.get(fresh.id)?.otherLeads, 1);

  // 31 days later the person's new request is offered again; the old dismissal stays recorded
  await db
    .update(s.inboxDecisionsTable)
    .set({ createdAt: new Date(now.getTime() - 31 * 86_400_000) })
    .where(and(eq(s.inboxDecisionsTable.profileId, me.id), like(s.inboxDecisionsTable.itemKey, `lead:${first.id}`)));
  keys = await homeKeys();
  assert.ok(keys.includes(`lead:${fresh.id}`), "a genuinely new request isn't suppressed forever");
  assert.ok(!keys.includes(`lead:${first.id}`), "the dismissed lead itself stays dismissed");
  assert.equal((await leadIntentTotals(me.id, now)).high, 2);
  const [decision] = await db.select().from(s.inboxDecisionsTable).where(eq(s.inboxDecisionsTable.itemKey, `lead:${first.id}`));
  assert.equal(decision.decision, "dismissed", "the user's decision is preserved");
});

test("12. profile isolation: another user's dismissal of the same X account changes nothing here", async () => {
  const me = await newProfile();
  const other = await newProfile();
  const author = nextId();
  const theirs = await automatedLead(other.id, assessment());
  await db.update(s.leadsTable).set({ authorPlatformUserId: author }).where(eq(s.leadsTable.id, theirs.id));
  assert.ok((await actOnItem(await getProfile(other.id), `lead:${theirs.id}`, "dismiss")).ok);
  const mine = await automatedLead(me.id, assessment());
  await db.update(s.leadsTable).set({ authorPlatformUserId: author }).where(eq(s.leadsTable.id, mine.id));
  const keys = (await loadInbox(await getProfile(me.id))).items.map((i) => i.key);
  assert.ok(keys.includes(`lead:${mine.id}`));
  assert.deepEqual((await authorHistory(me.id, [{ ...mine, authorPlatformUserId: author }])).get(mine.id), { otherLeads: 0, saved: null, dismissed: false, dismissedRecently: false });
});

// ---- Removed posts aren't rebuilt from stored quotes ---------------------------------------

test("13. a post removed from X takes its stored quotes along; signal and approach (no text) stay for history", async () => {
  const me = await newProfile();
  const lead = await automatedLead(me.id, assessment({ stated: { problem: "no customers yet", request: "Looking for a tool", currentSolution: "cold email", constraints: ["cheap"] } }));
  const legacy = await automatedLead(me.id, null);
  await removeXContent({ postIds: [lead.platformPostId, legacy.platformPostId] }, "deleted");
  const after = (await getLead(me.id, lead.id))!;
  assert.equal(after.content, "");
  const a = assessmentOf(after)!;
  assert.deepEqual(a.stated, { problem: null, request: null, currentSolution: null, constraints: [] });
  assert.equal(a.signal, "buying");
  assert.equal(a.approach, "helpful_answer");
  assert.equal(after.score, lead.score, "history and scores unchanged");
  assert.deepEqual(leadFacts(after, new Date()), [REMOVED_POST_TEXT]);
  const reading = leadReading(after, new Date());
  assert.equal(reading.actionable, false);
  assert.ok(!JSON.stringify(reading).match(/Looking for a tool|cold email|cheap/), "nothing from the post");
  assert.deepEqual((await getLead(me.id, legacy.id))!.scoreBreakdown, legacy.scoreBreakdown, "older leads: the breakdown is left alone");
  // Even with quotes left over (a row removed before Day 62.1), the card never shows them
  const stale = { ...lead, contentRemovedAt: new Date() };
  assert.deepEqual(leadFacts(stale, new Date()), [REMOVED_POST_TEXT]);
});

test("14. a scan refused by the monthly cap says so and charges nothing for the lead check", async () => {
  const { profile } = await readyToCheck();
  await ageRuns(profile.id);
  // Room for the scan's X read but not for a lead check's worst case
  await leaveRemaining(profile.id, OUTPUT_ONLY_MAX_USD);
  const calls = leadCalls();
  const result = await runScout(profile.id);
  assert.equal(leadCalls(), calls);
  assert.equal(result.status, "completed", JSON.stringify(result));
  if (result.status === "completed") assert.match(result.stats.leads?.skippedReason ?? "", /monthly AI allowance can't cover a lead check right now; nothing was charged/);
});

// ---- Day 62.1 final: Home's automatic reply drafts respect "don't engage" for the same post ------

test("15. automatic Home reply drafts skip a conversation whose own post Lead Scout said not to engage; other posts by the author and manual replies still work", async () => {
  const saved = process.env.INBOX_AUTO_PREPARE_ENABLED;
  process.env.INBOX_AUTO_PREPARE_ENABLED = "true";
  try {
    const p = await newProfile();
    await db.update(s.profilesTable).set({ plan: "pro", autoPrepareEnabled: true, onboardingCompleted: true }).where(eq(s.profilesTable.id, p.id));
    const profile = await getProfile(p.id);
    const conversation = async () => {
      const at = new Date(Date.now() - 3_600_000);
      const [run] = await db.insert(s.scoutRunsTable).values({ profileId: p.id, status: "completed" }).returning();
      const [row] = await db
        .insert(s.opportunitiesTable)
        .values({ scoutRunId: run.id, profileId: p.id, platform: "x", platformPostId: nextId(), postUrl: "https://x.com/founder/status/1", authorHandle: "founder", content: "How do you onboard your first SaaS customers?", score: 90, topic: "SaaS onboarding", reason: "You've built onboarding flows.", createdAt: at, postedAt: at })
        .returning();
      return row;
    };
    const solved = await conversation();
    const other = await conversation();
    // A lead on the first post only: they said it's solved
    const leadRow = await automatedLead(p.id, assessment({ resolved: true, approach: "do_not_engage" }));
    await db.update(s.leadsTable).set({ platformPostId: solved.platformPostId, opportunityId: null }).where(eq(s.leadsTable.id, leadRow.id));

    const result = await prepareInbox(profile);
    assert.equal(result.replies, 1, JSON.stringify(result));
    assert.ok(result.skipped.includes("reply: Lead Scout advises not engaging"));
    const drafted = async (id: string) => (await db.select().from(s.repliesTable).where(eq(s.repliesTable.opportunityId, id))).length;
    assert.equal(await drafted(solved.id), 0, "no automatic draft around the advice");
    assert.ok((await drafted(other.id)) > 0, "the author's other conversation is unaffected");

    // The user's own "Write reply" stays theirs to use; the lead and its history are untouched
    assert.ok((await actOnItem(profile, `opportunity:${solved.id}`, "write_reply")).ok);
    assert.ok((await drafted(solved.id)) > 0);
    assert.equal(assessmentOf((await getLead(p.id, leadRow.id))!)?.approach, "do_not_engage");
  } finally {
    if (saved === undefined) delete process.env.INBOX_AUTO_PREPARE_ENABLED;
    else process.env.INBOX_AUTO_PREPARE_ENABLED = saved;
  }
});
