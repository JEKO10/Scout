// Day 69 Content Quality Gate: the rule-based checks on fixtures, the same
// checks on a stored draft or reply (only the user's own data, nothing
// written, no AI), the approval stop for a text X wouldn't take, and the
// optional AI self-check behind its own flag. Synthetic data; OpenAI and X
// are mocked.
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { updateDraft } from "@/db/queries/content";
import { getDecision } from "@/db/queries/inbox";
import * as s from "@/db/schema";
import { countXChars } from "@/lib/content/types";
import { contentQualityAiCheckEnabled, contentQualityGateEnabled } from "@/lib/features";
import { checkQuality, type QualityCode, verifiedFindings } from "@/lib/quality/checks";
import { xWeightedLength } from "@/lib/replies/xIntent";
import { RULES } from "@/services/content/studio";
import { actOnItem } from "@/services/inbox/inbox";
import { checkDraft, draftCheckSchema, selfCheckDraft } from "@/services/quality/gate";
import { replyInstructions } from "@/services/replies/generateReply";

import { cleanup, getProfile, newProfile, rememberXUsage } from "./helpers/db";
import { draft, opportunity } from "./helpers/fixtures";
import { ai, installMocks, x } from "./helpers/mocks";
import { CONTEXT, QUALITY_CASES } from "./helpers/qualityFixtures";

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  process.env.CONTENT_QUALITY_GATE_ENABLED = "true";
  delete process.env.CONTENT_QUALITY_AI_CHECK_ENABLED;
  ai.calls.length = 0;
  ai.requests.length = 0;
  ai.selfCheck = [];
  x.calls.length = 0;
});
afterEach(() => {
  delete process.env.CONTENT_QUALITY_GATE_ENABLED;
  delete process.env.CONTENT_QUALITY_AI_CHECK_ENABLED;
});

const codes = (issues: { code: QualityCode }[] | null) => issues?.map((issue) => issue.code);
const addReply = (opportunityId: string, content: string, status: "draft" | "discarded" = "draft") =>
  db.insert(s.repliesTable).values({ opportunityId, variant: "natural", originalContent: content, content, status });
const usage = (profileId: string) => db.select().from(s.aiUsageTable).where(eq(s.aiUsageTable.profileId, profileId));

// ---- The rules -------------------------------------------------------------------

for (const { name, texts, expect } of QUALITY_CASES) {
  test(`fixture: ${name}`, () => {
    const issues = checkQuality(texts, CONTEXT);
    assert.deepEqual(codes(issues), expect, JSON.stringify(issues));
    // Only what X itself would refuse blocks
    for (const issue of issues) assert.equal(issue.severity, issue.code === "too_long" ? "block" : "warn");
  });
}

