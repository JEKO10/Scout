// P2 Content Repurposing: what's kept from an answer, what reaches the prompt
// and the database, and that pasted text is never stored. OpenAI and X are
// mocked. (Authorization of the action: day76.test.ts.)
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { insertDraft } from "@/db/queries/content";
import * as s from "@/db/schema";
import { CAPTION_LIMIT, captionLength, cut, MAX_SOURCE_CHARS, MIN_SOURCE_CHARS, pickedDraft, type RawPiece, screenCaption, screenPieces } from "@/lib/content/repurpose";
import { contentRepurposingEnabled } from "@/lib/features";
import type { QualityContext } from "@/lib/quality/checks";
import { repurpose } from "@/services/content/repurpose";
import { regenerateDraft } from "@/services/content/studio";

import { cleanup, newProfile, rememberXUsage } from "./helpers/db";
import { trend } from "./helpers/fixtures";
import { ai, installMocks, x } from "./helpers/mocks";

const defaults = { pieces: ai.pieces, caption: ai.caption };
before(async () => {
  installMocks();
  await rememberXUsage();
});
beforeEach(() => {
  process.env.CONTENT_REPURPOSING_ENABLED = "true";
  Object.assign(ai, defaults);
  ai.calls.length = 0;
  ai.requests.length = 0;
  x.calls.length = 0;
});
after(async () => {
  delete process.env.CONTENT_REPURPOSING_ENABLED;
  await cleanup();
});

/** Content Studio allows one AI request every few seconds: tests move time on */
const pace = (profileId: string) => db.update(s.aiUsageTable).set({ createdAt: new Date(Date.now() - 60_000) }).where(eq(s.aiUsageTable.profileId, profileId));
const lastRequest = () => {
  const { instructions, input } = ai.requests.at(-1) as { instructions: string; input: string };
  return { instructions, input: JSON.parse(input) };
};
const draftsOf = (profileId: string) => db.select().from(s.contentDraftsTable).where(eq(s.contentDraftsTable.profileId, profileId));

const ARTICLE =
  "SOURCE MARKER. We moved the price to the top of our pricing page and signups went up 40% in a month. Then I called the people who left, and most of them had never found the price at all.";

// ---- What is kept --------------------------------------------------------------------------

const empty: QualityContext = { recent: [], facts: "", source: "", ownWriting: "" };
const piece = (...posts: string[]): RawPiece => ({ title: "T", point: "P", posts });

test("separate posts: one text each, at most three, without empty ones and near-copies", () => {
  const kept = screenPieces(
    [
      piece("  "),
      piece("Put the price at the top of the page.", "A second part a single post can't have."),
      piece("Put the price at the top of the page"),
      piece("Call the people who left."),
      piece("Write the invoice before the pitch."),
      piece("One more than asked for."),
    ],
    "posts",
    empty,
  );
  assert.deepEqual(kept.map((item) => item.posts), [["Put the price at the top of the page."], ["Call the people who left."], ["Write the invoice before the pitch."]]);
});

test("a thread is one piece; a post too long for X is kept with a note", () => {
  const kept = screenPieces([piece("First.", " ", "word ".repeat(70)), piece("Another thread.")], "thread", empty);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].posts.length, 2);
  assert.match(kept[0].notes.join(), /Post 2 is \d+ characters; X allows 280/);
});

test("a caption isn't held to X's 280, only to Instagram's limit; emoji count once", () => {
  assert.equal(captionLength("a👍"), 2);
  assert.equal(screenCaption("  ", empty), null);
  const words = Array.from({ length: 100 }, (_, i) => `w${i}`).join(" ");
  assert.deepEqual(screenCaption(words, empty), { text: words, notes: [] });
  assert.match(screenCaption("a".repeat(CAPTION_LIMIT + 1), empty)!.notes[0], /Instagram allows 2200/);
});

test("a picked draft that left the list is no longer the source; a cut never halves an emoji", () => {
  assert.equal(pickedDraft("b", [{ id: "a" }, { id: "b" }]), "b");
  assert.equal(pickedDraft("b", [{ id: "a" }]), "");
  assert.equal(pickedDraft("", [{ id: "a" }]), "");
  assert.deepEqual([cut("ab👍", 3), cut("ab👍", 4), cut("abc", 2)], ["ab", "ab👍", "ab"]);
  // The form reads its source only through pickedDraft
  const form = readFileSync("components/content/RepurposeContent.tsx", "utf8");
  assert.match(form, /const draftId = pickedDraft\(picked, drafts\);/);
  assert.equal(form.match(/\bpicked\b/g)?.length, 2);
});

