// Day 78 Hook Generator and Trend-to-Content: which openings are shown, what
// a trend may bring into the prompt, and that a picked opening stays with its
// draft. OpenAI and X are mocked. (Authorization of the action: day76.test.ts.)
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { getDraft } from "@/db/queries/content";
import * as s from "@/db/schema";
import { HOOK_STYLES, MAX_HOOK_CHARS, type RawHook, screenHooks, trendCaution } from "@/lib/content/hooks";
import { hookGeneratorEnabled } from "@/lib/features";
import type { QualityContext } from "@/lib/quality/checks";
import { generateHooks } from "@/services/content/hooks";
import { createDraft, duplicateDraft, regenerateDraft } from "@/services/content/studio";

import { cleanup, newProfile, rememberXUsage } from "./helpers/db";
import { trend } from "./helpers/fixtures";
import { ai, installMocks, x } from "./helpers/mocks";

const defaults = ai.hooks;
before(async () => {
  installMocks();
  await rememberXUsage();
});
beforeEach(() => {
  process.env.HOOK_GENERATOR_ENABLED = "true";
  ai.hooks = defaults;
  ai.calls.length = 0;
  ai.requests.length = 0;
  x.calls.length = 0;
});
after(async () => {
  delete process.env.HOOK_GENERATOR_ENABLED;
  await cleanup();
});

/** Content Studio allows one AI request every few seconds: tests move time on */
const pace = (profileId: string) => db.update(s.aiUsageTable).set({ createdAt: new Date(Date.now() - 60_000) }).where(eq(s.aiUsageTable.profileId, profileId));
const lastRequest = () => {
  const { instructions, input } = ai.requests.at(-1) as { instructions: string; input: string };
  return { instructions, input: JSON.parse(input) };
};

// ---- Which openings are shown ------------------------------------------------------------

const empty: QualityContext = { recent: [], facts: "", source: "", ownWriting: "" };
const raw = (style: RawHook["style"], hook: string): RawHook => ({ style, hook, angle: "The angle.", format: "post" });
const shown = (hooks: RawHook[], context = empty) => screenHooks(hooks, context).map((item) => item.hook);

test("dropped: empty, too long, clickbait and AI phrasing; the quotes around one go", () => {
  assert.deepEqual(
    shown([
      raw("question", "   "),
      raw("question", "a".repeat(MAX_HOOK_CHARS + 1)),
      raw("problem", "Nobody talks about what pricing pages really do."),
      raw("opinion", "This will unlock your growth."),
      raw("how_to", "“How to price a small tool without guessing.”"),
    ]),
    ["How to price a small tool without guessing."],
  );
});

test("quotes inside an opening stay; an invented number in the angle is noted too", () => {
  assert.deepEqual(shown([raw("opinion", '"Ship fast" is bad advice for "founders"')]), ['"Ship fast" is bad advice for "founders"']);
  const [item] = screenHooks([{ ...raw("problem", "Your pricing page hides the price."), angle: "Tell how it cost 73% of signups." }], empty);
  assert.match(item.notes.join(), /73%/);
});

test("one per style, and nearly the same opening only once", () => {
  assert.deepEqual(
    shown([
      raw("question", "Where did you find your first ten customers?"),
      raw("question", "What would you charge for this?"),
      raw("problem", "Where did you find your first ten customers"),
      raw("opinion", "Small tools should cost more."),
    ]),
    ["Where did you find your first ten customers?", "Small tools should cost more."],
  );
});

test("a claim nothing supports, or a likeness to a recent draft, is shown with a note; a placeholder isn't a claim", () => {
  const hooks = screenHooks(
    [raw("personal_story", "I grew revenue 40% in a month."), raw("opinion", "Small tools should cost more than you think."), raw("how_to", "How I priced [your product] the first time.")],
    { ...empty, recent: [{ text: "Small tools should cost more than you think.", label: "Pricing" }] },
  );
  assert.equal(hooks.length, 3);
  assert.match(hooks[0].notes.join(), /40%/);
  assert.match(hooks[1].notes.join(), /your draft “Pricing”/);
  assert.deepEqual(hooks[2].notes, []);
});