test("every phrase the writing prompts forbid is caught", () => {
  const line = (prompt: string, start: string) => prompt.split("\n").find((text) => text.includes(start)) ?? "";
  const forbidden = [
    line(RULES, "No AI or marketing phrasing"),
    line(replyInstructions(2), "No openers like"),
    line(replyInstructions(2), "No AI or corporate clichés"),
    line(replyInstructions(2), "No hook formulas"),
  ].flatMap((text) => [...text.matchAll(/"([^"]+)"/g)].map((match) => match[1].replace(/[.,]$/, "")));
  assert.ok(forbidden.length >= 18, `found ${forbidden.length}`);
  for (const phrase of forbidden) {
    assert.deepEqual(codes(checkQuality([`${phrase} is how this starts`], { facts: "", source: "", ownWriting: "", recent: [] })), ["ai_phrase"], phrase);
  }
});

test("messages name the post of a thread and never list more than a few claims", () => {
  const [length] = checkQuality(["Short.", "", "z".repeat(300)], CONTEXT);
  assert.match(length.message, /^Post 3 is 300 characters/);
  const claims = checkQuality(["Up 11%.", "Up 22%.", "Up 33%.", "Up 44%.", "Up 55%."], CONTEXT).filter((issue) => issue.code === "unsupported_claim");
  assert.equal(claims.length, 3);
});

test("one character count everywhere: a joined emoji is one, vowel marks count on their own", () => {
  assert.equal(xWeightedLength("हिन्दी"), 6);
  assert.equal(xWeightedLength("ที่นี่"), 6);
  assert.deepEqual(["🇷🇸", "1️⃣", "❤️", "👍🏽"].map(xWeightedLength), [2, 2, 2, 2]);
  for (const text of ["hello", "👨‍👩‍👧‍👦", "日本語", "see https://example.com/a?b=c", "🔥🔥"]) assert.equal(countXChars(text), xWeightedLength(text), text);
  assert.equal(countXChars("👨‍👩‍👧‍👦"), 2);
});

test("the AI check's findings must quote the draft word for word", () => {
  const found = verifiedFindings(
    [
      { quote: "we doubled  revenue", note: "Not in the profile." },
      { quote: "a sentence the model made up", note: "Not there." },
      { quote: "", note: "Empty." },
      { quote: "Honestly", note: " " },
    ],
    ["Honestly, We doubled revenue."],
  );
  assert.deepEqual(found.map((finding) => finding.note), ["Not in the profile."]);
});

// ---- Stored drafts ------------------------------------------------------------------

test("a draft is compared with the user's other recent texts, never with itself, old, archived or other people's", async () => {
  const me = await newProfile();
  const profile = await getProfile(me.id);
  const text = "Most founders look for customers in the wrong place.";
  const mine = await draft(me.id);
  const check = (value = text) => checkDraft(profile, { key: `draft:${mine.id}`, texts: [value] });
  assert.deepEqual(codes(await check()), [], "not with itself");

  const other = await newProfile();
  await draft(other.id);
  await addReply((await opportunity(other.id)).id, text);
  assert.deepEqual(codes(await check()), [], "not with another account's");

  const twin = await draft(me.id);
  const [issue] = (await check())!;
  assert.equal(issue.code, "duplicate");
  assert.match(issue.message, /“Prepared”/);

  await updateDraft(me.id, twin.id, { archivedAt: new Date() });
  assert.deepEqual(codes(await check()), [], "a declined draft doesn't count");
  await updateDraft(me.id, twin.id, { archivedAt: null });
  assert.deepEqual(codes(await checkDraft(profile, { key: `draft:${mine.id}`, texts: [text] }, new Date(Date.now() + 31 * 86_400_000))), [], "nor one older than a month");
});

test("a reply is compared with replies to other posts; the post it answers supports its numbers", async () => {
  const me = await newProfile();
  const profile = await getProfile(me.id);
  const post = await opportunity(me.id, { content: "We cut churn by 37% with one email." });
  const text = "Ask them what they paid for last month, then listen.";
  await addReply(post.id, text);
  const check = (value: string) => checkDraft(profile, { key: `opportunity:${post.id}`, texts: [value] });
  assert.deepEqual(codes(await check(text)), [], "its own draft");

  const elsewhere = await opportunity(me.id);
  await addReply(elsewhere.id, text, "discarded");
  assert.deepEqual(codes(await check(text)), [], "a discarded reply doesn't count");
  await addReply(elsewhere.id, text);
  assert.deepEqual(codes(await check(text)), ["duplicate"]);

  assert.deepEqual(codes(await check("37% from one email says the old one was the problem.")), []);
  assert.deepEqual(codes(await check("38% from one email says the old one was the problem.")), ["unsupported_claim"]);
  // Once the post is removed from Scout, its text supports nothing
  await db.update(s.opportunitiesTable).set({ contentRemovedAt: new Date() }).where(eq(s.opportunitiesTable.id, post.id));
  assert.deepEqual(codes(await check("37% from one email says the old one was the problem.")), ["unsupported_claim"]);
});

test("the author's story isn't the user's, and a rule against a phrase doesn't support it", async () => {
  const me = await newProfile();
  await db.update(s.profilesTable).set({ replyRules: ["Never write studies show"] }).where(eq(s.profilesTable.id, me.id));
  const profile = await getProfile(me.id);
  const post = await opportunity(me.id, { content: "I launched a calculator for dentists last spring." });
  const check = (value: string) => checkDraft(profile, { key: `opportunity:${post.id}`, texts: [value] });
  assert.deepEqual(codes(await check("I launched a calculator for dentists last spring too.")), ["unsupported_claim"]);
  assert.deepEqual(codes(await check("Studies show dentists hate invoices.")), ["unsupported_claim"]);
});

test("an idea the AI wrote doesn't support its own numbers; a topic the user typed does", async () => {
  const me = await newProfile();
  const profile = await getProfile(me.id);
  const row = await draft(me.id);
  const check = () => checkDraft(profile, { key: `draft:${row.id}`, texts: ["Why 64% of trials end on day one."] });
  await updateDraft(me.id, row.id, { topic: "64% of trials end on day one" });
  assert.deepEqual(codes(await check()), []);
  const hook = "64% of trials end on day one";
  await updateDraft(me.id, row.id, { topic: hook, idea: { hook, description: "", format: "post", audience: "", why: "" } });
  assert.deepEqual(codes(await check()), ["unsupported_claim"]);
});

test("only the user's own drafts and conversations; nothing is written and nothing is paid", async () => {
  const me = await newProfile();
  const profile = await getProfile(me.id);
  const other = await newProfile();
  const theirs = await draft(other.id);
  const theirPost = await opportunity(other.id);
  for (const key of [`draft:${theirs.id}`, `opportunity:${theirPost.id}`, "draft:nope", "lead:1", ""]) {
    assert.equal(await checkDraft(profile, { key, texts: ["Hello there"] }), null, key);
  }
  const mine = await draft(me.id);
  await checkDraft(profile, { key: `draft:${mine.id}`, texts: ["Something else entirely, up 90%."] });
  const [after] = await db.select().from(s.contentDraftsTable).where(eq(s.contentDraftsTable.id, mine.id));
  assert.deepEqual(after, mine);
  assert.deepEqual([ai.calls.length, x.calls.length], [0, 0]);
});

// ---- The flag, the route and the approval ------------------------------------------------

test("off unless the flag is exactly \"true\"; the AI check needs both flags", async () => {
  const me = await newProfile();
  const mine = await draft(me.id);
  process.env.CONTENT_QUALITY_AI_CHECK_ENABLED = "true";
  for (const value of [undefined, "", "false", "1", "TRUE"]) {
    if (value === undefined) delete process.env.CONTENT_QUALITY_GATE_ENABLED;
    else process.env.CONTENT_QUALITY_GATE_ENABLED = value;
    assert.equal(contentQualityGateEnabled(), false, String(value));
    assert.equal(contentQualityAiCheckEnabled(), false, String(value));
    assert.equal(await checkDraft(await getProfile(me.id), { key: `draft:${mine.id}`, texts: ["x".repeat(400)] }), null);
  }
});

test("the input is bounded, and the route signs in first and never logs the text", () => {
  const ok = { key: "draft:1", texts: ["a"] };
  assert.ok(draftCheckSchema.safeParse(ok).success);
  for (const bad of [{}, { ...ok, texts: [] }, { ...ok, texts: ["a".repeat(4001)] }, { ...ok, texts: Array(16).fill("a") }, { ...ok, key: "k".repeat(121) }, { ...ok, texts: "a" }]) {
    assert.equal(draftCheckSchema.safeParse(bad).success, false);
  }
  // Read, not called: the session module needs Next's own runtime
  const route = readFileSync("app/api/draft-checks/route.ts", "utf8");
  const order = ["if (!contentQualityGateEnabled()) return empty(404)", "await requireProfile()", "request.text()", "draftCheckSchema.safeParse(json)", "checkDraft(profile, input.data)"].map((step) => route.indexOf(step));
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), order.join());
  for (const file of ["app/api/draft-checks/route.ts", "actions/quality.ts"]) {
    for (const [call] of readFileSync(file, "utf8").matchAll(/console\.\w+\([^;]*;/g)) assert.match(call, /safeErrorMessage\(error\)\);$/);
  }
});

