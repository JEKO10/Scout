import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import type { EngagementDecision } from "../lib/ai/schemas/brainEval";
import type {
  StoredGoalBrain,
  StoredInterestBrain,
  StoredVoiceBrain,
} from "../lib/ai/schemas/scoutBrain";
import type { AutomationAction, AutomationActionResult, AutomationConditions } from "../lib/automations/types";
import type { AgentBrief, AgentTaskStatus, AgentTaskType } from "../lib/autopilot/tasks";
import type { SpecialistRole } from "../lib/autopilot/team";
import type { AutopilotGoal, AutopilotPlanStatus, AutopilotStep, AutopilotTemplate } from "../lib/autopilot/types";
import { PLAN_IDS, type UsageLimits } from "../lib/billing/plans";
import type { ContentReview, IdeaSuggestion } from "../lib/content/types";
import type { BeforeDecision } from "../lib/inbox/speed";
import type { DeclineReason, InboxDecision, InboxItemType, RevisionKind } from "../lib/inbox/types";
import type { LeadProfile, LeadScoreBreakdown } from "../lib/leads/types";
import type { LearningPause } from "../lib/personalization/pauses";
import { REPLY_STYLES } from "../lib/replies/styles";
import type { LearningProfile } from "../lib/scout/learning";
import type { PrefilterReason } from "../lib/scout/prefilter";
import type { ReplyPreferences } from "../lib/scout/replyPreferences";
import { OPPORTUNITY_SENSITIVITIES } from "../lib/scout/sensitivity";
import type {
  CandidateFilterReason,
  OpportunityScoreBreakdown,
  ScoutRunStats,
  XScanCursor,
} from "../lib/scout/types";
import type { StrategyContent, StrategyEvidence } from "../lib/strategy/types";
import type {
  DailyCount,
  TrendInsight,
  TrendMomentum,
  TrendOpportunityBreakdown,
  TrendScoreBreakdown,
  TrendTiming,
} from "../lib/trends/types";

const timestamps = {
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

export const platformEnum = pgEnum("platform", [
  "x",
  "linkedin",
  "threads",
  "bluesky",
]);

export const scoutRunStatusEnum = pgEnum("scout_run_status", [
  "pending",
  "running",
  "completed",
  "failed",
]);

export const opportunityStatusEnum = pgEnum("opportunity_status", [
  "new",
  "saved",
  "dismissed",
  // Self-reported: the user said (or, before Day 21, copied) they replied
  "replied",
  // Day 21: X's reply composer was opened from Scout; publication unconfirmed
  "reply_opened",
]);

// Reply styles (lib/replies/styles.ts); new ones are appended, never reordered
export const replyVariantEnum = pgEnum("reply_variant", REPLY_STYLES);

export const planEnum = pgEnum("plan", PLAN_IDS);

/** Who started a run: the Run Scout button or the Day 18 scheduler */
export const runTriggerEnum = pgEnum("run_trigger", ["manual", "auto"]);

export const opportunitySensitivityEnum = pgEnum(
  "opportunity_sensitivity",
  OPPORTUNITY_SENSITIVITIES,
);

export const replyStatusEnum = pgEnum("reply_status", [
  "draft",
  "approved",
  "posted",
  "discarded",
]);

export const profilesTable = pgTable("profiles", {
  id: uuid().primaryKey().defaultRandom(),
  // References the Neon Auth user (neon_auth.user.id)
  userId: text().notNull().unique(),
  displayName: text(),
  xHandle: text(),
  occupation: text(),
  bio: text(),
  targetAudience: text(),
  primaryGoal: text(),
  knownFor: text(),
  // Day 14 guided onboarding (cold start)
  topics: text(),
  avoidTopics: text(),
  voiceDescription: text(),

  voiceBrain: jsonb().$type<StoredVoiceBrain>(),
  interestBrain: jsonb().$type<StoredInterestBrain>(),
  goalBrain: jsonb().$type<StoredGoalBrain>(),
  // Day 13: conclusions from repeated behavior; null until first learned
  learningProfile: jsonb().$type<LearningProfile>(),
  // What the user wants to reply to, and what not. Written by the user, kept
  // apart from the Brain: a Brain rebuild never touches it. Null: none yet.
  replyPreferences: jsonb().$type<ReplyPreferences>(),
  // Standing rules the user wrote for every reply, e.g. "never start with 'Exactly'"
  replyRules: text().array().notNull().default(sql`'{}'::text[]`),
  // How many opportunities they want; sets the score a post needs to surface
  opportunitySensitivity: opportunitySensitivityEnum().notNull().default("balanced"),
  // Usage limits come from the plan (lib/billing/plans.ts); overrides are per user
  plan: planEnum().notNull().default("free"),
  usageLimitOverrides: jsonb().$type<Partial<UsageLimits>>(),
  // Day 18 Automatic Scout: off until the user turns it on
  autoScanEnabled: boolean().notNull().default(false),
  /** One of the plan's intervals; null: the plan's default */
  autoScanIntervalMinutes: integer(),
  /** When the scheduler should scan next; null while off */
  nextScanAt: timestamp({ withTimezone: true }),
  lastAutoScanAt: timestamp({ withTimezone: true }),

  onboardingCompleted: boolean().notNull().default(false),
  // Day 27 Lead Scout: the user's ideal customer profile; null until set up
  leadProfile: jsonb().$type<LeadProfile>(),
  // Day 38 Approval Inbox
  /** Opt-in: Scout may use the writing budget to prepare drafts on its own (off by default) */
  autoPrepareEnabled: boolean().notNull().default(false),
  /** The scheduler's last preparation for this profile (claim + spacing) */
  inboxPreparedAt: timestamp({ withTimezone: true }),
  /** Learning ignores signals from before this (the user reset what Scout learned; Day 50: all learning, not only the Inbox) */
  inboxLearningResetAt: timestamp({ withTimezone: true }),
  // Day 50 Personalization 2.0
  /** Off: Scout neither uses nor updates what it learned from behavior (explicit rules still apply) */
  personalizationEnabled: boolean().notNull().default(true),
  /** Learned conclusions the user removed ("that's wrong"): never learned again until a reset */
  learnedRejectedKeys: text().array().notNull().default(sql`'{}'::text[]`),
  /** Periods personalization was off: what happened then is never learned from, also after it's back on */
  learningPauses: jsonb().$type<LearningPause[]>().notNull().default(sql`'[]'::jsonb`),
  /** Day 40.1: the user asked to delete their account; nothing is processed for it any more */
  deletionRequestedAt: timestamp({ withTimezone: true }),
  ...timestamps,
});

// The user's own connected accounts
export const socialAccountsTable = pgTable(
  "social_accounts",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    platform: platformEnum().notNull(),
    platformUserId: text().notNull(),
    handle: text().notNull(),
    displayName: text(),
    avatarUrl: text(),
    lastSyncedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [unique().on(t.profileId, t.platform, t.platformUserId)],
);

export const postsTable = pgTable(
  "posts",
  {
    id: uuid().primaryKey().defaultRandom(),
    socialAccountId: uuid()
      .notNull()
      .references(() => socialAccountsTable.id, { onDelete: "cascade" }),
    platformPostId: text().notNull(),
    content: text().notNull(),
    url: text(),
    metrics: jsonb().$type<PostMetrics>(),
    publishedAt: timestamp({ withTimezone: true }).notNull(),
    // Day 33 Growth Intelligence
    /** post / reply / quote; null: not known (stored before Day 33) */
    kind: text().$type<"post" | "reply" | "quote">(),
    /** Replies only: the post replied to */
    replyToPostId: text(),
    /** Where the metrics came from: X's API for this account, or the user's CSV export */
    metricsSource: text().$type<"x_api" | "csv_import">(),
    /** When those metrics were read; they are lifetime totals up to then */
    metricsFetchedAt: timestamp({ withTimezone: true }),
    /** X no longer returned it (deleted or hidden); left out of analytics */
    unavailableAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    // Per account, not global: two Scout profiles can hold the same X post
    unique().on(t.socialAccountId, t.platformPostId),
    index().on(t.socialAccountId, t.publishedAt.desc()),
  ],
);

/**
 * Lifetime totals for one post as X reports them (public_metrics).
 * `reposts` = reposts + quotes (kept that way since Day 1); `quotes` and
 * `bookmarks` exist only on posts read from Day 33 on.
 */
export type PostMetrics = {
  likes?: number;
  replies?: number;
  reposts?: number;
  quotes?: number;
  bookmarks?: number;
  impressions?: number;
};

// Other people's accounts the user wants to monitor
export const watchlistAccountsTable = pgTable(
  "watchlist_accounts",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    platform: platformEnum().notNull(),
    platformUserId: text().notNull(),
    handle: text().notNull(),
    displayName: text(),
    avatarUrl: text(),
    notes: text(),
    isActive: boolean().notNull().default(true),
    lastScannedAt: timestamp({ withTimezone: true }),
    // Deprecated (Day 17): the cursor lives on x_accounts, shared by all
    // watchers. Kept as the starting point when an x_accounts row is created.
    xCursor: jsonb().$type<XScanCursor>(),
    ...timestamps,
  },
  (t) => [
    unique().on(t.profileId, t.platform, t.platformUserId),
    index().on(t.profileId, t.isActive),
  ],
);

export const scoutRunsTable = pgTable(
  "scout_runs",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    status: scoutRunStatusEnum().notNull().default("pending"),
    trigger: runTriggerEnum().notNull().default("manual"),
    opportunitiesFound: integer().notNull().default(0),
    error: text(),
    stats: jsonb().$type<ScoutRunStats>(),
    startedAt: timestamp({ withTimezone: true }),
    completedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index().on(t.profileId, t.createdAt.desc()),
    index().on(t.status),
    // At most one active run per profile, even with double clicks or two tabs
    uniqueIndex("scout_runs_one_active_per_profile")
      .on(t.profileId)
      .where(sql`${t.status} in ('pending', 'running')`),
  ],
);

