// Day 50 Personalization 2.0: what Scout learns from decisions, reasons and
// edits (positive, negative, neutral), repetition, contradiction and decay,
// explicit rules over habits, style from edits (pattern names, never text),
// bounded reranking of conversations and leads, guidance for generations
// the user starts, the Daily Briefing, Settings controls (view, remove,
// correct, disable, reset), isolation, concurrency, and $0 for all of it.
// OpenAI and X are mocked; the database is the isolated test branch.
import "./setup/env";

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { rejectLearnedKey, resetInboxLearning, setPersonalization } from "@/db/queries/inbox";
import { addReplyRule, saveLearningProfile } from "@/db/queries/profiles";
import * as s from "@/db/schema";
import { type InboxSignal, LEARNING, learnPreferences, MAX_GUIDANCE_LINES, POINTS, preferenceGuidance } from "@/lib/inbox/learning";
import { declineLabel, declineReasonsFor, NO_PREFERENCES } from "@/lib/inbox/types";
import { duringPause, MAX_LEARNING_PAUSES } from "@/lib/personalization/pauses";
import type { LearningProfile } from "@/lib/scout/learning";
import { loadDailyBriefing } from "@/services/briefing/dailyBriefing";
import { createDraft } from "@/services/content/studio";
import { actOnItem, loadInbox, recordDeclineReason } from "@/services/inbox/inbox";
import { refreshLearning } from "@/services/learning/refreshLearning";
import { buildUserMemory } from "@/services/memory/buildUserMemory";
import { detectEditPatterns } from "@/services/memory/editPatterns";
import { appliedPreferences, applyExplicit, explicitPreferences, learnedPreferences, writingGuidance } from "@/services/personalization/personalization";
import { correctLearned, forgetLearned, learnedForSettings } from "@/services/personalization/settings";

import { cleanup, getProfile, newProfile, rememberXUsage, setOverrides } from "./helpers/db";
import { ai, installMocks, nextId, x, xOAuth } from "./helpers/mocks";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  ai.calls.length = 0;
  ai.requests.length = 0;
  x.calls.length = 0;
  xOAuth.userTokenCalls.length = 0;
});

function assertNoPaidCalls() {
  assert.deepEqual(ai.calls, [], "no OpenAI call");
  assert.deepEqual(x.calls, [], "no X API call");
  assert.deepEqual(xOAuth.userTokenCalls, [], "no X user-token call");
}

// ---- Fixtures -------------------------------------------------------------------------

const NOW = new Date("2026-11-27T12:00:00Z");

type Decision = Extract<InboxSignal, { kind: "decision" }>;
const decision = (extra: Partial<Decision> = {}): Decision => ({
  kind: "decision",
  itemType: "post",
  decision: "approved",
  reason: null,
  topic: null,
  goal: null,
  originalLength: null,
  finalLength: null,
  at: NOW,
  ...extra,
});
const times = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));
const notRelevant = (topic: string, extra: Partial<Decision> = {}) => decision({ itemType: "conversation", decision: "declined", reason: "not_relevant", topic, ...extra });
const keys = (signals: InboxSignal[], options = {}) => learnPreferences(signals, { now: NOW, ...options }).items.map((i) => i.key);

/** Stored decisions, as the Inbox writes them (a reason added later stays on the same row) */
async function decided(profileId: string, rows: { itemType: s.InboxDecisionRow["itemType"]; decision: s.InboxDecisionRow["decision"]; reason?: s.InboxDecisionRow["reason"]; topic?: string; patterns?: string[]; at?: Date }[]) {
  await db.insert(s.inboxDecisionsTable).values(
    rows.map((r) => ({
      profileId,
      itemKey: `opportunity:${crypto.randomUUID()}`,
      itemType: r.itemType,
      decision: r.decision,
      reason: r.reason ?? null,
      meta: { topic: r.topic ?? null, patterns: r.patterns },
      createdAt: r.at ?? new Date(),
    })),
  );
}

async function acceptedEdits(profileId: string, instruction: string, n: number) {
  await db.insert(s.inboxRevisionsTable).values(times(n, () => ({ profileId, itemKey: `draft:${crypto.randomUUID()}`, kind: "ai_edit" as const, instruction, text: "x", outcome: "accepted" as const })));
}

async function opportunity(profileId: string, { score = 70, topic = "SaaS onboarding", ageHours = 20, content = "How do you find your first SaaS customers?" } = {}) {
  const at = new Date(Date.now() - ageHours * HOUR);
  const [run] = await db.insert(s.scoutRunsTable).values({ profileId, status: "completed" }).returning();
  const [row] = await db
    .insert(s.opportunitiesTable)
    .values({ scoutRunId: run.id, profileId, platform: "x", platformPostId: nextId(), postUrl: "https://x.com/a/status/1", authorHandle: "founder", content, score, topic, reason: "Fits your Brain.", createdAt: at, postedAt: at })
    .returning();
  return row;
}

