// Day 62 Lead Intent Intelligence: kinds of buying signal, false positives
// rejected inside the one existing AI call, stated vs inferred evidence,
// customer fit kept apart from intent, timing with a reference time, one
// "actionable" definition shared by TypeScript and SQL (Lead Scout, Home,
// the Convert lane, Autopilot, Growth Strategy), CRM awareness without
// overwriting anything, and no extra paid call on a page view. X and OpenAI
// are mocked; the database is the local test database.
import "./setup/env";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { and, eq } from "drizzle-orm";

import db from "@/db";
import { leadIntentTotals } from "@/db/queries/agentTasks";
import { insertLeadNote } from "@/db/queries/crm";
import { actionableLeadSql, authorHistory, getLeads, setLeadSaved } from "@/db/queries/leads";
import { getStrategyModuleCounts } from "@/db/queries/strategy";
import * as s from "@/db/schema";
import { MAX_OUTPUT_TOKENS } from "@/lib/ai/limits";
import { leadBrief } from "@/lib/autopilot/tasks";
import {
  assessJudgment,
  assessmentOf,
  authorRelation,
  customerFit,
  isActionable,
  type LeadAssessment,
  leadFacts,
  type LeadJudgment,
  leadReading,
  leadTiming,
  matchedExclusion,
  statedIn,
  UNKNOWN_NOTE,
} from "@/lib/leads/intent";
import { loadDailyBriefing } from "@/services/briefing/dailyBriefing";
import { actOnItem, loadInbox } from "@/services/inbox/inbox";
import { LEAD_CHECK_USD } from "@/services/leads/classify";
import { saveIcp } from "@/services/leads/icp";
import { runScout } from "@/services/scout/runScout";

import { ageRuns, cleanup, getProfile, newProfile, rememberXUsage, watch } from "./helpers/db";
import { addTweets, ai, installMocks, nextId } from "./helpers/mocks";

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(async () => {
  ai.leadIntent = "high";
  ai.leadQuote = undefined;
  ai.leadJudgment = {};
  await cleanup();
});

const NOW = new Date("2026-12-15T12:00:00Z");
const hoursBefore = (h: number, from = NOW) => new Date(from.getTime() - h * 3_600_000);
const NONE = { excluded: [] as string[] };

const TEXT = "Any recommendations for an affordable tool to find our first SaaS customers? We tried cold email and it's not working.";
const POST = { text: TEXT, handle: "founder" };

/** A strong, clean judgment; each test changes only what it checks */
function judgment(over: Partial<LeadJudgment> = {}): LeadJudgment {
  return {
    intent: "high",
    signal: "recommendation",
    speaker: "self",
    sarcastic: false,
    resolved: false,
    declinesHelp: false,
    icpFit: 26,
    intentStrength: 33,
    problemFit: 17,
    evidence: 9,
    evidenceQuote: "recommendations for an affordable tool",
    problemQuote: "cold email and it's not working",
    requestQuote: "recommendations for an affordable tool to find our first SaaS customers",
    currentSolution: "cold email",
    constraintQuotes: ["affordable"],
    approach: "helpful_answer",
    reason: "They ask which tool to use for finding first customers.",
    suggestedAction: "Share how you'd pick one.",
    ...over,
  };
}

function assessed(over: Partial<LeadJudgment> = {}, post = POST, icp = NONE) {
  const result = assessJudgment(judgment(over), post, icp);
  assert.equal(result.rejected, false, result.rejected ? result.why : "");
  return result as Extract<ReturnType<typeof assessJudgment>, { rejected: false }>;
}

function rejected(over: Partial<LeadJudgment>, post = POST, icp = NONE) {
  const result = assessJudgment(judgment(over), post, icp);
  assert.equal(result.rejected, true, "should be rejected");
  return (result as { why: string }).why;
}

// ---- Signals and false positives (pure) ----------------------------------------------------

test("1. active buying request: high intent, the product may come up only for a strong self fit", () => {
  const a = assessed({ signal: "buying", approach: "product_intro" });
  assert.equal(a.intent, "high");
  assert.equal(a.assessment.approach, "product_intro");
  assert.equal(a.assessment.lowered, null);
});