// ---- From a topic or a trend ---------------------------------------------------------------

test("off unless exactly true: nothing is called, and a stored choice changes no prompt", async () => {
  const p = await newProfile();
  for (const value of [undefined, "", "1", "TRUE"]) {
    if (value === undefined) delete process.env.HOOK_GENERATOR_ENABLED;
    else process.env.HOOK_GENERATOR_ENABLED = value;
    assert.equal(hookGeneratorEnabled(), false);
    assert.equal((await generateHooks(p, { goal: "educate", topic: "pricing" })).ok, false);
  }
  assert.equal(ai.calls.length, 0);
  const idea = { hook: "A hook.", description: "An angle.", format: "post" as const, audience: "", why: "", keepHook: true };
  assert.ok((await createDraft(p, { goal: "educate", format: "post", tone: "bold", length: "short", idea })).ok);
  assert.doesNotMatch(lastRequest().instructions, /word for word/);
});

test("from a topic: one call from the writing budget, every style offered, no X call", async () => {
  const p = await newProfile();
  const result = await generateHooks(p, { goal: "build_authority", topic: "first customers" });
  assert.ok(result.ok);
  assert.deepEqual(result.hooks.map((item) => item.style), ["question", "problem"]);
  assert.deepEqual([ai.calls, x.calls], [["content_hooks"], []]);
  const { instructions, input } = lastRequest();
  for (const style of HOOK_STYLES) assert.ok(instructions.includes(`- ${style}: `), style);
  assert.deepEqual([input.topic, input.trend], ["first customers", null]);
  const usage = await db.select().from(s.aiUsageTable).where(eq(s.aiUsageTable.profileId, p.id));
  assert.deepEqual(usage.map((row) => row.operation), ["content_ideas"]);

  assert.equal((await generateHooks(p, { goal: "educate", topic: "pricing" })).ok, false, "paced like the rest of the Studio");
  const events = await db.select().from(s.analyticsEventsTable).where(eq(s.analyticsEventsTable.profileId, p.id));
  assert.deepEqual(events.find((event) => event.name === "content_hooks_generated")?.props, { goal: "build_authority", source: "topic" });
});

test("needs a topic or a trend, a valid goal and writing budget", async () => {
  const p = await newProfile();
  assert.equal((await generateHooks(p, { goal: "educate" })).ok, false);
  assert.equal((await generateHooks(p, { goal: "educate", topic: "   " })).ok, false);
  assert.equal((await generateHooks(p, { goal: "viral" as "educate", topic: "pricing" })).ok, false);
  assert.equal((await generateHooks(await newProfile({ monthlyReplyUsd: 0.001 }), { goal: "educate", topic: "pricing" })).ok, false);
  assert.equal(ai.calls.length, 0);
});

test("from a trend: only the stored trend goes in, never its daily history, and an aged one isn't called rising", async () => {
  const p = await newProfile();
  const mine = await trend(p.id, "Usage based pricing");
  await db
    .update(s.trendsTable)
    .set({ summary: "Founders compare usage based pricing.", updatedAt: new Date(Date.now() - 80 * 3_600_000), lastPostAt: new Date(Date.now() - 81 * 3_600_000), firstPostAt: new Date(Date.now() - 90 * 3_600_000) })
    .where(eq(s.trendsTable.id, mine.id));
  const yesterday = new Date(Date.now() - 24 * 3_600_000);
  await db.insert(s.trendSnapshotsTable).values({
    profileId: p.id,
    trendKey: mine.key,
    day: yesterday.toISOString().slice(0, 10),
    label: "HISTORY MARKER",
    computedAt: yesterday,
    postsOnDay: 9,
    postsInWindow: 9,
    postsLast24h: 9,
    authorCount: 4,
    status: "rising",
    confidence: "high",
    comparable: true,
    scanHours: 3,
    lastPostAt: yesterday,
  });

  assert.ok((await generateHooks(p, { goal: "educate", trendId: mine.id })).ok);
  const { input } = lastRequest();
  assert.deepEqual(Object.keys(input.trend).sort(), ["insight", "observed", "oftenMentioned", "relevanceToUser", "status", "title"]);
  assert.equal(input.trend.observed, "Founders compare usage based pricing.");
  assert.equal(input.trend.status, "insufficient_history");
  // The history switch is on in tests (tests/setup/env.ts): kept out by the code, not by the switch
  assert.equal(process.env.TREND_HISTORY_ENABLED, "true");
  assert.ok(!JSON.stringify(ai.requests).includes("HISTORY MARKER"));
  assert.equal(x.calls.length, 0);
});