async function segment(profileId: string, name: string) {
  const [row] = await db.insert(s.discoveryTopicsTable).values({ profileId, name, keywords: [name.toLowerCase()] }).returning();
  return row;
}

async function lead(profileId: string, discoveryTopicId: string | null, score = 85) {
  const [row] = await db
    .insert(s.leadsTable)
    .values({
      profileId,
      platform: "x",
      platformPostId: nextId(),
      authorHandle: `buyer${nextId().slice(-5)}`,
      postUrl: "https://x.com/buyer/status/1",
      content: "Looking for a tool to find customers on X",
      postedAt: new Date(),
      intent: "high",
      score,
      scoreBreakdown: {} as never,
      evidence: "Looking for a tool",
      reason: "They ask for a tool like yours.",
      suggestedAction: "Help first.",
      discoveryTopicId,
    })
    .returning();
  return row;
}

function learningProfile(extra: Partial<LearningProfile> = {}): LearningProfile {
  const item = (key: string, label: string) => ({ key, label, evidence: "In 4 of the last 5 edits", strength: "strong" as const });
  return {
    updatedAt: new Date().toISOString(),
    interactionsAtUpdate: 0,
    preferredReplyLength: null,
    variantPreference: null,
    stylePreferences: [],
    styleAvoidances: [item("style:removed_emoji", "Emoji"), item("style:removed_hashtags", "Hashtags")],
    preferredTopics: [],
    avoidedTopics: [{ ...item("topic-:crypto", "crypto"), topic: "crypto", engaged: 0, dismissed: 4 }],
    successfulAngles: [],
    overusedAngles: [],
    preferredAccounts: [],
    rejectedKeys: [],
    ...extra,
  };
}

// ---- Signals: positive, negative, neutral ----------------------------------------------

test("neutral: bare declines and timing, 'already handled', 'low quality', 'other' and snoozes teach nothing", () => {
  const signals: InboxSignal[] = [
    ...times(6, () => decision({ itemType: "conversation", decision: "declined", topic: "crypto" })),
    ...["poor_timing", "already_handled", "low_quality", "other"].flatMap((reason) => times(3, () => decision({ itemType: "conversation", decision: "declined", reason, topic: "crypto" }))),
    ...times(5, () => decision({ decision: "snoozed", topic: "crypto" })),
    ...times(5, () => decision({ itemType: "lead", decision: "dismissed", topic: "Agencies" })),
  ];
  const prefs = learnPreferences(signals, { now: NOW });
  assert.deepEqual(prefs.items, [], "a decline is not a dislike");
  assert.deepEqual(prefs.topicPoints, {});
  assert.deepEqual(prefs.segmentPoints, {});
});

test("reasons: 'not relevant' and 'wrong topic' are about the topic; promo and tone about the writing", () => {
  assert.deepEqual(keys([notRelevant("crypto"), decision({ itemType: "conversation", decision: "declined", reason: "wrong_topic", topic: "Crypto" })]), ["inbox:topic-:crypto"]);
  const writing = keys([
    ...times(2, () => decision({ decision: "declined", reason: "too_promotional" })),
    ...times(3, () => decision({ decision: "declined", reason: "wrong_tone" })),
  ]);
  assert.deepEqual(writing.sort(), ["inbox:promo:less", "inbox:tone:voice"]);
  assert.ok(declineReasonsFor("lead").every((r) => !["wrong_tone", "too_promotional", "low_quality"].includes(r)), "leads aren't asked about writing");
  assert.equal(declineLabel("lead", "not_relevant"), "Not a fit");
  assert.equal(declineLabel("conversation", "not_relevant"), "Not relevant to my audience");
});

test("repetition: one action never changes anything; confidence grows only with repeats", () => {
  assert.deepEqual(keys([notRelevant("crypto")]), [], "one decline with a reason is not a preference");
  const two = learnPreferences(times(2, () => notRelevant("crypto")), { now: NOW });
  assert.equal(two.items[0].confidence, "emerging");
  assert.equal(two.topicPoints.crypto, POINTS.avoidedTopic.emerging);
  const three = learnPreferences(times(3, () => notRelevant("crypto")), { now: NOW });
  assert.equal(three.items[0].confidence, "consistent");
  assert.equal(three.topicPoints.crypto, POINTS.avoidedTopic.consistent);
  assert.ok(!JSON.stringify(three.items).match(/\d+\s?%/), "no percentages");
  assert.deepEqual(keys(times(2, () => decision({ topic: "pricing" }))), [], "two approvals aren't a favorite yet");
  assert.deepEqual(keys(times(3, () => decision({ topic: "pricing" }))), ["inbox:topic+:pricing"]);
});

