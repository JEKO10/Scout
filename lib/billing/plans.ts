// Subscription plans and their usage limits, in one place. Scout enforces
// them server-side; Paddle only decides which plan a user has.
//
// Day 23 beta limits, sized from measured costs (X $0.005 per post read,
// ~$0.0104 per scored post, ~$0.028 per reply generation) so that a user
// who uses everything stays well under the plan's price, and paced daily so
// the allowance lasts the whole month (see services/billing/budget.ts).

export type UsageLimits = {
  /**
   * Day 47.1: hard ceiling on everything one user can make Scout spend at
   * OpenAI and X in a calendar month (UTC), all operations combined, USD.
   * Every paid call reserves its worst case against it before it is sent
   * (services/billing/spend.ts); it overrides every allowance below.
   */
  monthlyApiCapUsd: number;
  /**
   * Day 47.1: paid reads of the user's own post history (Settings/onboarding
   * sync and the X history import) per month; 0 = not included.
   */
  maxOwnPostSyncsPerMonth: number;
  /** Day 47.1: own posts one Scout Brain analysis sends to the model (input cost) */
  maxBrainAnalysisPosts: number;
  /** X post resources read per calendar month (UTC), quoted posts included */
  monthlyXPostReads: number;
  /** Estimated OpenAI spend on opportunity scoring per month, USD */
  monthlyScoringUsd: number;
  /** Estimated OpenAI spend on reply generation per month, USD (not paced: replies are on demand) */
  monthlyReplyUsd: number;
  maxActiveWatchlist: number;
  /** Candidates the AI scores in one run; the rest wait for the next run */
  maxCandidatesPerRun: number;
  /**
   * X reads and AI scoring become available day by day (a starting share up
   * front, the rest accruing through the month, unused carrying forward)
   * instead of all on the 1st.
   */
  dailyPacing: boolean;
  /**
   * Day 26 Smart Discovery topics that can be active. Searches share the
   * plan's X and AI budgets with the watchlist: no separate allowance.
   */
  maxDiscoveryTopics: number;
  /**
   * Day 27 Lead Scout: posts checked for buying intent per scan, the most
   * relevant first. Paid from the scoring budget, so it never adds cost on top.
   */
  maxLeadChecksPerRun: number;
  /** Day 28: leads kept in the CRM at once (stored data only: no API cost) */
  maxSavedLeads: number;
  /** Day 30: AI trend insights generated per day (on request, cached); paid from the scoring budget */
  maxTrendInsightsPerDay: number;
  /**
   * Day 34: AI Growth Strategist plans per calendar month (UTC), on request
   * and cached; ~$0.10 each, paid from the scoring budget (approved 2026-11-17).
   */
  maxStrategyGenerationsPerMonth: number;
  /**
   * Day 35 Peer Intelligence: accounts saved for comparison (one X user
   * read each when added, ~$0.01). Approved 2026-11-18.
   */
  maxSavedPeers: number;
  /**
   * Day 35: live peer refreshes per month (up to 20 posts each, paid from
   * the plan's monthly X reads). Off everywhere until PEER_REFRESH_ENABLED
   * is enabled (approved as configuration 2026-11-18; refreshes stay off).
   */
  maxPeerRefreshesPerMonth: number;
  /** Day 36 Automation Scout: automations that can be enabled at once (approved 2026-11-18). */
  maxActiveAutomations: number;
  /**
   * Day 36: automation runs per calendar month (UTC). A run counts once when
   * an event met the automation's conditions and its actions were attempted;
   * skipped events, duplicates and retries don't count (approved 2026-11-18).
   */
  maxAutomationRunsPerMonth: number;
  /**
   * Day 37: posts read in the one-time history import after connecting X
   * (last 29 days, private metrics; from the plan's monthly X reads, $0.005
   * each; never more than the reads left). Approved 2026-11-18.
   */
  maxInitialImportPosts: number;
  /**
   * Day 38 automatic Inbox preparation (approved 2026-11-19; stays off until
   * INBOX_AUTO_PREPARE_ENABLED=true and the user opts in). Ceilings, not
   * promises: posts and reply sets Scout may prepare on its own per window
   * (UTC day, week from Monday, or calendar month).
   */
  autoPrepareWindow: "day" | "week" | "month";
  maxAutoPosts: number;
  maxAutoReplySets: number;
  /** Hard monthly ceiling on automatic AI spending (worst-case reservations), USD */
  maxAutoPrepareUsdPerMonth: number;
  /** Writing budget automatic preparation never touches: kept for what the user asks for, USD */
  reservedManualWritingUsd: number;
  /** Day 38: AI edits and regenerations per UTC day (each also needs writing budget) */
  maxInboxRevisionsPerDay: number;
  /**
   * Day 47: Scout Brain builds (analysis from posts or cold start) per UTC
   * month. One AI call each, up to ~$0.56 at the output cap; they had no limit.
   */
  maxBrainBuildsPerMonth: number;
  /** Day 47: Brain eval (a development tool, not a sold feature) full runs of 20 test posts per month; 0 = not included (internal only) */
  maxBrainEvalRunsPerMonth: number;
  /**
   * Day 40 X publishing (PROPOSED, not approved; off until X_PUBLISHING_ENABLED):
   * the user's own approved posts Scout may publish per window (UTC day, week
   * from Monday, or month), and a hard monthly ceiling on what X charges for
   * them ($0.015 a post, $0.20 with a link; reserved before each call).
   */
  publishWindow: "day" | "week" | "month";
  maxPublishedPosts: number;
  maxPublishingUsdPerMonth: number;
};

