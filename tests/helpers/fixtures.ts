// Day 56: composable synthetic fixtures. Every builder writes rows owned by
// a profile the test created with newProfile() ("test-" user id, the fixed
// synthetic Brain), so cleanup() removes them with the profile (cascade).
// Nothing here reads, copies or touches a stored profile. Text and numbers
// are fixed, so a test's outcome doesn't depend on what else is in the
// database. X IDs come from nextId() (fake, never real accounts); tokens
// are fake strings encrypted with the test key.
//
// Compose them: const me = await newProfile(); await lead(me.id); ...
// or start from a ready-made user: await customerDiscoveryUser().
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";

import db from "@/db";
import * as s from "@/db/schema";
import type { PlanId } from "@/lib/billing/plans";
import { encryptToken } from "@/lib/crypto/tokens";
import { buildPlan, planAction } from "@/services/autopilot/autopilot";

import { getProfile, newProfile } from "./db";
import { nextId } from "./mocks";

const HOUR = 3_600_000;
/**
 * Third-party text in fixtures carries this marker, so "never shown / never
 * copied" assertions can search for it (no real post text is ever used).
 */
export const PRIVATE_MARKER = "PRIVATE";
const hoursAgo = (h: number) => new Date(Date.now() - h * HOUR);

// ---- Retention without touching anything else ------------------------------------------

/**
 * Day 56: retention workers (applyRetention, runHourlyRetention, the
 * cleanup queries) act on every profile's old rows. Tests run them "at"
 * this moment, long before any stored data existed, and date their own
 * rows before it, so nothing else is ever old enough to be touched. Minute
 * 2 of the hour: the hourly pass runs at it.
 */
export const RETENTION_EPOCH = new Date("2001-01-01T00:02:00.000Z");
const DAY_MS = 86_400_000;
/** A date `days` before RETENTION_EPOCH */
export const beforeEpoch = (days: number) => new Date(RETENTION_EPOCH.getTime() - days * DAY_MS);
/**
 * For cleanup queries that count days back from the database's clock (no
 * `now` parameter): this many days back reaches just past RETENTION_EPOCH,
 * so only rows dated before it qualify.
 */
export const daysBackToEpoch = () => Math.floor((Date.now() - RETENTION_EPOCH.getTime()) / DAY_MS) - 1;

// ---- Profile, plan and X ----------------------------------------------------------------

/** The plan a synthetic profile is on (profiles.plan; no Paddle subscription, no pricing change) */
export async function onPlan(profileId: string, plan: PlanId) {
  await db.update(s.profilesTable).set({ plan }).where(eq(s.profilesTable.id, profileId));
}

/** A user-typed X account (no OAuth): what onboarding stores */
export async function xAccount(profileId: string, handle = `synthetic${nextId().slice(-6)}`) {
  const [row] = await db.insert(s.socialAccountsTable).values({ profileId, platform: "x", platformUserId: nextId(), handle }).returning();
  return row;
}

/** A connected X account with fake, test-key-encrypted tokens. No X call is ever made with them. */
export async function xConnection(profileId: string, { status = "active" as "active" | "needs_reconnect" } = {}) {
  const account = await xAccount(profileId);
  const [row] = await db
    .insert(s.xConnectionsTable)
    .values({
      profileId,
      socialAccountId: account.id,
      xUserId: account.platformUserId,
      handle: account.handle,
      scopes: "tweet.read users.read offline.access",
      encryptedAccessToken: encryptToken(`fake-access-${randomUUID()}`),
      encryptedRefreshToken: encryptToken(`fake-refresh-${randomUUID()}`),
      accessTokenExpiresAt: new Date(Date.now() + 2 * HOUR),
      status,
    })
    .returning();
  return row;
}

/** An account on the watchlist (fake X user id) */
export async function watchSomeone(profileId: string) {
  const uid = nextId();
  const [row] = await db.insert(s.watchlistAccountsTable).values({ profileId, platform: "x", platformUserId: uid, handle: `acct${uid.slice(-6)}`, isActive: true }).returning();
  return row;
}

// ---- Discovery: conversations, leads, trends ---------------------------------------------

/** A conversation (opportunity) from a completed Scout run */
export async function opportunity(
  profileId: string,
  { score = 85, author = "founder", topic = "SaaS onboarding", content = "How do you find your first SaaS customers?", ageHours = 1 } = {},
) {
  const at = hoursAgo(ageHours);
  const [run] = await db.insert(s.scoutRunsTable).values({ profileId, status: "completed" }).returning();
  const [row] = await db
    .insert(s.opportunitiesTable)
    .values({ scoutRunId: run.id, profileId, platform: "x", platformPostId: nextId(), postUrl: `https://x.com/${author}/status/1`, authorHandle: author, content, score, topic, reason: "You've built this before.", createdAt: at, postedAt: at })
    .returning();
  return row;
}

/** A lead (CRM row) with a full score breakdown */
export async function lead(profileId: string, { score = 90, author = "buyer", content = `${PRIVATE_MARKER} POST TEXT looking for a tool` } = {}) {
  const [row] = await db
    .insert(s.leadsTable)
    .values({
      profileId,
      platform: "x",
      platformPostId: nextId(),
      authorPlatformUserId: nextId(),
      authorHandle: author,
      postUrl: `https://x.com/${author}/status/1`,
      content,
      postedAt: new Date(),
      intent: "high",
      score,
      scoreBreakdown: { icpFit: 25, intentStrength: 30, problemFit: 15, evidence: 9, recency: 5 },
      evidence: `${PRIVATE_MARKER} QUOTE`,
      reason: "They ask for a tool like yours.",
      suggestedAction: "Help first.",
    })
    .returning();
  return row;
}