export const opportunitiesTable = pgTable(
  "opportunities",
  {
    id: uuid().primaryKey().defaultRandom(),
    scoutRunId: uuid()
      .notNull()
      .references(() => scoutRunsTable.id, { onDelete: "cascade" }),
    // Denormalized from scoutRun so the feed can be queried without a join
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    platform: platformEnum().notNull(),
    platformPostId: text().notNull(),
    /**
     * Day 40.1 X content compliance: when the post's text (and anything quoting
     * it) was removed from Scout: deleted, protected or suspended on X, a
     * removal request, or past Scout's retention. The post ID and link stay.
     */
    contentRemovedAt: timestamp({ withTimezone: true }),
    contentRemovedReason: text().$type<"deleted" | "protected" | "suspended" | "deactivated" | "edited" | "request" | "retention">(),
    postUrl: text(),
    authorPlatformUserId: text(),
    authorHandle: text(),
    content: text().notNull(),
    score: real(),
    scoreBreakdown: jsonb().$type<OpportunityScoreBreakdown>(),
    // Why this user should join the conversation
    reason: text(),
    // What this user specifically has to add
    suggestedAngle: text(),
    // What the post is about, named after a Scout Brain topic when one fits
    topic: text(),
    // Day 26 source: the Smart Discovery topic that found it (null: the watchlist)
    discoveryTopicId: uuid().references((): AnyPgColumn => discoveryTopicsTable.id, {
      onDelete: "set null",
    }),
    status: opportunityStatusEnum().notNull().default("new"),
    postedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    // Same post never surfaces twice for one profile
    unique().on(t.profileId, t.platform, t.platformPostId),
    index().on(t.scoutRunId),
    index().on(t.profileId, t.status, t.score.desc()),
    index().on(t.profileId, t.createdAt.desc()),
  ],
);

export const repliesTable = pgTable(
  "replies",
  {
    id: uuid().primaryKey().defaultRandom(),
    opportunityId: uuid()
      .notNull()
      .references(() => opportunitiesTable.id, { onDelete: "cascade" }),
    variant: replyVariantEnum().notNull(),
    // What the AI wrote, never changed; Day 12 learns from content vs this
    originalContent: text().notNull(),
    // What the user kept, after any edits
    content: text().notNull(),
    // draft → approved when copied; discarded when regenerated over
    status: replyStatusEnum().notNull().default("draft"),
    // What the user asked to change when regenerating ("shorter"); null otherwise
    instruction: text(),
    platformReplyId: text(),
    postedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index().on(t.opportunityId, t.createdAt.desc()),
    index().on(t.status),
  ],
);

// ---------------------------------------------------------------------------
// Day 6 Brain eval: hand-picked posts by other people, rated by the user.
// ---------------------------------------------------------------------------

export const evalCaseCategoryEnum = pgEnum("eval_case_category", [
  "very_relevant",
  "somewhat_relevant",
  "knows_little_to_add",
  "irrelevant",
]);

export const evalCasesTable = pgTable(
  "eval_cases",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    authorHandle: text().notNull(),
    content: text().notNull(),
    // The user's own expectation; never shown to the model
    category: evalCaseCategoryEnum().notNull(),
    ...timestamps,
  },
  (t) => [index().on(t.profileId, t.createdAt)],
);

export const evalRunsTable = pgTable(
  "eval_runs",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    // Which Scout Brain version was evaluated
    brainAnalyzedAt: timestamp({ withTimezone: true }).notNull(),
    model: text().notNull(),
    ...timestamps,
  },
  (t) => [index().on(t.profileId, t.createdAt.desc())],
);

export const evalResultsTable = pgTable(
  "eval_results",
  {
    id: uuid().primaryKey().defaultRandom(),
    runId: uuid()
      .notNull()
      .references(() => evalRunsTable.id, { onDelete: "cascade" }),
    caseId: uuid()
      .notNull()
      .references(() => evalCasesTable.id, { onDelete: "cascade" }),
    decision: jsonb().$type<EngagementDecision>().notNull(),
    reply: text().notNull(),
    // The user's old posts given to the model as voice examples
    contextPostIds: jsonb().$type<string[]>().notNull(),

    // User ratings; null until rated
    voiceScore: integer(),
    wouldPost: boolean(),
    tooGeneric: boolean(),
    decisionCorrect: boolean(),
    notes: text(),
    ratedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [unique().on(t.runId, t.caseId)],
);

// ---------------------------------------------------------------------------
// Day 8 scan pipeline
// ---------------------------------------------------------------------------

export const postKindEnum = pgEnum("post_kind", ["post", "reply", "quote", "repost"]);

export const candidateLabelEnum = pgEnum("candidate_label", ["yes", "maybe", "no"]);

/** "Did we miss this?": the user's verdict on a post Scout didn't surface */
export const MISS_RATINGS = ["strong", "acceptable", "weak", "not_for_me"] as const;
export const missRatingEnum = pgEnum("miss_rating", MISS_RATINGS);
/** Why it was shown: near the threshold, or a random lower-scored post (unbiased sample) */
export const missSampleEnum = pgEnum("miss_sample", ["near_threshold", "random_low"]);

/** Posts of other people imported from exports; a post source next to the X API. */
export const importedPostsTable = pgTable(
  "imported_posts",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    platform: platformEnum().notNull(),
    platformPostId: text().notNull(),
    authorHandle: text().notNull(),
    content: text().notNull(),
    url: text().notNull(),
    kind: postKindEnum().notNull(),
    metrics: jsonb().$type<{
      likes?: number;
      replies?: number;
      reposts?: number;
      impressions?: number;
    }>(),
    postedAt: timestamp({ withTimezone: true }).notNull(),
    ...timestamps,
  },
  (t) => [
    unique().on(t.profileId, t.platform, t.platformPostId),
    index().on(t.profileId, t.platform, t.authorHandle),
  ],
);

/** Valid posts from a scan, waiting for the Day 9 Opportunity Engine. */
export const scoutCandidatesTable = pgTable(
  "scout_candidates",
  {
    id: uuid().primaryKey().defaultRandom(),
    runId: uuid()
      .notNull()
      .references(() => scoutRunsTable.id, { onDelete: "cascade" }),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    watchlistAccountId: uuid().references(() => watchlistAccountsTable.id, {
      onDelete: "set null",
    }),
    // Day 26: found by a Smart Discovery topic's search (null: the watchlist)
    discoveryTopicId: uuid().references((): AnyPgColumn => discoveryTopicsTable.id, {
      onDelete: "set null",
    }),
    platform: platformEnum().notNull(),
    platformPostId: text().notNull(),
    /**
     * Day 40.1 X content compliance: when the post's text (and anything quoting
     * it) was removed from Scout: deleted, protected or suspended on X, a
     * removal request, or past Scout's retention. The post ID and link stay.
     */
    contentRemovedAt: timestamp({ withTimezone: true }),
    contentRemovedReason: text().$type<"deleted" | "protected" | "suspended" | "deactivated" | "edited" | "request" | "retention">(),
    authorPlatformUserId: text(),
    authorHandle: text().notNull(),
    content: text().notNull(),
    /**
     * Day 90: posts this one replies to or quotes, as in x_posts. `content` can
     * hold a quoted post's words, and this row outlives the shared copy: when
     * the quoted post is removed, this is how its words are found (here, and in
     * the opportunity and lead of the same post). Empty before Day 90.
     */
    referencedPostIds: text().array().notNull().default(sql`'{}'::text[]`),
    url: text().notNull(),
    kind: postKindEnum().notNull(),
    metrics: jsonb().$type<{
      likes?: number;
      replies?: number;
      reposts?: number;
      impressions?: number;
    }>(),
    postedAt: timestamp({ withTimezone: true }).notNull(),
    // Which post source delivered it, e.g. "x_api" or "import"
    source: text().notNull(),
    // Day 17: a delivered post the filters turned down (reply, too old…).
    // Kept so it's never delivered, charged or evaluated again; never scored.
    // Day 20: or the scoring pre-filter's reason (lib/scout/prefilter.ts)
    rejectedReason: text().$type<CandidateFilterReason | PrefilterReason>(),

    // Day 9 scoring, kept for every candidate (not only surfaced ones) so the
    // threshold can be tuned on real data. Null until scored.
    score: integer(),
    scoreBreakdown: jsonb().$type<OpportunityScoreBreakdown>(),
    shouldEngage: boolean(),
    reason: text(),
    suggestedAngle: text(),
    topic: text(),
    scoredAt: timestamp({ withTimezone: true }),

    // The user's own blind judgment, compared with Scout's score in the
    // ranking check. Null until labeled.
    userLabel: candidateLabelEnum(),
    labeledAt: timestamp({ withTimezone: true }),

    // Day 21 "Did we miss this?": a rating of a post Scout didn't surface,
    // kept apart from userLabel. Null until rated.
    missRating: missRatingEnum(),
    missSample: missSampleEnum(),
    missRatedAt: timestamp({ withTimezone: true }),
    // Day 27: checked for buying intent (a lead or not): never checked twice
    leadCheckedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    // A post becomes a candidate once per profile: later scans skip it
    unique().on(t.profileId, t.platform, t.platformPostId),
    index().on(t.runId),
    index().on(t.profileId, t.scoredAt),
    // Day 86: the cleanup on every scheduler tick looks for old filtered-out posts only
    index("scout_candidates_rejected_posted_at_index")
      .on(t.postedAt)
      .where(sql`${t.rejectedReason} is not null`),
  ],
);

// ---------------------------------------------------------------------------
// Day 14 cold start: the user's own writing, before they have any X history
// ---------------------------------------------------------------------------

// onboarding: calibration replies; opinion: takes the user wrote down later
export const voiceSampleSourceEnum = pgEnum("voice_sample_source", ["onboarding", "opinion"]);

export const voiceSamplesTable = pgTable(
  "voice_samples",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    promptPost: text().notNull(),
    userReply: text().notNull(),
    source: voiceSampleSourceEnum().notNull().default("onboarding"),
    ...timestamps,
  },
  (t) => [index().on(t.profileId, t.createdAt)],
);

export type Profile = typeof profilesTable.$inferSelect;
export type NewProfile = typeof profilesTable.$inferInsert;
export type SocialAccount = typeof socialAccountsTable.$inferSelect;
export type NewSocialAccount = typeof socialAccountsTable.$inferInsert;
export type Post = typeof postsTable.$inferSelect;
export type NewPost = typeof postsTable.$inferInsert;
export type WatchlistAccount = typeof watchlistAccountsTable.$inferSelect;
export type NewWatchlistAccount = typeof watchlistAccountsTable.$inferInsert;
export type ScoutRun = typeof scoutRunsTable.$inferSelect;
export type NewScoutRun = typeof scoutRunsTable.$inferInsert;
export type Opportunity = typeof opportunitiesTable.$inferSelect;
export type NewOpportunity = typeof opportunitiesTable.$inferInsert;
export type Reply = typeof repliesTable.$inferSelect;
export type NewReply = typeof repliesTable.$inferInsert;
export type EvalCase = typeof evalCasesTable.$inferSelect;
export type EvalRun = typeof evalRunsTable.$inferSelect;
export type EvalResult = typeof evalResultsTable.$inferSelect;
export type ImportedPost = typeof importedPostsTable.$inferSelect;
export type ScoutCandidate = typeof scoutCandidatesTable.$inferSelect;
export type VoiceSample = typeof voiceSamplesTable.$inferSelect;

