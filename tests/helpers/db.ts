// Temporary profiles in the real development database, deleted after each
// test file, plus a restore of the global X usage counter they touch.
import { randomUUID } from "node:crypto";

import { eq, inArray, isNotNull, notLike } from "drizzle-orm";

import db from "@/db";
import { getXUsageToday } from "@/db/queries/xApiUsage";
import * as s from "@/db/schema";
import type { UsageLimits } from "@/lib/billing/plans";

import { MOCK_BRAIN } from "./mocks";

const created: string[] = [];
/** X user IDs the tests watched: their shared cache rows are deleted too */
const xUsers = new Set<string>();
let usageBefore: Awaited<ReturnType<typeof getXUsageToday>> | null | undefined;

export async function rememberXUsage() {
  await assertNoRealScheduledWork();
  usageBefore = (await getXUsageToday()) ?? null;
}

/**
 * Day 20: tests write to the database (profiles, runs, deliveries) and the
 * scheduler and delivery worker take work of any profile, so they only ever
 * run against an isolated database: TEST_DATABASE_URL (or DATABASE_TEST_URL),
 * a Neon test branch. Never the production database.
 */
async function assertNoRealScheduledWork() {
  if (process.env.SCOUT_TESTS_ISOLATED_DB !== "true") {
    throw new Error(
      "Refusing to run: tests need an isolated database. Set TEST_DATABASE_URL to a Neon test branch.",
    );
  }
  // Day 53: a branch copied from production may still hold a real user's X connection; the scheduler
  // tests would then act on it (real tokens, the shared daily caps). Tests only make "test-" users.
  const [real] = await db
    .select({ id: s.xConnectionsTable.id })
    .from(s.xConnectionsTable)
    .innerJoin(s.profilesTable, eq(s.profilesTable.id, s.xConnectionsTable.profileId))
    .where(notLike(s.profilesTable.userId, "test-%"))
    .limit(1);
  if (real) {
    throw new Error(
      "Refusing to run: the test database holds a non-test user's X connection (production-derived data?). Use a clean test branch.",
    );
  }
}

/**
 * The limits most tests run under: the generous, unpaced limits Free had
 * before Day 23, so tests about scanning aren't shaped by the beta budget.
 * Tests about plans and pacing pass their own (or use the real plan limits).
 */
export const TEST_LIMITS: Partial<UsageLimits> = {
  monthlyXPostReads: 3_000,
  monthlyScoringUsd: 10,
  monthlyReplyUsd: 3,
  maxActiveWatchlist: 10,
  maxCandidatesPerRun: 60,
  dailyPacing: false,
  // Day 34: room for several strategy generations per test profile
  maxStrategyGenerationsPerMonth: 20,
  // Day 47: room for repeated Brain builds and evals in one test profile
  maxBrainBuildsPerMonth: 20,
  maxBrainEvalRunsPerMonth: 5,
  // Day 47.1: the overall monthly cap and own-post syncs out of the way (tests that check them set their own)
  monthlyApiCapUsd: 1_000,
  maxOwnPostSyncsPerMonth: 50,
  maxBrainAnalysisPosts: 100,
};

/**
 * A profile with a Scout Brain, so scoring runs (against the mocked OpenAI).
 * synthetic: the fixed test Brain, never copied from a stored profile.
 */
export async function newProfile(overrides: Partial<UsageLimits> = {}, { synthetic = false }: { synthetic?: boolean } = {}) {
  const brain = synthetic ? syntheticBrain() : await sourceBrain();
  const [p] = await db
    .insert(s.profilesTable)
    .values({
      userId: `test-${randomUUID()}`,
      voiceBrain: brain.voice as s.Profile["voiceBrain"],
      interestBrain: brain.interests as s.Profile["interestBrain"],
      goalBrain: brain.goals as s.Profile["goalBrain"],
      usageLimitOverrides: { ...TEST_LIMITS, ...overrides },
    })
    .returning();
  created.push(p.id);
  return p;
}

export async function getProfile(id: string) {
  const [p] = await db.select().from(s.profilesTable).where(eq(s.profilesTable.id, id));
  return p;
}

