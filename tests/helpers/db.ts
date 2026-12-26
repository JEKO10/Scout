// Temporary synthetic profiles in the isolated test database, deleted after
// each test file with everything they own, plus a restore of the global
// counters tests touch. Day 56: profiles are always synthetic (the fixed
// test Brain); nothing is ever copied from a stored profile. See
// tests/README.md.
import { randomUUID } from "node:crypto";

import { and, eq, gte, inArray, isNull, like, notInArray, or, sql } from "drizzle-orm";

import db from "@/db";
import { databaseKind, LOCAL_TEST_DATABASE } from "@/db/guard";
import { isLocalDatabase } from "@/db/local";
import * as s from "@/db/schema";
import type { UsageLimits } from "@/lib/billing/plans";

import { branchProblem, endpointOf, KNOWN_PRODUCTION_ENDPOINTS } from "../setup/dbGuard";
import { issuedComplianceJobIds, MOCK_BRAIN } from "./mocks";

const created: string[] = [];
/** X user IDs the tests watched: their shared cache rows are deleted too */
const xUsers = new Set<string>();

/**
 * Day 56: the global daily counters (X requests, Scout's OpenAI ledger) are
 * keyed by UTC day. Before the file: every row from yesterday on, by key, so
 * a file that runs across midnight is restored too. After: those rows get
 * their values back and keys that weren't there are removed.
 */
type DailyCounters = { since: string; xUsage: (typeof s.xApiUsageTable.$inferSelect)[]; aiDays: (typeof s.aiDailySpendTable.$inferSelect)[] };
let countersBefore: DailyCounters | undefined;
/**
 * Day 56: anonymous analytics events (no profile) present when the file
 * started, by id, from a day before its start on. A file's own anonymous
 * events (landing page, and those a test's account deletion kept without
 * the profile) are the newer ones not in this set.
 */
let anonymousEventsBefore: { since: Date; ids: Set<string> } | undefined;

/**
 * Day 80: daily limits, daily counters and "today" change at UTC midnight. A
 * file about to start in the day's last moments waits for the new day, so its
 * tests don't begin in one day and end in the next.
 */
const LAST_MOMENTS_MS = 90_000;
async function outOfTheDaysLastMoments() {
  const left = 86_400_000 - (Date.now() % 86_400_000);
  if (left < LAST_MOMENTS_MS) await new Promise((resolve) => setTimeout(resolve, left + 1_000));
}

export async function rememberXUsage() {
  await outOfTheDaysLastMoments();
  await assertNoRealScheduledWork();
  const [{ since, dayAgo }] = (
    await db.execute<{ since: string; dayAgo: string }>(sql`select ((now() at time zone 'utc')::date - 1)::text as since, (now() - interval '1 day')::text as "dayAgo"`)
  ).rows;
  countersBefore = {
    since,
    xUsage: await db.select().from(s.xApiUsageTable).where(gte(s.xApiUsageTable.day, since)),
    aiDays: await db.select().from(s.aiDailySpendTable).where(gte(s.aiDailySpendTable.day, since)),
  };
  const anonymous = await db
    .select({ id: s.analyticsEventsTable.id })
    .from(s.analyticsEventsTable)
    .where(and(isNull(s.analyticsEventsTable.profileId), gte(s.analyticsEventsTable.createdAt, new Date(dayAgo))));
  anonymousEventsBefore = { since: new Date(dayAgo), ids: new Set(anonymous.map((r) => r.id)) };
}

/**
 * Day 56: X compliance jobs are global (no owner column). This file's are
 * the ones whose X job id the mocked X issued in this process; only those
 * are deleted, never a job that was already there.
 */
export async function deleteOwnComplianceJobs() {
  const own = [...issuedComplianceJobIds];
  if (own.length) await db.delete(s.xComplianceJobsTable).where(inArray(s.xComplianceJobsTable.xJobId, own));
}

/**
 * Day 56: global workers (scheduler, deliveries, publishing, inbox
 * preparation, growth collection, account-deletion resume, compliance jobs)
 * pick work from every profile. Tests run them only when nothing outside the
 * tests' own data is eligible, so a worker can't touch it: this read-only
 * check refuses to run otherwise. (Automations are scoped by profile instead,
 * and retention runs at RETENTION_EPOCH; see tests/README.md.)
 */