test("a stored draft longer than what may be pasted is refused before any call", async () => {
  const p = await newProfile();
  const draft = await insertDraft(p.id, { title: "Long", goal: "educate", format: "thread", tone: "bold", length: "long", posts: Array.from({ length: 3 }, () => "a".repeat(4_000)) });
  const refused = await repurpose(p, { target: "thread", goal: "educate", draftId: draft.id });
  assert.ok(!refused.ok && /too long/.test(refused.message));
  assert.equal(ai.calls.length, 0);
});

// ---- The service -----------------------------------------------------------------------------

test("off unless exactly true: nothing is called or written", async () => {
  const p = await newProfile();
  for (const value of [undefined, "", "1", "TRUE"]) {
    if (value === undefined) delete process.env.CONTENT_REPURPOSING_ENABLED;
    else process.env.CONTENT_REPURPOSING_ENABLED = value;
    assert.equal(contentRepurposingEnabled(), false);
    assert.equal((await repurpose(p, { target: "posts", goal: "educate", text: ARTICLE })).ok, false);
  }
  assert.equal(ai.calls.length, 0);
  assert.equal((await draftsOf(p.id)).length, 0);
});

test("exactly one source of a sensible size, known options and writing budget, all before any call", async () => {
  const p = await newProfile();
  const draft = await insertDraft(p.id, { title: "Mine", goal: "educate", format: "post", tone: "bold", length: "short", posts: ["Short."] });
  const refused = [
    {},
    { text: "a".repeat(MIN_SOURCE_CHARS - 1) },
    { text: ` ${"a".repeat(MIN_SOURCE_CHARS - 1)} ` },
    { text: "a".repeat(MAX_SOURCE_CHARS + 1) },
    { text: ARTICLE, draftId: draft.id },
    { draftId: "nope" },
    { text: ARTICLE, target: "tiktok" as "posts" },
  ];
  for (const input of refused) assert.equal((await repurpose(p, { target: "posts", goal: "educate", ...input })).ok, false, JSON.stringify(input).slice(0, 60));
  assert.equal((await repurpose(await newProfile({ monthlyReplyUsd: 0.001 }), { target: "posts", goal: "educate", text: ARTICLE })).ok, false);
  assert.equal(ai.calls.length, 0);
});

test("pasted text to posts: one call, a draft each, and the text itself is stored nowhere", async () => {
  const p = await newProfile();
  const result = await repurpose(p, { target: "posts", goal: "build_authority", text: ARTICLE });
  assert.ok(result.ok && result.target === "posts");
  assert.deepEqual([ai.calls, x.calls], [["content_repurpose"], []]);
  const { instructions, input } = lastRequest();
  assert.equal(input.source, ARTICLE);
  assert.match(instructions, /add none of your own/);

  const rows = await draftsOf(p.id);
  assert.equal(rows.length, 2);
  for (const [i, shown] of result.drafts.entries()) {
    const row = rows.find((other) => other.id === shown.id)!;
    assert.deepEqual([row.title, row.posts, row.format, row.status, row.origin], [ai.pieces[i].title, ai.pieces[i].posts, "post", "draft", "studio"]);
    // The quality gate reads topic === hook as "the AI wrote this"
    assert.deepEqual([row.idea?.description, row.idea?.hook, row.topic], [ai.pieces[i].point, ai.pieces[i].point, ai.pieces[i].point]);
  }
  const usage = await db.select().from(s.aiUsageTable).where(eq(s.aiUsageTable.profileId, p.id));
  assert.deepEqual(usage.map((row) => row.operation), ["content_generation"]);
  const events = await db.select().from(s.analyticsEventsTable).where(eq(s.analyticsEventsTable.profileId, p.id));
  assert.deepEqual(events.find((event) => event.name === "content_repurposed")?.props, { target: "posts", source: "text" });
  assert.ok(!JSON.stringify([rows, usage, events]).includes("SOURCE MARKER"));

  assert.equal((await repurpose(p, { target: "posts", goal: "educate", text: ARTICLE })).ok, false, "paced like the rest of the Studio");
});

