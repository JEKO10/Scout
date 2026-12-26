// Day 83: the demo accounts as database rows. `demoRows` is pure: the same
// `now` gives the same rows, ids included, so a second run replaces the first.
// `seedDemo` and `resetDemo` touch only rows with those ids (and what the app
// added under the demo profiles since). Used by scripts/qa/seed-demo.ts on
// scout_qa and by tests/day83.test.ts on scout_test.
import { createHash } from "node:crypto";

import { and, eq, inArray, isNull, notInArray, or } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import type database from "@/db";
import * as s from "@/db/schema";
import type { GoalBrainData, InterestBrainData, VoiceBrainData } from "@/lib/ai/schemas/scoutBrain";
import type { ServerEvent } from "@/lib/analytics/events";
import { ONCE_EVENTS } from "@/lib/analytics/events";
import { surfaceThreshold } from "@/lib/scout/sensitivity";
import type { OpportunityScoreBreakdown, ScoutRunStats } from "@/lib/scout/types";
import { buildTrends } from "@/lib/trends/detect";
import { freshnessPoints, totalScore } from "@/services/opportunities/score";

import { type Conversation, CONVERSATIONS, DISCOVERED, DRAFTS, OWN_POSTS, TOPICS, WATCHED } from "./demo-content";

type Db = typeof database;
/** Which demo state the signed-in user sees */
export const VIEWS = ["active", "new", "expired", "internal"] as const;
export type View = (typeof VIEWS)[number];
export type DemoOptions = {
  now: Date;
  /** The development sign-in the chosen account belongs to; without it nobody can open the accounts */
  userId?: string;
  view?: View;
  /** Start of the synthetic user ids ("test-…" in the test database) */
  prefix?: string;
};

const HOUR = 3_600_000;
const HANDLE = "demo_nora_builds_app";
const NEW_HANDLE = "demo_ivo_first_week";
const TIME_ZONE = "Europe/Belgrade";
const MODEL = "demo-data";
/** X's price per post read, in micro-USD (lib/x/pricing.ts) */
const READ_MICROS = 5_000;