export function setOverrides(profileId: string, overrides: Partial<UsageLimits>) {
  return db
    .update(s.profilesTable)
    .set({ usageLimitOverrides: { ...TEST_LIMITS, ...overrides } })
    .where(eq(s.profilesTable.id, profileId));
}

/** An X account a test fetched without watching it; deleted at cleanup. */
export function trackXUser(id: string) {
  xUsers.add(id);
}

/** Watched with a cursor already set, so each scan reads at most a page of new posts. */
export async function watch(profileId: string, userIds: string[], { cursor = true } = {}) {
  for (const id of userIds) xUsers.add(id);
  return db
    .insert(s.watchlistAccountsTable)
    .values(
      userIds.map((id) => ({
        profileId,
        platform: "x" as const,
        platformUserId: id,
        handle: `h${id}`,
        ...(cursor && { xCursor: { sinceId: "1" } }),
      })),
    )
    .returning();
}

/** Moves runs out of the 24 h window so testing mode allows the next one. */
export async function ageRuns(profileId: string) {
  const old = new Date(Date.now() - 25 * 3600_000);
  await db
    .update(s.scoutRunsTable)
    .set({ createdAt: old, startedAt: old })
    .where(eq(s.scoutRunsTable.profileId, profileId));
}

export async function candidateIds(profileId: string) {
  const rows = await db
    .select()
    .from(s.scoutCandidatesTable)
    .where(eq(s.scoutCandidatesTable.profileId, profileId));
  return rows.map((row) => row.platformPostId);
}

/** The shared X cursor for an account; undefined before its first shared fetch. */
export async function sharedCursor(userId: string) {
  const [row] = await db
    .select()
    .from(s.xAccountsTable)
    .where(eq(s.xAccountsTable.platformUserId, userId));
  return row?.cursor;
}

export async function cachedPostIds(userId: string) {
  const rows = await db
    .select()
    .from(s.xPostsTable)
    .where(eq(s.xPostsTable.authorPlatformUserId, userId));
  return rows.map((row) => row.platformPostId);
}

export async function cleanup() {
  if (created.length) {
    await db.delete(s.profilesTable).where(inArray(s.profilesTable.id, created));
  }
  if (xUsers.size) {
    // Cascades to their cached posts
    await db.delete(s.xAccountsTable).where(inArray(s.xAccountsTable.platformUserId, [...xUsers]));
  }
  const now = await getXUsageToday();
  if (now && usageBefore !== undefined) {
    if (usageBefore) {
      const { day, ...rest } = usageBefore;
      await db.update(s.xApiUsageTable).set(rest).where(eq(s.xApiUsageTable.day, day));
    } else {
      await db.delete(s.xApiUsageTable).where(eq(s.xApiUsageTable.day, now.day));
    }
  }
}

/**
 * Day 53: a valid Scout Brain made only of test data (the mocked model's
 * answer), so tests don't need any stored profile. Built from onboarding,
 * no posts, no holdouts.
 */
export function syntheticBrain() {
  const stored = <T>(data: T) => ({ data, edits: {}, analyzedAt: "2026-11-01T00:00:00.000Z", postCount: 0, holdoutPostIds: [], model: "test-synthetic", basis: "onboarding" as const });
  return { voice: stored(MOCK_BRAIN.voice), interests: stored(MOCK_BRAIN.interests), goals: stored(MOCK_BRAIN.goals) };
}

let brainSource: { voice: unknown; interests: unknown; goals: unknown } | undefined;

/** A real, valid Scout Brain copied from a profile in the dev database. */
async function sourceBrain() {
  if (!brainSource) {
    const [row] = await db
      .select()
      .from(s.profilesTable)
      .where(isNotNull(s.profilesTable.voiceBrain))
      .limit(1);
    // Day 53: an empty test database works too: the synthetic Brain stands in
    if (!row) return (brainSource = syntheticBrain());
    // Day 47.1: without the source's build fingerprint, so a test profile's first build is never "unchanged"
    const voice = row.voiceBrain ? { ...row.voiceBrain } : null;
    if (voice) delete voice.inputHash;
    brainSource = { voice, interests: row.interestBrain, goals: row.goalBrain };
  }
  return brainSource;
}