test("explicit feedback weighs more than inferred: two kept 'Shorter' edits teach what two shortened approvals don't", () => {
  const inferred = times(2, () => decision({ originalLength: 200, finalLength: 120 }));
  assert.equal(learnPreferences(inferred, { now: NOW }).shorter, false);
  const explicit: InboxSignal[] = times(2, () => ({ kind: "revision" as const, instruction: "shorter", outcome: "accepted" as const, at: NOW }));
  assert.equal(learnPreferences(explicit, { now: NOW }).shorter, true);
  const rejected: InboxSignal[] = times(4, () => ({ kind: "revision" as const, instruction: "shorter", outcome: "rejected" as const, at: NOW }));
  assert.equal(learnPreferences(rejected, { now: NOW }).shorter, false, "an AI edit the user threw away teaches nothing");
});

test("contradiction: mixed evidence cancels out, and new evidence weakens a preference", () => {
  assert.deepEqual(keys([...times(2, () => notRelevant("crypto")), ...times(2, () => decision({ itemType: "conversation", topic: "crypto" }))]), [], "neither side dominates");
  const learned = times(3, () => notRelevant("crypto"));
  assert.deepEqual(keys(learned), ["inbox:topic-:crypto"]);
  assert.deepEqual(keys([...learned, ...times(3, () => decision({ itemType: "conversation", topic: "crypto" }))]), [], "approving it again takes the conclusion away");
});

test("decay: evidence halves every 30 days, is ignored after 180, and recent behavior beats old", () => {
  const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
  assert.deepEqual(keys(times(3, () => notRelevant("crypto", { at: ago(10) }))), ["inbox:topic-:crypto"]);
  assert.deepEqual(keys(times(3, () => notRelevant("crypto", { at: ago(60) }))), [], "two months old: too faint");
  assert.deepEqual(keys(times(20, () => notRelevant("crypto", { at: ago(LEARNING.windowDays + 1) }))), [], "outside the window: ignored");
  const changed = [...times(6, () => decision({ topic: "crypto", at: ago(90) })), ...times(2, () => notRelevant("crypto"))];
  assert.deepEqual(keys(changed), ["inbox:topic-:crypto"], "the user changed their mind recently");
});

test("explicit preferences override learned ones on the same subject: shown, never applied", () => {
  const signals = [...times(3, () => decision({ patterns: ["removed_emoji"] })), ...times(3, () => notRelevant("crypto"))];
  const prefs = learnPreferences(signals, { now: NOW, explicit: { rules: ["No emoji, ever."], want: ["crypto news"], avoid: [] } });
  const emoji = prefs.items.find((i) => i.key === "inbox:style:removed_emoji");
  const crypto = prefs.items.find((i) => i.key === "inbox:topic-:crypto");
  assert.equal(emoji?.overriddenBy, "No emoji, ever.");
  assert.equal(crypto?.overriddenBy, "crypto news");
  assert.deepEqual(prefs.style, [], "the user's rule covers it: no learned line");
  assert.deepEqual(prefs.topicPoints, {}, "a topic the user wants is never pushed down");
  assert.deepEqual(prefs.avoidTopics, []);
});

test("a removed conclusion is never learned again", () => {
  const signals = times(5, () => notRelevant("crypto"));
  assert.deepEqual(keys(signals, { rejected: new Set(["inbox:topic-:crypto"]) }), []);
});

// ---- Writing style from edits ---------------------------------------------------------

test("style: repeated edits before approving become a habit; trivial or one-off edits don't", () => {
  assert.deepEqual(detectEditPatterns("Teh plan works", "The plan works"), [], "a typo fix is no pattern");
  assert.deepEqual(detectEditPatterns("Same text", "Same text"), []);
  const habit = learnPreferences(times(3, () => decision({ patterns: ["removed_hashtags", "shortened"] })), { now: NOW });
  assert.deepEqual(habit.style, ["Don't use hashtags."]);
  assert.equal(habit.items.find((i) => i.kind === "writing")?.label, "No hashtags");
  const oneOff = [...times(3, () => decision({ patterns: ["removed_hashtags"] })), ...times(5, () => decision({ patterns: ["removed_question"] }))];
  assert.ok(!learnPreferences(oneOff, { now: NOW }).style.includes("Don't use hashtags."), "in fewer than half of the edits: not a habit");
  assert.deepEqual(learnPreferences(times(8, () => decision({ patterns: ["made_up_pattern"] })), { now: NOW }).style, [], "unknown patterns are ignored");
});