test("2. recommendation seeking: high intent, stated request and constraint kept in their words", () => {
  const a = assessed();
  assert.equal(a.intent, "high");
  assert.equal(a.assessment.stated.request, "recommendations for an affordable tool to find our first SaaS customers");
  assert.deepEqual(a.assessment.stated.constraints, ["affordable"]);
});

test("3. switching: the current solution is a fact only when they wrote it", () => {
  const a = assessed({ signal: "switching", currentSolution: "cold email" });
  assert.equal(a.intent, "high");
  assert.equal(a.assessment.stated.currentSolution, "cold email");
  assert.equal(assessed({ signal: "switching", currentSolution: "HubSpot" }).assessment.stated.currentSolution, null, "a tool they never named");
});

test("4. a problem without a request is capped at medium, with fewer intent points, and says why", () => {
  const a = assessed({ signal: "problem", intent: "high", intentStrength: 33 });
  assert.equal(a.intent, "medium");
  assert.ok(a.intentStrength <= 24);
  assert.match(a.assessment.lowered!, /describes a problem supports at most medium/);
});

test("5. general interest is low intent and only monitored", () => {
  const a = assessed({ signal: "general", intent: "medium", approach: "helpful_answer" });
  assert.equal(a.intent, "low");
  assert.equal(a.assessment.approach, "monitor");
});

test("6. keyword false positives: not a lead, quotes, vendors, commentary, job ads and jokes are rejected", () => {
  assert.match(rejected({ intent: "not_a_lead" }), /Not a lead/);
  assert.match(rejected({ signal: "not_a_lead" }), /Not a lead/);
  assert.match(rejected({ speaker: "quoting" }), /Quotes someone/);
  assert.match(rejected({ speaker: "vendor" }), /Promotes their own/);
  assert.match(rejected({ speaker: "commentator" }), /commentary/);
  assert.match(rejected({ speaker: "job_post" }), /job ad/);
  assert.match(rejected({ sarcastic: true }), /sarcasm/);
});