test("Home won't approve a text X wouldn't take, and it can be approved once it's shorter", async () => {
  const me = await newProfile();
  const profile = await getProfile(me.id);
  const long = "x".repeat(281);
  const post = await draft(me.id);
  await updateDraft(me.id, post.id, { posts: [long] });
  const answered = await opportunity(me.id);
  await addReply(answered.id, long);

  for (const key of [`draft:${post.id}`, `opportunity:${answered.id}`]) {
    const refused = await actOnItem(profile, key, "approve");
    assert.equal(refused.ok, false);
    assert.match((refused as { message: string }).message, /281 characters; X allows 280/);
    assert.equal(await getDecision(me.id, key), undefined, "not decided: it can be tried again");
  }
  const [reply] = await db.select().from(s.repliesTable).where(eq(s.repliesTable.opportunityId, answered.id));
  assert.equal(reply.status, "draft");

  await updateDraft(me.id, post.id, { posts: ["Short enough, up 90%."] });
  assert.equal((await actOnItem(profile, `draft:${post.id}`, "approve")).ok, true, "a warning never blocks");
  // With the gate off, approving works as it did before
  delete process.env.CONTENT_QUALITY_GATE_ENABLED;
  assert.equal((await actOnItem(profile, `opportunity:${answered.id}`, "approve")).ok, true);
});