test("guidance: short, bounded, and always says the user's own words win", () => {
  assert.deepEqual(preferenceGuidance(NO_PREFERENCES), []);
  const prefs = learnPreferences(
    [
      ...times(3, () => decision({ originalLength: 200, finalLength: 100, patterns: ["removed_hashtags", "removed_emoji", "removed_hedging", "removed_exclamation", "removed_question", "removed_intensifiers", "removed_agreement_opener"] })),
      ...times(2, () => decision({ decision: "declined", reason: "too_promotional" })),
      ...times(3, () => decision({ decision: "declined", reason: "wrong_tone" })),
    ],
    { now: NOW },
  );
  const lines = preferenceGuidance(prefs);
  assert.ok(lines.length <= MAX_GUIDANCE_LINES + 1, "bounded");
  assert.match(lines.at(-1)!, /follow the user/);
});

// ---- Leads ----------------------------------------------------------------------------

test("leads: a segment (the Discovery topic) learned from saves and 'not a fit', never from the person", () => {
  const signals = [
    ...times(2, () => decision({ itemType: "lead", decision: "dismissed", reason: "not_relevant", topic: "Agencies" })),
    ...times(3, () => decision({ itemType: "lead", decision: "saved", topic: "Founders" })),
  ];
  const prefs = learnPreferences(signals, { now: NOW });
  assert.deepEqual(prefs.segmentPoints, { agencies: POINTS.avoidedSegment.emerging, founders: POINTS.favoredSegment.emerging });
  assert.deepEqual(prefs.topicPoints, {}, "lead segments don't change conversation topics");
  assert.ok(prefs.items.every((i) => !/@|buyer/.test(i.label + i.evidence)), "nothing about the person");
});

// ---- Stored signals: patterns, not text -----------------------------------------------

test("an approved reply stores what changed as pattern names only, never the text", async () => {
  const me = await newProfile();
  const opp = await opportunity(me.id, { ageHours: 1 });
  const original = "Great point! Here is the trick #growth 🚀";
  const final = "Start where your buyers already talk.";
  await db.insert(s.repliesTable).values({ opportunityId: opp.id, variant: "natural", originalContent: original, content: final });
  const result = await actOnItem(await getProfile(me.id), `opportunity:${opp.id}`, "approve");
  assert.ok(result.ok);
  const [row] = await db.select().from(s.inboxDecisionsTable).where(eq(s.inboxDecisionsTable.profileId, me.id));
  assert.ok(row.meta?.patterns?.includes("removed_hashtags") && row.meta.patterns.includes("removed_emoji") && row.meta.patterns.includes("removed_agreement_opener"));
  const stored = JSON.stringify(row.meta);
  assert.ok(!stored.includes("trick") && !stored.includes("buyers"), "no draft or final text in the learning record");
  assertNoPaidCalls();
});

test("leads: dismiss records the segment; the optional reason is accepted and a skip still declines", async () => {
  const me = await newProfile();
  const agencies = await segment(me.id, "Agencies");
  const first = await lead(me.id, agencies.id);
  const second = await lead(me.id, agencies.id);
  const profile = await getProfile(me.id);
  assert.ok((await actOnItem(profile, `lead:${first.id}`, "dismiss")).ok);
  assert.ok((await actOnItem(profile, `lead:${second.id}`, "dismiss")).ok);
  assert.ok((await recordDeclineReason(profile, `lead:${first.id}`, "not_relevant")).ok);
  const rows = await db.select().from(s.inboxDecisionsTable).where(eq(s.inboxDecisionsTable.profileId, me.id));
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.decision === "dismissed" && r.meta?.topic === "Agencies"), "skipping the reason keeps the decline");
  assert.equal(rows.filter((r) => r.reason === "not_relevant").length, 1);
  assert.equal((await actOnItem(profile, `lead:${first.id}`, "dismiss")).ok, true, "a repeated click is not a second decision");
  assert.equal((await db.select().from(s.inboxDecisionsTable).where(eq(s.inboxDecisionsTable.profileId, me.id))).length, 2, "no duplicate decision");
  assertNoPaidCalls();
});

// ---- Ranking --------------------------------------------------------------------------