// X API usage per UTC day, across all of Scout (one token, one credit balance).
// Request counts estimate usage; they are not X's billing.
export const xApiUsageTable = pgTable("x_api_usage", {
  day: date({ mode: "string" }).primaryKey(),
  /** Attempted requests, including failed ones and retries */
  requests: integer().notNull().default(0),
  failedRequests: integer().notNull().default(0),
  retriedRequests: integer().notNull().default(0),
  postsReturned: integer().notNull().default(0),
  postsAccepted: integer().notNull().default(0),
  runsCompleted: integer().notNull().default(0),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export type XApiUsage = typeof xApiUsageTable.$inferSelect;

export const aiOperationEnum = pgEnum("ai_operation", [
  "opportunity_scoring",
  "reply_generation",
  "brain_creation",
  "memory_learning",
  "brain_eval",
  // Day 26: search terms suggested for a Smart Discovery topic
  "discovery_keywords",
  // Day 27 Lead Scout: an ideal customer profile drafted from the Brain, and buying-intent checks
  "lead_icp",
  "lead_classification",
  // Day 30: an AI explanation and content ideas for one trend, on request
  "trend_insight",
  // Day 31 Content Studio (paid from the writing budget, like replies)
  "content_ideas",
  "content_generation",
  "content_review",
  // Day 34 Growth Strategist: one weekly strategy (paid from the scoring budget)
  "growth_strategy",
]);

// One row per OpenAI call: actual token usage from the API, and the cost
// estimated from lib/ai/pricing.ts at the time of the call.
export const aiUsageTable = pgTable(
  "ai_usage",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    // Set for calls made during a Scout run (opportunity scoring)
    scoutRunId: uuid().references(() => scoutRunsTable.id, { onDelete: "set null" }),
    operation: aiOperationEnum().notNull(),
    /** As the API reports it, e.g. "gpt-5.5-2026-04-23" */
    model: text().notNull(),
    /** All input tokens, cached ones included */
    inputTokens: integer().notNull(),
    cachedInputTokens: integer().notNull(),
    /** All output tokens, reasoning ones included */
    outputTokens: integer().notNull(),
    reasoningTokens: integer().notNull(),
    /** Null when the model has no configured price */
    costUsd: doublePrecision(),
    /**
     * Day 47.1: the same estimate in integer micro-USD (1e-6 USD), what sums
     * and limits use. Backfilled as round(costUsd * 1e6); costUsd is kept for
     * rollback and written alongside.
     */
    costMicros: bigint({ mode: "number" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.profileId, t.createdAt.desc()), index().on(t.scoutRunId)],
);

export type AiUsage = typeof aiUsageTable.$inferSelect;
export type AiOperation = (typeof aiOperationEnum.enumValues)[number];

// ---------------------------------------------------------------------------
// Day 17: shared X fetching. An X account's posts are fetched once and cached
// for every Scout user who watches it; what each user does with them (scoring,
// opportunities, replies) stays per user in scout_candidates and beyond.
// ---------------------------------------------------------------------------

export const xFetchStatusEnum = pgEnum("x_fetch_status", ["ok", "failed"]);

/** One row per X account anyone watches; the shared fetch state. */
export const xAccountsTable = pgTable("x_accounts", {
  platformUserId: text().primaryKey(),
  handle: text().notNull(),
  /** Where the shared timeline read stopped; moves only after posts are cached */
  cursor: jsonb().$type<XScanCursor>(),
  lastFetchedAt: timestamp({ withTimezone: true }),
  lastFetchStatus: xFetchStatusEnum(),
  lastFetchError: text(),
  // Database lock so serverless instances don't fetch the same account twice;
  // an expired lock can be taken over
  fetchLockToken: uuid(),
  fetchLockedUntil: timestamp({ withTimezone: true }),
  ...timestamps,
});

/** Global cache of fetched X posts, one row per post. */
export const xPostsTable = pgTable(
  "x_posts",
  {
    platformPostId: text().primaryKey(),
    authorPlatformUserId: text()
      .notNull()
      .references(() => xAccountsTable.platformUserId, { onDelete: "cascade" }),
    authorHandle: text().notNull(),
    /** The author's own text, without any quoted post */
    content: text().notNull(),
    url: text().notNull(),
    kind: postKindEnum().notNull(),
    /** Posts this one replies to, quotes or reposts */
    referencedPostIds: text().array().notNull().default(sql`'{}'::text[]`),
    /** Quotes: the quoted post's text when X returned it in the same response */
    quotedContent: text(),
    metrics: jsonb().$type<{
      likes?: number;
      replies?: number;
      reposts?: number;
      impressions?: number;
    }>(),
    postedAt: timestamp({ withTimezone: true }).notNull(),
    /** When Scout first cached it */
    fetchedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /**
     * Day 62.5: when `metrics` were read from X (the successful response that
     * carried them), written with them. Null: cached before Day 62.5, the read
     * time is unknown (`fetchedAt` is only a lower bound).
     */
    metricsFetchedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.authorPlatformUserId, t.postedAt.desc())],
);

/**
 * Day 72: X's answer to "who is @handle", shared by everyone who asks within
 * a day (each lookup is billed). Public profile data only, and never who
 * asked. Found accounts only; rows past their day are deleted hourly.
 */
export const xHandleCacheTable = pgTable(
  "x_handle_cache",
  {
    /** As asked, lowercase */
    handle: text().primaryKey(),
    platformUserId: text().notNull(),
    /** As X writes it */
    canonicalHandle: text().notNull(),
    displayName: text(),
    avatarUrl: text(),
    /** When X answered */
    fetchedAt: timestamp({ withTimezone: true }).notNull(),
  },
  // Removing an author's content finds their row by user ID
  (t) => [index().on(t.platformUserId), index().on(t.fetchedAt)],
);

export type XAccount = typeof xAccountsTable.$inferSelect;
export type XPost = typeof xPostsTable.$inferSelect;

// ---------------------------------------------------------------------------
// Day 18: Automatic Scout. A durable job per scheduled scan, so any number of
// instances can share the work, retries survive restarts and every skipped or
// failed scan leaves a record.
// ---------------------------------------------------------------------------

export const scanJobStatusEnum = pgEnum("scan_job_status", [
  "pending",
  "running",
  "completed",
  "failed",
  "skipped",
]);

export const scanJobsTable = pgTable(
  "scan_jobs",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    status: scanJobStatusEnum().notNull().default("pending"),
    /** Why it was skipped, e.g. "budget_x_reads", "run_limit", "scan_running" */
    skipReason: text(),
    /** Runs attempted so far; failed attempts retry with backoff */
    attempts: integer().notNull().default(0),
    /** Not claimed before this moment (backoff after a failure) */
    runAfter: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** The worker running it, and until when its claim holds */
    lockedBy: text(),
    lockedUntil: timestamp({ withTimezone: true }),
    startedAt: timestamp({ withTimezone: true }),
    finishedAt: timestamp({ withTimezone: true }),
    durationMs: integer(),
    scoutRunId: uuid().references(() => scoutRunsTable.id, { onDelete: "set null" }),
    /** Watched accounts whose shared fetch another worker held (skipped this time) */
    busyAccounts: integer().notNull().default(0),
    error: text(),
    ...timestamps,
  },
  (t) => [
    // At most one open job per profile, whatever the number of schedulers
    uniqueIndex("scan_jobs_one_open_per_profile")
      .on(t.profileId)
      .where(sql`${t.status} in ('pending', 'running')`),
    index().on(t.status, t.runAfter),
    index().on(t.profileId, t.createdAt.desc()),
  ],
);

export type ScanJob = typeof scanJobsTable.$inferSelect;

// ---------------------------------------------------------------------------
// Day 21: Reply on X. The user posts in X's own composer (Web Intent); Scout
// records that it opened it, with the final text. Never proof of publication.
// ---------------------------------------------------------------------------

export const replyIntentSourceEnum = pgEnum("reply_intent_source", ["x_web_intent", "clipboard"]);

export const replyIntentStatusEnum = pgEnum("reply_intent_status", [
  /** Composer opened (or text copied); unconfirmed */
  "opened",
  /** The user said they posted it: self-reported, not verified */
  "confirmed",
  /** The user put the opportunity back in their feed */
  "returned",
]);

export const replyIntentsTable = pgTable(
  "reply_intents",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    opportunityId: uuid()
      .notNull()
      .references(() => opportunitiesTable.id, { onDelete: "cascade" }),
    /** The draft it started from; null if written from scratch */
    replyId: uuid().references(() => repliesTable.id, { onDelete: "set null" }),
    /** The original X post replied to */
    platformPostId: text().notNull(),
    /** The final text handed to X, after the user's edits */
    text: text().notNull(),
    /** True when the text differs from the AI draft it started from */
    edited: boolean().notNull().default(false),
    source: replyIntentSourceEnum().notNull(),
    status: replyIntentStatusEnum().notNull().default("opened"),
    /** The opportunity's status before, restored by "Return to opportunities" */
    previousStatus: opportunityStatusEnum().notNull(),
    /** Repeated clicks update this row instead of adding history */
    openCount: integer().notNull().default(1),
    openedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    confirmedAt: timestamp({ withTimezone: true }),
    returnedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    // One history entry per opportunity, however often the composer is opened
    unique().on(t.opportunityId),
    index().on(t.profileId, t.openedAt.desc()),
  ],
);

export type ReplyIntent = typeof replyIntentsTable.$inferSelect;

// ---------------------------------------------------------------------------
// Day 19: Smart notifications. A notification is one strong opportunity from
// an automatic scan (the in-app history); each channel it goes out on is a
// delivery: a durable job with its own status, retries and claim.
// ---------------------------------------------------------------------------

/** Channels a notification can be delivered on; new ones are appended */
export const notificationChannelEnum = pgEnum("notification_channel", ["slack"]);

export const notificationDeliveryStatusEnum = pgEnum("notification_delivery_status", [
  "pending",
  "sending",
  "sent",
  "failed",
  /** Never sent on purpose: quiet hours, daily limit, alerts off */
  "suppressed",
]);

export const slackConnectionStatusEnum = pgEnum("slack_connection_status", [
  "active",
  /** Token revoked, app uninstalled or a scope missing: connect again */
  "needs_reconnect",
  /** Channel deleted, archived or the bot was removed: pick another */
  "channel_unavailable",
]);

/** One Slack workspace per Scout user. The bot token is stored encrypted. */
export const slackConnectionsTable = pgTable("slack_connections", {
  id: uuid().primaryKey().defaultRandom(),
  profileId: uuid()
    .notNull()
    .unique()
    .references(() => profilesTable.id, { onDelete: "cascade" }),
  teamId: text().notNull(),
  teamName: text().notNull(),
  botUserId: text(),
  scopes: text().notNull(),
  /** AES-256-GCM (lib/crypto/tokens.ts); never sent to the browser */
  encryptedBotToken: text().notNull(),
  /** Null until the user picks a channel and Scout verifies it can post there */
  channelId: text(),
  channelName: text(),
  status: slackConnectionStatusEnum().notNull().default("active"),
  lastError: text(),
  ...timestamps,
});

