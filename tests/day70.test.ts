// Day 70 style learning: the offline eval on synthetic users (against the Day
// 50 rules as baseline), what is stored from an approval, an edit and a
// decline (names, never text), whose edit it was, replies using what Home
// taught, the user's own words and removals first, and nothing changed while
// the flag is off. OpenAI and X are mocked.
import "./setup/env";

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { updateDraft } from "@/db/queries/content";
import { getDecision, getOriginal, insertRevision, rejectLearnedKey, revisionStats, setPersonalization } from "@/db/queries/inbox";
import { addReplyRule } from "@/db/queries/profiles";
import * as s from "@/db/schema";
import { evaluateStyle, formatStyleResult, scoreStyle } from "@/lib/evals/style/harness";
import { styleLearningEnabled } from "@/lib/features";
import { type InboxSignal, learnPreferences, MAX_GUIDANCE_LINES, preferenceGuidance, replyHabits } from "@/lib/inbox/learning";
import { approvalFacts, declineTraits, HABITS, NEW_STYLE, OPPOSITE } from "@/lib/inbox/style";
import { ruleCovering } from "@/lib/personalization/explicit";
import { regenerateDraft, rewritePost } from "@/services/content/studio";
import { actOnItem, decideRevision, recordDeclineReason, reviseText, saveText } from "@/services/inbox/inbox";
import { buildUserMemory } from "@/services/memory/buildUserMemory";
import { learnedPreferences } from "@/services/personalization/personalization";
import { correctLearned, learnedForSettings } from "@/services/personalization/settings";
import { generateReplies } from "@/services/replies/generateReply";

import { cleanup, getProfile, newProfile, rememberXUsage } from "./helpers/db";
import { draft, opportunity, PRIVATE_MARKER } from "./helpers/fixtures";
import { ai, installMocks, x } from "./helpers/mocks";
import { STYLE_CASES } from "./helpers/styleFixtures";

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  process.env.STYLE_LEARNING_ENABLED = "true";
  ai.calls.length = 0;
  ai.requests.length = 0;
  ai.revision = null;
  x.calls.length = 0;
});
afterEach(() => {
  delete process.env.STYLE_LEARNING_ENABLED;
  ai.revision = null;
});

const NOW = new Date("2026-12-01T12:00:00Z");
type Decision = Extract<InboxSignal, { kind: "decision" }>;
const signal = (extra: Partial<Decision>): Decision => ({ kind: "decision", itemType: "post", decision: "approved", reason: null, topic: null, goal: null, originalLength: null, finalLength: null, at: NOW, ...extra });
const times = <T>(n: number, make: () => T) => Array.from({ length: n }, make);
const learn = (signals: InboxSignal[], rules: string[] = []) => learnPreferences(signals, { now: NOW, style: true, explicit: { rules, want: [], avoid: [] } });

/** Decisions as Home stores them */
const decided = (profileId: string, n: number, meta: s.InboxDecisionRow["meta"]) =>
  db.insert(s.inboxDecisionsTable).values(times(n, () => ({ profileId, itemKey: `draft:${crypto.randomUUID()}`, itemType: "post" as const, decision: "approved" as const, meta })));
const addReply = (opportunityId: string, originalContent: string, content = originalContent) =>
  db.insert(s.repliesTable).values({ opportunityId, variant: "natural", originalContent, content });

// ---- The offline eval -------------------------------------------------------------

test("eval: every synthetic user's habits are learned, nothing else is, and later edits are foreseen", (t) => {
  const results = STYLE_CASES.map((testCase) => evaluateStyle(testCase, { style: true }));
  for (const result of results) t.diagnostic(formatStyleResult(result));
  for (const result of results) {
    assert.deepEqual(result.missed, [], result.name);
    assert.deepEqual(result.wrong, [], result.name);
    assert.equal(result.heldOut.against, 0, result.name);
    assert.equal(result.heldOut.foreseen, result.heldOut.changes, result.name);
  }
  for (const testCase of STYLE_CASES) {
    assert.deepEqual(evaluateStyle({ ...testCase, decisions: testCase.decisions.slice(0, 2) }, { style: true }).learned, [], `${testCase.name}: nothing from two decisions`);
  }
});

