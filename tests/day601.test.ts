// Day 60.1 Performance & content pattern consistency: no duplicate reads,
// pattern analysis only where it's used, Regenerate keeps a structure the
// user chose (and only that), engagement compared only when it was read
// after it settled, and other languages left unclassified. Synthetic data
// only; OpenAI and X are mocked. Database tests run sequentially on the local
// test database.
import "./setup/env";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";
import pg from "pg";

import db from "@/db";
import { removeXContent } from "@/db/queries/compliance";
import * as s from "@/db/schema";
import { analyzePatterns, classifyHook, evidenceText, looksEnglish, type PatternPost, PATTERNS } from "@/lib/content/patterns";
import { loadDailyBriefing } from "@/services/briefing/dailyBriefing";
import { loadCompetitorIntelligence } from "@/services/competitors/intelligence";
import { loadContentPatterns } from "@/services/content/patterns";
import { createDraft, regenerateDraft } from "@/services/content/studio";
import { loadInbox } from "@/services/inbox/inbox";

import { cleanup, getProfile, newProfile, rememberXUsage, trackXUser } from "./helpers/db";
import { lead } from "./helpers/fixtures";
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
const PLAIN = "Notes from a quiet week of building the dashboard.";
const PROBLEM = "Most founders struggle with pricing because they never talk to buyers.";

function assertNoPaidCalls() {
  assert.deepEqual(ai.calls, [], "no OpenAI call");
  assert.deepEqual(x.calls, [], "no X API call");
  assert.deepEqual(xOAuth.userTokenCalls, [], "no X user-token call");
}

/** Every SQL statement sent to the local database while `fn` runs */
async function statements<T>(fn: () => Promise<T>): Promise<{ result: T; sql: string[] }> {
  const sql: string[] = [];
  const original = pg.Client.prototype.query;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (pg.Client.prototype as any).query = function (...args: unknown[]) {
    const q = args[0] as string | { text?: string };
    sql.push(typeof q === "string" ? q : (q?.text ?? ""));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (original as any).apply(this, args);
  };
  try {
    return { result: await fn(), sql };
  } finally {
    pg.Client.prototype.query = original;
  }
}
const patternReads = (sql: string[]) => sql.filter((q) => q.includes('"peer_post_stats"') && q.includes('"x_posts"')).length;

/** Five tracked accounts where problem-first openings do 2× their other posts; numbers read when first cached */
async function trackedNiche(profileId: string, { fetchedAfterHours = 72 }: { fetchedAfterHours?: number } = {}) {
  const ids: string[] = [];
  for (let a = 0; a < 5; a++) {
    const userId = nextId();
    trackXUser(userId);
    const handle = `n${a}${randomUUID().slice(0, 6)}`;
    await db.insert(s.xAccountsTable).values({ platformUserId: userId, handle }).onConflictDoNothing();
    const [peer] = await db.insert(s.growthPeersTable).values({ profileId, platformUserId: userId, handle, source: "manual", lookedUpAt: new Date() }).returning();
    const seeds = [...Array.from({ length: 6 }, (_, i) => ({ text: PLAIN, likes: 10, hoursAgo: 120 + i })), ...Array.from({ length: 3 }, (_, i) => ({ text: PROBLEM, likes: 20, hoursAgo: 130 + i }))];
    for (const seed of seeds) {
      const id = nextId();
      ids.push(id);
      const postedAt = new Date(Date.now() - seed.hoursAgo * HOUR);
      await db.insert(s.xPostsTable).values({
        platformPostId: id,
        authorPlatformUserId: userId,
        authorHandle: handle,
        content: seed.text,
        url: `https://x.com/${handle}/status/${id}`,
        kind: "post",
        metrics: { likes: seed.likes, replies: 0, reposts: 0 },
        postedAt,
        fetchedAt: new Date(postedAt.getTime() + fetchedAfterHours * HOUR),
        metricsFetchedAt: new Date(postedAt.getTime() + fetchedAfterHours * HOUR),
      });
      // Day 62.5.1: read at a recorded time (approximate readings aren't compared)
      await db.insert(s.peerPostStatsTable).values({ peerId: peer.id, platformPostId: id, postedAt, lengthBucket: "short", hookType: "statement", formats: [], likes: seed.likes, replies: 0, reposts: 0, metricsFetchedAt: new Date(postedAt.getTime() + fetchedAfterHours * HOUR) });
    }
  }
  return ids;
}