test("conversations: an avoided topic moves down (bounded), stays visible when strong, stored scores unchanged", async () => {
  const me = await newProfile();
  await decided(me.id, times(3, () => ({ itemType: "conversation" as const, decision: "declined" as const, reason: "not_relevant" as const, topic: "Crypto" })));
  const strong = await opportunity(me.id, { score: 95, topic: "Crypto" });
  const weak = await opportunity(me.id, { score: 75, topic: "Crypto" });
  const saas = await opportunity(me.id, { score: 65, topic: "SaaS onboarding" });
  const inbox = await loadInbox(await getProfile(me.id));
  const order = inbox.items.filter((i) => i.type === "conversation").map((i) => i.key);
  assert.deepEqual(order, [`opportunity:${strong.id}`, `opportunity:${saas.id}`, `opportunity:${weak.id}`], "-20 at most: a 95 still leads, a 75 drops below a 65");
  assert.ok(inbox.items.find((i) => i.key === `opportunity:${weak.id}`)?.signals?.some((line) => /lower|not relevant/i.test(line)), "explained on the card");
  const [stored] = await db.select().from(s.opportunitiesTable).where(eq(s.opportunitiesTable.id, weak.id));
  assert.equal(stored.score, 75, "the original score is never rewritten");
  assertNoPaidCalls();
});

test("conversations: a favored topic gets a small lift, but never more than two of the slots (variety)", async () => {
  const me = await newProfile();
  await decided(me.id, times(6, () => ({ itemType: "conversation" as const, decision: "saved" as const, topic: "Pricing" })));
  const favored = await Promise.all([80, 79, 78].map((score) => opportunity(me.id, { score, topic: "Pricing" })));
  const other = await opportunity(me.id, { score: 60, topic: "Hiring" });
  const inbox = await loadInbox(await getProfile(me.id));
  const shown = inbox.items.filter((i) => i.type === "conversation").map((i) => i.key);
  assert.equal(shown.length, 3);
  assert.ok(shown.includes(`opportunity:${other.id}`), "another topic keeps a place");
  assert.equal(shown.filter((key) => favored.some((f) => key === `opportunity:${f.id}`)).length, 2);
});

test("leads: learned segments reorder possible customers, bounded, without new searches", async () => {
  const me = await newProfile();
  const agencies = await segment(me.id, "Agencies");
  const founders = await segment(me.id, "Founders");
  await decided(me.id, times(2, () => ({ itemType: "lead" as const, decision: "dismissed" as const, reason: "not_relevant" as const, topic: "Agencies" })));
  const agencyLead = await lead(me.id, agencies.id, 88);
  const founderLead = await lead(me.id, founders.id, 85);
  const profile = await getProfile(me.id);
  const inbox = await loadInbox(profile);
  const leads = inbox.items.filter((i) => i.type === "lead");
  assert.deepEqual(leads.map((i) => i.key), [`lead:${founderLead.id}`, `lead:${agencyLead.id}`], "88 - 6 drops below 85, both still shown");
  assert.ok(leads[1].signals?.some((line) => line.includes("Agencies")));

  // Day 49 Briefing picks from this order: the personalized order flows through
  const briefing = await loadDailyBriefing(profile, inbox);
  assert.equal(briefing.priorities[0]?.key, `lead:${founderLead.id}`);
  assert.ok(briefing.priorities.length <= 3);
  assertNoPaidCalls();
});

test("missing sources: decisions about deleted opportunities still count, nothing breaks", async () => {
  const me = await newProfile();
  const gone = await opportunity(me.id, { topic: "Crypto" });
  await decided(me.id, times(3, () => ({ itemType: "conversation" as const, decision: "declined" as const, reason: "not_relevant" as const, topic: "Crypto" })));
  await db.delete(s.opportunitiesTable).where(eq(s.opportunitiesTable.id, gone.id));
  const prefs = await learnedPreferences(await getProfile(me.id));
  assert.deepEqual(prefs.avoidTopics, ["crypto"]);
  assert.ok((await loadInbox(await getProfile(me.id))).items);
});

// ---- Generation guidance --------------------------------------------------------------

test("content: learned guidance goes into the next draft the user asks for, and not when personalization is off", async () => {
  const me = await newProfile();
  await acceptedEdits(me.id, "shorter", 3);
  assert.ok((await writingGuidance(await getProfile(me.id))).some((line) => /short/.test(line)));
  assertNoPaidCalls();

  const created = await createDraft(await getProfile(me.id), { goal: "educate", format: "post", tone: "bold", length: "medium", topic: "first customers" });
  assert.ok(created.ok);
  const prompt = ai.requests.map((r) => String(r.instructions ?? "")).find((text) => text.includes("Learned from this user's own choices"));
  assert.ok(prompt?.includes("keep it short"), "the learned line is in the prompt");
  assert.ok(prompt?.includes("follow the user"), "with the precedence rule");

  await setPersonalization(me.id, false);
  await db.update(s.aiUsageTable).set({ createdAt: new Date(Date.now() - 60_000) }).where(eq(s.aiUsageTable.profileId, me.id));
  ai.requests.length = 0;
  assert.ok((await createDraft(await getProfile(me.id), { goal: "educate", format: "post", tone: "bold", length: "medium", topic: "pricing" })).ok);
  assert.ok(ai.requests.every((r) => !String(r.instructions ?? "").includes("Learned from this user's own choices")), "off: nothing learned in the prompt");
});