test("a number from the pasted text is the user's own; one the AI made up gets a note", async () => {
  const p = await newProfile();
  ai.pieces = [piece("Signups went up 40% once the price was on top."), piece("Moving a price can bring 73% more signups.")];
  const result = await repurpose(p, { target: "posts", goal: "educate", text: ARTICLE });
  assert.ok(result.ok && result.target === "posts");
  assert.deepEqual(result.drafts[0].notes, []);
  assert.match(result.drafts[1].notes.join(), /73%/);
});

test("one of the user's drafts to a thread: its trend and tone come along, it isn't called a duplicate of itself, its numbers are still noted", async () => {
  const p = await newProfile();
  const about = await trend(p.id, "Pricing pages");
  const text = "Our pricing page change brought 40% more signups in a month.";
  const mine = await insertDraft(p.id, { title: "Pricing", goal: "educate", format: "post", tone: "bold", length: "short", posts: [text], sourceTrendId: about.id });
  ai.pieces = [piece(text, "Here is how we did it, step by step.")];
  const result = await repurpose(p, { target: "thread", goal: "educate", draftId: mine.id });
  assert.ok(result.ok && result.target === "thread");
  assert.equal(lastRequest().input.source, text);
  assert.match(lastRequest().instructions, /Write one X thread from source/);
  assert.match(result.drafts[0].notes.join(), /40%/);
  assert.doesNotMatch(result.drafts[0].notes.join(), /Nearly the same/);
  const rows = await draftsOf(p.id);
  const made = rows.find((row) => row.id === result.drafts[0].id)!;
  assert.deepEqual([made.format, made.tone, made.sourceTrendId, made.posts.length], ["thread", "bold", about.id, 2]);
  assert.deepEqual(rows.find((row) => row.id === mine.id)?.posts, [text], "the original stays as it was");
});

test("someone else's draft is refused before any call", async () => {
  const [owner, stranger] = [await newProfile(), await newProfile()];
  const draft = await insertDraft(owner.id, { title: "Theirs", goal: "educate", format: "post", tone: "bold", length: "short", posts: [ARTICLE] });
  assert.deepEqual(await repurpose(stranger, { target: "caption", goal: "educate", draftId: draft.id }), { ok: false, message: "Draft not found." });
  assert.equal(ai.calls.length, 0);
});

test("a caption is shown and never saved; no Instagram or X call", async () => {
  const p = await newProfile();
  const result = await repurpose(p, { target: "caption", goal: "educate", text: ARTICLE });
  assert.ok(result.ok && result.target === "caption");
  assert.equal(result.caption.text, ai.caption);
  assert.deepEqual([ai.calls, x.calls], [["content_caption"], []]);
  assert.match(lastRequest().instructions, /the 280-character limit doesn't apply/);
  assert.equal((await draftsOf(p.id)).length, 0);
});

test("rewriting a reworked draft later works from its point, since the source is gone", async () => {
  const p = await newProfile();
  const result = await repurpose(p, { target: "posts", goal: "educate", text: ARTICLE });
  assert.ok(result.ok && result.target === "posts");
  await pace(p.id);
  assert.ok((await regenerateDraft(p, result.drafts[0].id)).ok);
  const { input } = lastRequest();
  assert.equal(input.idea.description, ai.pieces[0].point);
  assert.ok(!JSON.stringify(input).includes("SOURCE MARKER"));
});

test("nothing usable, or an answer cut off halfway: a message and no draft", async () => {
  const p = await newProfile();
  ai.pieces = [piece(" ")];
  assert.equal((await repurpose(p, { target: "posts", goal: "educate", text: ARTICLE })).ok, false);
  await pace(p.id);
  ai.incompleteFormats.push("content_repurpose");
  assert.equal((await repurpose(p, { target: "thread", goal: "educate", text: ARTICLE })).ok, false);
  await pace(p.id);
  ai.caption = "";
  assert.equal((await repurpose(p, { target: "caption", goal: "educate", text: ARTICLE })).ok, false);
  assert.equal((await draftsOf(p.id)).length, 0);
});

test("the Studio shows the panel only with the flag", () => {
  const page = readFileSync("app/studio/page.tsx", "utf8");
  assert.match(page, /const repurposing = contentRepurposingEnabled\(\);/);
  assert.match(page, /\{repurposing && <RepurposeContent/);
});