test("the Studio shows the button only with the flag, and openings only for the trend they came from", () => {
  const page = readFileSync("app/studio/page.tsx", "utf8");
  assert.match(page, /const hooks = hookGeneratorEnabled\(\);/);
  assert.match(page, /hooksEnabled=\{hooks\}/);
  const form = readFileSync("components/content/CreateContent.tsx", "utf8");
  assert.match(form, /hooksEnabled = false/);
  assert.match(form, /\{hooksEnabled && \(\s*<button/);
  assert.match(form, /openings\.trendId === trend\?\.id/);
});

test("a trend emptied after its posts were removed, or someone else's, is refused before any call", async () => {
  const [p, other] = [await newProfile(), await newProfile()];
  const gone = await trend(p.id, "Gone", { saved: true });
  await db.update(s.trendsTable).set({ postCount: 0 }).where(eq(s.trendsTable.id, gone.id));
  const refused = await generateHooks(p, { goal: "educate", trendId: gone.id });
  assert.ok(!refused.ok && /no longer available/.test(refused.message));
  assert.equal((await generateHooks(other, { goal: "educate", trendId: gone.id })).ok, false);
  assert.equal(ai.calls.length, 0);
});

test("the Studio warns about a weak trend and says nothing about a current one", async () => {
  const p = await newProfile();
  const row = await trend(p.id, "Pricing");
  assert.equal(trendCaution(row, new Date()), null);
  assert.match(trendCaution(row, new Date(Date.now() + 80 * 3_600_000)) ?? "", /^Insufficient data: Scout last checked it/);
});

test("nothing good enough, or an answer cut off halfway: a message, not an empty list", async () => {
  const p = await newProfile();
  ai.hooks = [{ style: "opinion", hook: "Let's dive in to pricing.", angle: "x", format: "post" }];
  const none = await generateHooks(p, { goal: "educate", topic: "pricing" });
  assert.ok(!none.ok && /good enough/.test(none.message));
  await pace(p.id);
  ai.incompleteFormats.push("content_hooks");
  assert.equal((await generateHooks(p, { goal: "educate", topic: "pricing" })).ok, false);
});

// ---- The picked opening ----------------------------------------------------------------------

test("a picked opening: asked for word for word in the draft, its rewrite and a copy's rewrite", async () => {
  const p = await newProfile();
  const idea = { hook: "Your pricing page answers questions nobody asked.", description: "What a visitor wants first.", format: "post" as const, audience: "", why: "Opening: Problem first", keepHook: true };
  const created = await createDraft(p, { goal: "educate", format: "post", tone: "conversational", length: "medium", idea, pattern: "hook:question" });
  assert.ok(created.ok);
  const { instructions, input } = lastRequest();
  assert.equal(input.structure, null, "no second structure on top of it");
  assert.match(instructions, /start the first post with it, word for word/);
  assert.equal(input.idea.hook, idea.hook);
  assert.ok(!("keepHook" in input.idea));
  assert.equal((await getDraft(p.id, created.draftId))?.idea?.keepHook, true);

  await pace(p.id);
  assert.ok((await regenerateDraft(p, created.draftId)).ok);
  assert.match(lastRequest().instructions, /word for word/);
  const copy = await duplicateDraft(p, created.draftId);
  assert.ok(copy.ok);
  await pace(p.id);
  assert.ok((await regenerateDraft(p, copy.draftId)).ok);
  assert.match(lastRequest().instructions, /word for word/);

  await pace(p.id);
  assert.ok((await createDraft(p, { goal: "educate", format: "post", tone: "bold", length: "short", idea: { ...idea, keepHook: undefined } })).ok);
  assert.doesNotMatch(lastRequest().instructions, /word for word/, "an ordinary idea is written as before");
});