async function assertNoForeignWork() {
  const foreign = sql`(select id from profiles where "userId" not like 'test-%')`;
  const fake = "1900000000%";
  const [counts] = (
    await db.execute<Record<string, number>>(sql`select
      (select count(*)::int from x_connections where "profileId" in ${foreign}) as "X connections",
      (select count(*)::int from profiles where "userId" not like 'test-%' and "autoScanEnabled" and "onboardingCompleted") as "automatic scans",
      (select count(*)::int from scan_jobs where status in ('pending', 'running') and "profileId" in ${foreign}) as "queued scans",
      (select count(*)::int from profiles where "userId" not like 'test-%' and "autoPrepareEnabled" and "onboardingCompleted") as "inbox preparation",
      (select count(*)::int from x_publications where status in ('scheduled', 'publishing') and "profileId" in ${foreign}) as "scheduled posts",
      (select count(*)::int from notification_deliveries where status in ('pending', 'sending') and "profileId" in ${foreign}) as "pending deliveries",
      (select count(*)::int from account_deletions where status in ('in_progress', 'needs_attention') and not coalesce((steps->>'dataDeleted')::boolean, false)) as "unfinished account deletions",
      (select count(*)::int from x_compliance_jobs where status not in ('applied', 'failed')) as "open compliance jobs",
      (select count(*)::int from opportunities where "profileId" in ${foreign} and ("platformPostId" like ${fake} or "authorPlatformUserId" like ${fake})) +
      (select count(*)::int from scout_candidates where "profileId" in ${foreign} and ("platformPostId" like ${fake} or "authorPlatformUserId" like ${fake})) +
      (select count(*)::int from leads where "profileId" in ${foreign} and ("platformPostId" like ${fake} or "authorPlatformUserId" like ${fake})) +
      (select count(*)::int from watchlist_accounts where "profileId" in ${foreign} and "platformUserId" like ${fake}) +
      (select count(*)::int from x_accounts where "platformUserId" like ${fake}) +
      (select count(*)::int from x_posts where "platformPostId" like ${fake} or "authorPlatformUserId" like ${fake}) as "stored X ids in the tests' fake range"`)
  ).rows;
  const found = Object.entries(counts).filter(([, n]) => Number(n) > 0).map(([what]) => what);
  if (found.length) {
    throw new Error(`Refusing to run: data outside the tests is eligible for a global worker (${found.join(", ")}). Use a test branch without it.`);
  }
}

/** The profiles this file created (and hasn't cleaned up): what scoped workers may act on */
export function createdProfileIds(): readonly string[] {
  return [...created];
}

/**
 * Day 20: tests write to the database (profiles, runs, deliveries) and the
 * scheduler and delivery worker take work of any profile, so they only ever
 * run against an isolated database: TEST_DATABASE_URL (or DATABASE_TEST_URL),
 * a Neon test branch. Never the production database.
 */
async function assertNoRealScheduledWork() {
  await assertIsolatedDatabase();
  // Day 53: a branch copied from production may hold a real user's X connection (real tokens); Day 56
  // extends this to everything a global worker could pick up
  await assertNoForeignWork();
}

let isolation: Promise<void> | undefined;
/**
 * Day 56: checked once per file before the first write. The env guard
 * (tests/setup/env.ts) checked the URL; this checks what the connection
 * actually reached: the isolated-test flag, the endpoint again (in case a
 * file imported @/db before ./setup/env) and the Neon branch the server
 * reports (SCOUT_TEST_DB_BRANCH pin, SCOUT_FORBIDDEN_DB_BRANCHES).
 */