test("reply learning: the user's own rule removes a learned habit on the same subject before the Reply Engine sees it", async () => {
  const me = await newProfile();
  await saveLearningProfile(me.id, learningProfile());
  await addReplyRule(me.id, "Emoji are fine when they fit");
  const { learning, paused } = await refreshLearning(me.id);
  assert.equal(paused, false);
  assert.deepEqual(learning?.styleAvoidances.map((i) => i.key), ["style:removed_hashtags"], "emoji: the user's rule wins");
  const { overridden } = applyExplicit(learningProfile(), explicitPreferences({ replyRules: [], replyPreferences: { want: ["crypto markets"], avoid: [] }, avoidTopics: null }));
  assert.equal(overridden.get("topic-:crypto"), "crypto markets");
  assertNoPaidCalls();
});

// ---- Settings: view, remove, correct, disable, reset ---------------------------------

test("settings: shows Home and reply learning with confidence and evidence; remove sticks, also after a reset", async () => {
  const me = await newProfile();
  await saveLearningProfile(me.id, learningProfile());
  await decided(me.id, times(3, () => ({ itemType: "conversation" as const, decision: "declined" as const, reason: "not_relevant" as const, topic: "Crypto" })));
  const items = await learnedForSettings(await getProfile(me.id));
  assert.deepEqual(items.map((i) => i.key).sort(), ["inbox:topic-:crypto", "style:removed_emoji", "style:removed_hashtags", "topic-:crypto"]);
  assert.ok(items.every((i) => i.evidence && (i.confidence === "emerging" || i.confidence === "consistent")));

  await forgetLearned(me.id, "inbox:topic-:crypto");
  await forgetLearned(me.id, "style:removed_emoji");
  const after = await learnedForSettings(await getProfile(me.id));
  assert.deepEqual(after.map((i) => i.key).sort(), ["style:removed_hashtags", "topic-:crypto"]);
  assert.deepEqual((await appliedPreferences(await getProfile(me.id))).topicPoints, {}, "removed: no longer applied");

  await resetInboxLearning(me.id);
  await decided(me.id, times(3, () => ({ itemType: "conversation" as const, decision: "declined" as const, reason: "not_relevant" as const, topic: "Crypto" })));
  assert.ok(!(await learnedForSettings(await getProfile(me.id))).some((i) => i.key === "inbox:topic-:crypto"), "a removed conclusion stays removed");
  assertNoPaidCalls();
});

test("settings: correct a writing habit with the user's own rule, or flip a topic into an explicit preference", async () => {
  const me = await newProfile();
  await saveLearningProfile(me.id, learningProfile());
  await decided(me.id, times(3, () => ({ itemType: "conversation" as const, decision: "declined" as const, reason: "not_relevant" as const, topic: "Crypto" })));

  const rule = await correctLearned(await getProfile(me.id), "style:removed_hashtags", { type: "rule", text: "One hashtag is fine on launch posts" });
  assert.ok(rule.ok);
  let profile = await getProfile(me.id);
  assert.ok(profile.replyRules.includes("One hashtag is fine on launch posts"));
  assert.ok(!(await learnedForSettings(profile)).some((i) => i.key === "style:removed_hashtags"));

  const flip = await correctLearned(profile, "inbox:topic-:crypto", { type: "flip" });
  assert.ok(flip.ok);
  profile = await getProfile(me.id);
  assert.deepEqual((profile.replyPreferences as { want: string[] }).want, ["Crypto"]);
  assert.deepEqual((await appliedPreferences(profile)).topicPoints, {}, "explicit want: never pushed down again");

  assert.equal((await correctLearned(profile, "inbox:topic-:nonexistent", { type: "flip" })).ok, false, "only what Scout actually learned");
  assert.equal((await correctLearned(profile, "topic-:crypto", { type: "rule", text: "x rule" })).ok, false, "a topic is corrected by a topic preference");
  assertNoPaidCalls();
});