// ---- The AI self-check ---------------------------------------------------------------------

test("the AI check is off by default and makes no call", async () => {
  const me = await newProfile();
  const mine = await draft(me.id);
  const result = await selfCheckDraft(await getProfile(me.id), { key: `draft:${mine.id}`, texts: ["Hello there"] });
  assert.equal(result.ok, false);
  assert.equal(ai.calls.length, 0);
});

test("on, it is one recorded call from the writing budget, and only real quotes come back", async () => {
  process.env.CONTENT_QUALITY_AI_CHECK_ENABLED = "true";
  const me = await newProfile();
  const profile = await getProfile(me.id);
  const mine = await draft(me.id);
  ai.selfCheck = [
    { quote: "up 90%", note: "Not in your profile." },
    { quote: "words that aren't there", note: "Invented." },
  ];
  const input = { key: `draft:${mine.id}`, texts: ["Trials are up 90% this week."] };
  const result = await selfCheckDraft(profile, input);
  assert.deepEqual(result, { ok: true, findings: [{ quote: "up 90%", note: "Not in your profile." }] });
  assert.deepEqual(ai.calls, ["draft_self_check"]);
  assert.deepEqual((await usage(me.id)).map((row) => row.operation), ["content_review"]);

  // The shared pacing: a second click right away isn't a second call
  assert.equal((await selfCheckDraft(profile, input)).ok, false);
  assert.equal(ai.calls.length, 1);
});

test("no AI check without budget, for an empty text, or for someone else's draft", async () => {
  process.env.CONTENT_QUALITY_AI_CHECK_ENABLED = "true";
  const broke = await newProfile({ monthlyReplyUsd: 0 });
  const mine = await draft(broke.id);
  const profile = await getProfile(broke.id);
  const other = await newProfile();
  const theirs = await draft(other.id);
  const refusals = [
    await selfCheckDraft(profile, { key: `draft:${mine.id}`, texts: ["Hello there"] }),
    await selfCheckDraft(await getProfile(other.id), { key: `draft:${theirs.id}`, texts: ["  "] }),
    await selfCheckDraft(await getProfile(other.id), { key: `draft:${mine.id}`, texts: ["Hello there"] }),
  ].map((result) => (result.ok ? null : result.message));
  assert.match(refusals[0]!, /budget/);
  assert.match(refusals[1]!, /Write something/);
  assert.match(refusals[2]!, /gone/);
  assert.equal(ai.calls.length, 0);
});
