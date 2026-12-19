// Day 43 Scout Brain 2.0: what a post is about (stored data, in priority),
// one Home reply draft, output caps with cut-off answers never saved, and
// own-post syncs paid from the plan's monthly X reads.
// OpenAI and X are mocked; the database is the isolated test branch.
import "./setup/env";

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { getLastReplyStyles } from "@/db/queries/replies";
import * as s from "@/db/schema";
import { isIncomplete, MAX_OUTPUT_TOKENS, outputOrNull } from "@/lib/ai/limits";
import { getUsageBudget } from "@/services/billing/budget";
import { AUTO_NOTHING_MESSAGE, type BasisInput, choosePostBasis, PICK_TOPIC_MESSAGE, TREND_MAX_AGE_DAYS } from "@/services/content/postBasis";
import { createDraft } from "@/services/content/studio";
import { generateReplies, replyInstructions } from "@/services/replies/generateReply";
import { LOOKUP_READS, syncPostLimit, syncXAccount } from "@/services/x/syncAccount";

import { cleanup, getProfile, newProfile, rememberXUsage, trackXUser } from "./helpers/db";
import { addTweets, ai, installMocks, nextId, x } from "./helpers/mocks";

const DAY = 86_400_000;

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  ai.calls.length = 0;
  ai.requests.length = 0;
  ai.incompleteFormats.length = 0;
});

// ---- Context selection (pure) ----------------------------------------------------------

const NOW = new Date("2026-11-24T12:00:00Z");

function basis(overrides: Partial<BasisInput> = {}): BasisInput {
  return {
    auto: false,
    now: NOW,
    localDate: "2026-11-24",
    planTasks: [],
    trends: [],
    expertise: [],
    knownFor: [],
    chosenTopics: [],
    brainTopics: [],
    audience: [],
    usedTopics: new Set(),
    usedTrendIds: new Set(),
    avoidTopics: new Set(),
    autoMinTrendRelevance: 60,
    ...overrides,
  };
}

const trend = (over: Partial<BasisInput["trends"][number]> = {}) => ({ id: nextId(), label: "AI onboarding", saved: false, relevance: 80, lastPostAt: new Date(NOW.getTime() - DAY), ...over });

test("post basis: plan, then a recent trend, then expertise, goals, own topics, Brain topics last", () => {
  const all = basis({
    planTasks: ["Share a pricing lesson"],
    trends: [trend()],
    expertise: ["Onboarding design"],
    knownFor: ["Practical SaaS growth"],
    chosenTopics: ["pricing"],
    brainTopics: ["startups"],
    audience: ["early-stage founders"],
  });
  const order: string[] = [];
  let input = all;
  for (;;) {
    const pick = choosePostBasis(input);
    if (!pick.ok) break;
    order.push(pick.source);
    // Drop the source that was just used to see what comes next
    input = {
      ...input,
      planTasks: pick.source === "plan" ? [] : input.planTasks,
      trends: pick.source === "trend" ? [] : input.trends,
      expertise: pick.source === "expertise" ? [] : input.expertise,
      knownFor: pick.source === "known_for" ? [] : input.knownFor,
      chosenTopics: pick.source === "chosen_topic" ? [] : input.chosenTopics,
      brainTopics: pick.source === "brain_topic" ? [] : input.brainTopics,
    };
  }
  assert.deepEqual(order, ["plan", "trend", "expertise", "known_for", "chosen_topic", "brain_topic"]);
});

test("post basis: explanations come from stored data and the fallback says it's one", () => {
  const t = trend({ label: "AI onboarding", relevance: 72 });
  const fromTrend = choosePostBasis(basis({ trends: [t] }));
  assert.ok(fromTrend.ok && fromTrend.trendId === t.id);
  assert.match(fromTrend.ok ? fromTrend.why : "", /"AI onboarding" \(72% relevant to you\)/);

  const fromExpertise = choosePostBasis(basis({ expertise: ["Onboarding design"], audience: ["early-stage founders"] }));
  assert.ok(fromExpertise.ok);
  assert.equal(fromExpertise.ok && fromExpertise.why, "Your posts show expertise in Onboarding design. Written for early-stage founders.");

  const fallback = choosePostBasis(basis({ brainTopics: ["startups"] }));
  assert.ok(fallback.ok && fallback.source === "brain_topic");
  assert.match(fallback.ok ? fallback.why : "", /general topic .*nothing more specific/);
});