test("disable: nothing learned is applied or updated; the list stays visible; turning it on brings it back", async () => {
  const me = await newProfile();
  await saveLearningProfile(me.id, learningProfile());
  await decided(me.id, times(3, () => ({ itemType: "conversation" as const, decision: "declined" as const, reason: "not_relevant" as const, topic: "Crypto" })));
  const strong = await opportunity(me.id, { score: 75, topic: "Crypto" });
  const other = await opportunity(me.id, { score: 65, topic: "Hiring" });
  await setPersonalization(me.id, false);
  const profile = await getProfile(me.id);

  assert.deepEqual(await appliedPreferences(profile), NO_PREFERENCES);
  assert.deepEqual(await writingGuidance(profile), []);
  const order = (await loadInbox(profile)).items.filter((i) => i.type === "conversation").map((i) => i.key);
  assert.deepEqual(order, [`opportunity:${strong.id}`, `opportunity:${other.id}`], "the plain score order");
  const refreshed = await refreshLearning(me.id, { force: true });
  assert.equal(refreshed.paused, true);
  assert.equal(refreshed.learning, null, "the Reply Engine gets nothing learned");
  assert.deepEqual(refreshed.editExamples, [], "and no past edits to imitate");
  assert.deepEqual((await getProfile(me.id)).learningProfile, profile.learningProfile, "nothing re-learned while off");
  assert.ok((await learnedForSettings(profile)).length > 0, "Settings still shows what would come back");

  await setPersonalization(me.id, true);
  assert.equal((await appliedPreferences(await getProfile(me.id))).topicPoints.crypto, POINTS.avoidedTopic.consistent, "on again: it's back");
  assertNoPaidCalls();
});

test("learning cutoff: what happens while personalization is off is never learned, also after it's back on", async () => {
  const me = await newProfile();
  const base = Date.now();
  const t = (hoursAgo: number) => new Date(base - hoursAgo * HOUR);
  const decline = (at: Date) => ({ itemType: "conversation" as const, decision: "declined" as const, reason: "not_relevant" as const, topic: "Crypto", at });

  // Before the pause: one signal. During it: plenty. After: one more.
  await decided(me.id, [decline(t(10))]);
  await setPersonalization(me.id, false, t(8));
  await setPersonalization(me.id, false, t(7));
  await decided(me.id, [decline(t(6)), decline(t(5)), decline(t(4)), decline(t(3))]);
  await setPersonalization(me.id, true, t(2));
  await setPersonalization(me.id, true, t(1.5));

  let profile = await getProfile(me.id);
  assert.equal(profile.personalizationEnabled, true);
  assert.deepEqual(profile.learningPauses, [{ from: t(8).toISOString(), to: t(2).toISOString() }], "one closed pause; repeated switches change nothing");
  assert.deepEqual(await learnedForSettings(profile), [], "the paused period doesn't become learning when it's back on");

  await decided(me.id, [decline(t(1))]);
  profile = await getProfile(me.id);
  assert.deepEqual((await learnedForSettings(profile)).map((i) => i.key), ["inbox:topic-:crypto"], "before and after the pause count: two signals");

  // Reply learning (Day 13 memory) leaves out the same period
  const opp = await opportunity(me.id, { topic: "Crypto" });
  await db.update(s.opportunitiesTable).set({ status: "dismissed", updatedAt: t(4) }).where(eq(s.opportunitiesTable.id, opp.id));
  const all = await buildUserMemory(me.id);
  const learnable = await buildUserMemory(me.id, { exclude: (at) => duringPause(at, profile.learningPauses) });
  assert.equal(all.interactionCount - learnable.interactionCount, 1, "the skip during the pause isn't a reply-learning signal");
  assertNoPaidCalls();
});

test("learning cutoff: pause periods are pure, bounded and safe with concurrent switches", async () => {
  const pauses = [{ from: "2026-11-01T00:00:00.000Z", to: "2026-11-02T00:00:00.000Z" }, { from: "2026-11-10T00:00:00.000Z", to: null }];
  assert.equal(duringPause(new Date("2026-11-01T12:00:00Z"), pauses), true);
  assert.equal(duringPause(new Date("2026-11-02T00:00:00Z"), pauses), false, "the moment it's back on counts");
  assert.equal(duringPause(new Date("2026-11-05T00:00:00Z"), pauses), false);
  assert.equal(duringPause(new Date("2026-11-11T00:00:00Z"), pauses, new Date("2026-11-12T00:00:00Z")), true, "still off");
  assert.equal(duringPause(null, pauses), false);

  const me = await newProfile();
  await Promise.all(times(4, () => setPersonalization(me.id, false)));
  assert.equal((await getProfile(me.id)).learningPauses.length, 1, "concurrent switches open one pause");
  await Promise.all(times(4, () => setPersonalization(me.id, true)));
  const [only] = (await getProfile(me.id)).learningPauses;
  assert.ok(only.to, "closed once");

  for (let i = 0; i < MAX_LEARNING_PAUSES + 3; i++) {
    await setPersonalization(me.id, false, new Date(Date.now() + i * 2000));
    await setPersonalization(me.id, true, new Date(Date.now() + i * 2000 + 1000));
  }
  const kept = (await getProfile(me.id)).learningPauses;
  assert.equal(kept.length, MAX_LEARNING_PAUSES, "bounded");
  assert.ok(kept.every((p) => p.to), "the newest are kept, all closed");
});