test("7. 'no recommendations please' and the user's exclusions are respected (whole words only)", () => {
  assert.match(rejected({ declinesHelp: true }), /don't want recommendations/);
  const hiring = { text: "We're hiring: job posts for a growth marketer, need a tool too", handle: "acme" };
  assert.match(rejected({}, hiring, { excluded: ["job posts"] }), /exclusion "job posts"/);
  assert.equal(matchedExclusion("Our jobposting tool", "x", ["job posts"]), null, "not inside other words");
  assert.equal(matchedExclusion("any tool", "agencyhq", ["@agencyhq"]), "@agencyhq", "an excluded handle");
});

test("8. on someone else's behalf: at most medium, and the card says the author may not decide", () => {
  const a = assessed({ speaker: "on_behalf" });
  assert.equal(a.intent, "medium");
  assert.equal(a.assessment.speaker, "on_behalf");
  const reading = leadReading(stored(a, { postedAt: hoursBefore(2) }), NOW);
  assert.ok(reading.read.some((line) => /may not be the author/.test(line)));
});

test("9. already solved: low intent and Scout says not to engage", () => {
  const a = assessed({ resolved: true });
  assert.equal(a.intent, "low");
  assert.equal(a.assessment.approach, "do_not_engage");
  assert.match(a.assessment.lowered!, /already solved/);
});

test("10. strong intent, poor fit: intent stays, fit is weak, approach is monitor (never a pitch)", () => {
  const a = assessed({ signal: "buying", icpFit: 5, problemFit: 4, approach: "product_intro" });
  assert.equal(a.intent, "high", "fit never changes what they asked for");
  assert.equal(customerFit({ icpFit: 5, problemFit: 4 }), "weak");
  assert.equal(a.assessment.approach, "monitor");
});

test("11. a product mention needs a commercial signal, a strong fit and their own need", () => {
  assert.equal(assessed({ approach: "product_intro", icpFit: 14, problemFit: 10 }).assessment.approach, "practical_suggestion", "partial fit");
  assert.equal(assessed({ approach: "product_intro", signal: "problem", intent: "medium" }).assessment.approach, "practical_suggestion", "a problem, not a request");
  assert.equal(assessed({ approach: "product_intro", speaker: "on_behalf" }).assessment.approach, "practical_suggestion", "someone else's need");
});

test("12. ambiguity lowers, never raises: the AI's own lower intent wins", () => {
  assert.equal(assessed({ intent: "medium", signal: "buying" }).intent, "medium");
  assert.equal(assessed({ intent: "low", signal: "recommendation" }).intent, "low");
});

test("13. stated vs inferred: paraphrased or invented quotes are dropped, spacing and case tolerated", () => {
  assert.equal(statedIn(TEXT, "COLD   EMAIL"), "COLD EMAIL");
  assert.equal(statedIn(TEXT, "they have a $5k budget"), null);
  assert.equal(statedIn(TEXT, "ab"), null, "too short to be evidence");
  const a = assessed({ problemQuote: "growth is hard for them", constraintQuotes: ["affordable", "under $100/month"] });
  assert.equal(a.assessment.stated.problem, null);
  assert.deepEqual(a.assessment.stated.constraints, ["affordable"]);
});

// ---- Timing, actionability and the card (pure) ------------------------------------------

type StoredLike = Parameters<typeof leadReading>[0];

function stored(a: { intent: s.Lead["intent"]; intentStrength: number; assessment: LeadAssessment } | null, over: Partial<StoredLike> = {}): StoredLike {
  return {
    intent: a?.intent ?? "high",
    postedAt: hoursBefore(2),
    scoreBreakdown: { icpFit: 26, intentStrength: a?.intentStrength ?? 30, problemFit: 17, evidence: 9, recency: 5, ...(a ? { assessment: a.assessment } : {}) },
    contentRemovedAt: null,
    evidence: "recommendations for an affordable tool",
    reason: "They ask which tool to use.",
    ...over,
  };
}

test("14. timing uses a reference time; invalid, missing and far-future times are unknown", () => {
  assert.equal(leadTiming(hoursBefore(3), NOW), "fresh");
  assert.equal(leadTiming(hoursBefore(48), NOW), "recent");
  assert.equal(leadTiming(hoursBefore(100), NOW), "aging");
  assert.equal(leadTiming(hoursBefore(24 * 8), NOW), "stale");
  assert.equal(leadTiming(new Date("nonsense"), NOW), "unknown");
  assert.equal(leadTiming(null, NOW), "unknown");
  assert.equal(leadTiming(new Date(NOW.getTime() + 3 * 3_600_000), NOW), "unknown");
  assert.equal(leadTiming(hoursBefore(3), hoursBefore(-200)), "stale", "the same post, judged later");
});

test("15. actionable: high, recent, held, open and worth reaching out; older leads judged by intent and time only", () => {
  const open = stored(assessed());
  assert.equal(isActionable(open, NOW), true);
  assert.equal(isActionable({ ...open, postedAt: hoursBefore(24 * 8) }, NOW), false, "stale");
  assert.equal(isActionable({ ...open, postedAt: new Date("x") }, NOW), false, "time unknown");
  assert.equal(isActionable({ ...open, contentRemovedAt: NOW }, NOW), false, "removed from X");
  assert.equal(isActionable(stored(assessed({ resolved: true })), NOW), false, "solved");
  assert.equal(isActionable(stored(assessed({ icpFit: 3, problemFit: 3 })), NOW), false, "monitor");
  assert.equal(isActionable(stored(assessed({ signal: "problem" })), NOW), false, "medium");
  assert.equal(isActionable(stored(null), NOW), true, "a lead from before Day 62");
  assert.equal(isActionable({ ...stored(null), postedAt: hoursBefore(24 * 8) }, NOW), false);
});

test("16. facts are their words and stored times only; unknowns are listed, never guessed", () => {
  const facts = leadFacts(stored(assessed()), NOW);
  assert.ok(facts.some((f) => f.startsWith('Asks for: "recommendations for an affordable tool')));
  assert.ok(facts.some((f) => f === 'Mentions what they use now: "cold email"'));
  assert.ok(facts.some((f) => /within a day/.test(f)));
  const legacy = leadFacts(stored(null, { postedAt: new Date("bad") }), NOW);
  assert.deepEqual(legacy, ['In their words: "recommendations for an affordable tool"', "When it was posted isn't known."]);
  for (const f of [...facts, ...legacy]) assert.doesNotMatch(f, /budget|company size|employees|revenue/i);
  assert.match(UNKNOWN_NOTE, /Budget, company size, role and who decides/);
});

test("17. Scout's read is separate from the facts and explains why a high lead isn't open", () => {
  const stale = leadReading(stored(assessed(), { postedAt: hoursBefore(24 * 9) }), NOW);
  assert.equal(stale.actionable, false);
  assert.equal(stale.timing, "stale");
  assert.ok(stale.read.some((r) => /Too old/.test(r)));
  assert.ok(!stale.facts.some((f) => /Too old/.test(f)), "interpretation stays out of the facts");
  const solved = leadReading(stored({ ...assessed({ resolved: true }), intent: "high" }), NOW);
  assert.ok(solved.read.some((r) => /say it's solved/.test(r)));
  const legacy = leadReading(stored(null), NOW);
  assert.equal(legacy.signalLabel, null);
  assert.equal(legacy.approach, null, "no approach invented for an older lead");
});

test("18. no buying probability anywhere a lead is explained", () => {
  const brief = leadBrief({
    id: "11111111-1111-4111-8111-111111111111",
    handle: "founder",
    intent: "high",
    score: 90,
    breakdown: { icpFit: 26, intentStrength: 33, problemFit: 17, evidence: 9, recency: 5 },
    assessment: assessed().assessment,
    reason: "They ask which tool to use.",
    suggestedAction: "Help first.",
    postedAt: hoursBefore(2),
    saved: false,
    status: "new",
    notes: 0,
    lastActivityAt: null,
    followUpAt: null,
    conversations: 0,
    hasLeadProfile: true,
    now: NOW,
  });
  const text = JSON.stringify([brief, leadReading(stored(assessed()), NOW)]);
  assert.doesNotMatch(text, /\d+\s*%|probabilit|likely to buy|chance of buying/i);
});

test("19. Autopilot's lead brief reads the same: stated request, signal, timing, and Lead Scout's approach", () => {
  const base = {
    id: "11111111-1111-4111-8111-111111111111",
    handle: "founder",
    intent: "high" as const,
    score: 90,
    breakdown: { icpFit: 26, intentStrength: 33, problemFit: 17, evidence: 9, recency: 5 },
    reason: "They ask which tool to use.",
    suggestedAction: "Help first.",
    postedAt: hoursBefore(2),
    saved: false,
    status: "new" as const,
    notes: 0,
    lastActivityAt: null,
    followUpAt: null,
    conversations: 0,
    hasLeadProfile: true,
    now: NOW,
  };
  const open = JSON.stringify(leadBrief({ ...base, assessment: assessed().assessment }));
  assert.match(open, /asking for recommendations; strong fit/);
  assert.match(open, /They asked for: \\"recommendations for an affordable tool/);
  assert.doesNotMatch(open, /open opportunity/);
  const stale = leadBrief({ ...base, postedAt: hoursBefore(24 * 9), assessment: assessed().assessment });
  assert.match(JSON.stringify(stale), /doesn't count it as an open opportunity now/);
  const weak = leadBrief({ ...base, assessment: assessed({ icpFit: 3, problemFit: 3 }).assessment });
  assert.match(weak.nextAction!, /Lead Scout's read: The signal or the fit is too weak/);
  const legacy = JSON.stringify(leadBrief(base));
  assert.doesNotMatch(legacy, /Signal:/, "older leads: no signal invented");
});

test("20. CRM relationship in words: same person in the CRM, a dismissed lead, other posts", () => {
  assert.equal(authorRelation(undefined, "a"), null);
  const none = { otherLeads: 0, saved: null, dismissed: false, dismissedRecently: false };
  assert.equal(authorRelation(none, "a"), null);
  assert.equal(authorRelation({ ...none, saved: { id: "a", status: "new" } }, "a"), null, "this lead, untouched");
  assert.match(authorRelation({ ...none, otherLeads: 1, saved: { id: "b", status: "contacted" } }, "a")!, /already in your CRM \(Contacted\)\. Scout found 1 other post/);
  assert.match(authorRelation({ ...none, otherLeads: 2, dismissed: true }, "a")!, /dismissed a lead from them on Home earlier/);
  // A recent dismissal is said in Scout's read instead (and the lead isn't open)
  const recent = { ...none, dismissed: true, dismissedRecently: true };
  assert.equal(authorRelation(recent, "a"), null);
  const reading = leadReading(stored(assessed()), NOW, { history: recent });
  assert.equal(reading.actionable, false);
  assert.ok(reading.read.some((r) => /dismissed a lead from them on Home in the last 30 days/.test(r)));
});

test("21. the output cap was raised for the larger judgment; the per-check planning estimate follows it", () => {
  assert.equal(MAX_OUTPUT_TOKENS.leadClassify, 6_000);
  assert.equal(LEAD_CHECK_USD, 0.015, "Day 62.1: approved planning estimate");
});

// ---- With the database (synthetic users only) ----------------------------------------------

const icp = {
  product: "An AI tool that helps SaaS founders find their first customers on X.",
  audience: "Early-stage SaaS founders",
  problems: ["finding first customers"],
  industries: ["SaaS"],
  buyingSignals: ["asking for customer acquisition advice"],
  excluded: ["job posts"],
};

async function scanUser(overrides = {}) {
  const p = await newProfile(overrides);
  await saveIcp(p, icp);
  const user = `d62${nextId()}`;
  addTweets(user, 3);
  await watch(p.id, [user]);
  return { profile: await getProfile(p.id), user };
}

/** A stored lead with a chosen intent, age, assessment and author */
async function insertLead(
  profileId: string,
  { intent = "high" as s.Lead["intent"], postedAt = new Date(), assessment = null as LeadAssessment | null, removed = false, author = nextId(), status = "new" as s.Lead["status"], saved = false } = {},
) {
  const [row] = await db
    .insert(s.leadsTable)
    .values({
      profileId,
      platform: "x",
      platformPostId: nextId(),
      authorPlatformUserId: author,
      authorHandle: `h${author.slice(-6)}`,
      postUrl: "https://x.com/h/status/1",
      content: TEXT,
      postedAt,
      intent,
      score: 80,
      scoreBreakdown: { icpFit: 26, intentStrength: 30, problemFit: 17, evidence: 9, recency: 5, ...(assessment ? { assessment } : {}) },
      evidence: "recommendations for an affordable tool",
      reason: "They ask which tool to use.",
      suggestedAction: "Help first.",
      contentRemovedAt: removed ? new Date() : null,
      status,
      saved,
    })
    .returning();
  return row;
}

test("22. TypeScript and SQL agree on what is actionable, lead by lead", async () => {
  const me = await newProfile();
  const now = new Date();
  const ago = (h: number) => hoursBefore(h, now);
  await Promise.all([
    insertLead(me.id, { postedAt: ago(2), assessment: assessed().assessment }),
    insertLead(me.id, { postedAt: ago(2) }),
    insertLead(me.id, { postedAt: ago(24 * 8), assessment: assessed().assessment }),
    insertLead(me.id, { postedAt: ago(24 * 8) }),
    insertLead(me.id, { postedAt: ago(2), assessment: assessed({ resolved: true }).assessment }),
    insertLead(me.id, { postedAt: ago(2), assessment: assessed({ icpFit: 3, problemFit: 3 }).assessment }),
    insertLead(me.id, { postedAt: ago(2), assessment: { ...assessed().assessment, approach: "do_not_engage" } }),
    insertLead(me.id, { postedAt: ago(2), removed: true }),
    insertLead(me.id, { postedAt: ago(-3) }),
    insertLead(me.id, { intent: "medium", postedAt: ago(2), assessment: assessed({ signal: "problem" }).assessment }),
    insertLead(me.id, { postedAt: ago(160), assessment: assessed().assessment }),
  ]);
  const rows = await db.select().from(s.leadsTable).where(eq(s.leadsTable.profileId, me.id));
  const bySql = new Set(
    (await db.select({ id: s.leadsTable.id }).from(s.leadsTable).where(and(eq(s.leadsTable.profileId, me.id), actionableLeadSql(now)))).map((r) => r.id),
  );
  for (const row of rows) assert.equal(bySql.has(row.id), isActionable(row, now), `lead posted ${row.postedAt.toISOString()} ${JSON.stringify(assessmentOf(row))}`);
  assert.equal(bySql.size, 3, "two fresh (with and without an assessment) and one aging");
});

test("23. scan: the one existing call judges signal and speaker; a problem is stored as medium with its stated words", async () => {
  ai.leadJudgment = { signal: "problem", problemQuote: "about AI products" };
  try {
    const { profile } = await scanUser({ maxLeadChecksPerRun: 2 });
    const before = ai.calls.filter((c) => c === "lead_judgments").length;
    await runScout(profile.id);
    assert.equal(ai.calls.filter((c) => c === "lead_judgments").length - before, 1, "no second-pass classifier");
    const leads = await getLeads(profile.id, {});
    assert.equal(leads.length, 2);
    for (const lead of leads) {
      assert.equal(lead.intent, "medium");
      assert.ok(lead.scoreBreakdown.intentStrength <= 24);
      const a = assessmentOf(lead)!;
      assert.equal(a.signal, "problem");
      assert.equal(a.stated.problem, "about AI products");
    }
    // What the AI saw: ideal customer and post text only, never likes, reposts or views
    const input = JSON.parse(String(ai.requests.findLast((r) => JSON.stringify(r).includes("lead_judgments"))?.input)) as { posts: Record<string, unknown>[] };
    for (const post of input.posts) assert.deepEqual(Object.keys(post).sort(), ["author", "candidateId", "postedAt", "text"]);
  } finally {
    ai.leadJudgment = {};
  }
});

test("24. scan: vendors and jokes store nothing, but the posts count as checked (no paid re-check)", async () => {
  ai.leadJudgment = { speaker: "vendor" };
  try {
    const { profile } = await scanUser();
    await runScout(profile.id);
    assert.equal((await getLeads(profile.id, {})).length, 0);
    const candidates = await db.select().from(s.scoutCandidatesTable).where(eq(s.scoutCandidatesTable.profileId, profile.id));
    assert.ok(candidates.length > 0 && candidates.every((c) => c.leadCheckedAt), "checked once");
  } finally {
    ai.leadJudgment = {};
  }
});

test("25. scan: a new signal from someone in the CRM joins their lead; status and notes are never touched, nothing reopened", async () => {
  const { profile } = await scanUser({ maxLeadChecksPerRun: 1 });
  await runScout(profile.id);
  const [lead] = await getLeads(profile.id, {});
  assert.ok(await setLeadSaved(profile.id, lead.id, true));
  await db.update(s.leadsTable).set({ status: "lost" }).where(eq(s.leadsTable.id, lead.id));
  await insertLeadNote(profile.id, lead.id, "Said no in October.");

  await ageRuns(profile.id);
  ai.leadJudgment = { signal: "switching" };
  try {
    await runScout(profile.id);
  } finally {
    ai.leadJudgment = {};
  }
  const leads = await getLeads(profile.id, {});
  assert.equal(leads.length, 1, "no duplicate lead for the same person");
  assert.equal(leads[0].status, "lost", "the user's status stays");
  const notes = await db.select().from(s.leadNotesTable).where(eq(s.leadNotesTable.leadId, lead.id));
  assert.deepEqual(notes.map((n) => n.body), ["Said no in October."]);
  const signals = await db
    .select()
    .from(s.leadActivitiesTable)
    .where(and(eq(s.leadActivitiesTable.leadId, lead.id), eq(s.leadActivitiesTable.kind, "new_signal")));
  assert.equal(signals.length, 1);
  assert.equal((signals[0].detail as { signal: string }).signal, "switching");
});

test("26. Home: only actionable leads; a person the user dismissed isn't offered again; other users' leads never", async () => {
  const me = await newProfile();
  const other = await newProfile();
  const open = await insertLead(me.id, { assessment: assessed().assessment });
  const legacy = await insertLead(me.id);
  await insertLead(me.id, { assessment: assessed({ resolved: true }).assessment });
  await insertLead(me.id, { assessment: assessed({ icpFit: 3, problemFit: 3 }).assessment });
  await insertLead(me.id, { intent: "medium", assessment: assessed({ signal: "problem" }).assessment });
  await insertLead(me.id, { postedAt: hoursBefore(24 * 8, new Date()), assessment: assessed().assessment });
  await insertLead(other.id, { assessment: assessed().assessment });

  const profile = await getProfile(me.id);
  let keys = (await loadInbox(profile)).items.filter((i) => i.type === "lead").map((i) => i.key);
  assert.deepEqual(keys.sort(), [`lead:${legacy.id}`, `lead:${open.id}`].sort());

  // Dismissed on Home: the same person's next post isn't offered either
  assert.ok((await actOnItem(profile, `lead:${open.id}`, "dismiss")).ok);
  const again = await insertLead(me.id, { author: open.authorPlatformUserId!, assessment: assessed().assessment });
  keys = (await loadInbox(profile)).items.filter((i) => i.type === "lead").map((i) => i.key);
  assert.ok(!keys.includes(`lead:${again.id}`));
  assert.ok(keys.includes(`lead:${legacy.id}`), "other people are unaffected");

  const history = await authorHistory(me.id, [again, legacy]);
  assert.deepEqual(history.get(again.id), { otherLeads: 1, saved: null, dismissed: true, dismissedRecently: true });
  assert.deepEqual(history.get(legacy.id), { otherLeads: 0, saved: null, dismissed: false, dismissedRecently: false });
  assert.equal((await authorHistory(other.id, [again])).get(again.id)?.otherLeads, 0, "another user sees none of it");
});

test("27. Convert lane: a weak or solved lead never fills it; the empty text is honest", async () => {
  const me = await newProfile();
  await saveIcp(me, icp);
  await insertLead(me.id, { assessment: assessed({ resolved: true }).assessment });
  await insertLead(me.id, { assessment: assessed({ icpFit: 3, problemFit: 3 }).assessment });
  const profile = await getProfile(me.id);
  const inbox = await loadInbox(profile);
  const mission = await loadDailyBriefing(profile, inbox);
  assert.equal(inbox.items.filter((i) => i.type === "lead").length, 0, "nothing to offer");
  const convert = mission.lanes.find((l) => l.lane === "convert");
  assert.equal(convert?.priority ?? null, null, "no weak lead fills the lane");
  if (convert?.empty) assert.doesNotMatch(convert.empty.text, /\d+\s*%/);
});

test("28. Autopilot and Growth Strategy count exactly what Lead Scout calls open", async () => {
  const me = await newProfile();
  const now = new Date();
  await insertLead(me.id, { assessment: assessed().assessment });
  await insertLead(me.id, { status: "contacted", assessment: assessed().assessment });
  await insertLead(me.id, { assessment: assessed({ resolved: true }).assessment });
  await insertLead(me.id, { postedAt: hoursBefore(24 * 8, now) });
  const totals = await leadIntentTotals(me.id, now);
  assert.deepEqual(totals, { total: 4, high: 2 });
  const counts = await getStrategyModuleCounts(me.id, now);
  assert.equal(counts.leads.highIntentNew, 1, "open and still new");
  assert.equal(counts.leads.total, 4, "history kept: nothing deleted or rescored");
});

test("29. a Lead Scout page view makes no AI call: the card is read from stored data", async () => {
  const me = await newProfile();
  const lead = await insertLead(me.id, { assessment: assessed().assessment });
  const calls = ai.calls.length;
  const history = await authorHistory(me.id, [lead]);
  const reading = leadReading(lead, new Date());
  assert.equal(ai.calls.length, calls);
  assert.equal(reading.actionable, true);
  assert.equal(reading.signalLabel, "Asking for recommendations");
  assert.equal(authorRelation(history.get(lead.id), lead.id), null);
});