// ---- Queries ---------------------------------------------------------------------------------

test("Competitor Intelligence and patterns share one read; the result matches a fresh read", async () => {
  const me = await newProfile();
  await trackedNiche(me.id);
  const profile = await getProfile(me.id);
  const now = new Date();

  const fresh = await statements(() => loadContentPatterns(profile, now));
  assert.equal(patternReads(fresh.sql), 1, "one read on its own");

  const shared = await statements(async () => {
    const data = await loadCompetitorIntelligence(profile, now, { ingest: false });
    return loadContentPatterns(profile, now, { tracked: data.posts });
  });
  assert.equal(patternReads(shared.sql), 1, "Competitor Intelligence's read is reused, not repeated");
  assert.deepEqual(shared.result.observed, fresh.result.observed, "same evidence either way");
  assert.deepEqual(shared.result.guidance.map((g) => g.key), ["hook:problem"]);
  assertNoPaidCalls();
});

test("patterns are read only where they're used: not for a Daily Mission without a post to explain", async () => {
  const me = await newProfile();
  await lead(me.id);
  await trackedNiche(me.id);
  const profile = await getProfile(me.id);
  const now = new Date();

  const withTopic = await statements(async () => loadDailyBriefing(profile, await loadInbox(profile, now), now));
  const create = withTopic.result.lanes.find((l) => l.lane === "create")!;
  assert.match(create.empty?.detail ?? "", /Structure to try: Problem-first/);
  assert.equal(patternReads(withTopic.sql), 1, "read once, for the Create explanation");

  // No topic to write about: nothing to explain, so nothing is read
  await db.update(s.profilesTable).set({ interestBrain: null, topics: null }).where(eq(s.profilesTable.id, me.id));
  const bare = await getProfile(me.id);
  const without = await statements(async () => loadDailyBriefing(bare, await loadInbox(bare, now), now));
  const lane = without.result.lanes.find((l) => l.lane === "create")!;
  assert.doesNotMatch(lane.empty?.detail ?? "", /Structure to try/);
  assert.equal(patternReads(without.sql), 0, "no pattern analysis when the result isn't shown");
  assertNoPaidCalls();
});

test("isolation: reuse never carries one profile's rows into another's analysis", async () => {
  const [me, other] = await Promise.all([newProfile(), newProfile()]);
  await trackedNiche(other.id);
  const now = new Date();
  const theirs = await loadCompetitorIntelligence(await getProfile(other.id), now, { ingest: false });
  const mine = await loadContentPatterns(await getProfile(me.id), now, { tracked: (await loadCompetitorIntelligence(await getProfile(me.id), now, { ingest: false })).posts });
  assert.ok(theirs.posts.length > 0);
  assert.deepEqual(mine.observed, []);
  assert.equal(mine.sample.posts, 0);
  assertNoPaidCalls();
});

test("removed or expired source content: no hook and no comparison; nothing from it survives in the analysis", async () => {
  const me = await newProfile();
  const ids = await trackedNiche(me.id);
  const problemIds = ids.filter((_, i) => i % 9 >= 6);
  const before = await loadContentPatterns(await getProfile(me.id));
  assert.equal(before.observed.find((e) => e.key === "hook:problem")?.posts, 15);

  await removeXContent({ postIds: problemIds.slice(0, 3) }, "deleted");
  await db.delete(s.xPostsTable).where(eq(s.xPostsTable.platformPostId, problemIds[3])); // the cache expired
  const after = await loadContentPatterns(await getProfile(me.id));
  const problem = after.observed.find((e) => e.key === "hook:problem")!;
  assert.equal(problem.posts, 11, "removed and expired posts no longer carry a hook");
  assert.ok(!JSON.stringify(after.observed).includes(PROBLEM));
  assertNoPaidCalls();
});

