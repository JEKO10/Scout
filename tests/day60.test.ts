// Day 60 Hook & Format Analyzer: hooks from the real opening, structure and
// media read honestly (nothing audiovisual invented), performance against
// each author's own usual post, evidence strength, personal fit apart from
// popularity, trend-specific vs niche-level evidence, and the surfaces that
// use it (Competitor Intelligence, Studio, Trends, Daily Mission, Autopilot).
// Synthetic data only; OpenAI and X are mocked. Database tests run
// sequentially on the local test database.
import "./setup/env";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { removeXContent } from "@/db/queries/compliance";
import * as s from "@/db/schema";
import { researchBrief, type ResearchInputs } from "@/lib/autopilot/tasks";
import {
  analyzePatterns,
  AUDIOVISUAL_NOTE,
  classifyHook,
  evidenceText,
  type FitContext,
  isPatternKey,
  mediaReading,
  openingOf,
  PATTERN_FORMATS,
  patternFit,
  patternGuidance,
  type PatternPost,
  PATTERNS,
  structureOf,
  trendApproach,
  type VoiceSignals,
} from "@/lib/content/patterns";
import { PROMOTABLE } from "@/lib/trends/lifecycle";
import { loadTasks, runTask } from "@/services/autopilot/tasks";
import { loadDailyBriefing } from "@/services/briefing/dailyBriefing";
import { loadContentPatterns } from "@/services/content/patterns";
import { generateIdeas } from "@/services/content/studio";
import { loadInbox } from "@/services/inbox/inbox";

import { cleanup, getProfile, newProfile, rememberXUsage, setOverrides, trackXUser } from "./helpers/db";
import { customerDiscoveryUser, lead } from "./helpers/fixtures";
import { ai, installMocks, nextId, x, xOAuth } from "./helpers/mocks";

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

const HOUR = 3_600_000;
const NOW = new Date("2026-12-15T12:00:00.000Z");
const at = (hoursAgo: number, now = NOW) => new Date(now.getTime() - hoursAgo * HOUR);

function assertNoPaidCalls() {
  assert.deepEqual(ai.calls, [], "no OpenAI call");
  assert.deepEqual(x.calls, [], "no X API call");
  assert.deepEqual(xOAuth.userTokenCalls, [], "no X user-token call");
}

// ---- Fixtures ------------------------------------------------------------------------------

const PLAIN = "Notes from a quiet week of building the dashboard.";
const PROBLEM = "Most founders struggle with pricing because they never talk to buyers.";
const CURIOUS = "Nobody talks about the real reason churn happens.";

/** Engagement read 60 hours after posting (or now, if that's still ahead): settled for posts 60+ hours old */
const post = (author: string, text: string | null, engagement: number | null, hoursAgo = 72): PatternPost => ({
  authorId: author,
  handle: author,
  postedAt: at(hoursAgo),
  text,
  storedFormats: null,
  engagement,
  metricsAt: new Date(Math.min(at(hoursAgo).getTime() + 60 * HOUR, NOW.getTime())),
  // Day 62.5: a recorded read time (approximate ones are covered in day625)
  metricsExact: true,
});

/** Authors with a usual post of `usual`, plus pattern posts at `usual × lift` */
function sample({ authors = 5, plain = 6, pattern = 3, usual = 10, lift = 2, text = PROBLEM }: Partial<{ authors: number; plain: number; pattern: number; usual: number; lift: number; text: string }> = {}): PatternPost[] {
  return Array.from({ length: authors }, (_, a) => [
    ...Array.from({ length: plain }, (_, i) => post(`acct${a}`, PLAIN, usual, 72 + i)),
    ...Array.from({ length: pattern }, (_, i) => post(`acct${a}`, text, usual * lift, 100 + i)),
  ]).flat();
}

const VOICE: VoiceSignals = { tone: ["direct", "practical"], directness: "high", formatting: ["single-line posts"], postStyle: "One idea per post.", perspective: "personal", avoid: [] };
const ctx = (over: Partial<FitContext> = {}): FitContext => ({ voice: VOICE, rules: [], own: [], ...over });
const find = (key: string, list = analyzePatterns(sample(), { scope: "tracked_accounts", now: NOW })) => list.find((e) => e.key === key);