test("reset: learning starts over; Brain, goals, business, rules, preferences and content stay", async () => {
  const me = await newProfile();
  await saveLearningProfile(me.id, learningProfile());
  await addReplyRule(me.id, "Never mention competitors");
  await db.update(s.profilesTable).set({ replyPreferences: { want: ["pricing"], avoid: ["politics"] }, occupation: "Founder of a tool for founders", primaryGoal: "Find first customers", targetAudience: "SaaS founders" }).where(eq(s.profilesTable.id, me.id));
  const [draft] = await db.insert(s.contentDraftsTable).values({ profileId: me.id, title: "Mine", goal: "educate", format: "post", tone: "bold", length: "short", posts: ["My post"], topic: "pricing" }).returning();
  await decided(me.id, times(3, () => ({ itemType: "conversation" as const, decision: "declined" as const, reason: "not_relevant" as const, topic: "Crypto", at: new Date(Date.now() - HOUR) })));
  const before = await getProfile(me.id);

  await resetInboxLearning(me.id);
  const after = await getProfile(me.id);
  assert.deepEqual(await learnedForSettings(after), [], "nothing learned left");
  assert.equal(after.learningProfile, null);
  assert.deepEqual([after.voiceBrain, after.interestBrain, after.goalBrain, after.occupation, after.primaryGoal, after.targetAudience, after.replyRules, after.replyPreferences], [before.voiceBrain, before.interestBrain, before.goalBrain, before.occupation, before.primaryGoal, before.targetAudience, before.replyRules, before.replyPreferences]);
  assert.equal((await db.select().from(s.contentDraftsTable).where(eq(s.contentDraftsTable.id, draft.id))).length, 1, "content stays");
  assert.equal((await db.select().from(s.inboxDecisionsTable).where(eq(s.inboxDecisionsTable.profileId, me.id))).length, 3, "decisions stay as history");
  assertNoPaidCalls();
});

// ---- Isolation, concurrency, cost -----------------------------------------------------

test("isolation: one user's decisions and removals never touch another's", async () => {
  const [me, other] = await Promise.all([newProfile(), newProfile()]);
  await decided(other.id, times(5, () => ({ itemType: "conversation" as const, decision: "declined" as const, reason: "not_relevant" as const, topic: "Crypto" })));
  assert.deepEqual(await learnedForSettings(await getProfile(me.id)), [], "nobody else's history");
  await decided(me.id, times(3, () => ({ itemType: "conversation" as const, decision: "declined" as const, reason: "not_relevant" as const, topic: "Crypto" })));
  await forgetLearned(me.id, "inbox:topic-:crypto");
  assert.ok((await learnedForSettings(await getProfile(other.id))).some((i) => i.key === "inbox:topic-:crypto"), "my removal is mine");
  assert.equal((await correctLearned(await getProfile(me.id), "inbox:topic-:crypto", { type: "flip" })).ok, false, "can't correct what's removed");
});

test("concurrency: removals at the same time all stick, each once", async () => {
  const me = await newProfile();
  const removed = ["inbox:a", "inbox:b", "inbox:c", "inbox:d", "inbox:a"];
  await Promise.all(removed.map((key) => rejectLearnedKey(me.id, key)));
  assert.deepEqual([...(await getProfile(me.id)).learnedRejectedKeys].sort(), ["inbox:a", "inbox:b", "inbox:c", "inbox:d"]);
});

test("cost: learning, Home, Settings and every control are $0, even with the budget spent", async () => {
  const me = await newProfile();
  await setOverrides(me.id, { monthlyApiCapUsd: 0 });
  await saveLearningProfile(me.id, learningProfile());
  await decided(me.id, times(3, () => ({ itemType: "conversation" as const, decision: "declined" as const, reason: "not_relevant" as const, topic: "Crypto" })));
  await opportunity(me.id, { topic: "Crypto" });
  const usage = async () => (await db.select().from(s.aiUsageTable).where(eq(s.aiUsageTable.profileId, me.id))).length;
  const before = await usage();

  const profile = await getProfile(me.id);
  await loadInbox(profile);
  await learnedForSettings(profile);
  await writingGuidance(profile);
  await refreshLearning(me.id, { force: true });
  await forgetLearned(me.id, "style:removed_emoji");
  await correctLearned(await getProfile(me.id), "inbox:topic-:crypto", { type: "flip" });
  await setPersonalization(me.id, false);
  await setPersonalization(me.id, true);
  await resetInboxLearning(me.id);
  await loadInbox(await getProfile(me.id));

  assertNoPaidCalls();
  assert.equal(await usage(), before, "no AI usage recorded: nothing regenerates when preferences change");
});