// ---- Regenerate ------------------------------------------------------------------------------

test("Regenerate keeps a structure the user chose, adds none on its own, refuses unknown keys and other profiles", async () => {
  const [me, other] = await Promise.all([newProfile(), newProfile()]);
  const profile = await getProfile(me.id);
  const made = await createDraft(profile, { goal: "educate", format: "post", tone: "conversational", length: "medium", topic: "SaaS pricing", pattern: "hook:problem" });
  assert.ok(made.ok && "draftId" in made, made.ok ? "" : made.message);
  const draftId = made.draftId;
  const structureOf = () => (JSON.parse(String((ai.requests.at(-1) as { input: string }).input)) as { structure: { name: string } | null }).structure;
  assert.equal(structureOf()?.name, "Problem-first", "the chosen structure was used to write it");
  const [stored] = await db.select().from(s.contentDraftsTable).where(eq(s.contentDraftsTable.id, draftId));

  // Content calls are spaced a few seconds apart: age the previous one
  const aged = () => db.update(s.aiUsageTable).set({ createdAt: new Date(Date.now() - HOUR) }).where(eq(s.aiUsageTable.profileId, me.id));
  await aged();
  ai.calls.length = 0;
  const kept = await regenerateDraft(profile, draftId, { pattern: "hook:problem" });
  assert.ok(kept.ok, kept.ok ? "" : kept.message);
  assert.deepEqual(ai.calls, ["content_draft"]);
  assert.equal(structureOf()?.name, "Problem-first", "kept on Regenerate");

  await aged();
  const plain = await regenerateDraft(profile, draftId);
  assert.ok(plain.ok, plain.ok ? "" : plain.message);
  assert.equal(structureOf(), null, "removed: Regenerate writes as before, nothing added");

  ai.calls.length = 0;
  assert.deepEqual(await regenerateDraft(profile, draftId, { pattern: "hook:their_exact_words" }), { ok: false, message: "Unknown structure." });
  assert.deepEqual(await regenerateDraft(await getProfile(other.id), draftId, { pattern: "hook:problem" }), { ok: false, message: "Draft not found." });
  assert.deepEqual(ai.calls, [], "refused before any OpenAI call");

  const [row] = await db.select().from(s.contentDraftsTable).where(eq(s.contentDraftsTable.id, draftId));
  assert.deepEqual({ ...row, posts: stored.posts, updatedAt: stored.updatedAt }, stored, "only the text changes; no structure is stored on the draft");
  assert.deepEqual(x.calls, [], "no X call");
});

// ---- Comparability ---------------------------------------------------------------------------

const post = (author: string, text: string, engagement: number | null, hoursAgo: number, readAfterHours: number | null): PatternPost => ({
  authorId: author,
  handle: author,
  postedAt: new Date(NOW.getTime() - hoursAgo * HOUR),
  text,
  storedFormats: null,
  engagement,
  metricsAt: readAfterHours === null ? null : new Date(NOW.getTime() - (hoursAgo - readAfterHours) * HOUR),
  metricsExact: true,
});
const niche = (readAfter: (pattern: boolean) => number | null, { usual = 10, lift = 2 } = {}) =>
  Array.from({ length: 5 }, (_, a) => [
    ...Array.from({ length: 6 }, (_, i) => post(`a${a}`, PLAIN, usual, 200 + i, readAfter(false))),
    ...Array.from({ length: 3 }, (_, i) => post(`a${a}`, PROBLEM, usual * lift, 220 + i, readAfter(true))),
  ]).flat();