// ---- Hooks -----------------------------------------------------------------------------------

test("hooks: common openings by deterministic rules", () => {
  const cases: [string, string][] = [
    [PROBLEM, "problem"],
    ["Unpopular opinion: cold email still works.", "contrarian"],
    ["Why do onboarding flows lose people at step two?", "question"],
    ["5 lessons from pricing my first SaaS:\n1. Charge more\n2. Ask", "list"],
    ["How to write a pricing page that converts.", "how_to"],
    ["73% of trials never see the core feature.", "number"],
    ["I quit my job to build this two years ago.", "personal_story"],
    ["Introducing the new export API.", "announcement"],
    ["The truth is most dashboards are never opened.", "opinion"],
    [CURIOUS, "curiosity"],
  ];
  for (const [text, hook] of cases) {
    const reading = classifyHook(text);
    assert.equal(reading.status, "classified", text);
    assert.equal(reading.status === "classified" && reading.hook, hook, text);
  }
});

test("hooks: ambiguous openings keep alternatives; unknown stays unclear; punctuation alone isn't a question", () => {
  const both = classifyHook("Unpopular opinion: most founders waste money on ads.");
  assert.ok(both.status === "classified");
  assert.equal(both.hook, "contrarian");
  assert.ok(both.alternatives.includes("problem"), "the other plausible reading is kept");

  assert.equal(classifyHook(PLAIN).status, "unclear", "a plain statement isn't forced into a category");
  assert.equal(classifyHook("Wild?").status, "unclear", "a question mark alone");
  assert.equal(classifyHook("This changes everything?").status, "unclear");
});

test("hooks: missing and truncated text is never guessed", () => {
  assert.deepEqual(classifyHook(null), { status: "unavailable" });
  assert.deepEqual(classifyHook("   \n  "), { status: "unavailable" });
  assert.equal(openingOf(null), null);
  // Cut off before its question mark: can't be shown to be a question
  const cut = classifyHook("How do you price a product when your buyers…");
  assert.notEqual(cut.status === "classified" && cut.hook, "question");
  assert.equal("truncated" in cut && cut.truncated, true);
  // A truncated opening whose start is clear still reads, marked truncated
  const problem = classifyHook("Most founders struggle with pricing and then they…");
  assert.ok(problem.status === "classified" && problem.hook === "problem" && problem.truncated);
});

test("hooks: only the actual opening counts, after leading mentions", () => {
  const later = classifyHook("Shipped the new export today.\nWhat do you think?");
  assert.notEqual(later.status === "classified" && later.hook, "question", "a question on line two isn't the hook");
  const sentence = classifyHook("Pricing is hard. Why do we keep guessing?");
  assert.notEqual(sentence.status === "classified" && sentence.hook, "question", "the second sentence isn't the hook");
  const mentions = classifyHook("@alice @bob Why is pricing so hard for B2B?");
  assert.ok(mentions.status === "classified" && mentions.hook === "question");
  assert.equal(openingOf("@alice @bob Why is pricing so hard for B2B? More later.")?.sentence, "Why is pricing so hard for B2B?");
});

// ---- Structure and media -------------------------------------------------------------------

test("structure: length, paragraphs, lists, questions, calls to action and links", () => {
  const long = `${"Pricing is a conversation, not a page. ".repeat(8)}\n\nSecond paragraph here.`;
  const a = structureOf(long);
  assert.equal(a.length, "long");
  assert.equal(a.paragraphs, 2);
  assert.equal(a.list, false);

  const list = structureOf("3 tips for onboarding:\n1. Ask one question\n2. Show the value\n3. Follow up\nWhat would you add?\nFollow me for more.");
  assert.equal(list.list, true);
  assert.equal(list.asksQuestion, true);
  assert.equal(list.callToAction, true);
  assert.ok(list.formats.includes("how_to"));
  assert.equal(list.length, "standard");

  const short = structureOf("Read this: https://example.com/post");
  assert.equal(short.link, true);
  assert.equal(short.length, "short");
  assert.equal(short.asksQuestion, false);
});