test("eval: better than the Day 50 rules on the same decisions, on every measure", (t) => {
  const score = (style: boolean) => scoreStyle(STYLE_CASES.map((testCase) => evaluateStyle(testCase, { style })));
  const [before, now] = [score(false), score(true)];
  t.diagnostic(`Day 50 ${JSON.stringify(before)}; Day 70 ${JSON.stringify(now)}`);
  assert.ok(now.precision > before.precision);
  assert.ok(now.recall > before.recall);
  assert.ok(now.foreseen > before.foreseen);
});

// ---- Facts and rules ----------------------------------------------------------------

test("facts: only names from the closed list, whatever the text says", () => {
  const names = new Set([...Object.keys(HABITS), "shortened", "lengthened"]);
  const facts = approvalFacts("Great point! I think it is #growth 🚀 — SECRETWORD.", "secretword stays.\n\nis it growth?");
  for (const name of [...facts.patterns, ...facts.kept, ...declineTraits("SECRETWORD! #a 🚀")]) assert.ok(names.has(name), name);
  assert.deepEqual(approvalFacts("Same text!", "Same text!"), { patterns: [], kept: ["removed_exclamation", "lowercased", "added_question"] });
  const changed = (from: string, to: string) => approvalFacts(from, to).patterns.filter((name) => name !== "shortened");
  assert.deepEqual(changed("You do not need it. Cut the page.", "Cut the page."), [], "a cut sentence isn't a reworded one");
  assert.deepEqual(changed("You do not need it. That's the whole trick.", "That's the whole trick."), [], "also when the rest has a contraction");
  assert.deepEqual(changed("That's the trick. You do not need it.", "You do not need it."), []);
  assert.deepEqual(changed("You do not need it.", "You don't need it."), ["removed_long_forms"]);
  assert.deepEqual(changed("You don't need it.", "You do not need it."), ["removed_contractions"]);
  assert.deepEqual(changed("Ship weekly.\n\nTalk to users.", "Ship weekly."), [], "one line left: nothing was joined");
  assert.deepEqual(changed("Launch early.\n\nShip weekly. Talk to users.", "Ship weekly. Talk to users."), [], "one paragraph cut, nothing joined");
  assert.deepEqual(changed("Ship weekly.\n\nTalk to users.", "Ship weekly. Talk to users."), ["removed_line_breaks"]);
  assert.ok(Object.keys(NEW_STYLE).every((name) => HABITS[name]), "every new habit can be detected");
  assert.ok(Object.entries(OPPOSITE).every(([a, b]) => OPPOSITE[b] === a));
});

test("a habit yields to what the user keeps, to its opposite and to their own rule", () => {
  const edits = times(3, () => signal({ patterns: ["removed_em_dash"], kept: [] }));
  assert.deepEqual(learn(edits).style, ["Don't use long dashes (—)."]);
  assert.deepEqual(learn([...edits, ...times(2, () => signal({ patterns: [], kept: ["removed_em_dash"] }))]).style, [], "approved with long dashes as well");
  assert.deepEqual(learn([...edits, ...times(20, () => signal({ patterns: ["shortened"], kept: [] }))]).style, ["Don't use long dashes (—)."], "drafts without a dash say nothing");
  assert.deepEqual(learn([...times(3, () => signal({ patterns: ["added_question"], kept: [] })), ...times(3, () => signal({ patterns: ["removed_question"], kept: [] }))]).style, []);
  const ruled = learn(edits, ["Dashes are fine"]);
  assert.deepEqual(ruled.style, []);
  assert.equal(ruled.items[0].overriddenBy, "Dashes are fine");
  assert.equal(ruleCovering("capitalization", ["always lowercase"]), "always lowercase");
  assert.equal(ruleCovering("capitalization", ["Use sentence case"]), "Use sentence case");
  assert.equal(ruleCovering("contractions", ["Write formally"]), "Write formally");
  assert.equal(ruleCovering("periods", ["Be kind"]), null);
});

test("a decline for tone supports a habit but never starts one", () => {
  const declines = times(20, () => signal({ decision: "declined", reason: "wrong_tone", traits: ["removed_emoji"] }));
  assert.deepEqual(learn(declines).style, []);
  assert.deepEqual(learn([...declines, signal({ patterns: ["removed_emoji"], kept: [] })]).style, [], "one edit isn't enough either");
  const item = learn([...declines.slice(0, 2), ...times(2, () => signal({ patterns: ["removed_emoji"], kept: [] }))]).items.find((i) => i.key === "inbox:style:removed_emoji");
  assert.match(item?.evidence ?? "", /2 drafts before approving them\. You also declined 2 for their tone/);
});

