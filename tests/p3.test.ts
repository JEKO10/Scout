// P3 Video Script and Storyboard: how scenes are timed and checked, what
// reaches the prompt, and that nothing is stored. OpenAI and X are mocked.
// (Authorization of the action: day76.test.ts. Its cost: day72.test.ts.)
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { insertDraft } from "@/db/queries/content";
import * as s from "@/db/schema";
import { MAX_SOURCE_CHARS } from "@/lib/content/repurpose";
import { clock, MIN_ABOUT_CHARS, MIN_SCENE_SECONDS, type RawScene, sceneSeconds, screenScript, spokenText, spokenWords, storyboardText } from "@/lib/content/video";
import { videoScriptEnabled } from "@/lib/features";
import type { QualityContext } from "@/lib/quality/checks";
import { writeVideoScript } from "@/services/content/video";

import { cleanup, newProfile, rememberXUsage } from "./helpers/db";
import { ai, installMocks, x } from "./helpers/mocks";

const answer = ai.video;
before(async () => {
  installMocks();
  await rememberXUsage();
});
beforeEach(() => {
  process.env.VIDEO_SCRIPT_ENABLED = "true";
  ai.video = answer;
  ai.calls.length = 0;
  ai.requests.length = 0;
  x.calls.length = 0;
});
after(async () => {
  delete process.env.VIDEO_SCRIPT_ENABLED;
  await cleanup();
});

/** Content Studio allows one AI request every few seconds: tests move time on */
const pace = (profileId: string) => db.update(s.aiUsageTable).set({ createdAt: new Date(Date.now() - 60_000) }).where(eq(s.aiUsageTable.profileId, profileId));
const lastRequest = () => {
  const { instructions, input } = ai.requests.at(-1) as { instructions: string; input: string };
  return { instructions, input: JSON.parse(input) };
};
const draftsOf = (profileId: string) => db.select().from(s.contentDraftsTable).where(eq(s.contentDraftsTable.profileId, profileId));

const empty: QualityContext = { recent: [], facts: "", source: "", ownWriting: "" };
const scene = (say: string, more: Partial<RawScene> = {}): RawScene => ({ say, show: "Close up.", onScreen: "", ...more });
const words = (count: number, prefix = "w") => Array.from({ length: count }, (_, i) => `${prefix}${i}`).join(" ");
const options = { seconds: 60, setup: "camera", goal: "educate" } as const;
const ABOUT = "SOURCE MARKER: we put the price on top of our page and signups went up 40%.";

// ---- Timing and what is kept ---------------------------------------------------------------

test("time comes from the words, in any language; a silent scene still takes a moment", () => {
  assert.equal(spokenWords("Put the price first, please."), 5);
  assert.ok(spokenWords("価格を一番上に置いてください") > 2, "a language without spaces isn't one word");
  assert.equal(sceneSeconds(words(25)), 10);
  assert.equal(sceneSeconds(""), MIN_SCENE_SECONDS);
  assert.deepEqual([clock(0), clock(9), clock(75)], ["0:00", "0:09", "1:15"]);
});

test("scenes follow one another; empty ones go, and a script nobody speaks in isn't one", () => {
  const script = screenScript({ title: " ", scenes: [scene(words(25)), scene(" ", { show: " " }), scene("", { show: "The page." }), scene(words(10, "v"))] }, 30, empty)!;
  assert.equal(script.title, "Untitled video");
  assert.deepEqual(script.scenes.map(({ start, seconds }) => [start, seconds]), [[0, 10], [10, 2], [12, 4]]);
  assert.equal(script.seconds, 16);
  assert.deepEqual(script.notes, []);
  assert.equal(screenScript({ title: "T", scenes: [scene("")] }, 30, empty), null);
  assert.equal(screenScript({ title: "T", scenes: [] }, 30, empty), null);
});

test("a script well over the chosen length gets a note, a little over doesn't; X's 280 never applies", () => {
  const at = (count: number) => screenScript({ title: "T", scenes: [scene(words(count))] }, 30, empty)!;
  assert.deepEqual(at(90).notes, []);
  assert.deepEqual(at(100).notes, ["This takes about 40 seconds to say, and you asked for 30. Cut a scene or a few sentences."]);
});

test("claims are noted in the speech and on screen, repeats by scene; text repeating the speech is fine", () => {
  const say = "Moving the price brought 73% more signups to our page.";
  const script = screenScript({ title: "T", scenes: [scene("Start here."), scene(say, { onScreen: "$900 a month" }), scene(say)] }, 60, empty)!;
  assert.match(script.notes.join("\n"), /73%/);
  assert.match(script.notes.join("\n"), /\$900/);
  assert.match(script.notes.join("\n"), /^Scenes 2 and 3 say nearly the same thing/m);
  const filmed = screenScript({ title: "How 5,000 founders do it", scenes: [scene("Start here.", { show: "A dashboard with 64% more signups." })] }, 60, empty)!;
  assert.match(filmed.notes.join("\n"), /64%/);
  assert.match(filmed.notes.join("\n"), /5,000 founders/);
  const same = "Put the price at the top.";
  assert.deepEqual(screenScript({ title: "T", scenes: [scene(same, { onScreen: same })] }, 30, empty)!.notes, []);
});

test("copied text: the whole plan with times, or only the words", () => {
  const script = screenScript({ title: "Price first", scenes: [scene(words(25), { onScreen: "Price?" }), scene("", { show: "The page." })] }, 30, empty)!;
  assert.equal(
    storyboardText(script),
    `Price first\nAbout 12 seconds\n\n1. 0:00–0:10\nSay: ${words(25)}\nShow: Close up.\nText on screen: Price?\n\n2. 0:10–0:12\nShow: The page.`,
  );
  assert.equal(spokenText(script), words(25));
});