export type SlackConnection = typeof slackConnectionsTable.$inferSelect;

/** Notification preferences; a missing row means the defaults (alerts off). */
export const notificationSettingsTable = pgTable("notification_settings", {
  profileId: uuid()
    .primaryKey()
    .references(() => profilesTable.id, { onDelete: "cascade" }),
  slackEnabled: boolean().notNull().default(false),
  minScore: integer().notNull().default(80),
  maxPerDay: integer().notNull().default(5),
  /** Local hours 0–23; both null: no quiet hours. Start > end spans midnight. */
  quietHoursStart: integer(),
  quietHoursEnd: integer(),
  /** IANA name; quiet hours and the daily limit use this day */
  timezone: text().notNull().default("UTC"),
  ...timestamps,
});

export type NotificationSettings = typeof notificationSettingsTable.$inferSelect;

export const notificationsTable = pgTable(
  "notifications",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    opportunityId: uuid()
      .notNull()
      .references(() => opportunitiesTable.id, { onDelete: "cascade" }),
    readAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One notification per opportunity, however often it is queued
    unique().on(t.opportunityId),
    index().on(t.profileId, t.createdAt.desc()),
  ],
);

export type Notification = typeof notificationsTable.$inferSelect;

export const notificationDeliveriesTable = pgTable(
  "notification_deliveries",
  {
    id: uuid().primaryKey().defaultRandom(),
    notificationId: uuid()
      .notNull()
      .references(() => notificationsTable.id, { onDelete: "cascade" }),
    // Denormalized for per-user queries and the daily limit
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    channel: notificationChannelEnum().notNull(),
    status: notificationDeliveryStatusEnum().notNull().default("pending"),
    /** Why it was suppressed or failed for good, e.g. "quiet_hours", "token_revoked" */
    reason: text(),
    /** The user's local day it counts toward the daily limit */
    day: date({ mode: "string" }).notNull(),
    attempts: integer().notNull().default(0),
    runAfter: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lockedBy: text(),
    lockedUntil: timestamp({ withTimezone: true }),
    /** Slack message ts */
    providerMessageId: text(),
    error: text(),
    sentAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    // At most one delivery per notification and channel: no duplicate alerts
    unique().on(t.notificationId, t.channel),
    index().on(t.status, t.runAfter),
    index().on(t.profileId, t.createdAt.desc()),
  ],
);

export type NotificationDelivery = typeof notificationDeliveriesTable.$inferSelect;

/**
 * Alerts reserved per user, channel and local day. One conditional upsert
 * reserves a slot, so concurrent workers can't exceed the daily limit.
 */
export const notificationDailyCountsTable = pgTable(
  "notification_daily_counts",
  {
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    channel: notificationChannelEnum().notNull(),
    day: date({ mode: "string" }).notNull(),
    count: integer().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.profileId, t.channel, t.day] })],
);

/**
 * Day 23: a Paddle subscription and the plan it grants. Written only from
 * verified webhooks; profiles.plan is derived from it.
 */
export const billingSubscriptionsTable = pgTable(
  "billing_subscriptions",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    paddleSubscriptionId: text().notNull().unique(),
    paddleCustomerId: text().notNull(),
    /** Paddle's status: active, trialing, past_due, paused, canceled */
    status: text().notNull(),
    priceId: text(),
    /** The plan this subscription's price buys; null for an unknown price */
    plan: planEnum(),
    /** Recurring price in the currency charged, minor units, as Paddle reports it */
    unitPrice: jsonb().$type<{ amount: string; currencyCode: string } | null>(),
    currentPeriodEndsAt: timestamp({ withTimezone: true }),
    /** e.g. a cancellation at the end of the period */
    scheduledChange: jsonb().$type<{ action: string; effectiveAt: string } | null>(),
    /** When Paddle last changed the subscription (its updated_at): older states never overwrite newer */
    lastEventAt: timestamp({ withTimezone: true }).notNull(),
    ...timestamps,
  },
  (t) => [
    index().on(t.profileId),
    // One subscription granting access per user: a second is canceled, never stacked
    uniqueIndex("billing_subscriptions_one_active_per_profile")
      .on(t.profileId)
      .where(sql`${t.status} in ('active', 'trialing', 'past_due')`),
  ],
);

export type BillingSubscription = typeof billingSubscriptionsTable.$inferSelect;

/** Every Paddle webhook event handled once: retries and replays are no-ops */
export const paddleWebhookEventsTable = pgTable("paddle_webhook_events", {
  eventId: text().primaryKey(),
  eventType: text().notNull(),
  occurredAt: timestamp({ withTimezone: true }).notNull(),
  profileId: uuid().references(() => profilesTable.id, { onDelete: "set null" }),
  /** applied, stale (older than what's stored), unmatched (no Scout user), ignored */
  outcome: text().notNull(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/**
 * Day 24 launch analytics: product events, first-party, no third-party
 * tracker. Only an event name, an optional profile, and a few non-sensitive
 * properties (e.g. the plan) — never post or reply text, Brain details,
 * emails or IP addresses. Milestones ("once") are recorded at most once per
 * profile.
 */
export const analyticsEventsTable = pgTable(
  "analytics_events",
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    profileId: uuid().references(() => profilesTable.id, { onDelete: "set null" }),
    /** A per-profile milestone: the first time only */
    once: boolean().notNull().default(false),
    props: jsonb().$type<Record<string, string | number | boolean>>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index().on(t.name, t.createdAt.desc()),
    uniqueIndex("analytics_events_once_per_profile").on(t.name, t.profileId).where(sql`${t.once}`),
  ],
);

export const feedbackCategoryEnum = pgEnum("feedback_category", ["bug", "feature", "general"]);

/** Day 25 beta feedback: what users send from the "Feedback" button */
export const feedbackTable = pgTable(
  "feedback",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    category: feedbackCategoryEnum().notNull(),
    /** Optional, up to 2,000 characters */
    message: text(),
    /** The app page it was sent from, e.g. /dashboard (path only, no query) */
    path: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.profileId, t.createdAt.desc()), index().on(t.createdAt.desc())],
);

export type Feedback = typeof feedbackTable.$inferSelect;

/**
 * Day 26 Smart Discovery: what a user wants Scout to search X for. Searched
 * during the user's scans (same budget, same scoring); never right after
 * creation.
 */
export const discoveryTopicsTable = pgTable(
  "discovery_topics",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    name: text().notNull(),
    description: text(),
    keywords: text().array().notNull(),
    excludedKeywords: text().array().notNull().default(sql`'{}'::text[]`),
    isActive: boolean().notNull().default(true),
    /** Newest post ID seen: the next search only asks X for newer posts */
    sinceId: text(),
    lastSearchedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [index().on(t.profileId)],
);

export type DiscoveryTopic = typeof discoveryTopicsTable.$inferSelect;

export const leadIntentEnum = pgEnum("lead_intent", ["high", "medium", "low"]);

/** Day 28 CRM pipeline, in order */
export const leadStatusEnum = pgEnum("lead_status", [
  "new",
  "researching",
  "contacted",
  "replied",
  "qualified",
  "won",
  "lost",
]);

/**
 * Day 27 Lead Scout: a public X post whose author may need what the user
 * offers, with the evidence. One row per user and post; "not a lead" posts
 * aren't stored (their candidate is marked as checked instead).
 */
export const leadsTable = pgTable(
  "leads",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    candidateId: uuid().references(() => scoutCandidatesTable.id, { onDelete: "set null" }),
    /** Linked when the user starts a reply (reuses the opportunity reply flow) */
    opportunityId: uuid().references(() => opportunitiesTable.id, { onDelete: "set null" }),
    discoveryTopicId: uuid().references(() => discoveryTopicsTable.id, { onDelete: "set null" }),
    platform: platformEnum().notNull(),
    platformPostId: text().notNull(),
    /**
     * Day 40.1 X content compliance: when the post's text (and anything quoting
     * it) was removed from Scout: deleted, protected or suspended on X, a
     * removal request, or past Scout's retention. The post ID and link stay.
     */
    contentRemovedAt: timestamp({ withTimezone: true }),
    contentRemovedReason: text().$type<"deleted" | "protected" | "suspended" | "deactivated" | "edited" | "request" | "retention">(),
    /** Public author identifiers only, as X shows them */
    authorPlatformUserId: text(),
    authorHandle: text().notNull(),
    postUrl: text().notNull(),
    content: text().notNull(),
    postedAt: timestamp({ withTimezone: true }).notNull(),
    intent: leadIntentEnum().notNull(),
    score: integer().notNull(),
    scoreBreakdown: jsonb().$type<LeadScoreBreakdown>().notNull(),
    /** Words from the post that show the need */
    evidence: text().notNull(),
    reason: text().notNull(),
    suggestedAction: text().notNull(),
    /** In the CRM (Day 28). Unsaving keeps status, notes and history */
    saved: boolean().notNull().default(false),
    // Day 28 CRM: the user's own pipeline data; rescans never change it
    status: leadStatusEnum().notNull().default("new"),
    followUpAt: timestamp({ withTimezone: true }),
    followUpNote: text(),
    followUpDoneAt: timestamp({ withTimezone: true }),
    lastActivityAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    unique().on(t.profileId, t.platform, t.platformPostId),
    index().on(t.profileId, t.score.desc()),
    index().on(t.profileId, t.saved, t.status),
    index().on(t.profileId, t.authorPlatformUserId),
    // Day 86: every candidate the cleanup deletes looks its lead up (on delete set null)
    index().on(t.candidateId),
  ],
);

export type Lead = typeof leadsTable.$inferSelect;

/** Day 28: the user's private notes on a lead */
export const leadNotesTable = pgTable(
  "lead_notes",
  {
    id: uuid().primaryKey().defaultRandom(),
    leadId: uuid()
      .notNull()
      .references(() => leadsTable.id, { onDelete: "cascade" }),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    body: text().notNull(),
    ...timestamps,
  },
  (t) => [index().on(t.leadId, t.createdAt.desc())],
);

export type LeadNote = typeof leadNotesTable.$inferSelect;

export const leadActivityKindEnum = pgEnum("lead_activity_kind", [
  "saved",
  "status_changed",
  "note_added",
  "reply_started",
  "x_opened",
  "contact_logged",
  "response_logged",
  "follow_up_set",
  "follow_up_done",
  "new_signal",
]);

/**
 * Day 28 lead timeline. `userEntered`: something the user told Scout (a
 * contact, a response, a status); otherwise something Scout saw happen in
 * Scout (a save, a reply draft, a link opened). Opening X is never a contact.
 */
export const leadActivitiesTable = pgTable(
  "lead_activities",
  {
    id: uuid().primaryKey().defaultRandom(),
    leadId: uuid()
      .notNull()
      .references(() => leadsTable.id, { onDelete: "cascade" }),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    kind: leadActivityKindEnum().notNull(),
    userEntered: boolean().notNull().default(false),
    detail: jsonb().$type<Record<string, string | number | null>>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.leadId, t.createdAt.desc())],
);