test("guidance stays bounded, and topics to avoid are never the ones left out", () => {
  const all = Object.keys(HABITS).filter((name) => !name.startsWith("added_") && name !== "removed_contractions");
  const prefs = learn([
    ...times(3, () => signal({ originalLength: 200, finalLength: 100, patterns: all, kept: [] })),
    ...times(2, () => signal({ itemType: "conversation", decision: "declined", reason: "wrong_topic", topic: "crypto" })),
  ]);
  const lines = preferenceGuidance(prefs);
  assert.equal(lines.length, MAX_GUIDANCE_LINES + 1);
  assert.ok(lines.some((line) => line.includes("crypto")));
  assert.ok(replyHabits(prefs, new Set()).length <= MAX_GUIDANCE_LINES);
  assert.ok(!replyHabits(prefs, new Set()).some((line) => line.includes("crypto")), "a reply's topic is the post it answers");
});

test("replies: what the user's own replies show, or what they removed, comes before Home habits", () => {
  const prefs = learn(times(3, () => signal({ originalLength: 200, finalLength: 100, patterns: ["removed_emoji", "added_question"], kept: [] })));
  assert.equal(replyHabits(prefs, new Set()).length, 3);
  assert.deepEqual(replyHabits(prefs, new Set(["length:long", "style:removed_emoji", "style:removed_question"])), []);
});

// ---- Stored decisions ---------------------------------------------------------------

test("approving stores what changed and what stayed, as names only", async () => {
  const me = await newProfile();
  const post = await opportunity(me.id, { content: `${PRIVATE_MARKER} someone else's post` });
  await addReply(post.id, "Pricing is hard! Start with one plan — always.", "Pricing is hard! Start with one plan");
  assert.ok((await actOnItem(await getProfile(me.id), `opportunity:${post.id}`, "approve")).ok);
  const row = await getDecision(me.id, `opportunity:${post.id}`);
  assert.ok(row?.meta);
  assert.ok(row.meta.patterns?.includes("removed_em_dash") && row.meta.patterns.includes("removed_final_period"));
  assert.ok(row.meta.kept?.includes("removed_exclamation"));
  const stored = JSON.stringify(row.meta);
  for (const text of ["Pricing is hard", "one plan", PRIVATE_MARKER]) assert.ok(!stored.includes(text), text);
  assert.deepEqual([ai.calls, x.calls], [[], []]);
});

test("declining stores the draft's traits; they count only with 'wrong tone'", async () => {
  const me = await newProfile();
  const profile = await getProfile(me.id);
  await decided(me.id, 2, { patterns: ["removed_exclamation"], kept: [] });
  const keys: string[] = [];
  for (let i = 0; i < 3; i++) {
    const row = await draft(me.id);
    await updateDraft(me.id, row.id, { posts: ["Every founder needs this today!"] });
    keys.push(`draft:${row.id}`);
    assert.ok((await actOnItem(profile, keys[i], "decline")).ok);
  }
  assert.deepEqual((await getDecision(me.id, keys[0]))?.meta?.traits, ["removed_exclamation"]);
  assert.deepEqual((await learnedPreferences(profile)).style, []);
  for (const key of keys) assert.ok((await recordDeclineReason(profile, key, "wrong_tone")).ok);
  assert.deepEqual((await learnedPreferences(profile)).style, ["Don't use exclamation marks."]);
});

test("an AI edit the user took isn't their own habit; what they change after it is", async () => {
  const me = await newProfile();
  const profile = await getProfile(me.id);
  const row = await draft(me.id);
  const key = `draft:${row.id}`;
  await updateDraft(me.id, row.id, { posts: ["I think founders look in the wrong place, right?"] });
  ai.revision = () => "Founders look in the wrong place!";
  const revised = await reviseText(profile, key, { type: "quick", edit: "natural" }, "I think founders look in the wrong place, right?");
  assert.ok(revised.ok);
  assert.ok((await decideRevision(profile, revised.revisionId, true)).ok);
  await updateDraft(me.id, row.id, { posts: ["Founders look in the wrong place"] });
  assert.ok((await actOnItem(profile, key, "approve")).ok);
  const meta = (await getDecision(me.id, key))?.meta;
  assert.deepEqual(meta?.patterns, ["removed_exclamation"], "the hedge and the question were the AI's cuts");
  assert.equal(meta?.edited, true);
});