/** A fixed UUID for a name */
function id(name: string): string {
  const hex = createHash("sha256").update(`scout-demo:${name}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
/** X ids far above any X has given out, within a signed 64-bit number */
const xId = (group: number, n: number) => `90${String(group).padStart(2, "0")}${String(n).padStart(15, "0")}`;

export const DEMO = {
  active: id("active"),
  fresh: id("new"),
  internal: id("internal"),
  grants: [id("grant:active"), id("grant:new"), id("grant:internal")],
  emails: ["nora@scout-demo.example", "ivo@scout-demo.example", "internal@scout-demo.example"],
};
const PROFILES = [DEMO.active, DEMO.fresh, DEMO.internal];

/** Scans, in hours before now, newest first: one a day, more often lately */
const RUNS = [0.4, 9, 27, 34, 51, 75, 99, 123, 147, 171, 195, 219, 243, 267, 291, 315];
/** Among the five newest, which is what /watchlist lists */
const FAILED_RUN = 51;

// ---- Brain -----------------------------------------------------------------------------------

function brain(name: "nora" | "ivo", at: Date) {
  const posts = name === "nora";
  const examples = (...indexes: number[]) => (posts ? indexes.map((n) => id(`post:${n}`)) : []);
  const evidence = posts ? ("observed" as const) : ("stated" as const);
  const voice: VoiceBrainData = {
    summary: "Writes short, plain posts from day-to-day work on a small SaaS product. States a view, gives one reason and stops.",
    languages: ["English"],
    perspective: "personal",
    tone: ["direct", "practical", "calm"],
    sentenceLength: "short",
    directness: "high",
    humor: "Dry, now and then",
    vocabulary: "Plain words, little jargon",
    formatting: ["single-line posts"],
    capitalization: "standard",
    emojiUsage: "none",
    postStyle: "One observation and what it means.",
    replyStyle: posts ? "Answers the question first, then adds one concrete detail." : "Not enough replies to tell",
    signaturePhrases: [],
    promotionalPatterns: [],
    avoid: ["no hashtags", "no hype"],
    examplePostIds: examples(0, 2, 6),
    confidence: posts ? "medium" : "low",
  };
  const interests: InterestBrainData = {
    topics: Object.values(TOPICS).map((topic, n) => ({ name: topic, tier: n < 2 ? "core" : "secondary", evidence, confidence: posts ? "high" : "medium", postCount: posts ? [7, 7, 4][n] : 0, examplePostIds: examples(n, n + 6) })),
    expertise: [{ area: "Pricing pages for small SaaS products", evidence, reasoning: posts ? "Describes changes made to their own pages." : "Stated in onboarding." }],
    recurringThemes: ["listening to customers", "removing steps"],
    entities: [],
    opinions: [{ statement: "A longer FAQ can't fix a confusing plan.", topic: TOPICS.pricing, examplePostIds: examples(12) }],
    lowConfidenceTopics: [],
  };
  const goals: GoalBrainData = {
    primaryGoal: "Build authority",
    occupation: "Founder of a small billing tool",
    targetAudience: ["Early SaaS founders", "Solo makers"],
    knownFor: ["Clear pricing", "Simple onboarding"],
    desiredPositioning: "The founder who explains pricing without the jargon.",
    postingAlignment: posts ? "Posts match the goal; replies to other founders are still rare." : "No posts to compare with yet.",
  };
  const stored = <T>(data: T) => ({ data, edits: {}, analyzedAt: at.toISOString(), postCount: posts ? OWN_POSTS.length : 0, holdoutPostIds: [], model: MODEL, basis: posts ? ("posts" as const) : ("onboarding" as const) });
  return {
    voiceBrain: {
      ...stored(voice),
      ...(posts && { measured: { postCount: OWN_POSTS.length, emojiShare: 0, exclamationShare: 0, lowercaseStartShare: 0, replyShare: 0, medianPostLength: 68, medianReplyLength: null } }),
    },
    interestBrain: stored(interests),
    goalBrain: stored(goals),
  };
}

// ---- Rows ------------------------------------------------------------------------------------

export function demoRows({ now, userId, view = "active", prefix = "demo" }: DemoOptions) {
  const ago = (hours: number) => new Date(now.getTime() - hours * HOUR);
  /** createdAt and updatedAt, never the database's clock */
  const at = (date: Date) => ({ createdAt: date, updatedAt: date });
  const signedIn = { active: DEMO.active, expired: DEMO.active, new: DEMO.fresh, internal: DEMO.internal }[view];
  const owner = (profile: string, name: string) => (userId && profile === signedIn ? userId : `${prefix}-user-${name}`);
  const [p, q] = PROFILES;
  const start = ago(330);

  const answers = {
    occupation: "Founder of a small billing tool",
    bio: "Demo account with invented data.",
    targetAudience: "Early SaaS founders, Solo makers",
    primaryGoal: "Build authority",
    knownFor: "Clear pricing, Simple onboarding",
    topics: Object.values(TOPICS).join(", "),
    avoidTopics: "Crypto speculation",
    voiceDescription: "Direct and practical",
    plan: "free" as const,
    onboardingCompleted: true,
    // Nothing runs on its own for a demo account
    autoScanEnabled: false,
    autoPrepareEnabled: false,
  };
  const profiles: (typeof s.profilesTable.$inferInsert)[] = [
    { id: p, userId: owner(p, "active"), displayName: "Nora (demo)", xHandle: HANDLE, ...answers, ...brain("nora", ago(329)), replyRules: ["Never start with \"Exactly\""], ...at(start) },
    { id: q, userId: owner(q, "new"), displayName: "Ivo (demo)", xHandle: NEW_HANDLE, ...answers, ...brain("ivo", ago(1)), ...at(ago(1.5)) },
    // Only to open the internal beta overview, which counts the other two as testers and never this one
    { id: DEMO.internal, userId: owner(DEMO.internal, "internal"), displayName: "Internal (demo)", ...answers, ...brain("ivo", ago(329)), plan: "internal", ...at(start) },
  ];

  const expired = view === "expired";
  const grant = (n: number, profile: string, from: Date, expiresAt: Date | null) => ({ id: DEMO.grants[n], email: DEMO.emails[n], userId: owner(profile, ["active", "new", "internal"][n]), plan: expiresAt && ("starter" as const), grantedBy: "demo-seed", note: "Demo data (scripts/qa/seed-demo.ts)", acceptedAt: from, expiresAt, ...at(from) });
  const grants: (typeof s.betaGrantsTable.$inferInsert)[] = [grant(0, p, start, expired ? ago(24) : ago(-16 * 24)), grant(1, q, ago(1.5), ago(-29 * 24)), grant(2, DEMO.internal, start, null)];

  const settings: (typeof s.notificationSettingsTable.$inferInsert)[] = PROFILES.map((profileId) => ({ profileId, timezone: TIME_ZONE, ...at(profileId === p ? start : ago(1.5)) }));

  // ---- Own X account, posts and daily counts
  const accountId = id("x-account");
  const lastRead = ago(5);
  const accounts: (typeof s.socialAccountsTable.$inferInsert)[] = [
    { id: accountId, profileId: p, platform: "x", platformUserId: xId(1, 1), handle: HANDLE, displayName: "Nora (demo)", lastSyncedAt: lastRead, ...at(start) },
  ];
  const posts: (typeof s.postsTable.$inferInsert)[] = OWN_POSTS.map((content, n) => {
    const publishedAt = ago(8 + n * 14);
    return {
      id: id(`post:${n}`), socialAccountId: accountId, platformPostId: xId(2, 1000 - n), content, url: `https://x.com/${HANDLE}/status/${xId(2, 1000 - n)}`, kind: "post",
      metrics: { likes: 4 + ((n * 7) % 23), replies: (n * 3) % 6, reposts: n % 4, quotes: n % 2, bookmarks: (n * 5) % 7, impressions: 320 + ((n * 137) % 900) },
      metricsSource: "x_api", metricsFetchedAt: lastRead, publishedAt, ...at(publishedAt),
    };
  });
  const snapshots: (typeof s.accountMetricSnapshotsTable.$inferInsert)[] = Array.from({ length: 14 }, (_, n) => {
    const capturedAt = new Date(lastRead.getTime() - n * 24 * HOUR);
    return { id: id(`followers:${n}`), profileId: p, socialAccountId: accountId, platform: "x", day: capturedAt.toISOString().slice(0, 10), capturedAt, followers: 1_284 - n * 4 - (n % 3), following: 310, postCount: 540 - n * 2 };
  });

  // ---- Watchlist and discovery
  const latestScan = ago(RUNS[0]);
  const watch = (profileId: string, name: string, n: number, created: Date, scanned: Date | null): typeof s.watchlistAccountsTable.$inferInsert => ({
    id: id(`watch:${name}:${n}`), profileId, platform: "x", platformUserId: xId(3, n + 1), handle: WATCHED[n].handle, displayName: WATCHED[n].name, notes: WATCHED[n].note, isActive: true, lastScannedAt: scanned, ...at(created),
  });
  const watchlist = [
    ...WATCHED.map((_, n) => ({ ...watch(p, "active", n, ago(328), latestScan), isActive: n < WATCHED.length - 1 })),
    ...[0, 1, 2].map((n) => watch(q, "new", n, ago(0.9), null)),
  ];
  const discoveryId = id("discovery");
  const discovery: (typeof s.discoveryTopicsTable.$inferInsert)[] = [
    { id: discoveryId, profileId: p, name: "Pricing page feedback", description: "Founders asking for a second opinion on their pricing", keywords: ["pricing page", "pricing feedback"], excludedKeywords: ["crypto"], isActive: true, lastSearchedAt: latestScan, ...at(ago(300)) },
  ];

  // ---- Conversations: a candidate each, and an opportunity when it scored high enough
  const done = (hours: number) => new Date(ago(hours).getTime() + 40_000);
  const threshold = surfaceThreshold("balanced");
  const found = CONVERSATIONS.map((c, n) => {
    // The first scan after the post that finished
    const run = Math.max(...RUNS.filter((hours) => hours < c.hoursAgo && hours !== FAILED_RUN));
    const postedAt = ago(c.hoursAgo);
    const [relevance, goalAlignment, expertiseFit, audienceValue, novelty] = c.parts;
    const scoreBreakdown: OpportunityScoreBreakdown = { relevance, goalAlignment, expertiseFit, freshness: freshnessPoints(postedAt, ago(run)), audienceValue, novelty };
    const score = totalScore(scoreBreakdown);
    const handle = c.by === null ? DISCOVERED : WATCHED[c.by].handle;
    const platformPostId = xId(4, 1000 - n);
    return { c, run, score, surfaced: c.outcome !== "below", shared: {
      profileId: p, platform: "x" as const, platformPostId, authorHandle: handle, authorPlatformUserId: c.by === null ? xId(3, 99) : xId(3, c.by + 1), content: c.text,
      score, scoreBreakdown, reason: c.reason, suggestedAngle: c.angle, topic: TOPICS[c.topic], discoveryTopicId: c.by === null ? discoveryId : null, postedAt,
    } };
  });
  for (const f of found) if (f.surfaced !== f.score >= threshold) throw new Error(`demo data: "${f.c.key}" scores ${f.score}, which doesn't fit "${f.c.outcome}"`);

  const link = (f: (typeof found)[number]) => `https://x.com/${f.shared.authorHandle}/status/${f.shared.platformPostId}`;
  const metrics = (n: number) => ({ likes: 6 + ((n * 11) % 40), replies: 1 + ((n * 5) % 12), reposts: n % 5, impressions: 900 + ((n * 331) % 4000) });
  const candidates: (typeof s.scoutCandidatesTable.$inferInsert)[] = found.map((f, n) => ({
    ...f.shared, id: id(`candidate:${f.c.key}`), runId: id(`run:${f.run}`), watchlistAccountId: f.c.by === null ? null : id(`watch:active:${f.c.by}`), url: link(f), kind: "post", metrics: metrics(n), source: "x_api", shouldEngage: f.surfaced, scoredAt: done(f.run), ...at(done(f.run)),
  }));

  const STATUS: Record<Conversation["outcome"], s.Opportunity["status"]> = { replies: "new", new: "new", saved: "saved", dismissed: "dismissed", replied: "replied", copied: "replied", opened: "reply_opened", below: "new" };
  const opportunities: (typeof s.opportunitiesTable.$inferInsert)[] = [];
  const replies: (typeof s.repliesTable.$inferInsert)[] = [];
  const intents: (typeof s.replyIntentsTable.$inferInsert)[] = [];
  const decisions: (typeof s.inboxDecisionsTable.$inferInsert)[] = [];
  const aiUsage: (typeof s.aiUsageTable.$inferInsert)[] = [];
  const spent = (name: string, operation: s.AiOperation, costMicros: number, when: Date, scoutRunId: string | null = null) =>
    aiUsage.push({ id: id(`ai:${name}`), profileId: p, scoutRunId, operation, model: MODEL, inputTokens: 1_800, cachedInputTokens: 0, outputTokens: 400, reasoningTokens: 0, costUsd: costMicros / 1e6, costMicros, createdAt: when });
  const decide = (itemKey: string, itemType: "reply" | "post" | "conversation", decision: "approved" | "dismissed" | "saved", topic: string, when: Date) =>
    decisions.push({ id: id(`decision:${itemKey}`), profileId: p, itemKey, itemType, decision, meta: { topic }, ...at(when) });

  for (const f of found.filter((x) => x.surfaced)) {
    const { c } = f;
    const opportunityId = id(`opportunity:${c.key}`);
    const written = done(f.run);
    /** When the user got to it: half an hour after the scan, or just now for the newest scan */
    const acted = new Date(Math.min(written.getTime() + HOUR / 2, now.getTime() - 60_000));
    opportunities.push({ ...f.shared, id: opportunityId, scoutRunId: id(`run:${f.run}`), postUrl: link(f), status: STATUS[c.outcome], createdAt: written, updatedAt: c.outcome === "new" ? written : acted });
    const handedOver = c.outcome === "replied" || c.outcome === "copied" || c.outcome === "opened";
    for (const [n, [variant, content]] of (c.replies ?? []).entries()) {
      replies.push({ id: id(`reply:${c.key}:${n}`), opportunityId, variant, originalContent: content, content, status: handedOver ? "approved" : "draft", ...at(acted) });
    }
    if (c.replies) spent(`reply:${c.key}`, "reply_generation", 15_000, acted);
    const itemKey = `opportunity:${opportunityId}`;
    if (c.outcome === "saved" || c.outcome === "dismissed") decide(itemKey, "conversation", c.outcome, TOPICS[c.topic], acted);
    if (!handedOver) continue;
    decide(itemKey, "reply", "approved", TOPICS[c.topic], acted);
    const confirmed = c.outcome !== "opened";
    intents.push({
      id: id(`intent:${c.key}`), profileId: p, opportunityId, replyId: id(`reply:${c.key}:0`), platformPostId: f.shared.platformPostId, text: c.replies![0][1],
      source: c.outcome === "copied" ? "clipboard" : "x_web_intent", status: confirmed ? "confirmed" : "opened", previousStatus: "new", openedAt: acted, confirmedAt: confirmed ? acted : null, ...at(acted),
    });
  }

  // ---- Scans
  const reads = (hours: number) => (hours === FAILED_RUN ? 0 : 6 + 2 * found.filter((f) => f.run === hours).length);
  const runs: (typeof s.scoutRunsTable.$inferInsert)[] = RUNS.map((hours) => {
    const mine = found.filter((f) => f.run === hours);
    const surfaced = mine.filter((f) => f.surfaced).length;
    const failed = hours === FAILED_RUN;
    const active = WATCHED.length - 1;
    const stats: ScoutRunStats = {
      accountsTotal: active, accountsScanned: active, accountsFailed: 0, postsFetched: reads(hours), duplicates: 0,
      filtered: { repost: 1, empty: 0, too_old: reads(hours) - mine.length - 2, already_seen: 0, reply: 1, quote_without_context: 0 },
      candidates: mine.length, sources: { x_api: active }, failures: [],
      xApi: { requests: active, failed: 0, retried: 0, postsReturned: reads(hours) }, planXReads: reads(hours), sharedFetch: { fetched: active, reused: 0 },
      scoring: { scored: mine.length, unscored: 0, surfaced, strategy: "baseline", models: [MODEL], calls: mine.length ? 1 : 0, failedCalls: 0 },
    };
    if (mine.length) spent(`run:${hours}`, "opportunity_scoring", 6_000 * mine.length, done(hours), id(`run:${hours}`));
    return {
      id: id(`run:${hours}`), profileId: p, status: failed ? "failed" : "completed", trigger: "manual", opportunitiesFound: surfaced,
      error: failed ? "The scan was interrupted. (demo)" : null, stats: failed ? null : stats, startedAt: ago(hours), completedAt: done(hours), createdAt: ago(hours), updatedAt: done(hours),
    };
  });

  // ---- Trends: computed by the app's own detection from the candidates above
  const open = new Set(["new", "saved"]);
  const isOpen = (f: (typeof found)[number]) => f.surfaced && open.has(STATUS[f.c.outcome]);
  const finished = RUNS.filter((hours) => hours !== FAILED_RUN).map(ago);
  const hoursScanned = (from: number, to: number) => new Set(finished.filter((d) => d >= ago(from) && d < ago(to)).map((d) => d.toISOString().slice(0, 13))).size;
  const trends: (typeof s.trendsTable.$inferInsert)[] = buildTrends(
    found.map((f, n) => ({ id: id(`candidate:${f.c.key}`), label: f.shared.topic, content: f.c.text, authorKey: f.shared.authorPlatformUserId, postedAt: f.shared.postedAt, score: f.score, metrics: metrics(n), discoveryTopicId: f.shared.discoveryTopicId, reason: f.c.reason, shouldEngage: f.surfaced, openOpportunity: isOpen(f) })),
    { collectingSince: ago(RUNS.at(-1)!), scansInCurrentWindow: hoursScanned(24, 0), scansInPreviousWindow: hoursScanned(48, 24), scanDays: [...new Set(finished.map((d) => d.toISOString().slice(0, 10)))] },
    now,
  ).map(({ representativeIds, ...trend }) => ({
    // memberKeys (for the history, which is off) has no column: it isn't written
    ...trend, id: id(`trend:${trend.key}`), profileId: p, representativeCandidateIds: representativeIds, saved: trend.label === TOPICS.pricing, createdAt: trend.firstPostAt, updatedAt: latestScan,
  }));

  // ---- Drafts
  /** Plans fall on a full hour */
  const planned = (inHours: number) => new Date(Math.floor((now.getTime() + inHours * HOUR) / HOUR) * HOUR);
  const drafts: (typeof s.contentDraftsTable.$inferInsert)[] = DRAFTS.map((d, n) => {
    const created = ago(d.createdHoursAgo);
    const postedAt = d.postedHoursAgo === undefined ? null : ago(d.postedHoursAgo);
    const archivedAt = d.archivedHoursAgo === undefined ? null : ago(d.archivedHoursAgo);
    if (d.origin === "scout") spent(`draft:${d.key}`, "content_generation", 14_000, created);
    if (postedAt) decide(`draft:${id(`draft:${d.key}`)}`, "post", "approved", TOPICS[d.topic], new Date(postedAt.getTime() - HOUR));
    return {
      id: id(`draft:${d.key}`), profileId: p, title: d.title, goal: "build_authority", format: d.posts.length > 1 ? "thread" : "post", tone: "conversational", length: "medium", status: d.status, posts: d.posts,
      topic: TOPICS[d.topic], origin: d.origin, review: d.review ?? null, plannedAt: d.plannedInHours === undefined ? null : planned(d.plannedInHours), timeZone: d.plannedInHours === undefined ? null : TIME_ZONE,
      publishedConfirmedAt: postedAt, publishedUrl: postedAt ? `https://x.com/${HANDLE}/status/${xId(5, n + 1)}` : null, archivedAt, createdAt: created, updatedAt: archivedAt ?? postedAt ?? created,
    };
  });
  spent("brain", "brain_creation", 170_000, ago(329));

  // ---- The month's spending, in the months it happened
  const months = new Map<string, { micros: number; calls: number }>();
  const add = (when: Date, micros: number, calls: number) => {
    const month = `${when.toISOString().slice(0, 7)}-01`;
    const sum = months.get(month) ?? { micros: 0, calls: 0 };
    months.set(month, { micros: sum.micros + micros, calls: sum.calls + calls });
  };
  for (const row of aiUsage) add(row.createdAt!, row.costMicros!, 1);
  for (const hours of RUNS) add(ago(hours), reads(hours) * READ_MICROS, reads(hours) ? 1 : 0);
  const spendMonths: (typeof s.apiSpendMonthsTable.$inferInsert)[] = [...months].map(([month, sum]) => ({ id: id(`spend:${month}`), profileId: p, month, committedMicros: sum.micros, calls: sum.calls, ...at(ago(0.3)) }));

  // ---- Product events (names only), for the internal beta overview
  const event = (profileId: string, name: ServerEvent, when: Date, n = 0): typeof s.analyticsEventsTable.$inferInsert => ({ id: id(`event:${profileId}:${name}:${n}`), name, profileId, once: ONCE_EVENTS.has(name), createdAt: when });
  const events = [
    event(p, "signup_completed", start), event(p, "onboarding_completed", ago(327)), event(p, "first_watchlist_added", ago(328)), event(p, "first_scan_completed", done(315)),
    event(p, "first_opportunity_viewed", ago(290)), event(p, "first_reply_generated", ago(242)), event(p, "first_useful_recommendation", ago(242)), event(p, "first_reply_on_x", ago(242)),
    ...[320, 291, 243, 219, 195, 171, 99, 75, 34, 9].map((hours, n) => event(p, "app_active", ago(hours), n)),
    event(q, "signup_completed", ago(1.5)), event(q, "onboarding_completed", ago(0.8)), event(q, "first_watchlist_added", ago(0.9)),
  ];

  return { profiles, grants, settings, accounts, posts, snapshots, watchlist, discovery, runs, candidates, opportunities, replies, intents, decisions, drafts, trends, aiUsage, spendMonths, events };
}