export type LeadActivity = typeof leadActivitiesTable.$inferSelect;

export const trendStatusEnum = pgEnum("trend_status", [
  // Day 30: small but clearly accelerating (comparable history required)
  "emerging",
  "rising",
  "stable",
  "declining",
  "newly_detected",
  "insufficient_history",
]);
export const trendConfidenceEnum = pgEnum("trend_confidence", ["low", "medium", "high"]);

/**
 * Day 29 Trend Scout: what the posts Scout already collected for a user are
 * about, grouped, with observed momentum. Recomputed after each scan from
 * stored candidates (no extra X or AI calls); a trend without recent posts
 * is removed. Representative posts are referenced by ID, not copied.
 */
export const trendsTable = pgTable(
  "trends",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    /** Normalized label: the same trend keeps its row (and ID) across recomputes */
    key: text().notNull(),
    label: text().notNull(),
    /** Words the posts share most, to make a broad label specific */
    terms: text().array().notNull().default(sql`'{}'::text[]`),
    summary: text(),
    /** Why it matters to the user: the scoring's own reason for its best post */
    why: text(),
    discoveryTopicId: uuid().references(() => discoveryTopicsTable.id, { onDelete: "set null" }),
    status: trendStatusEnum().notNull(),
    confidence: trendConfidenceEnum().notNull(),
    score: integer().notNull(),
    /** Average Scout Brain relevance of its posts, 0–100 */
    relevance: integer().notNull(),
    scoreBreakdown: jsonb().$type<TrendScoreBreakdown>().notNull(),
    momentum: jsonb().$type<TrendMomentum>().notNull(),
    dailyCounts: jsonb().$type<DailyCount[]>().notNull(),
    postCount: integer().notNull(),
    authorCount: integer().notNull(),
    engagement: integer().notNull(),
    /** scout_candidates IDs, best first */
    representativeCandidateIds: uuid().array().notNull(),
    firstPostAt: timestamp({ withTimezone: true }).notNull(),
    lastPostAt: timestamp({ withTimezone: true }).notNull(),
    // Day 30 Trend Intelligence
    /** How worthwhile it is for this user to take part, 0–100 (deterministic) */
    opportunityScore: integer().notNull().default(0),
    opportunityBreakdown: jsonb().$type<TrendOpportunityBreakdown>(),
    timing: text().$type<TrendTiming>(),
    /** Kept by the user: survives recomputes even when the trend goes quiet */
    saved: boolean().notNull().default(false),
    /** AI explanation and content ideas, cached until the evidence changes */
    insight: jsonb().$type<TrendInsight>(),
    insightGeneratedAt: timestamp({ withTimezone: true }),
    /** The evidence the insight was written from: refresh only when it changes meaningfully */
    insightBasis: jsonb().$type<{ postCount: number; candidateIds: string[] }>(),
    /** One generation at a time per trend */
    insightLockedUntil: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [unique().on(t.profileId, t.key), index().on(t.profileId, t.score.desc())],
);

export type Trend = typeof trendsTable.$inferSelect;

/**
 * Day 62.5: one aggregate row per trend per day, written after each
 * successful scan's trend computation (lib/trends/history). Today's row is
 * provisional (later scans the same day replace it); past days are never
 * rewritten. No post IDs, authors or text: counts only. Kept 35 days.
 */
export const trendSnapshotsTable = pgTable(
  "trend_snapshots",
  {
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    /** trends.key at the time: the same normalized label */
    trendKey: text().notNull(),
    /** UTC day */
    day: date({ mode: "string" }).notNull(),
    label: text().notNull(),
    /** Normalized labels clustered into it, to follow a trend whose key changed */
    memberKeys: text().array().notNull().default(sql`'{}'::text[]`),
    /** When this row was computed; a later computation the same day replaces it, an older one never does */
    computedAt: timestamp({ withTimezone: true }).notNull(),
    /** Posts on this UTC day (up to computedAt) */
    postsOnDay: integer().notNull(),
    /** Posts in the trend's observation window */
    postsInWindow: integer().notNull(),
    postsLast24h: integer().notNull(),
    authorCount: integer().notNull(),
    status: trendStatusEnum().notNull(),
    confidence: trendConfidenceEnum().notNull(),
    /** The momentum comparison had comparable scan coverage */
    comparable: boolean().notNull(),
    /** Distinct UTC hours with a successful scan on this day (up to computedAt) */
    scanHours: smallint().notNull(),
    /** Watched accounts + active discovery topics at the time; null: unknown */
    sourceCount: smallint(),
    lastPostAt: timestamp({ withTimezone: true }).notNull(),
    /** Detection method version: a change makes days before and after not directly comparable */
    method: smallint().notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.profileId, t.trendKey, t.day] }),
    index().on(t.day),
    check(
      "trend_snapshots_counts",
      sql`${t.postsOnDay} >= 0 and ${t.postsInWindow} >= 0 and ${t.postsLast24h} >= 0 and ${t.authorCount} >= 0 and ${t.scanHours} between 0 and 24`,
    ),
  ],
);

export type TrendSnapshot = typeof trendSnapshotsTable.$inferSelect;

export const contentGoalEnum = pgEnum("content_goal", [
  "grow_audience",
  "build_authority",
  "generate_leads",
  "start_conversations",
  "educate",
  "promote_product",
]);
export const contentFormatEnum = pgEnum("content_format", ["post", "thread"]);
export const contentToneEnum = pgEnum("content_tone", ["professional", "conversational", "bold", "educational"]);
export const contentLengthEnum = pgEnum("content_length", ["short", "medium", "long"]);
export const draftStatusEnum = pgEnum("draft_status", ["draft", "ready"]);

/**
 * Day 31 Content Studio drafts. A thread is an ordered array of posts (one
 * entry each), never one flattened text. Publishing is always manual: Scout
 * only records what the user confirms.
 */
export const contentDraftsTable = pgTable(
  "content_drafts",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    title: text().notNull(),
    goal: contentGoalEnum().notNull(),
    format: contentFormatEnum().notNull(),
    tone: contentToneEnum().notNull(),
    length: contentLengthEnum().notNull(),
    status: draftStatusEnum().notNull().default("draft"),
    posts: text().array().notNull(),
    topic: text(),
    /** The idea it was written from, if any */
    idea: jsonb().$type<IdeaSuggestion>(),
    sourceTrendId: uuid().references(() => trendsTable.id, { onDelete: "set null" }),
    /** The latest review, kept until the next one */
    review: jsonb().$type<ContentReview>(),
    /** The user said they posted it (Scout can't see X) */
    publishedConfirmedAt: timestamp({ withTimezone: true }),
    // Day 32 Content Calendar: planning only, never automatic posting
    /** When the user plans to post it, UTC */
    plannedAt: timestamp({ withTimezone: true }),
    /** The IANA time zone the plan was made in, e.g. Europe/Belgrade */
    timeZone: text(),
    planNote: text(),
    /** The post's URL on X, if the user adds it after posting (user-entered, not verified) */
    publishedUrl: text(),
    /** Hidden from the calendar and lists, kept */
    archivedAt: timestamp({ withTimezone: true }),
    /** A missed plan is recorded once for analytics; the draft itself doesn't change */
    missedNotedAt: timestamp({ withTimezone: true }),
    /** Day 38: "scout" when Scout prepared it for the Home inbox; "studio" when the user wrote it there */
    origin: text().$type<"studio" | "scout">().notNull().default("studio"),
    ...timestamps,
  },
  (t) => [index().on(t.profileId, t.updatedAt.desc()), index().on(t.profileId, t.plannedAt)],
);

export type ContentDraft = typeof contentDraftsTable.$inferSelect;

// ---- Day 33 Growth Intelligence ---------------------------------------------

/**
 * One reading of an account's public counts per UTC day (later readings that
 * day replace it). Also where an analytics refresh records the X reads it
 * used, so they count against the plan like scan reads do.
 */
export const accountMetricSnapshotsTable = pgTable(
  "account_metric_snapshots",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    socialAccountId: uuid()
      .notNull()
      .references(() => socialAccountsTable.id, { onDelete: "cascade" }),
    platform: platformEnum().notNull(),
    day: date({ mode: "string" }).notNull(),
    capturedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** null: X didn't return it */
    followers: integer(),
    following: integer(),
    postCount: integer(),
    /** Posts read from X by Growth refreshes this day (billed, counted in the plan) */
    xPostReads: integer().notNull().default(0),
    /** When the user last asked for a refresh this day */
    refreshedAt: timestamp({ withTimezone: true }),
  },
  (t) => [unique().on(t.socialAccountId, t.day), index().on(t.profileId, t.day)],
);

export type AccountMetricSnapshot = typeof accountMetricSnapshotsTable.$inferSelect;

// ---- X OAuth 2.0: the user's own X account, signed in (private metrics) -----

export const xConnectionStatusEnum = pgEnum("x_connection_status", [
  "active",
  /** Token revoked, expired without a refresh token, or a scope missing: connect again */
  "needs_reconnect",
]);

/**
 * The user's X account, connected with OAuth 2.0 (PKCE) so Scout can read
 * that account's private post metrics. Separate from Neon Auth: signing in to
 * Scout never depends on it. One X account belongs to one Scout profile.
 * Tokens are encrypted (lib/crypto/tokens.ts) and never sent to the browser.
 */
export const xConnectionsTable = pgTable("x_connections", {
  id: uuid().primaryKey().defaultRandom(),
  profileId: uuid()
    .notNull()
    .unique()
    .references(() => profilesTable.id, { onDelete: "cascade" }),
  socialAccountId: uuid()
    .notNull()
    .references(() => socialAccountsTable.id, { onDelete: "cascade" }),
  /** Verified with GET /2/users/me using the user's own token */
  xUserId: text().notNull().unique(),
  handle: text().notNull(),
  /** Space-separated, as X granted them */
  scopes: text().notNull(),
  encryptedAccessToken: text().notNull(),
  /** Null when X didn't issue one (no offline.access): reconnect after 2 h */
  encryptedRefreshToken: text(),
  accessTokenExpiresAt: timestamp({ withTimezone: true }).notNull(),
  status: xConnectionStatusEnum().notNull().default("active"),
  lastError: text(),
  connectedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  /** Held while a token refresh or a collection runs: one at a time */
  busyUntil: timestamp({ withTimezone: true }),
  lastCollectedAt: timestamp({ withTimezone: true }),
  lastAutoCollectedAt: timestamp({ withTimezone: true }),
  /** Day 37: the one-time import of recent history after connecting; null: not done yet */
  initialImportAt: timestamp({ withTimezone: true }),
  /** Starter/Pro automatic collection; null: none planned */
  nextCollectionAt: timestamp({ withTimezone: true }),
  ...timestamps,
});