export function assertIsolatedDatabase() {
  isolation ??= (async () => {
    if (process.env.SCOUT_TESTS_ISOLATED_DB !== "true") {
      throw new Error("Refusing to run: tests need an isolated database. Set DATABASE_TEST_URL to the local scout_test database.");
    }
    const endpoint = endpointOf(process.env.DATABASE_URL);
    if (!endpoint || KNOWN_PRODUCTION_ENDPOINTS.some((prefix) => endpoint.startsWith(prefix))) {
      throw new Error("Refusing to run: the database connection isn't the isolated test endpoint.");
    }
    // Day 64: the server's own answer, not only the URL's
    const [{ name }] = (await db.execute<{ name: string }>(sql`select current_database() as name`)).rows;
    if (databaseKind(process.env.DATABASE_URL) !== "local-test" || name !== LOCAL_TEST_DATABASE) {
      throw new Error("Refusing to run: the connection didn't reach the local test database.");
    }
    // A Postgres on this machine has no Neon branches (and no production data): nothing more to check
    if (isLocalDatabase(process.env.DATABASE_URL)) return;
    const result = await db.execute<{ branch: string | null }>(sql`select current_setting('neon.branch_id', true) as branch`);
    const problem = branchProblem(result.rows[0]?.branch, {
      expected: process.env.SCOUT_TEST_DB_BRANCH,
      forbidden: (process.env.SCOUT_FORBIDDEN_DB_BRANCHES ?? "").split(","),
    });
    if (problem) throw new Error(`Refusing to run tests: ${problem}. Use an isolated test branch.`);
  })();
  return isolation;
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
 * A synthetic profile ("test-" user id) with the fixed test Scout Brain, so
 * scoring runs against the mocked OpenAI. Never derived from stored data.
 */
export async function newProfile(overrides: Partial<UsageLimits> = {}) {
  await assertIsolatedDatabase();
  const brain = syntheticBrain();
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
  // Day 65: access only, the stored plan stays; tests about access change this row
  await db.insert(s.betaGrantsTable).values({ email: `${p.userId}@example.test`, userId: p.userId, acceptedAt: new Date(), grantedBy: "tests" });
  return p;
}

/** A profile a test created through the app itself; deleted at cleanup */
export function trackProfile(id: string) {
  if (!created.includes(id)) created.push(id);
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
  // Day 66: alert counters and scheduler heartbeats a test caused
  // Day 76: and per-person limits
  await db.delete(s.publicRateLimitsTable).where(or(...["ops:%", "events:%", "user:%"].map((prefix) => like(s.publicRateLimitsTable.key, prefix))));
  if (created.length) {
    // Rows that outlive a profile (no cascade): this file's own, by its profiles' ids
    await db.delete(s.analyticsEventsTable).where(inArray(s.analyticsEventsTable.profileId, created));
    await db.delete(s.paddleWebhookEventsTable).where(inArray(s.paddleWebhookEventsTable.profileId, created));
    await db.delete(s.accountDeletionsTable).where(inArray(s.accountDeletionsTable.profileId, created));
    await db.delete(s.profilesTable).where(inArray(s.profilesTable.id, created));
    // Every test user's grants, by their "test-" id (also of accounts a test deleted) or the tests' mark
    await db.delete(s.betaGrantsTable).where(eq(s.betaGrantsTable.grantedBy, "tests"));
    created.length = 0;
  }
  await deleteOwnComplianceJobs();
  if (anonymousEventsBefore) {
    // Anonymous events newer than the snapshot's window start that weren't in it; files run one at a time
    const { since, ids } = anonymousEventsBefore;
    await db
      .delete(s.analyticsEventsTable)
      .where(and(isNull(s.analyticsEventsTable.profileId), gte(s.analyticsEventsTable.createdAt, since), ids.size ? notInArray(s.analyticsEventsTable.id, [...ids]) : undefined));
  }
  if (xUsers.size) {
    // Cascades to their cached posts
    await db.delete(s.xAccountsTable).where(inArray(s.xAccountsTable.platformUserId, [...xUsers]));
  }
  if (countersBefore) await restoreDailyCounters(countersBefore);
}

async function restoreDailyCounters({ since, xUsage, aiDays }: DailyCounters) {
  for (const { day, ...values } of xUsage) await db.update(s.xApiUsageTable).set(values).where(eq(s.xApiUsageTable.day, day));
  for (const { day, ...values } of aiDays) await db.update(s.aiDailySpendTable).set(values).where(eq(s.aiDailySpendTable.day, day));
  const xKeys = xUsage.map((r) => r.day);
  const aiKeys = aiDays.map((r) => r.day);
  await db.delete(s.xApiUsageTable).where(and(gte(s.xApiUsageTable.day, since), xKeys.length ? notInArray(s.xApiUsageTable.day, xKeys) : undefined));
  await db.delete(s.aiDailySpendTable).where(and(gte(s.aiDailySpendTable.day, since), aiKeys.length ? notInArray(s.aiDailySpendTable.day, aiKeys) : undefined));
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