test("threads: numbering alone isn't a thread, and thread isn't a performance pattern (no conversation metadata)", () => {
  assert.equal(structureOf("1/ Here's what I learned about pricing").selfDeclaredThread, false);
  assert.equal(structureOf("🧵 Pricing lessons from year one").selfDeclaredThread, true);
  assert.equal(structureOf("A thread: what we got wrong").selfDeclaredThread, true);
  assert.equal(structureOf("🧵 Pricing lessons from year one").threadMetadata, "not_recorded", "self-declared, never verified");
  assert.ok(!(PATTERN_FORMATS as readonly string[]).includes("thread"));
  assert.equal(isPatternKey("format:thread"), false);
});

test("media: unknown isn't none; video text is analyzed, the video itself never", () => {
  assert.deepEqual(mediaReading(undefined), { status: "not_recorded" });
  assert.deepEqual(mediaReading(null), { status: "not_recorded" });
  assert.deepEqual(mediaReading([]), { status: "none" });
  const image = mediaReading([{ kind: "image" }, { kind: "image" }]);
  assert.ok(image.status === "observed" && image.count === 2 && image.durationMs === null);
  const video = mediaReading([{ kind: "video", durationMs: 31_000 }]);
  assert.ok(video.status === "observed" && video.durationMs === 31_000, "a duration the source reported");
  const noDuration = mediaReading([{ kind: "video" }]);
  assert.ok(noDuration.status === "observed" && noDuration.durationMs === null, "never estimated");
  assert.equal(noDuration.status === "observed" && noDuration.audiovisual, "unavailable");

  const withVideo = structureOf("How to onboard a customer in 60 seconds.", [{ kind: "video" }]);
  assert.equal(withVideo.media.status, "observed");
  assert.deepEqual(Object.keys(withVideo).sort(), ["asksQuestion", "callToAction", "characters", "formats", "length", "lines", "link", "list", "media", "paragraphs", "selfDeclaredThread", "threadMetadata"]);
  assert.match(AUDIOVISUAL_NOTE, /doesn't watch videos/);
  const hook = classifyHook("How to onboard a customer in 60 seconds.");
  assert.ok(hook.status === "classified" && hook.hook === "how_to", "the accompanying text is still read");
});

// ---- Performance and evidence ----------------------------------------------------------------

test("evidence: a supported pattern needs comparable posts from several accounts against their own usual post", () => {
  const problem = find("hook:problem")!;
  assert.equal(problem.posts, 15);
  assert.equal(problem.authors, 5);
  assert.equal(problem.comparablePosts, 15);
  assert.equal(problem.relative, 2);
  assert.equal(problem.performance, "above");
  assert.equal(problem.strength, "supported");
  assert.match(evidenceText(problem), /^Observed in 15 posts from 5 accounts you track\. Typically 2× the engagement of the same account's usual post \(15 comparable posts, each against posts read at a similar age\)\.$/);
});

test("evidence: frequency without enough comparable posts makes no performance claim", () => {
  const few = analyzePatterns([...sample({ authors: 1, pattern: 0 }), post("acct0", PROBLEM, 90), post("acct0", PROBLEM, 95)], { scope: "tracked_accounts", now: NOW });
  const problem = few.find((e) => e.key === "hook:problem")!;
  assert.equal(problem.posts, 2, "frequency is still shown");
  assert.equal(problem.strength, "insufficient");
  assert.equal(problem.performance, null);
  assert.match(evidenceText(problem), /Too few comparable posts to say how it performs\./);
  assert.deepEqual(patternGuidance(few, ctx()), [], "nothing recommended from it");
});

test("evidence: missing engagement stays missing (never zero) and weakens the evidence", () => {
  const unknown = sample().map((p) => (p.text === PROBLEM ? { ...p, engagement: null } : p));
  const problem = find("hook:problem", analyzePatterns(unknown, { scope: "tracked_accounts", now: NOW }))!;
  assert.equal(problem.posts, 15);
  assert.equal(problem.comparablePosts, 0);
  assert.equal(problem.relative, null);
  assert.equal(problem.metricCoverage, 0);
  assert.equal(problem.strength, "insufficient");

  // Most pattern posts without numbers: at best limited
  const partial = sample({ pattern: 5 }).map((p, i) => (p.text === PROBLEM && i % 11 < 8 ? { ...p, engagement: null } : p));
  const weak = find("hook:problem", analyzePatterns(partial, { scope: "tracked_accounts", now: NOW }))!;
  assert.ok(weak.metricCoverage < PATTERNS.minCoverage);
  assert.notEqual(weak.strength, "supported");
  // PatternPost has no impressions or follower field: those are never used or estimated
  assert.deepEqual(Object.keys(post("a", PLAIN, 1)).sort(), ["authorId", "engagement", "handle", "metricsAt", "metricsExact", "postedAt", "storedFormats", "text"]);
});

test("evidence: one prolific account can't make a pattern; each account votes once", () => {
  // One account posts the pattern a lot and does well; another barely
  const posts = [...sample({ authors: 1, pattern: 12, lift: 3 }), ...sample({ authors: 1, pattern: 3, lift: 1 }).map((p) => ({ ...p, authorId: "other", handle: "other" }))];
  const problem = find("hook:problem", analyzePatterns(posts, { scope: "tracked_accounts", now: NOW }))!;
  assert.equal(problem.dominantAuthor, "acct0");
  assert.notEqual(problem.strength, "supported");
  assert.equal(problem.relative, 2, "median of the two accounts (3× and 1×), not of all 15 posts");
});

test("evidence: a viral outlier is flagged and doesn't carry the pattern", () => {
  const posts = sample({ lift: 1 });
  const viral = posts.findIndex((p) => p.text === PROBLEM);
  posts[viral] = { ...posts[viral], engagement: 5_000 };
  const problem = find("hook:problem", analyzePatterns(posts, { scope: "tracked_accounts", now: NOW }))!;
  assert.equal(problem.performance, "similar", "one 500× post doesn't make it 'above'");
  assert.deepEqual(problem.outlier, { handle: "acct0", multiple: 500 });
  assert.match(evidenceText(problem), /One post by @acct0 did 500× its usual; medians keep it from carrying the pattern\./);
  assert.deepEqual(patternGuidance(analyzePatterns(posts, { scope: "tracked_accounts", now: NOW }), ctx()), []);
});

test("evidence: big and small accounts are each compared with themselves, never pooled", () => {
  // The pattern only at a big account, at its usual level: raw engagement is huge, relative isn't
  const big = sample({ authors: 1, plain: 6, pattern: 6, usual: 1_000, lift: 1 }).map((p) => ({ ...p, authorId: "big", handle: "big" }));
  const small = sample({ authors: 3, plain: 6, pattern: 2, usual: 10, lift: 1 });
  const problem = find("hook:problem", analyzePatterns([...big, ...small], { scope: "tracked_accounts", now: NOW }))!;
  assert.equal(problem.relative, 1);
  assert.equal(problem.performance, "similar");
});

test("evidence: window, maturity and a fixed reference time", () => {
  const posts = [
    ...sample(),
    post("acct0", PROBLEM, 999, 2), // still collecting engagement
    post("acct0", PROBLEM, 999, (PATTERNS.windowDays + 1) * 24), // outside the window
    post("acct0", PROBLEM, 999, -100), // in the future: invalid
  ];
  const problem = find("hook:problem", analyzePatterns(posts, { scope: "tracked_accounts", now: NOW }))!;
  assert.equal(problem.posts, 16, "the fresh post counts for frequency only");
  assert.equal(problem.comparablePosts, 15);
  assert.deepEqual(analyzePatterns(posts, { scope: "tracked_accounts", now: NOW }), analyzePatterns(posts, { scope: "tracked_accounts", now: NOW }), "deterministic");
  // Three days later the post is old, but its numbers were still read 2 hours after posting: not compared (Day 60.1)
  const later = find("hook:problem", analyzePatterns(posts, { scope: "tracked_accounts", now: new Date(NOW.getTime() + 72 * HOUR) }))!;
  assert.equal(later.comparablePosts, 15);
  assert.equal(later.unsettled, 1);
});

test("own posts: compared only with the user's usual post, never pooled with tracked accounts", () => {
  const own = analyzePatterns(sample({ authors: 1, plain: 8, pattern: 6, lift: 2 }), { scope: "own_posts", now: NOW });
  const problem = own.find((e) => e.key === "hook:problem")!;
  assert.equal(problem.scope, "own_posts");
  assert.equal(problem.strength, "limited", "6 own posts: an early signal");
  assert.match(evidenceText(problem), /^Observed in 6 of your own posts\. Typically 2× the engagement of your usual post/);
  const more = analyzePatterns(sample({ authors: 1, plain: 8, pattern: 12, lift: 2 }), { scope: "own_posts", now: NOW });
  assert.equal(more.find((e) => e.key === "hook:problem")!.strength, "supported");
});

// ---- Personal fit and guidance ---------------------------------------------------------------

test("fit: suitability is separate from popularity; rules win; clickbait is never recommended", () => {
  const observed = analyzePatterns([...sample(), ...sample({ text: CURIOUS, lift: 3 }).map((p) => ({ ...p, authorId: `${p.authorId}c`, handle: `${p.handle}c` }))], { scope: "tracked_accounts", now: NOW });
  const curiosity = observed.find((e) => e.key === "hook:curiosity")!;
  assert.equal(curiosity.performance, "above", "it does perform");
  assert.equal(patternFit("hook:curiosity", ctx()).level, "poor", "a direct writer");
  assert.equal(patternFit("hook:curiosity", ctx({ voice: { ...VOICE, directness: "medium" } })).level, "possible");
  assert.deepEqual(patternGuidance(observed, ctx({ voice: { ...VOICE, directness: "medium" } })).map((g) => g.key), ["hook:problem"], "never on engagement alone");

  assert.equal(patternFit("hook:problem", ctx()).level, "good");
  assert.match(patternFit("hook:problem", ctx()).reasons[0], /practical tone/);
  assert.equal(patternFit("hook:problem", ctx({ voice: null })).level, "unknown");

  const questions = analyzePatterns(sample({ text: "Why do onboarding flows lose people at step two?" }), { scope: "tracked_accounts", now: NOW });
  const rule = ctx({ rules: ["Never open with questions"] });
  assert.deepEqual(patternFit("hook:question", rule), { level: "poor", reasons: ['You told Scout: "Never open with questions".'] });
  assert.deepEqual(patternGuidance(questions, rule), [], "a well-performing pattern against the user's rule isn't recommended");
  assert.deepEqual(patternGuidance(questions, ctx()).map((g) => g.key).sort(), ["format:question", "hook:question"]);

  // The user's own results move fit, not the observed evidence
  const ownBelow = analyzePatterns(sample({ authors: 1, plain: 8, pattern: 6, lift: 0.4 }), { scope: "own_posts", now: NOW });
  const fit = patternFit("hook:problem", ctx({ own: ownBelow }));
  assert.equal(fit.level, "possible");
  assert.match(fit.reasons.join(" "), /did worse than your usual post/);
});

test("guidance: explanations come from the numbers and never carry anyone's wording", () => {
  const guidance = patternGuidance(analyzePatterns(sample(), { scope: "tracked_accounts", now: NOW }), ctx());
  assert.equal(guidance.length, 1);
  const [g] = guidance;
  assert.equal(g.key, "hook:problem");
  assert.equal(g.evidence.strength, "supported");
  assert.ok(!JSON.stringify(g).includes(PROBLEM), "no observed post text in the guidance");
  assert.match(g.approach, /^Open with a concrete problem your audience has/);
});

// ---- Trends ----------------------------------------------------------------------------------

test("trends: only for a trend Scout would put forward; trend-specific when posts about it support it, otherwise labeled niche-level", () => {
  const trend = { label: "AI agents", terms: ["agents", "automation"] };
  const niche = patternGuidance(analyzePatterns(sample(), { scope: "tracked_accounts", now: NOW }), ctx());
  for (const lifecycle of ["cooling", "insufficient"] as const) {
    assert.equal(trendApproach({ trend, promotable: PROMOTABLE.has(lifecycle), posts: sample(), niche, ctx: ctx(), now: NOW }), null, lifecycle);
  }

  const general = trendApproach({ trend, promotable: true, posts: sample(), niche, ctx: ctx(), now: NOW })!;
  assert.equal(general.basis, "niche");
  assert.match(general.note, /not posts about this trend specifically/);

  const about = sample({ text: "Most small businesses struggle with AI agents because setup takes weeks." });
  const specific = trendApproach({ trend, promotable: true, posts: about, niche, ctx: ctx(), now: NOW })!;
  assert.equal(specific.basis, "trend");
  assert.equal(specific.guidance.key, "hook:problem");
  assert.match(specific.note, /^From posts about "AI agents"/);

  // No evidence at all: no suggestion rather than a generic one
  assert.equal(trendApproach({ trend, promotable: true, posts: [], niche: [], ctx: ctx(), now: NOW }), null);
});

test("Autopilot research brief: structures are a supporting fact, not a new source of subjects", () => {
  const base: ResearchInputs = {
    objective: "Grow",
    topics: ["SaaS pricing"],
    audience: [],
    brainBasis: "posts",
    strategy: null,
    trends: [],
    conversationTopics: [{ topic: "SaaS pricing", count: 3 }],
    competitor: [],
    leads: { total: 0, high: 0 },
  };
  const without = researchBrief(base);
  const withStructures = researchBrief({ ...base, structures: [{ label: "Problem-first", approach: "Open with a problem.", evidence: "Observed in 15 posts." }] });
  assert.equal(withStructures.status, without.status);
  assert.match(JSON.stringify(withStructures.brief), /Structure to try: Problem-first\. Open with a problem\. Observed in 15 posts\./);
  assert.deepEqual(withStructures.brief.nextAction, without.brief.nextAction, "same angle chosen");
});

test("no paid client in the analyzer: pure module and read-only service", () => {
  const lib = readFileSync("lib/content/patterns.ts", "utf8");
  const service = readFileSync("services/content/patterns.ts", "utf8");
  for (const source of [lib, service]) {
    assert.doesNotMatch(source, /from "@\/lib\/ai\/|from "@\/lib\/x\/|from "@\/services\/x\/|getOpenAI|fetch\(/);
    assert.doesNotMatch(source, /\.insert\(|\.update\(|\.delete\(/);
  }
});

// ---- Database ----------------------------------------------------------------------------------

type Seed = { text: string | null; likes: number | null; hoursAgo: number };

/** A tracked account as Day 35/51 store it (no X call): stats rows, and cached text where given */
async function tracked(profileId: string, handle: string, seeds: Seed[], { userId = nextId() } = {}) {
  trackXUser(userId);
  await db.insert(s.xAccountsTable).values({ platformUserId: userId, handle }).onConflictDoNothing();
  const [peer] = await db.insert(s.growthPeersTable).values({ profileId, platformUserId: userId, handle, followers: 5000, source: "manual", lookedUpAt: new Date() }).returning();
  const ids: string[] = [];
  for (const seed of seeds) {
    const id = nextId();
    ids.push(id);
    const postedAt = new Date(Date.now() - seed.hoursAgo * HOUR);
    if (seed.text !== null) {
      await db.insert(s.xPostsTable).values({
        platformPostId: id,
        authorPlatformUserId: userId,
        authorHandle: handle,
        content: seed.text,
        url: `https://x.com/${handle}/status/${id}`,
        kind: "post",
        metrics: { likes: seed.likes ?? undefined, replies: 0, reposts: 0, impressions: 999_999 },
        postedAt,
      });
    }
    await db.insert(s.peerPostStatsTable).values({
      peerId: peer.id,
      platformPostId: id,
      postedAt,
      lengthBucket: "standard",
      hookType: "statement",
      formats: [],
      likes: seed.likes,
      replies: seed.likes === null ? null : 0,
      reposts: seed.likes === null ? null : 0,
      // Day 62.5: read now, recorded (as a scan since Day 62.5 records it)
      metricsFetchedAt: seed.likes === null ? null : new Date(),
    });
  }
  return { peer, ids, userId };
}

/** Five accounts where problem-first openings do 2× their usual post */
async function trackedNiche(profileId: string, prefix = "acct") {
  for (let a = 0; a < 5; a++) {
    await tracked(profileId, `${prefix}${a}x${randomUUID().slice(0, 4)}`, [
      ...Array.from({ length: 6 }, (_, i) => ({ text: PLAIN, likes: 10, hoursAgo: 72 + i })),
      ...Array.from({ length: 3 }, (_, i) => ({ text: PROBLEM, likes: 20, hoursAgo: 100 + i })),
    ]);
  }
}

test("DB: patterns from stored data only; $0 even with the budget spent; impressions and text never exposed", async () => {
  const me = await newProfile();
  await setOverrides(me.id, { monthlyApiCapUsd: 0 });
  await trackedNiche(me.id);
  const profile = await getProfile(me.id);

  const data = await loadContentPatterns(profile);
  const problem = data.observed.find((e) => e.key === "hook:problem")!;
  assert.equal(problem.strength, "supported");
  assert.equal(problem.authors, 5);
  assert.deepEqual(data.guidance.map((g) => g.key), ["hook:problem"]);
  assert.equal(data.sample.accounts, 5);
  const shown = JSON.stringify({ observed: data.observed, own: data.own, guidance: data.guidance });
  assert.ok(!shown.includes("999999"), "impressions of other accounts are never used");
  assert.ok(!shown.includes(PROBLEM), "no post text in the analysis");
  assertNoPaidCalls();
});

test("DB: removed or expired text gives no hook (no side channel); stored formats stay", async () => {
  const me = await newProfile();
  const { ids, peer } = await tracked(me.id, `gone${randomUUID().slice(0, 6)}`, [
    { text: "Why do onboarding flows lose people at step two?", likes: 10, hoursAgo: 80 },
    { text: PROBLEM, likes: 10, hoursAgo: 81 },
  ]);
  await db.update(s.peerPostStatsTable).set({ formats: ["question"] }).where(eq(s.peerPostStatsTable.platformPostId, ids[0]));
  const before = await loadContentPatterns(await getProfile(me.id));
  assert.ok(before.observed.some((e) => e.key === "hook:question"));

  await removeXContent({ postIds: [ids[1]] }, "deleted");
  await db.delete(s.xPostsTable).where(eq(s.xPostsTable.platformPostId, ids[0])); // the 14-day cache expired
  const later = await loadContentPatterns(await getProfile(me.id));
  assert.ok(!later.observed.some((e) => e.key === "hook:question" || e.key === "hook:problem"), "no hook without text");
  assert.ok(later.observed.some((e) => e.key === "format:question" && e.posts === 1), "the stored format is still known");
  assert.equal(later.posts.every((p) => p.text === null), true);
  assert.ok(peer.id);
  assertNoPaidCalls();
});

test("DB: own posts stay separate; isolation between profiles; the peer refresh switch doesn't matter", async () => {
  const [me, other] = await Promise.all([newProfile(), newProfile()]);
  await trackedNiche(other.id, "theirs");
  const [account] = await db.insert(s.socialAccountsTable).values({ profileId: me.id, platform: "x", handle: `me${randomUUID().slice(0, 6)}`, platformUserId: nextId() }).returning();
  await db.insert(s.postsTable).values(
    Array.from({ length: 10 }, (_, i) => ({
      socialAccountId: account.id,
      platformPostId: nextId(),
      content: i < 4 ? PROBLEM : PLAIN,
      metrics: { likes: i < 4 ? 40 : 10, replies: 0, reposts: 0 },
      publishedAt: new Date(Date.now() - (80 + i) * HOUR),
      kind: "post" as const,
      metricsSource: "x_api" as const,
      metricsFetchedAt: new Date(),
    })),
  );

  const saved = process.env.PEER_REFRESH_ENABLED;
  try {
    process.env.PEER_REFRESH_ENABLED = "false";
    const mine = await loadContentPatterns(await getProfile(me.id));
    process.env.PEER_REFRESH_ENABLED = "true";
    const again = await loadContentPatterns(await getProfile(me.id));
    assert.deepEqual(again.observed, mine.observed);
    assert.deepEqual(mine.observed, [], "another profile's tracked accounts never show up");
    assert.equal(mine.sample.ownPosts, 10);
    const own = mine.own.find((e) => e.key === "hook:problem")!;
    assert.equal(own.scope, "own_posts");
    assert.equal(own.relative, 4);
    assert.deepEqual(mine.guidance, [], "the user's own posts alone never make tracked-account guidance");

    const theirs = await loadContentPatterns(await getProfile(other.id));
    assert.equal(theirs.sample.ownPosts, 0);
    assert.equal(theirs.observed.find((e) => e.key === "hook:problem")?.strength, "supported");
  } finally {
    if (saved === undefined) delete process.env.PEER_REFRESH_ENABLED;
    else process.env.PEER_REFRESH_ENABLED = saved;
  }
  assertNoPaidCalls();
});

test("DB Studio: a chosen structure reaches the prompt as a principle only; unknown keys are refused before any call", async () => {
  const me = await newProfile();
  await trackedNiche(me.id);
  const profile = await getProfile(me.id);

  const refused = await generateIdeas(profile, { goal: "educate", pattern: "hook:copy_their_post" });
  assert.equal(refused.ok, false);
  assert.deepEqual(ai.calls, [], "rejected before OpenAI");

  const chosen = await generateIdeas(profile, { goal: "educate", pattern: "hook:problem" });
  assert.ok(chosen.ok);
  assert.deepEqual(ai.calls, ["content_ideas"], "one call, on the user's click");
  const request = JSON.stringify(ai.requests.at(-1));
  assert.match(request, /Open with a concrete problem your audience has/);
  assert.match(request, /never imitate any account's wording/);
  assert.ok(!request.includes(PROBLEM), "no tracked account's post text in the prompt");

  ai.calls.length = 0;
  ai.requests.length = 0;
  const fresh = await newProfile();
  await trackedNiche(fresh.id);
  const unchosen = await generateIdeas(await getProfile(fresh.id), { goal: "educate" });
  assert.ok(unchosen.ok, unchosen.ok ? "" : unchosen.message);
  const plain = JSON.parse(String((ai.requests.at(-1) as { input: string }).input)) as { structure: unknown };
  assert.equal(plain.structure, null, "without the user's choice the prompt is as before");
});

test("DB Daily Mission: the Create lane explains a structure; priorities and lanes don't move", async () => {
  const me = await newProfile();
  await lead(me.id);
  const profile = await getProfile(me.id);
  const view = async () => {
    const now = new Date();
    return loadDailyBriefing(profile, await loadInbox(profile, now), now);
  };
  const before = await view();
  await trackedNiche(me.id);
  const after = await view();

  const create = (b: typeof before) => b.lanes.find((l) => l.lane === "create")!;
  assert.deepEqual(after.lanes.map((l) => l.lane), before.lanes.map((l) => l.lane));
  assert.deepEqual(after.lanes.map((l) => l.priority?.key ?? null), before.lanes.map((l) => l.priority?.key ?? null), "the same priorities");
  assert.doesNotMatch(create(before).empty?.detail ?? "", /Structure to try/, "nothing without evidence");
  assert.match(create(after).empty?.detail ?? "", /Structure to try: Problem-first: Open with a concrete problem .* \(supported pattern in the accounts you track\)\.$/);
  const drafts = await db.select().from(s.contentDraftsTable).where(eq(s.contentDraftsTable.profileId, me.id));
  assert.deepEqual(drafts, [], "viewing prepares nothing");
  assertNoPaidCalls();
});

test("DB Autopilot: a new research brief uses the evidence; an earlier brief isn't rewritten", async () => {
  const { me, profile, planId } = await customerDiscoveryUser();
  const ask = () => ({ type: "research_brief", source: `plan:${planId}`, planId, requestId: randomUUID(), confirm: true });

  const first = await runTask(profile, ask());
  assert.ok(first.ok);
  const [stored] = await db.select().from(s.agentTasksTable).where(eq(s.agentTasksTable.id, first.task.id));
  assert.doesNotMatch(JSON.stringify(stored.result), /Structure to try/);

  await trackedNiche(me.id);
  await loadTasks(profile, first.task.id, new Date());
  const [unchanged] = await db.select().from(s.agentTasksTable).where(eq(s.agentTasksTable.id, first.task.id));
  assert.deepEqual(unchanged.result, stored.result, "history isn't rewritten");

  const second = await runTask(profile, { ...ask(), again: true });
  assert.ok(second.ok);
  const [fresh] = await db.select().from(s.agentTasksTable).where(eq(s.agentTasksTable.id, second.task.id));
  assert.match(JSON.stringify(fresh.result), /Structure to try: Problem-first/);
  assertNoPaidCalls();
});