export type XConnection = typeof xConnectionsTable.$inferSelect;

/** X's private metrics for one of the user's own posts (OAuth, posts < 30 days old) */
export type PostPrivateMetrics = {
  impressions?: number;
  /** X's own count: every interaction, clicks included (not Scout's likes + replies + reposts) */
  engagements?: number;
  profileClicks?: number;
  urlClicks?: number;
};

/**
 * One reading of a post's metrics per UTC day (a later reading that day
 * replaces it). Keeps the history after X's 30-day window for private
 * metrics closes. Deleted with the post, the account or the profile.
 */
export const postMetricSnapshotsTable = pgTable(
  "post_metric_snapshots",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    postId: uuid()
      .notNull()
      .references(() => postsTable.id, { onDelete: "cascade" }),
    day: date({ mode: "string" }).notNull(),
    capturedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    source: text().$type<"x_oauth">().notNull(),
    publicMetrics: jsonb().$type<PostMetrics>(),
    /** null: X returned none for this post */
    privateMetrics: jsonb().$type<PostPrivateMetrics>(),
  },
  (t) => [unique().on(t.postId, t.day), index().on(t.profileId, t.day)],
);

export type PostMetricSnapshot = typeof postMetricSnapshotsTable.$inferSelect;

// ---- Day 34 Growth Strategist ------------------------------------------------

export const growthStrategyStatusEnum = pgEnum("growth_strategy_status", [
  /** An AI call is running; at most one per profile (partial unique index) */
  "generating",
  "active",
  /** Replaced by a newer strategy: kept as history */
  "archived",
  "failed",
]);

/**
 * One weekly strategy: the evidence Scout computed (numbers never come from
 * the AI), the validated AI recommendations, and the user's settings for it.
 */
export const growthStrategiesTable = pgTable(
  "growth_strategies",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    status: growthStrategyStatusEnum().notNull(),
    /** "evidence": enough history for patterns; "starter": a labeled experimentation plan */
    mode: text().$type<"evidence" | "starter">().notNull(),
    /** Day 35: starting / learning / evidence; null on plans made before */
    stage: text().$type<"starting" | "learning" | "evidence">(),
    /** Day 35: whose peer observations were used; null on plans made before */
    peerMode: text().$type<"recommended" | "selected">(),
    objective: text().notNull(),
    weeklyMinutes: integer().notNull(),
    /** First day of the 7-day plan, in the user's time zone */
    weekStart: date({ mode: "string" }).notNull(),
    evidence: jsonb().$type<StrategyEvidence>().notNull(),
    /** Null until generated (or when it failed) */
    content: jsonb().$type<StrategyContent>(),
    /** Fingerprint of the evidence: an unchanged one doesn't regenerate */
    evidenceKey: text().notNull(),
    model: text(),
    costUsd: doublePrecision(),
    error: text(),
    ...timestamps,
  },
  (t) => [
    index().on(t.profileId, t.createdAt.desc()),
    uniqueIndex("growth_strategies_one_generating").on(t.profileId).where(sql`${t.status} = 'generating'`),
  ],
);

export type GrowthStrategy = typeof growthStrategiesTable.$inferSelect;

export const growthTaskStatusEnum = pgEnum("growth_task_status", ["todo", "done", "skipped"]);

/** One action of a weekly plan */
export const growthPlanTasksTable = pgTable(
  "growth_plan_tasks",
  {
    id: uuid().primaryKey().defaultRandom(),
    strategyId: uuid()
      .notNull()
      .references(() => growthStrategiesTable.id, { onDelete: "cascade" }),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    /** The local date it's planned for (can be rescheduled within the plan) */
    day: date({ mode: "string" }).notNull(),
    position: integer().notNull(),
    title: text().notNull(),
    objective: text().notNull(),
    activity: text().notNull(),
    reason: text().notNull(),
    effortMinutes: integer().notNull(),
    /** lib/strategy/types STRATEGY_MODULES; the link is built from it, never stored from the AI */
    module: text().notNull(),
    evidenceIds: text().array().notNull().default(sql`'{}'::text[]`),
    status: growthTaskStatusEnum().notNull().default("todo"),
    doneAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [index().on(t.strategyId, t.day), index().on(t.profileId)],
);

export type GrowthPlanTask = typeof growthPlanTasksTable.$inferSelect;

export const growthExperimentStatusEnum = pgEnum("growth_experiment_status", ["proposed", "active", "completed", "stopped"]);

export type ExperimentObservation = { at: string; text: string };

/** A simple A/B growth experiment: proposed by a strategy or started from a preset */
export const growthExperimentsTable = pgTable(
  "growth_experiments",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    strategyId: uuid().references(() => growthStrategiesTable.id, { onDelete: "set null" }),
    title: text().notNull(),
    hypothesis: text().notNull(),
    /** length / hook / time are measured from posts; custom relies on observations */
    dimension: text().notNull(),
    variantA: text().notNull(),
    variantB: text().notNull(),
    metric: text().notNull(),
    durationDays: integer().notNull(),
    minPerVariant: integer().notNull(),
    actions: text().array().notNull().default(sql`'{}'::text[]`),
    status: growthExperimentStatusEnum().notNull().default("proposed"),
    startedAt: timestamp({ withTimezone: true }),
    endsAt: timestamp({ withTimezone: true }),
    observations: jsonb().$type<ExperimentObservation[]>().notNull().default([]),
    conclusion: text(),
    ...timestamps,
  },
  (t) => [index().on(t.profileId, t.status)],
);

export type GrowthExperiment = typeof growthExperimentsTable.$inferSelect;

// ---- Day 35 Peer Intelligence ------------------------------------------------

/**
 * X accounts the user compares with (Peer Intelligence). One row per user
 * and account; the public profile (bio, counts, creation date) comes from
 * one X user lookup when the peer is added. Deleted with the profile.
 */
export const growthPeersTable = pgTable(
  "growth_peers",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    platformUserId: text().notNull(),
    handle: text().notNull(),
    displayName: text(),
    /** Public bio, for topic similarity; null: X didn't return one */
    bio: text(),
    /** Public counts at lookup; null: unknown (never a made-up zero) */
    followers: integer(),
    following: integer(),
    postCount: integer(),
    accountCreatedAt: timestamp({ withTimezone: true }),
    /** How the user found it: typed it, picked it from the watchlist, or from accounts in their scans */
    source: text().$type<"manual" | "watchlist" | "scans">().notNull(),
    /** "My Selected Accounts" mode analyzes exactly the selected peers */
    selected: boolean().notNull().default(true),
    lookedUpAt: timestamp({ withTimezone: true }).notNull(),
    lastRefreshedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [unique().on(t.profileId, t.platformUserId), index().on(t.profileId)],
);

export type GrowthPeer = typeof growthPeersTable.$inferSelect;

/**
 * Derived numbers for one public post of a peer, kept after the 14-day post
 * cache expires so observations can span longer. No post text is kept:
 * only the length bucket, opening style, matched topic labels and public
 * metrics. Deleted with the peer; older than 90 days is cleaned up.
 */
export const peerPostStatsTable = pgTable(
  "peer_post_stats",
  {
    peerId: uuid()
      .notNull()
      .references(() => growthPeersTable.id, { onDelete: "cascade" }),
    platformPostId: text().notNull(),
    postedAt: timestamp({ withTimezone: true }).notNull(),
    lengthBucket: text().notNull(),
    hookType: text().notNull(),
    /** The user's topic labels found in the post (at the time it was read) */
    topics: text().array().notNull().default(sql`'{}'::text[]`),
    /** Day 51: content formats by deterministic rules (lib/competitors/formats); null: recorded before Day 51, unknown */
    formats: text().array(),
    likes: integer(),
    replies: integer(),
    reposts: integer(),
    impressions: integer(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Day 62.5: when these metrics were read from X (copied from x_posts, never "now"); null: unknown, recorded before Day 62.5 */
    metricsFetchedAt: timestamp({ withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.peerId, t.platformPostId] }), index().on(t.peerId, t.postedAt)],
);

export type PeerPostStat = typeof peerPostStatsTable.$inferSelect;

/** A peer refresh (live X read): counted in the plan's monthly X reads */
export const peerRefreshesTable = pgTable(
  "peer_refreshes",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    platformUserId: text().notNull(),
    xPostReads: integer().notNull().default(0),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.profileId, t.createdAt)],
);

// ---- Day 36 Automation Scout -------------------------------------------------

export const automationTriggerEnum = pgEnum("automation_trigger", [
  "new_opportunity",
  "high_intent_lead",
  "relevant_trend",
  "followup_due",
  "content_due",
  "strategy_task_due",
]);

/**
 * WHEN (trigger) → IF (conditions) → THEN (actions). Evaluated on data
 * Scout already stored, never by calling X. AI actions run only when the
 * user turned them on. Nothing is ever posted, replied or sent on X.
 */
export const automationsTable = pgTable(
  "automations",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    name: text().notNull(),
    description: text(),
    trigger: automationTriggerEnum().notNull(),
    conditions: jsonb().$type<AutomationConditions>().notNull().default({}),
    actions: text().$type<AutomationAction>().array().notNull(),
    enabled: boolean().notNull().default(true),
    /** Created from a template (lib/automations/templates.ts) */
    templateKey: text(),
    /**
     * "New" triggers: events stored after this moment (moved forward as they
     * are processed). Set when the automation is created or enabled, so
     * turning one on never replays history.
     */
    cursorAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Held while one worker processes it */
    lockedUntil: timestamp({ withTimezone: true }),
    lastRunAt: timestamp({ withTimezone: true }),
    lastError: text(),
    ...timestamps,
  },
  (t) => [index().on(t.profileId), index().on(t.enabled, t.lastRunAt)],
);

export type Automation = typeof automationsTable.$inferSelect;

export const automationRunStatusEnum = pgEnum("automation_run_status", ["running", "succeeded", "skipped", "failed"]);

/**
 * One automation × one event. The unique key is what makes processing
 * idempotent: an event is never handled twice by the same automation.
 */
export const automationRunsTable = pgTable(
  "automation_runs",
  {
    id: uuid().primaryKey().defaultRandom(),
    automationId: uuid()
      .notNull()
      .references(() => automationsTable.id, { onDelete: "cascade" }),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    /** Stable: e.g. "opportunity:<id>" or "content:<id>:<due time>" */
    eventKey: text().notNull(),
    entityId: text().notNull(),
    status: automationRunStatusEnum().notNull(),
    /** Why it was skipped or failed; never secrets or post text */
    reason: text(),
    actionResults: jsonb().$type<AutomationActionResult[]>().notNull().default([]),
    attempts: integer().notNull().default(1),
    nextRetryAt: timestamp({ withTimezone: true }),
    /** Counted in the monthly allowance (conditions matched, actions attempted; once) */
    counted: boolean().notNull().default(false),
    aiCostUsd: doublePrecision(),
    durationMs: integer(),
    ...timestamps,
  },
  (t) => [unique().on(t.automationId, t.eventKey), index().on(t.profileId, t.createdAt.desc()), index().on(t.status, t.nextRetryAt)],
);