// ---- Writing -----------------------------------------------------------------------------------

/** Everything the demo owns. A profile takes its rows with it; events and grants have no such link */
function removal(db: Db): [BatchItem<"pg">, ...BatchItem<"pg">[]] {
  return [
    db.delete(s.analyticsEventsTable).where(inArray(s.analyticsEventsTable.profileId, PROFILES)),
    db.delete(s.accountDeletionsTable).where(inArray(s.accountDeletionsTable.profileId, PROFILES)),
    // By address too: extending a grant with beta-grants.ts closes the row and opens another
    db.delete(s.betaGrantsTable).where(or(inArray(s.betaGrantsTable.id, DEMO.grants), inArray(s.betaGrantsTable.email, DEMO.emails))),
    db.delete(s.profilesTable).where(inArray(s.profilesTable.id, PROFILES)),
  ];
}

/** Why this sign-in can't be given a demo account: it has a Scout account or an invitation of its own, which the seed never touches */
export async function signInProblem(db: Db, userId: string): Promise<string | null> {
  const g = s.betaGrantsTable;
  const [[profile], [grant]] = await Promise.all([
    db.select({ id: s.profilesTable.id }).from(s.profilesTable).where(and(eq(s.profilesTable.userId, userId), notInArray(s.profilesTable.id, PROFILES))),
    db.select({ id: g.id }).from(g).where(and(eq(g.userId, userId), isNull(g.revokedAt), notInArray(g.id, DEMO.grants), notInArray(g.email, DEMO.emails))),
  ]);
  if (profile) return "this sign-in already has its own Scout account in this database. Use another one";
  return grant ? "this sign-in already has its own invitation in this database. Use another one" : null;
}