test("taking an AI version and undoing it teaches nothing", async () => {
  const me = await newProfile();
  const profile = await getProfile(me.id);
  const row = await draft(me.id);
  const key = `draft:${row.id}`;
  const first = row.posts[0];
  ai.revision = () => "Look elsewhere!";
  const revised = await reviseText(profile, key, { type: "quick", edit: "shorter" }, first);
  assert.ok(revised.ok);
  assert.ok((await decideRevision(profile, revised.revisionId, true)).ok);
  assert.ok((await saveText(profile, key, first)).ok);
  assert.ok((await actOnItem(profile, key, "approve")).ok);
  const meta = (await getDecision(me.id, key))?.meta;
  assert.deepEqual([meta?.patterns, meta?.edited, meta?.originalLength === meta?.finalLength], [[], false, true]);
});

test("a post rewritten by AI in Studio is compared with that version, and the rewrite uses no Inbox edit", async () => {
  const me = await newProfile();
  const profile = await getProfile(me.id);
  const pause = () => db.update(s.aiUsageTable).set({ createdAt: new Date(Date.now() - 60_000) }).where(eq(s.aiUsageTable.profileId, me.id));
  const first = "I think this is probably the first draft! 🚀";
  for (const rewrite of [(id: string) => rewritePost(profile, id, 0, "shorten"), (id: string) => regenerateDraft(profile, id)]) {
    const row = await draft(me.id);
    const key = `draft:${row.id}`;
    await updateDraft(me.id, row.id, { posts: [first] });
    // As preparePost leaves it: the first version is kept
    await insertRevision({ profileId: me.id, itemKey: key, kind: "original", text: first });
    await pause();
    assert.ok((await rewrite(row.id)).ok);
    assert.ok((await actOnItem(profile, key, "approve")).ok);
    const meta = (await getDecision(me.id, key))?.meta;
    assert.deepEqual([meta?.patterns, meta?.edited], [[], true]);
    assert.equal(await getOriginal(me.id, key), first, "the first version stays the original");
    assert.equal((await revisionStats(me.id, key, new Date(0))).forItem, 0);
  }

  delete process.env.STYLE_LEARNING_ENABLED;
  const other = await draft(me.id);
  await pause();
  assert.ok((await rewritePost(profile, other.id, 0, "shorten")).ok);
  assert.equal(await getOriginal(me.id, `draft:${other.id}`), null, "off: no version stored");
});

test("reply learning compares an edited reply with the AI edit the user took, of that same draft", async () => {
  const me = await newProfile();
  const post = await opportunity(me.id);
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);
  const reply = (originalContent: string, content: string, createdAt: Date) => ({ opportunityId: post.id, variant: "natural" as const, status: "approved" as const, originalContent, content, createdAt });
  await db.insert(s.repliesTable).values([
    reply("I think pricing is hard!", "Pricing is hard", at(30)),
    reply("Maybe start with one plan!", "Start with one plan", at(10)),
  ]);
  await db.insert(s.inboxRevisionsTable).values({ profileId: me.id, itemKey: `opportunity:${post.id}`, kind: "ai_edit", instruction: "natural", text: "Start with one plan!", outcome: "accepted", createdAt: at(5) });
  const edits = async () => (await buildUserMemory(me.id)).edits.map((edit) => edit.patterns);
  const [newest, older] = await edits();
  assert.deepEqual(newest, ["removed_exclamation"], "the hedge was the AI's cut");
  assert.ok(older.includes("removed_hedging"), "the earlier draft keeps its own comparison");
  delete process.env.STYLE_LEARNING_ENABLED;
  assert.ok((await edits())[0].includes("removed_hedging"), "off: as before");
});

test("of two drafts saved together, only the one Home shows is compared with the AI edit", async () => {
  const me = await newProfile();
  const post = await opportunity(me.id);
  const createdAt = new Date(Date.now() - 600_000);
  await db.insert(s.repliesTable).values([
    { opportunityId: post.id, variant: "natural", originalContent: "Maybe start with one plan!", content: "Start with one plan", createdAt },
    { opportunityId: post.id, variant: "question", originalContent: "Why not one plan? 🚀", content: "Why not one plan?", createdAt },
  ]);
  await db.insert(s.inboxRevisionsTable).values({ profileId: me.id, itemKey: `opportunity:${post.id}`, kind: "ai_edit", instruction: "natural", text: "Start with one plan!", outcome: "accepted" });
  const patterns = (await buildUserMemory(me.id)).edits.map((edit) => edit.patterns.join());
  assert.deepEqual(patterns.sort(), ["removed_emoji", "removed_exclamation"]);
});