export type AutomationRun = typeof automationRunsTable.$inferSelect;

export const automationItemKindEnum = pgEnum("automation_item_kind", ["notification", "review", "reminder"]);
export const automationItemStatusEnum = pgEnum("automation_item_status", ["open", "reviewed", "dismissed", "done"]);

/**
 * What automations put in front of the user: notifications (read/unread)
 * and review-queue items (open → reviewed / dismissed / done). Items of one
 * run share its eventKey, so closing one marks its notification read.
 */
export const automationItemsTable = pgTable(
  "automation_items",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    automationId: uuid().references(() => automationsTable.id, { onDelete: "set null" }),
    // Items stay in the queue when their automation (and its history) is deleted
    runId: uuid().references(() => automationRunsTable.id, { onDelete: "set null" }),
    kind: automationItemKindEnum().notNull(),
    eventKey: text().notNull(),
    sourceModule: text().notNull(),
    entityType: text().notNull(),
    entityId: text().notNull(),
    title: text().notNull(),
    body: text(),
    /** A Scout page, built by Scout (never from user or AI input) */
    href: text().notNull(),
    dueAt: timestamp({ withTimezone: true }),
    status: automationItemStatusEnum().notNull().default("open"),
    readAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [unique().on(t.runId, t.kind), index().on(t.profileId, t.status, t.createdAt.desc())],
);

export type AutomationItem = typeof automationItemsTable.$inferSelect;

// ---- Day 38 Approval Inbox ---------------------------------------------------

/**
 * What the user decided on an Inbox card: one row per underlying event (its
 * key), so a decision is never executed twice. Doubles as the audit history
 * and as the learning signal (reason, edit lengths).
 */
export const inboxDecisionsTable = pgTable(
  "inbox_decisions",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    /** e.g. "draft:<id>", "opportunity:<id>", "followup:<lead id>:<due ms>" */
    itemKey: text().notNull(),
    itemType: text().$type<InboxItemType>().notNull(),
    decision: text().$type<InboxDecision>().notNull(),
    /** The optional "why wasn't this useful?" answer */
    reason: text().$type<DeclineReason>(),
    snoozedUntil: timestamp({ withTimezone: true }),
    /** Learning facts only (topic, goal, lengths); never secrets */
    meta: jsonb().$type<{
      topic?: string | null;
      goal?: string | null;
      originalLength?: number;
      finalLength?: number;
      edited?: boolean;
      /** Day 50: what the user changed before approving, as pattern names (never the text) */
      patterns?: string[];
      /** Day 70: changes they could have made but didn't, as names (lib/inbox/style.ts) */
      kept?: string[];
      /** Day 70: what a declined draft had, as names; used only with the reason "wrong tone" */
      traits?: string[];
      /** Day 71: what the decision changed, so it can be undone (states and ids, never text) */
      before?: BeforeDecision;
    }>(),
    ...timestamps,
  },
  (t) => [unique().on(t.profileId, t.itemKey), index().on(t.profileId, t.createdAt.desc())],
);

export type InboxDecisionRow = typeof inboxDecisionsTable.$inferSelect;

/**
 * Versions of an Inbox draft (post or reply): the original before the first
 * change, and every AI edit or regeneration as a preview the user accepts
 * or rejects. Nothing is overwritten without a decision.
 */
export const inboxRevisionsTable = pgTable(
  "inbox_revisions",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    itemKey: text().notNull(),
    kind: text().$type<RevisionKind>().notNull(),
    /** The quick edit ("shorter") or the user's own instruction */
    instruction: text(),
    text: text().notNull(),
    /** AI versions: pending until "Use this" (accepted) or "Keep original" (rejected) */
    outcome: text().$type<"pending" | "accepted" | "rejected">(),
    ...timestamps,
  },
  (t) => [index().on(t.profileId, t.itemKey, t.createdAt.desc()), index().on(t.profileId, t.createdAt.desc())],
);

export type InboxRevision = typeof inboxRevisionsTable.$inferSelect;

/**
 * One paid preparation (a post or a reply set Scout wrote on its own). The
 * unique slot per day and kind is the daily cap, even with two workers.
 */
export const inboxPreparationsTable = pgTable(
  "inbox_preparations",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    /** UTC day */
    day: date({ mode: "string" }).notNull(),
    kind: text().$type<"post" | "reply">().notNull(),
    slot: integer().notNull(),
    /** The draft or opportunity it prepared */
    entityId: text(),
    status: text().$type<"running" | "done" | "skipped" | "failed">().notNull(),
    note: text(),
    costUsd: doublePrecision(),
    ...timestamps,
  },
  (t) => [unique().on(t.profileId, t.day, t.kind, t.slot), index().on(t.profileId, t.createdAt.desc())],
);

export type InboxPreparation = typeof inboxPreparationsTable.$inferSelect;

/**
 * Automatic preparation's spending per calendar month (UTC): the worst case
 * of each call is added here before the call, by one conditional statement
 * that refuses to pass the plan's cap, then settled to the recorded cost.
 * Concurrent workers can't both pass the cap: the row is the lock.
 */
export const inboxAutoBudgetsTable = pgTable(
  "inbox_auto_budgets",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    /** First day of the month */
    month: date({ mode: "string" }).notNull(),
    /** Settled costs plus open reservations, USD (Day 47.1: derived from committedMicros, kept for rollback) */
    committedUsd: doublePrecision().notNull().default(0),
    /** Day 47.1: the same, integer micro-USD; the cap is checked against this */
    committedMicros: bigint({ mode: "number" }).notNull().default(0),
    ...timestamps,
  },
  (t) => [unique().on(t.profileId, t.month)],
);

// ---- Day 49 Daily Briefing -----------------------------------------------------

/**
 * Which Home items were "today's priorities" for one user on one local day.
 * Only the item keys (and their type): the content stays where it came
 * from, and progress is read from inbox_decisions. One row per user and
 * day (the primary key), so concurrent tabs can't make two baselines.
 * Rows older than two weeks are deleted when a new day's row is made.
 */
export const dailyBriefingsTable = pgTable(
  "daily_briefings",
  {
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    /** The user's local calendar day, YYYY-MM-DD */
    day: date({ mode: "string" }).notNull(),
    /** In display order; at most four (Day 57: one per mission lane; rows from before may hold three of any lanes). Only ever grows during the day. */
    items: jsonb().$type<{ key: string; type: InboxItemType }[]>().notNull().default(sql`'[]'::jsonb`),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.profileId, t.day] })],
);

export type DailyBriefingRow = typeof dailyBriefingsTable.$inferSelect;

// ---- Day 40 X publishing -----------------------------------------------------

/**
 * One approved post on its way to X. `text` is exactly what the user
 * approved: Scout publishes that and nothing else, and any edit of the draft
 * cancels the approval (db/queries/content.ts). One active publication per
 * draft. Status: approved → (scheduled →) publishing → published, or failed
 * (X said no: safe to try again) / unknown (X never answered: Scout checks X
 * before anything else happens; never retried blindly) / cancelled.
 */
export const xPublicationsTable = pgTable(
  "x_publications",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    /** Kept as history when the draft is deleted */
    draftId: uuid().references(() => contentDraftsTable.id, { onDelete: "set null" }),
    /** The X account connected at approval; publishing to another account is refused */
    xUserId: text(),
    text: text().notNull(),
    /** X bills posts containing a link at a higher rate */
    hasUrl: boolean().notNull().default(false),
    status: text().$type<"approved" | "scheduled" | "publishing" | "published" | "failed" | "unknown" | "cancelled">().notNull(),
    approvedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    scheduledAt: timestamp({ withTimezone: true }),
    timeZone: text(),
    /** Held by the one worker publishing it */
    claimedUntil: timestamp({ withTimezone: true }),
    attempts: integer().notNull().default(0),
    attemptedAt: timestamp({ withTimezone: true }),
    /** A scheduled post X rate-limited: tried again after this */
    nextAttemptAt: timestamp({ withTimezone: true }),
    xPostId: text().unique(),
    publishedAt: timestamp({ withTimezone: true }),
    /** Short and safe to show; never tokens */
    error: text(),
    /** The plan's publishing allowance this post holds (reserved before the call) */
    reservedUsd: doublePrecision().notNull().default(0),
    costUsd: doublePrecision(),
    /** The plan window's slot it uses (day / week / month); null when it holds none */
    windowStart: date({ mode: "string" }),
    windowSlot: integer(),
    /** Checks of the user's timeline after an unanswered request, and the posts they read */
    reconcileChecks: integer().notNull().default(0),
    reconcileReads: integer().notNull().default(0),
    deletedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("x_publications_one_active_per_draft")
      .on(t.draftId)
      .where(sql`${t.status} in ('approved', 'scheduled', 'publishing', 'unknown')`),
    unique().on(t.profileId, t.windowStart, t.windowSlot),
    index().on(t.status, t.scheduledAt),
    index().on(t.profileId, t.createdAt.desc()),
  ],
);

export type XPublication = typeof xPublicationsTable.$inferSelect;

/** Publishing spend per calendar month (UTC), reserved atomically before each X call */
export const xPublishBudgetsTable = pgTable(
  "x_publish_budgets",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    month: date({ mode: "string" }).notNull(),
    committedUsd: doublePrecision().notNull().default(0),
    /** Day 47.1: integer micro-USD; the cap is checked against this */
    committedMicros: bigint({ mode: "number" }).notNull().default(0),
    ...timestamps,
  },
  (t) => [unique().on(t.profileId, t.month)],
);

// ---- Day 40.1 Compliance -----------------------------------------------------

/**
 * X Batch Compliance jobs (POST /2/compliance/jobs): Scout uploads the IDs of
 * posts (or authors) it stores, X answers which were deleted, protected,
 * suspended or edited, and Scout removes that content. Off unless
 * X_COMPLIANCE_JOBS_ENABLED. Holds IDs and counts only, never content.
 */