const problemOf = (posts: PatternPost[]) => analyzePatterns(posts, { scope: "tracked_accounts", now: NOW }).find((e) => e.key === "hook:problem")!;

test("comparability: a reading taken soon after posting isn't compared with settled ones, whatever the post's age today", () => {
  const settled = problemOf(niche(() => 72));
  assert.equal(settled.strength, "supported");
  assert.equal(settled.unsettled, 0);

  // Pattern posts read 3 hours after posting (a scan), the rest days later: not comparable
  const early = problemOf(niche((pattern) => (pattern ? 3 : 72)));
  assert.equal(early.comparablePosts, 0);
  assert.equal(early.unsettled, 15);
  assert.equal(early.performance, null);
  assert.equal(early.strength, "insufficient");
  assert.match(evidenceText(early), /15 posts were left out of the comparison: engagement read within 48 hours of posting, or at an unknown time\./);

  // Everything read early (the usual case for scanned posts): frequency only, no relative claim
  const allEarly = problemOf(niche(() => 3));
  assert.equal(allEarly.posts, 15);
  assert.equal(allEarly.relative, null);

  // Exactly at the threshold counts as settled
  assert.equal(problemOf(niche(() => PATTERNS.matureHours)).comparablePosts, 15);
});

test("comparability: missing reading times and zero or missing baselines never become a claim", () => {
  const unknown = problemOf(niche(() => null));
  assert.equal(unknown.comparablePosts, 0);
  assert.equal(unknown.unsettled, 15);
  assert.equal(unknown.strength, "insufficient");

  // Some readings unknown: still compared where known, but not a supported pattern
  const partial = problemOf(niche((pattern) => (pattern ? 72 : null)));
  assert.equal(partial.comparablePosts, 0, "no settled baseline, nothing to compare with");

  const zero = problemOf(niche(() => 72, { usual: 0 }));
  assert.equal(zero.relative, null, "a zero baseline compares nothing");
  assert.equal(zero.performance, null);

  const missing = problemOf(niche(() => 72).map((p) => (p.text === PLAIN ? { ...p, engagement: null } : p)));
  assert.equal(missing.comparablePosts, 0, "no engagement on the other posts: no baseline");
  assert.equal(missing.strength, "insufficient");
});

test("DB comparability: tracked posts whose numbers were read right after posting give frequency only", async () => {
  const me = await newProfile();
  await trackedNiche(me.id, { fetchedAfterHours: 2 });
  const data = await loadContentPatterns(await getProfile(me.id));
  const problem = data.observed.find((e) => e.key === "hook:problem")!;
  assert.equal(problem.posts, 15);
  assert.equal(problem.performance, null);
  assert.equal(problem.strength, "insufficient");
  assert.deepEqual(data.guidance, [], "nothing recommended without comparable readings");
  assertNoPaidCalls();
});

// ---- Language and threads ----------------------------------------------------------------------

test("language: other languages stay unclassified instead of matching English rules by accident", () => {
  for (const text of ["Was denkt ihr über Preise?", "Većina osnivača ima problem sa cenama.", "Зашто сви причају о ценама?", "¿Por qué los fundadores fallan con los precios?", "なぜ価格設定は難しいのか？"]) {
    assert.equal(looksEnglish(text), false, text);
    assert.deepEqual(classifyHook(text), { status: "unsupported_language" }, text);
  }
  assert.equal(looksEnglish("Introducing Scout."), true, "too short to tell: the English rules may try");
  const english = classifyHook("Unpopular opinion: cold email still works.");
  assert.ok(english.status === "classified" && english.hook === "contrarian");

  // Unclassified languages don't count toward a hook's share
  const posts = [post("a", PROBLEM, 10, 100, 72), post("a", "Većina osnivača ima problem sa cenama.", 10, 100, 72)];
  const problem = analyzePatterns(posts, { scope: "tracked_accounts", now: NOW }).find((e) => e.key === "hook:problem")!;
  assert.equal(problem.share, 1);
});