test("a reply written again after an AI edit is compared with the new draft", async () => {
  const me = await newProfile();
  const profile = await getProfile(me.id);
  const post = await opportunity(me.id);
  const key = `opportunity:${post.id}`;
  await db.insert(s.inboxRevisionsTable).values({ profileId: me.id, itemKey: key, kind: "ai_edit", instruction: "natural", text: "An older AI version! 🚀", outcome: "accepted", createdAt: new Date(Date.now() - 60_000) });
  await addReply(post.id, "Start with one plan.");
  assert.ok((await actOnItem(profile, key, "approve")).ok);
  assert.deepEqual((await getDecision(me.id, key))?.meta?.patterns, []);
});

// ---- Replies ------------------------------------------------------------------------

const replyInput = async (profileId: string) => {
  const post = await opportunity(profileId);
  ai.requests.length = 0;
  const result = await generateReplies(profileId, post.id, { styles: ["natural", "natural"], drafts: 1 });
  assert.equal(result.status, "generated");
  return String(ai.requests[0].input);
};

test("replies follow what Home taught, but not a removed habit, and nothing when learning is off", async () => {
  const me = await newProfile();
  await decided(me.id, 3, { patterns: ["removed_em_dash", "removed_hashtags"], kept: [] });
  const input = await replyInput(me.id);
  assert.match(input, /## Learned preferences\n(- .*\n?)*- Don't use long dashes/);
  assert.match(input, /- Don't use hashtags\./);

  await rejectLearnedKey(me.id, "style:removed_hashtags");
  assert.doesNotMatch(await replyInput(me.id), /Don't use hashtags/, "the user said that's wrong for replies");
  await addReplyRule(me.id, "Dashes are fine");
  assert.doesNotMatch(await replyInput(me.id), /Don't use long dashes/, "their own rule wins");

  const other = await newProfile();
  await decided(other.id, 3, { patterns: ["removed_em_dash"], kept: [] });
  await setPersonalization(other.id, false);
  assert.doesNotMatch(await replyInput(other.id), /Learned preferences/);
});

test("Settings shows a new habit, and correcting it saves the user's rule instead", async () => {
  const me = await newProfile();
  await decided(me.id, 3, { patterns: ["removed_final_period"], kept: [] });
  const items = await learnedForSettings(await getProfile(me.id));
  assert.deepEqual(items.map((item) => item.label), ["No period at the end"]);
  assert.ok((await correctLearned(await getProfile(me.id), items[0].key, { type: "rule", text: "Periods are fine" })).ok);
  assert.deepEqual(await learnedForSettings(await getProfile(me.id)), []);
});

// ---- Off ----------------------------------------------------------------------------

test("off: nothing new is stored, learned or sent, also from facts stored while it was on", async () => {
  delete process.env.STYLE_LEARNING_ENABLED;
  assert.equal(styleLearningEnabled(), false);
  const me = await newProfile();
  const profile = await getProfile(me.id);
  // Four: with fading, three never reach the Day 50 threshold
  await decided(me.id, 4, { patterns: ["removed_em_dash", "removed_hashtags"], kept: ["removed_emoji"] });
  assert.deepEqual((await learnedPreferences(profile)).style, ["Don't use hashtags."], "Day 50 rules only");
  assert.doesNotMatch(await replyInput(me.id), /Learned preferences/);

  const approved = await draft(me.id);
  assert.ok((await actOnItem(profile, `draft:${approved.id}`, "approve")).ok);
  assert.deepEqual(Object.keys((await getDecision(me.id, `draft:${approved.id}`))?.meta ?? {}).sort(), ["edited", "finalLength", "goal", "originalLength", "patterns", "topic"]);
  const declined = await draft(me.id);
  assert.ok((await actOnItem(profile, `draft:${declined.id}`, "decline")).ok);
  assert.deepEqual(Object.keys((await getDecision(me.id, `draft:${declined.id}`))?.meta ?? {}).sort(), ["goal", "topic"]);
  const rows = await db.select().from(s.inboxDecisionsTable).where(eq(s.inboxDecisionsTable.profileId, me.id));
  assert.equal(rows.length, 6);
});