/** A rising trend, last seen two hours ago */
export async function trend(profileId: string, label = "SaaS pricing pages", { opportunityScore = 70, saved = false } = {}) {
  const at = hoursAgo(2);
  const [row] = await db
    .insert(s.trendsTable)
    .values({
      profileId,
      key: label.toLowerCase(),
      label,
      terms: [],
      status: "rising",
      confidence: "medium",
      score: 50,
      relevance: 70,
      scoreBreakdown: { momentum: 10, relevance: 20, engagement: 5, sources: 5, freshness: 10 } as never,
      momentum: { windowHours: 72, current: 4, previous: 2, growthPct: 100, comparable: true },
      dailyCounts: [],
      postCount: 4,
      authorCount: 3,
      engagement: 40,
      representativeCandidateIds: [],
      firstPostAt: at,
      lastPostAt: at,
      opportunityScore,
      saved,
    })
    .returning();
  return row;
}

/** A competitor / peer the user selected (fake X user id, public counts only) */
export async function peer(profileId: string, handle = `peer${nextId().slice(-6)}`) {
  const [row] = await db
    .insert(s.growthPeersTable)
    .values({ profileId, platformUserId: nextId(), handle, bio: "Building SaaS in public", followers: 1200, following: 300, postCount: 800, source: "manual", lookedUpAt: new Date() })
    .returning();
  return row;
}

// ---- Content: drafts and the calendar ----------------------------------------------------

/** A draft; origin "scout" is what Home prepares, "studio" what the user wrote */
export async function draft(profileId: string, { origin = "scout" as "scout" | "studio", format = "post" as "post" | "thread", plannedAt = null as Date | null } = {}) {
  const [row] = await db
    .insert(s.contentDraftsTable)
    .values({
      profileId,
      title: "Prepared",
      goal: "build_authority",
      format,
      tone: "conversational",
      length: "medium",
      posts: format === "thread" ? ["Most founders look for customers in the wrong place.", "Here's where to look."] : ["Most founders look for customers in the wrong place."],
      topic: "first customers",
      origin,
      plannedAt,
      timeZone: plannedAt ? "UTC" : null,
    })
    .returning();
  return row;
}

/** A draft planned on the Content Calendar (planning only: nothing is posted) */
export const plannedDraft = (profileId: string, plannedAt = new Date(Date.now() + 24 * HOUR)) => draft(profileId, { origin: "studio", plannedAt });

// ---- Usage and budget --------------------------------------------------------------------

/** Recorded OpenAI usage (no call is made): what the budget checks sum */
export async function aiSpend(profileId: string, costMicros: number, { operation = "content_generation" as s.AiOperation, at = new Date() } = {}) {
  const [row] = await db
    .insert(s.aiUsageTable)
    .values({ profileId, operation, model: "test-model", inputTokens: 1000, cachedInputTokens: 0, outputTokens: 500, reasoningTokens: 0, costUsd: costMicros / 1e6, costMicros, createdAt: at })
    .returning();
  return row;
}

// ---- Autopilot, Scout Team and agent tasks -----------------------------------------------

/** An Autopilot plan for a goal, built (and by default activated) through the real service */
export async function autopilotPlan(profileId: string, { goal = "find_customers" as Parameters<typeof buildPlan>[1]["goal"], activate = true } = {}) {
  const profile = await getProfile(profileId);
  const built = await buildPlan(profile, { goal });
  assert.ok(built.ok, "the synthetic plan builds");
  if (activate) await planAction(profile, built.planId, "activate");
  return built.planId;
}

/** A running agent task as a request left it (started secondsAgo) */
export async function runningTask(profileId: string, planId: string, sourceKey: string, secondsAgo: number, type: "prepare_content" | "research_brief" = "prepare_content") {
  const at = new Date(Date.now() - secondsAgo * 1000);
  const [row] = await db
    .insert(s.agentTasksTable)
    .values({ profileId, type, role: type === "prepare_content" ? "writing" : "research", planId, sourceKey, requestId: randomUUID(), paid: type === "prepare_content", status: "running", startedAt: at, createdAt: at })
    .returning();
  return row;
}

/** An enabled automation (inserted directly: no plan limit applies) */
export async function automation(profileId: string, { trigger = "new_opportunity" as s.Automation["trigger"], enabled = true } = {}) {
  const [row] = await db.insert(s.automationsTable).values({ profileId, name: "Synthetic automation", trigger, actions: ["notify"], enabled }).returning();
  return row;
}

// ---- Ready-made users --------------------------------------------------------------------

/**
 * A synthetic user with a watched account, a lead, a conversation and a
 * trend, and (by default) an active Customer Discovery plan over them.
 */
export async function customerDiscoveryUser({ activate = true, leadAuthor = "buyer55" } = {}) {
  const me = await newProfile();
  await watchSomeone(me.id);
  const l = await lead(me.id, { author: leadAuthor });
  await opportunity(me.id, { topic: "SaaS pricing", author: "buyer", content: `${PRIVATE_MARKER} POST TEXT about pricing` });
  const t = await trend(me.id);
  const planId = await autopilotPlan(me.id, { activate });
  return { me, profile: await getProfile(me.id), planId, lead: l, trend: t };
}