test("post basis: old, used and avoided trends are skipped; a saved one stays", () => {
  const old = trend({ lastPostAt: new Date(NOW.getTime() - (TREND_MAX_AGE_DAYS + 1) * DAY) });
  assert.equal(choosePostBasis(basis({ trends: [old] })).ok, false, "an expired trend isn't used");
  assert.equal(choosePostBasis(basis({ trends: [{ ...old, saved: true }] })).ok, true, "a saved one is the user's choice");

  const used = trend();
  assert.equal(choosePostBasis(basis({ trends: [used], usedTrendIds: new Set([used.id]) })).ok, false);
  assert.equal(choosePostBasis(basis({ trends: [trend({ label: "Crypto" })], avoidTopics: new Set(["crypto"]) })).ok, false);
  assert.equal(choosePostBasis(basis({ expertise: ["Pricing"], usedTopics: new Set(["pricing"]) })).ok, false, "a personal topic used lately isn't repeated");
});

test("post basis: automatic runs never fall back; with nothing, the user is asked to pick a topic", () => {
  const auto = choosePostBasis(basis({ auto: true, expertise: ["Onboarding design"], brainTopics: ["startups"], trends: [trend({ relevance: 40 })] }));
  assert.deepEqual(auto, { ok: false, message: AUTO_NOTHING_MESSAGE });
  assert.ok(choosePostBasis(basis({ auto: true, trends: [trend({ relevance: 40, saved: true })] })).ok, "a saved trend is good enough");

  assert.deepEqual(choosePostBasis(basis()), { ok: false, message: PICK_TOPIC_MESSAGE });
  assert.deepEqual(choosePostBasis(basis({ brainTopics: ["  ", ""] })), { ok: false, message: PICK_TOPIC_MESSAGE });
});

// ---- Writing quality ------------------------------------------------------------------