/** Replaces the demo rows, all or nothing. Returns how many rows each part has */
export async function seedDemo(db: Db, options: DemoOptions): Promise<Record<string, number>> {
  const problem = options.userId ? await signInProblem(db, options.userId) : null;
  if (problem) throw new DemoRefusal(problem);
  const rows = demoRows(options);
  await db.batch([
    ...removal(db),
    db.insert(s.profilesTable).values(rows.profiles),
    db.insert(s.betaGrantsTable).values(rows.grants),
    db.insert(s.notificationSettingsTable).values(rows.settings),
    db.insert(s.socialAccountsTable).values(rows.accounts),
    db.insert(s.postsTable).values(rows.posts),
    db.insert(s.accountMetricSnapshotsTable).values(rows.snapshots),
    db.insert(s.watchlistAccountsTable).values(rows.watchlist),
    db.insert(s.discoveryTopicsTable).values(rows.discovery),
    db.insert(s.scoutRunsTable).values(rows.runs),
    db.insert(s.scoutCandidatesTable).values(rows.candidates),
    db.insert(s.opportunitiesTable).values(rows.opportunities),
    db.insert(s.repliesTable).values(rows.replies),
    db.insert(s.replyIntentsTable).values(rows.intents),
    db.insert(s.inboxDecisionsTable).values(rows.decisions),
    db.insert(s.contentDraftsTable).values(rows.drafts),
    db.insert(s.trendsTable).values(rows.trends),
    db.insert(s.aiUsageTable).values(rows.aiUsage),
    db.insert(s.apiSpendMonthsTable).values(rows.spendMonths),
    db.insert(s.analyticsEventsTable).values(rows.events),
  ]);
  return Object.fromEntries(Object.entries(rows).map(([name, list]) => [name, list.length]));
}

export async function resetDemo(db: Db): Promise<void> {
  await db.batch(removal(db));
}

/** A refusal whose message is safe to print */
export class DemoRefusal extends Error {}