/** Automatic Scout (Day 18): how often a plan may scan on its own. */
export type AutoScanSettings = {
  /** Intervals the user can pick, in minutes; the first is the default */
  intervalsMinutes: number[];
  maxAutoRunsPerDay: number;
};

/**
 * Growth Intelligence with X connected (OAuth): how often Scout re-reads the
 * user's own recent posts on its own. null: manual refresh only. Every
 * collection is paid from the plan's monthly X reads (no extra allowance).
 */
export type GrowthCollectionSettings = { autoEveryHours: number | null };

// Order matters for the Postgres enum: new plans are inserted, never reordered
export const PLAN_IDS = ["free", "starter", "pro", "internal"] as const;

export type PlanId = (typeof PLAN_IDS)[number];

export const PLANS: Record<
  PlanId,
  {
    label: string;
    monthlyPriceUsd: number;
    limits: UsageLimits;
    autoScan: AutoScanSettings;
    growthCollection: GrowthCollectionSettings;
  }
> = {
  // Day 47.2 (approved): at most $0.50/month of OpenAI + X, all operations combined (monthlyApiCapUsd)
  free: {
    label: "Free",
    monthlyPriceUsd: 0,
    limits: {
      maxBrainAnalysisPosts: 40,
      maxOwnPostSyncsPerMonth: 0,
      monthlyApiCapUsd: 0.5,
      monthlyXPostReads: 50,
      monthlyScoringUsd: 0.15,
      monthlyReplyUsd: 0.1,
      maxActiveWatchlist: 3,
      maxCandidatesPerRun: 20,
      dailyPacing: true,
      maxDiscoveryTopics: 1,
      maxLeadChecksPerRun: 3,
      maxSavedLeads: 25,
      maxTrendInsightsPerDay: 2,
      maxStrategyGenerationsPerMonth: 1,
      maxSavedPeers: 3,
      maxPeerRefreshesPerMonth: 0,
      maxActiveAutomations: 1,
      maxAutomationRunsPerMonth: 25,
      maxInitialImportPosts: 25,
      autoPrepareWindow: "month",
      maxAutoPosts: 0,
      maxAutoReplySets: 0,
      maxAutoPrepareUsdPerMonth: 0,
      reservedManualWritingUsd: 0.1,
      maxInboxRevisionsPerDay: 10,
      maxBrainBuildsPerMonth: 1,
      maxBrainEvalRunsPerMonth: 0,
      publishWindow: "month",
      maxPublishedPosts: 0,
      maxPublishingUsdPerMonth: 0,
    },
    // ~3 new posts a day to read: one daily scan is enough
    autoScan: { intervalsMinutes: [1440], maxAutoRunsPerDay: 1 },
    // Manual refresh only
    growthCollection: { autoEveryHours: null },
  },
  // Day 47.2 (approved): at most $4/month of OpenAI + X combined; allowances below share it
  starter: {
    label: "Starter",
    monthlyPriceUsd: 12,
    limits: {
      maxBrainAnalysisPosts: 100,
      maxOwnPostSyncsPerMonth: 1,
      monthlyApiCapUsd: 4,
      monthlyXPostReads: 350,
      // Day 47.3 (approved): $1 → $1.50 scoring, $0.40 → $0.80 writing; the $4 cap still binds
      monthlyScoringUsd: 1.5,
      monthlyReplyUsd: 0.8,
      maxActiveWatchlist: 8,
      maxCandidatesPerRun: 40,
      dailyPacing: true,
      maxDiscoveryTopics: 3,
      maxLeadChecksPerRun: 5,
      maxSavedLeads: 250,
      maxTrendInsightsPerDay: 5,
      maxStrategyGenerationsPerMonth: 4,
      maxSavedPeers: 10,
      maxPeerRefreshesPerMonth: 4,
      maxActiveAutomations: 5,
      maxAutomationRunsPerMonth: 250,
      maxInitialImportPosts: 50,
      autoPrepareWindow: "week",
      maxAutoPosts: 3,
      maxAutoReplySets: 3,
      maxAutoPrepareUsdPerMonth: 0.2,
      reservedManualWritingUsd: 0.2,
      maxInboxRevisionsPerDay: 25,
      maxBrainBuildsPerMonth: 2,
      maxBrainEvalRunsPerMonth: 0,
      publishWindow: "week",
      maxPublishedPosts: 3,
      maxPublishingUsdPerMonth: 0.3,
    },
    autoScan: { intervalsMinutes: [720, 1440], maxAutoRunsPerDay: 2 },
    // Weekly: ~4 collections x 20 posts = ~86 of the 600 monthly reads
    growthCollection: { autoEveryHours: 168 },
  },
  // Day 47.2 (approved): at most $10/month of OpenAI + X combined; allowances below share it
  pro: {
    label: "Pro",
    monthlyPriceUsd: 24,
    limits: {
      maxBrainAnalysisPosts: 100,
      maxOwnPostSyncsPerMonth: 2,
      monthlyApiCapUsd: 10,
      monthlyXPostReads: 900,
      // Day 47.3 (approved): $2.50 → $4 scoring, $1.20 → $2 writing; the $10 cap still binds
      monthlyScoringUsd: 4,
      monthlyReplyUsd: 2,
      maxActiveWatchlist: 15,
      maxCandidatesPerRun: 60,
      dailyPacing: true,
      maxDiscoveryTopics: 5,
      maxLeadChecksPerRun: 10,
      maxSavedLeads: 1000,
      maxTrendInsightsPerDay: 10,
      maxStrategyGenerationsPerMonth: 8,
      maxSavedPeers: 20,
      maxPeerRefreshesPerMonth: 8,
      maxActiveAutomations: 15,
      maxAutomationRunsPerMonth: 1000,
      maxInitialImportPosts: 100,
      autoPrepareWindow: "day",
      maxAutoPosts: 1,
      maxAutoReplySets: 2,
      maxAutoPrepareUsdPerMonth: 0.6,
      reservedManualWritingUsd: 0.6,
      maxInboxRevisionsPerDay: 50,
      maxBrainBuildsPerMonth: 3,
      maxBrainEvalRunsPerMonth: 0,
      publishWindow: "day",
      maxPublishedPosts: 1,
      maxPublishingUsdPerMonth: 0.75,
    },
    // 15 accounts x 4 scans = at most ~60 X requests a day
    autoScan: { intervalsMinutes: [360, 720, 1440], maxAutoRunsPerDay: 4 },
    // Every 3 days: ~10 collections x 20 posts = ~200 of the 1,500 monthly reads
    growthCollection: { autoEveryHours: 72 },
  },
  // Development and dogfooding accounts: never billed, not paced
  internal: {
    label: "Internal",
    monthlyPriceUsd: 0,
    limits: {
      maxBrainAnalysisPosts: 100,
      maxOwnPostSyncsPerMonth: 30,
      monthlyApiCapUsd: 60,
      monthlyXPostReads: 20_000,
      monthlyScoringUsd: 50,
      monthlyReplyUsd: 20,
      maxActiveWatchlist: 50,
      maxCandidatesPerRun: 100,
      dailyPacing: false,
      maxDiscoveryTopics: 10,
      maxLeadChecksPerRun: 20,
      maxSavedLeads: 5000,
      maxTrendInsightsPerDay: 30,
      maxStrategyGenerationsPerMonth: 60,
      maxSavedPeers: 50,
      maxPeerRefreshesPerMonth: 40,
      maxActiveAutomations: 50,
      maxAutomationRunsPerMonth: 5000,
      maxInitialImportPosts: 100,
      autoPrepareWindow: "day",
      maxAutoPosts: 2,
      maxAutoReplySets: 4,
      maxAutoPrepareUsdPerMonth: 5,
      reservedManualWritingUsd: 15,
      maxInboxRevisionsPerDay: 200,
      maxBrainBuildsPerMonth: 50,
      maxBrainEvalRunsPerMonth: 50,
      publishWindow: "day",
      maxPublishedPosts: 10,
      maxPublishingUsdPerMonth: 10,
    },
    autoScan: { intervalsMinutes: [30, 60, 120], maxAutoRunsPerDay: 48 },
    growthCollection: { autoEveryHours: 24 },
  },
};

/** The plan's limits with any per-user overrides on top. */
export function effectiveLimits(
  plan: PlanId,
  overrides: Partial<UsageLimits> | null | undefined,
): UsageLimits {
  return { ...PLANS[plan].limits, ...overrides };
}