test("reply prompt: one draft for Home, two for the picker, the same rules", () => {
  assert.match(replyInstructions(1), /you write one draft, each/);
  assert.match(replyInstructions(2), /you write two drafts, each/);
  for (const count of [1, 2] as const) {
    const text = replyInstructions(count);
    assert.ok(!text.includes("{DRAFTS}"));
    assert.match(text, /Here's the thing/);
    assert.match(text, /unlock/);
  }
});

async function ownPosts(profileId: string, texts: string[]) {
  const [account] = await db
    .insert(s.socialAccountsTable)
    .values({ profileId, platform: "x", platformUserId: nextId(), handle: `own_${nextId().slice(-6)}` })
    .returning();
  await db.insert(s.postsTable).values(
    texts.map((content, i) => ({ socialAccountId: account.id, platformPostId: nextId(), content, publishedAt: new Date(Date.now() - (i + 1) * 3_600_000) })),
  );
  return account;
}

test("Content Studio: the user's own posts are the voice examples, nobody else's, never removed ones", async () => {
  const me = await newProfile();
  const other = await newProfile();
  await ownPosts(me.id, ["Pricing pages should answer one question: is this for me?", "Shipped the new onboarding checklist today."]);
  await ownPosts(other.id, ["OTHER USER pricing secret"]);
  const account = await ownPosts(me.id, ["REMOVED pricing post"]);
  await db.update(s.postsTable).set({ unavailableAt: new Date() }).where(eq(s.postsTable.socialAccountId, account.id));

  const result = await createDraft(me, { goal: "build_authority", format: "post", tone: "conversational", length: "medium", topic: "pricing pages" });
  assert.ok(result.ok, !result.ok ? result.message : "");
  const request = ai.requests.find((r) => (r.text as { format: { name: string } }).format.name === "content_draft")!;
  const input = JSON.parse(String(request.input)) as { voiceExamples: string[] };
  assert.ok(input.voiceExamples.some((p) => p.startsWith("Pricing pages")));
  assert.ok(!input.voiceExamples.some((p) => p.includes("OTHER USER") || p.includes("REMOVED")));
  assert.match(String(request.instructions), /never copy them/);
  assert.equal(x.calls.length, 0, "no X request to write a post");
});

// ---- One reply for Home -------------------------------------------------------------

async function opportunity(profileId: string) {
  const [run] = await db.insert(s.scoutRunsTable).values({ profileId, status: "completed" }).returning();
  const [row] = await db
    .insert(s.opportunitiesTable)
    .values({ scoutRunId: run.id, profileId, platform: "x", platformPostId: nextId(), postUrl: "https://x.com/a/status/1", authorHandle: "founder", content: "How do you onboard your first SaaS customers?", score: 85, topic: "SaaS onboarding", reason: "You've built onboarding flows.", postedAt: new Date() })
    .returning();
  return row;
}

const repliesFor = (opportunityId: string) => db.select().from(s.repliesTable).where(eq(s.repliesTable.opportunityId, opportunityId));

test("one draft writes one reply in one call; the picker's styles memory skips it", async () => {
  const me = await newProfile();
  const picked = await opportunity(me.id);
  await generateReplies(me.id, picked.id, { styles: ["question", "stronger_take"] });
  const single = await opportunity(me.id);
  const result = await generateReplies(me.id, single.id, { styles: ["natural", "funny"], drafts: 1 });

  assert.ok(result.status === "generated" && result.replies.length === 1);
  assert.equal((await repliesFor(single.id)).length, 1);
  const request = ai.requests.at(-1)!;
  assert.equal((request.text as { format: { name: string } }).format.name, "reply_draft");
  assert.equal(request.max_output_tokens, MAX_OUTPUT_TOKENS.reply, "manual replies are capped too");
  assert.ok(!String(request.input).includes("second ("), "only the first style is asked for");
  assert.deepEqual(await getLastReplyStyles(me.id), ["question", "stronger_take"], "a single draft isn't a choice of two styles");
});

test("a cut-off answer saves nothing: the drafts on screen stay", async () => {
  const me = await newProfile();
  const opp = await opportunity(me.id);
  ai.incompleteFormats.push("reply_draft");
  await assert.rejects(generateReplies(me.id, opp.id, { styles: ["natural", "funny"], drafts: 1 }));
  assert.equal((await repliesFor(opp.id)).length, 0);

  const usage = await db.select().from(s.aiUsageTable).where(eq(s.aiUsageTable.profileId, me.id));
  assert.equal(usage.length, 1, "what the cut-off call cost is still recorded");
});

test("outputOrNull: incomplete is null (and logged), complete passes through", () => {
  const warn = console.warn;
  const logged: string[] = [];
  console.warn = (message: string) => void logged.push(message);
  try {
    assert.equal(outputOrNull({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output_parsed: { a: 1 } }, "test"), null);
    assert.match(logged[0], /test: incomplete response \(max_output_tokens\)/);
    assert.deepEqual(outputOrNull({ status: "completed", output_parsed: { a: 1 } }, "test"), { a: 1 });
    assert.equal(isIncomplete({ status: "completed" }), false);
  } finally {
    console.warn = warn;
  }
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

test("every OpenAI call has an output cap and handles a cut-off answer", () => {
  const root = join(__dirname, "..");
  const files = [...sourceFiles(join(root, "services")), ...sourceFiles(join(root, "lib"))].filter((f) => readFileSync(f, "utf8").includes("responses.parse("));
  assert.ok(files.length >= 10, `found ${files.length}`);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    assert.match(text, /max_output_tokens|maxOutputTokens/, `${file}: no output cap`);
    // Scoring parses its own batch (a cut-off batch parses to nothing); the rest go through outputOrNull
    // Day 64: both Scout Brain builders share buildAttempt, which does
    if (file.includes("scout-brain") && /buildBrain\(/.test(text)) continue;
    if (!file.includes("scoreOpportunity") && !file.includes(join("lib", "ai"))) {
      assert.match(text, /outputOrNull(<[^>]*>)?\(/, `${file}: a cut-off answer isn't handled`);
    }
  }
  assert.match(readFileSync(join(root, "services", "scout-brain", "buildAttempt.ts"), "utf8"), /outputOrNull\(/);
});

// ---- Own-post sync: paid from the plan's monthly X reads --------------------------

test("sync size: the plan's import size, what the month has left, never under X's minimum", () => {
  assert.equal(syncPostLimit(3_000, 25), 25);
  assert.equal(syncPostLimit(3_000, 500), 100, "never more than 100");
  assert.equal(syncPostLimit(20, 100), 20 - LOOKUP_READS);
  assert.equal(syncPostLimit(LOOKUP_READS + 5, 100), 5);
  assert.equal(syncPostLimit(LOOKUP_READS + 4, 100), null);
  assert.equal(syncPostLimit(0, 100), null);
});

function xAccount(handle: string, tweets = 30): string {
  const id = nextId();
  x.users.set(handle.toLowerCase(), id);
  trackXUser(id);
  addTweets(id, tweets);
  return id;
}

const setHandle = (profileId: string, handle: string) => db.update(s.profilesTable).set({ xHandle: handle }).where(eq(s.profilesTable.id, profileId));

test("not enough X reads left: refused before anything is sent to X", async () => {
  const me = await newProfile({ monthlyXPostReads: LOOKUP_READS + 4 });
  const handle = `d43_b_${nextId().slice(-6)}`;
  xAccount(handle);
  await setHandle(me.id, handle);
  const calls = x.calls.length;
  const result = await syncXAccount(me.id);
  assert.equal(result.status, "budget");
  assert.equal(x.calls.length, calls, "no X request");
});

test("a sync counts once toward the month: the lookup plus the posts X returned", async () => {
  const me = await newProfile({ maxInitialImportPosts: 25 });
  const handle = `d43_s_${nextId().slice(-6)}`;
  xAccount(handle, 30);
  await setHandle(me.id, handle);
  const before = (await getUsageBudget(await getProfile(me.id))).used.xPostReads;

  const result = await syncXAccount(me.id);
  assert.equal(result.status, "synced");
  if (result.status === "synced") assert.equal(result.postCount, 25, "the plan's import size");
  const after = (await getUsageBudget(await getProfile(me.id))).used.xPostReads;
  assert.equal(after - before, LOOKUP_READS + 25);

  // A refused repeat (cooldown) adds nothing
  assert.equal((await syncXAccount(me.id)).status, "cooldown");
  assert.equal((await getUsageBudget(await getProfile(me.id))).used.xPostReads, after);
});

test("a small month reads fewer posts instead of going over", async () => {
  const me = await newProfile({ monthlyXPostReads: 12, maxInitialImportPosts: 100 });
  const handle = `d43_m_${nextId().slice(-6)}`;
  xAccount(handle, 30);
  await setHandle(me.id, handle);
  const result = await syncXAccount(me.id);
  assert.equal(result.status, "synced");
  const budget = await getUsageBudget(await getProfile(me.id));
  assert.ok(budget.used.xPostReads <= 12, `used ${budget.used.xPostReads} of 12`);
});

test("two tabs syncing at once: one pays for posts, the other at most for its lookup", async () => {
  const me = await newProfile({ maxInitialImportPosts: 25 });
  const handle = `d43_r_${nextId().slice(-6)}`;
  const id = xAccount(handle, 30);
  await setHandle(me.id, handle);
  const before = (await getUsageBudget(await getProfile(me.id))).used.xPostReads;
  const results = await Promise.all([syncXAccount(me.id), syncXAccount(me.id)]);
  assert.deepEqual(results.map((r) => r.status).sort(), ["cooldown", "synced"]);
  assert.equal(x.calls.filter((p) => p === `/2/users/${id}/tweets`).length, 1, "one timeline read");
  const used = (await getUsageBudget(await getProfile(me.id))).used.xPostReads - before;
  assert.ok(used === LOOKUP_READS + 25 || used === 2 * LOOKUP_READS + 25, `counted ${used}`);
});