// ---- The service -----------------------------------------------------------------------------

test("off unless exactly true: nothing is called", async () => {
  const p = await newProfile();
  for (const value of [undefined, "", "1", "TRUE"]) {
    if (value === undefined) delete process.env.VIDEO_SCRIPT_ENABLED;
    else process.env.VIDEO_SCRIPT_ENABLED = value;
    assert.equal(videoScriptEnabled(), false);
    assert.equal((await writeVideoScript(p, { ...options, text: ABOUT })).ok, false);
  }
  assert.equal(ai.calls.length, 0);
});

test("exactly one source of a sensible size, known options and writing budget, all before any call", async () => {
  const p = await newProfile();
  const base = { title: "Long", goal: "educate", format: "thread", tone: "bold", length: "long" } as const;
  const long = await insertDraft(p.id, { ...base, posts: Array.from({ length: 3 }, () => "a".repeat(4_000)) });
  const short = await insertDraft(p.id, { ...base, posts: ["Short."] });
  const refused = [
    {},
    { text: ` ${"a".repeat(MIN_ABOUT_CHARS - 1)} ` },
    { text: "a".repeat(MAX_SOURCE_CHARS + 1) },
    { text: ABOUT, draftId: short.id },
    { draftId: "nope" },
    { draftId: long.id },
    { text: ABOUT, seconds: 600 as 60 },
    { text: ABOUT, setup: "drone" as "camera" },
  ];
  for (const input of refused) assert.equal((await writeVideoScript(p, { ...options, ...input })).ok, false, JSON.stringify(input).slice(0, 60));
  assert.equal((await writeVideoScript(await newProfile({ monthlyReplyUsd: 0.001 }), { ...options, text: ABOUT })).ok, false);
  assert.equal(ai.calls.length, 0);
});

test("a topic to a script: one call, timed scenes, and neither the text nor the script is stored", async () => {
  const p = await newProfile();
  const result = await writeVideoScript(p, { ...options, seconds: 30, setup: "screen", text: ABOUT });
  assert.ok(result.ok);
  assert.deepEqual([ai.calls, x.calls], [["content_video_script"], []]);
  assert.deepEqual(result.script.scenes.map(({ say, show, onScreen }) => ({ say, show, onScreen })), answer.scenes);
  const { instructions, input } = lastRequest();
  assert.equal(input.source, ABOUT);
  assert.match(instructions, /at most 30 seconds, so at most 75 spoken words/);
  assert.match(instructions, /The viewer sees the person's screen/);
  assert.match(instructions, /Never invent/);

  const usage = await db.select().from(s.aiUsageTable).where(eq(s.aiUsageTable.profileId, p.id));
  assert.deepEqual(usage.map((row) => row.operation), ["content_generation"]);
  const events = await db.select().from(s.analyticsEventsTable).where(eq(s.analyticsEventsTable.profileId, p.id));
  assert.deepEqual(events.find((event) => event.name === "content_video_scripted")?.props, { seconds: 30, setup: "screen", source: "text" });
  assert.equal((await draftsOf(p.id)).length, 0);
  const stored = JSON.stringify([usage, events]);
  assert.ok(!stored.includes("SOURCE MARKER") && !stored.includes(answer.scenes[0].say));

  assert.equal((await writeVideoScript(p, { ...options, text: ABOUT })).ok, false, "paced like the rest of the Studio");
});

test("a number the user typed is theirs; the same number from a draft Scout may have written is noted", async () => {
  const p = await newProfile();
  ai.video = { title: "T", scenes: [scene("Our signups went up 40% that month.")] };
  const typed = await writeVideoScript(p, { ...options, text: ABOUT });
  assert.ok(typed.ok);
  assert.deepEqual(typed.script.notes, []);
  await pace(p.id);
  const draft = await insertDraft(p.id, { title: "Pricing", goal: "educate", format: "post", tone: "bold", length: "short", posts: [ABOUT] });
  const fromDraft = await writeVideoScript(p, { ...options, draftId: draft.id });
  assert.ok(fromDraft.ok);
  assert.equal(lastRequest().input.source, ABOUT);
  assert.match(fromDraft.script.notes.join(), /40%/);
  assert.deepEqual((await draftsOf(p.id)).map((row) => row.posts), [[ABOUT]], "the draft stays as it was");
});

test("someone else's draft is refused before any call", async () => {
  const [owner, stranger] = [await newProfile(), await newProfile()];
  const draft = await insertDraft(owner.id, { title: "Theirs", goal: "educate", format: "post", tone: "bold", length: "short", posts: [ABOUT] });
  assert.deepEqual(await writeVideoScript(stranger, { ...options, draftId: draft.id }), { ok: false, message: "Draft not found." });
  assert.equal(ai.calls.length, 0);
});

test("nothing usable, or an answer cut off halfway: a message", async () => {
  const p = await newProfile();
  ai.video = { title: "T", scenes: [scene(" ")] };
  assert.equal((await writeVideoScript(p, { ...options, text: ABOUT })).ok, false);
  await pace(p.id);
  ai.video = answer;
  ai.incompleteFormats.push("content_video_script");
  assert.equal((await writeVideoScript(p, { ...options, text: ABOUT })).ok, false);
});

test("the Studio shows the panel only with the flag; the form sends the source it shows", () => {
  const page = readFileSync("app/studio/page.tsx", "utf8");
  assert.match(page, /const video = videoScriptEnabled\(\);/);
  assert.match(page, /\{video && <VideoScriptStudio/);
  const form = readFileSync("components/content/VideoScriptStudio.tsx", "utf8");
  assert.match(form, /const draftId = pickedDraft\(picked, drafts\);/);
  assert.equal(form.match(/\bpicked\b/g)?.length, 2);
});