export const xComplianceJobsTable = pgTable(
  "x_compliance_jobs",
  {
    id: uuid().primaryKey().defaultRandom(),
    type: text().$type<"tweets" | "users">().notNull(),
    /** X's job ID */
    xJobId: text(),
    status: text().$type<"created" | "uploaded" | "applied" | "failed">().notNull(),
    idCount: integer().notNull().default(0),
    /** X's signed result URL (valid ~7 days); the results are read once */
    downloadUrl: text(),
    /** Events by reason, and how many stored rows were changed */
    results: jsonb().$type<Record<string, number>>(),
    error: text(),
    completedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [index().on(t.type, t.createdAt.desc())],
);

export type XComplianceJob = typeof xComplianceJobsTable.$inferSelect;

/**
 * One account deletion, kept apart from the profile (which it deletes) so a
 * deletion that stopped half way can be finished, and a deleted user isn't
 * recreated on their next request. No email, no content: the sign-in ID and
 * which steps are done.
 */
export const accountDeletionsTable = pgTable(
  "account_deletions",
  {
    id: uuid().primaryKey().defaultRandom(),
    /** The Neon Auth user ID */
    userId: text().notNull().unique(),
    /** Not a foreign key: the profile is gone at the end */
    profileId: uuid().notNull(),
    status: text().$type<"in_progress" | "completed" | "needs_attention">().notNull(),
    steps: jsonb()
      .$type<{ processingStopped?: boolean; xRevoked?: boolean; slackRevoked?: boolean; dataDeleted?: boolean; loginDeleted?: boolean }>()
      .notNull()
      .default({}),
    /** What stopped it, safe to show; never tokens */
    error: text(),
    completedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [index().on(t.status)],
);

export type AccountDeletion = typeof accountDeletionsTable.$inferSelect;

// ---- Day 47.1 Cost & concurrency hardening ---------------------------------

/**
 * One AI generation in flight for a user: (operation, target) can be held by
 * one request at a time across tabs and server instances. `owner` is a
 * random id per request; a holder whose lease expired (crash, timeout) is
 * replaced, and its late result is discarded because it no longer owns the
 * row. Released (deleted) when the generation ends; a new request after
 * that, a regeneration included, acquires it again.
 */
export const aiGenerationLeasesTable = pgTable(
  "ai_generation_leases",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    /** e.g. "reply_generation", "content_generation", "brain_creation" */
    operation: text().notNull(),
    /** What is generated: an opportunity, draft or Inbox item id, or "brain" */
    target: text().notNull(),
    owner: uuid().notNull(),
    lockedUntil: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique().on(t.profileId, t.operation, t.target)],
);

/**
 * Day 47.1: everything one user made Scout spend at OpenAI and X in a
 * calendar month (UTC), as integer micro-USD. Every paid call reserves its
 * worst case here before it is sent (atomically, against the plan's overall
 * monthly cap) and is settled to its estimated actual cost afterwards;
 * outcomes Scout can't check keep the reservation.
 */
export const apiSpendMonthsTable = pgTable(
  "api_spend_months",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    /** First day of the month */
    month: date({ mode: "string" }).notNull(),
    /** Settled costs plus open reservations */
    committedMicros: bigint({ mode: "number" }).notNull().default(0),
    /** Paid calls reserved (attempts, retries included) */
    calls: integer().notNull().default(0),
    /** Calls refused because they could pass the cap */
    refused: integer().notNull().default(0),
    /** Paid own-post syncs claimed this month (plan's maxOwnPostSyncsPerMonth) */
    ownPostSyncs: integer().notNull().default(0),
    ...timestamps,
  },
  (t) => [unique().on(t.profileId, t.month)],
);

/**
 * Day 47.1: Scout's OpenAI spending per UTC day across all users and
 * instances, integer micro-USD, against OPENAI_DAILY_USD_LIMIT. Reserved
 * per request before it is sent (worst case), settled from the usage the
 * response reports.
 */
export const aiDailySpendTable = pgTable("ai_daily_spend", {
  day: date({ mode: "string" }).primaryKey(),
  committedMicros: bigint({ mode: "number" }).notNull().default(0),
  calls: integer().notNull().default(0),
  refused: integer().notNull().default(0),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/**
 * Day 48: requests for private beta access from the public landing page.
 * Not accounts: nothing here signs anyone up, approves anyone or subscribes
 * them to anything. One row per email (stored lowercased). Read only by
 * internal accounts; purged after BETA_REQUEST_RETENTION_DAYS.
 */
export const betaRequestStatusEnum = pgEnum("beta_request_status", ["new", "invited", "declined"]);

export const betaRequestsTable = pgTable(
  "beta_requests",
  {
    id: uuid().primaryKey().defaultRandom(),
    email: text().notNull().unique(),
    /** Optional public X handle, without "@" */
    xHandle: text(),
    /** Optional: what they'd use Scout for (≤ 500 characters) */
    useCase: text(),
    status: betaRequestStatusEnum().notNull().default("new"),
    ...timestamps,
  },
  (t) => [index().on(t.createdAt.desc())],
);

/**
 * Day 48: fixed-window counters for public, unauthenticated endpoints (the
 * beta request form). Keys hold only keyed hashes (never an IP address or
 * an email); rows are deleted after two days.
 */
export const publicRateLimitsTable = pgTable(
  "public_rate_limits",
  {
    key: text().notNull(),
    windowStart: timestamp({ withTimezone: true }).notNull(),
    hits: integer().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] }), index().on(t.windowStart)],
);

export type BetaRequest = typeof betaRequestsTable.$inferSelect;

// ---- Day 52 Autopilot ----------------------------------------------------------

/**
 * One growth plan: a goal and an ordered list of steps, each pointing at an
 * existing Scout record (by its Home key) or a Scout page. Only pointers and
 * the user's own decisions on the plan are stored (skipped, marked done):
 * never third-party post text. Where a step stands is read from its source
 * on every view. At most one open plan (draft, active or paused) per user,
 * by the partial unique index, so concurrent clicks can't make two.
 */
export const autopilotPlansTable = pgTable(
  "autopilot_plans",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    /** lib/autopilot/types AUTOPILOT_GOALS */
    goal: text().$type<AutopilotGoal>().notNull(),
    /** The user's own words for a custom goal (validated, ≤ 140 characters); shown, never sent to AI */
    customGoal: text(),
    /** The workflow template the steps came from */
    template: text().$type<AutopilotTemplate>().notNull(),
    status: text().$type<AutopilotPlanStatus>().notNull().default("draft"),
    steps: jsonb().$type<AutopilotStep[]>().notNull().default(sql`'[]'::jsonb`),
    /** Brain topics the custom goal names (matched deterministically), for ordering */
    focusTopics: text().array().notNull().default(sql`'{}'::text[]`),
    /** Bumped on every change: updates are compare-and-set on it */
    version: integer().notNull().default(1),
    activatedAt: timestamp({ withTimezone: true }),
    completedAt: timestamp({ withTimezone: true }),
    archivedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index().on(t.profileId, t.createdAt.desc()),
    uniqueIndex("autopilot_plans_one_open").on(t.profileId).where(sql`${t.status} in ('draft', 'active', 'paused')`),
  ],
);

export type AutopilotPlan = typeof autopilotPlansTable.$inferSelect;

// ---- Day 54 Agent Execution ------------------------------------------------------

/**
 * One specialist task the user explicitly approved, run once: the audit
 * record, the idempotency guard and the result. requestId is minted when the
 * user opens the task's preview: a double click, a browser retry or a
 * repeated request finds this row instead of running again; the partial
 * unique index lets only one run per source at a time (two tabs). Stores
 * pointers and Scout's own short brief, never third-party post text or tokens.
 */
export const agentTasksTable = pgTable(
  "agent_tasks",
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    type: text().$type<AgentTaskType>().notNull(),
    /** The Scout Team role it belongs to */
    role: text().$type<SpecialistRole>().notNull(),
    /** The plan it was started from, if any (kept when the plan goes) */
    planId: uuid().references(() => autopilotPlansTable.id, { onDelete: "set null" }),
    /** What it ran on, validated server-side: "trend:<uuid>", "topic:<label>", "lead:<uuid>", "plan:<uuid>" */
    sourceKey: text().notNull(),
    /** One per user approval (from the preview the user confirmed) */
    requestId: uuid().notNull(),
    status: text().$type<AgentTaskStatus>().notNull().default("running"),
    /** It could use the AI budget (Prepare Content) */
    paid: boolean().notNull().default(false),
    /** Prepare Content: the draft Content Studio created (null once the user deletes it) */
    draftId: uuid().references(() => contentDraftsTable.id, { onDelete: "set null" }),
    /** Research and lead briefs: Scout's own short text with source references (≤ 8 KB) */
    result: jsonb().$type<AgentBrief>(),
    /** Why it didn't finish, in the user's words (never a raw provider error) */
    error: text(),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index().on(t.profileId, t.createdAt.desc()),
    uniqueIndex("agent_tasks_request").on(t.profileId, t.requestId),
    uniqueIndex("agent_tasks_one_running").on(t.profileId, t.type, t.sourceKey).where(sql`${t.status} = 'running'`),
    check("agent_tasks_type", sql`${t.type} in ('prepare_content', 'research_brief', 'lead_brief')`),
    check("agent_tasks_status", sql`${t.status} in ('running', 'succeeded', 'insufficient', 'failed', 'interrupted')`),
  ],
);

export type AgentTask = typeof agentTasksTable.$inferSelect;

/**
 * Day 65 private beta: who may use Scout, and until when. One open row per
 * person; extending closes the old row and opens a new one, so the history
 * stays. Written by scripts/ops/beta-grants.ts, and claimed by the invited
 * person's own verified sign-in; while registration is open (Day 77), a new
 * person's own sign-in writes one too (services/beta/access.ts). No foreign
 * key: an invitation exists before the profile (account deletion removes the
 * person's rows itself).
 */
export const betaGrantsTable = pgTable(
  "beta_grants",
  {
    id: uuid().primaryKey().defaultRandom(),
    /** Who it was meant for, lowercased */
    email: text().notNull(),
    /** The Neon Auth user it belongs to, once claimed (like profiles.userId) */
    userId: text(),
    /** "starter": free Starter until it expires; null: access only, the stored plan stays */
    plan: planEnum(),
    grantedBy: text().notNull(),
    note: text(),
    expiresAt: timestamp({ withTimezone: true }),
    acceptedAt: timestamp({ withTimezone: true }),
    revokedAt: timestamp({ withTimezone: true }),
    revokedReason: text(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("beta_grants_open_email").on(t.email).where(sql`${t.revokedAt} is null`),
    uniqueIndex("beta_grants_open_user").on(t.userId).where(sql`${t.revokedAt} is null`),
    index("beta_grants_user_index").on(t.userId),
    index("beta_grants_expires_index").on(t.expiresAt),
    check("beta_grants_email", sql`${t.email} = lower(btrim(${t.email})) and ${t.email} <> ''`),
    check("beta_grants_plan", sql`${t.plan} is null or ${t.plan} = 'starter'`),
    check("beta_grants_starter_ends", sql`${t.plan} is null or ${t.expiresAt} is not null`),
    check("beta_grants_claim", sql`(${t.userId} is null) = (${t.acceptedAt} is null)`),
  ],
);

export type BetaGrantRow = typeof betaGrantsTable.$inferSelect;
