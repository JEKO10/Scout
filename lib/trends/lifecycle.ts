// Day 59 Trend Intelligence 2.0: where a trend is in its life, why Scout
// thinks so, and what the user could do about it. Deterministic code over the
// trend row Scout stored after its last scan (lib/trends/detect.ts): no I/O,
// no AI, no X. Every function takes the reference time it judges against.
//
// The stored status is the momentum at scan time (two equal 24 h windows,
// compared only when Scans covered both). It doesn't age by itself: a trend
// that was "rising" three days ago and hasn't been checked since is not
// rising now. So the lifecycle is read at `now` from the stored counts, the
// daily activity and how long ago Scout last looked.
//
// Momentum (lifecycle) and personal relevance stay separate: relevance never
// makes a topic "rising", and popularity never makes it relevant. They meet
// only in the opportunity score, where the stored relevance part weighs most.

import { CLOCK_SKEW_MS, TIMING_HOURS, timingOf } from "@/lib/opportunities/radar";

import { WINDOW_HOURS } from "./detect";
import type { DailyCount, TrendConfidence, TrendMomentum, TrendOpportunityBreakdown, TrendStatus } from "./types";

const HOUR_MS = 3_600_000;

export const TREND_LIFECYCLES = ["emerging", "rising", "established", "cooling", "insufficient"] as const;
export type TrendLifecycle = (typeof TREND_LIFECYCLES)[number];

export const LIFECYCLE_LABEL: Record<TrendLifecycle, string> = {
  emerging: "Emerging",
  rising: "Rising",
  established: "Established",
  cooling: "Cooling",
  insufficient: "Insufficient data",
};

/**
 * Thresholds, each tied to a number Scout already uses:
 * - momentumValidHours 24: the momentum window (detect.ts WINDOW_HOURS). A
 *   "rising" measured longer ago than one window describes a window that's over.
 * - staleDataHours 72: where the trend score's freshness part reaches 0
 *   (detect.ts). Not recomputed for that long, nothing about it is current.
 * - quietHours 48: Home stops offering a conversation after 48 h
 *   (INBOX_MAX_AGE_HOURS.conversation). No new post for that long while Scout
 *   kept scanning means it went quiet.
 * - quietCheckedHours 24: "kept scanning" = recomputed at least one window
 *   after the latest post. Without that, silence isn't evidence of anything.
 * - quietScanDays 2 (Day 59.1): when the trend records which days had a scan,
 *   silence counts only after scans on at least two days after the latest
 *   post's day: one scan can miss a quiet conversation.
 * - maxScanRatio 2 (Day 59.1): two windows are compared only when neither had
 *   more than twice the scanning of the other (in distinct scan hours). More
 *   posts in a window scanned three times as often is coverage, not growth.
 * - established 3 days · 5 posts · 3 accounts: posts on several of the days
 *   Scout collected, with medium-confidence volume (detect.ts confidence).
 * - minWindowAuthors 2: growth in the current window must come from at least
 *   two accounts (MIN_AUTHORS), or it's one account posting a lot.
 */
export const LIFECYCLE = {
  momentumValidHours: WINDOW_HOURS,
  staleDataHours: 72,
  quietHours: TIMING_HOURS.aging,
  quietCheckedHours: WINDOW_HOURS,
  quietScanDays: 2,
  maxScanRatio: 2,
  establishedDays: 3,
  establishedPosts: 5,
  establishedAuthors: 3,
  minWindowAuthors: 2,
} as const;

/** What the lifecycle reads: the stored trend row */
export type LifecycleInput = {
  status: TrendStatus;
  confidence: TrendConfidence;
  momentum: TrendMomentum;
  dailyCounts: DailyCount[];
  postCount: number;
  authorCount: number;
  firstPostAt: Date;
  lastPostAt: Date;
  /** When Scout last recomputed it (after a scan) */
  updatedAt: Date;
};

export type LifecycleRead = {
  lifecycle: TrendLifecycle;
  /** One sentence: what the lifecycle is based on */
  reason: string;
  /** Hours since the latest post; null when the timestamps can't be trusted */
  hoursSinceLast: number | null;
  /** Hours since Scout last recomputed the trend; null when invalid */
  checkedHoursAgo: number | null;
  /** Not recomputed for staleDataHours or more */
  stale: boolean;
  /** Days with at least one post, of the days shown */
  activeDays: number;
  /** Days in the observation period since Scout began collecting */
  collectedDays: number;
  /** Of those, days with a scan; null on trends that didn't record it (before Day 59.1) */
  scannedDays: number | null;
};

const valid = (date: Date) => date instanceof Date && !Number.isNaN(date.getTime());
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function hoursLabel(hours: number): string {
  if (hours < 1) return "under an hour";
  if (hours < 48) return plural(Math.round(hours), "hour", "hours");
  return plural(Math.round(hours / 24), "day", "days");
}

export function trendLifecycle(t: LifecycleInput, now: Date): LifecycleRead {
  const activeDays = t.dailyCounts.filter((d) => d.posts > 0).length;
  const collectedDays = t.dailyCounts.length;
  const knowsScans = t.dailyCounts.some((d) => typeof d.scanned === "boolean");
  const scannedDays = knowsScans ? t.dailyCounts.filter((d) => d.scanned).length : null;
  const base = { activeDays, collectedDays, scannedDays };
  const future = now.getTime() + CLOCK_SKEW_MS;
  if (
    !valid(now) ||
    !valid(t.firstPostAt) ||
    !valid(t.lastPostAt) ||
    !valid(t.updatedAt) ||
    t.lastPostAt.getTime() > future ||
    t.updatedAt.getTime() > future ||
    t.firstPostAt.getTime() > t.lastPostAt.getTime()
  ) {
    return { ...base, lifecycle: "insufficient", reason: "Its post times can't be trusted, so Scout won't judge its momentum.", hoursSinceLast: null, checkedHoursAgo: null, stale: false };
  }
  const hoursSinceLast = Math.max(0, now.getTime() - t.lastPostAt.getTime()) / HOUR_MS;
  const checkedHoursAgo = Math.max(0, now.getTime() - t.updatedAt.getTime()) / HOUR_MS;
  const read = (lifecycle: TrendLifecycle, reason: string, stale = false): LifecycleRead => ({ ...base, lifecycle, reason, hoursSinceLast, checkedHoursAgo, stale });

  if (t.postCount === 0) {
    return read("insufficient", "The posts it was based on are no longer available. Scout fills it in again when a scan finds new ones.");
  }
  if (checkedHoursAgo >= LIFECYCLE.staleDataHours) {
    return read("insufficient", `Scout last checked it ${hoursLabel(checkedHoursAgo)} ago. Run Scout to see where it stands now.`, true);
  }
  const established = () =>
    activeDays >= LIFECYCLE.establishedDays && t.postCount >= LIFECYCLE.establishedPosts && t.authorCount >= LIFECYCLE.establishedAuthors
      ? read("established", `Posts on ${activeDays} different days in the last ${collectedDays}, from ${plural(t.authorCount, "account", "accounts")}.`)
      : null;

  // Quiet: no new post for a while, and Scout really looked in the meantime
  if (hoursSinceLast >= LIFECYCLE.quietHours) {
    const checkedAfterLast = (t.updatedAt.getTime() - t.lastPostAt.getTime()) / HOUR_MS;
    const lastDay = t.lastPostAt.toISOString().slice(0, 10);
    const scansSince = knowsScans ? t.dailyCounts.filter((d) => d.scanned && d.day > lastDay).length : null;
    const lookedEnough = checkedAfterLast >= LIFECYCLE.quietCheckedHours && (scansSince === null || scansSince >= LIFECYCLE.quietScanDays);
    if (lookedEnough) return read("cooling", `No new post in ${hoursLabel(hoursSinceLast)}, although Scout kept scanning.`);
    return established() ?? read("insufficient", `Latest post ${hoursLabel(hoursSinceLast)} ago, and Scout scanned too little since to tell whether it went quiet.`);
  }

  const { current, previous, comparable } = t.momentum;
  const scans = t.momentum.scans;
  const unevenScans =
    scans && Math.min(scans.current, scans.previous) > 0 && Math.max(scans.current, scans.previous) > LIFECYCLE.maxScanRatio * Math.min(scans.current, scans.previous)
      ? `Scout scanned in ${plural(scans.current, "hour", "separate hours")} in the last ${t.momentum.windowHours} h and ${plural(scans.previous, "hour", "separate hours")} the ${t.momentum.windowHours} h before: the difference in posts can come from that.`
      : null;

  if (t.status === "declining" && comparable) {
    if (checkedHoursAgo > LIFECYCLE.momentumValidHours) {
      return established() ?? read("insufficient", `Its decline was measured ${hoursLabel(checkedHoursAgo)} ago. Run Scout to see where it stands now.`);
    }
    if (unevenScans) return established() ?? read("insufficient", unevenScans);
    return read("cooling", `${plural(current, "post", "posts")} in the last ${t.momentum.windowHours} h, down from ${previous} in the ${t.momentum.windowHours} h before.`);
  }

  const growing = comparable && (t.status === "rising" || t.status === "emerging" || (t.status === "newly_detected" && current >= 2));
  if (growing) {
    const authors = t.momentum.currentAuthors;
    if (checkedHoursAgo > LIFECYCLE.momentumValidHours) {
      return established() ?? read("insufficient", `Its growth was measured ${hoursLabel(checkedHoursAgo)} ago. Run Scout to see whether it continues.`);
    }
    if (unevenScans) return established() ?? read("insufficient", unevenScans);
    if (typeof authors === "number" && authors < LIFECYCLE.minWindowAuthors) {
      return established() ?? read("insufficient", `The recent posts came from one account: that's one voice, not a trend yet.`);
    }
    if (t.status === "rising") {
      const growth = t.momentum.growthPct === null ? "" : ` (+${t.momentum.growthPct}%)`;
      return read("rising", `${current} posts in the last ${t.momentum.windowHours} h vs ${previous} in the ${t.momentum.windowHours} h before${growth}.`);
    }
    return read("emerging", `New in your scans: ${current} posts in the last ${t.momentum.windowHours} h after ${previous === 0 ? "none" : previous} the ${t.momentum.windowHours} h before.`);
  }

  const steady = established();
  if (steady) return steady;
  if (!comparable) {
    return read("insufficient", "Scout's scans don't cover two comparable 24 h windows yet, so it can't tell whether this is growing.");
  }
  return read("insufficient", `Too few posts to tell where it's going (${plural(t.postCount, "post", "posts")} from ${plural(t.authorCount, "account", "accounts")}).`);
}

// ---- Ranking ----------------------------------------------------------------------------

/** The momentum part (0–20) of the opportunity score, by lifecycle (detect.ts OPPORTUNITY_MOMENTUM) */
export const LIFECYCLE_OPPORTUNITY: Record<TrendLifecycle, number> = {
  emerging: 18,
  rising: 20,
  established: 10,
  cooling: 2,
  insufficient: 0,
};

/**
 * The opportunity score (0–100) at `now`: the stored score with its momentum
 * part replaced by the lifecycle's. Never above the stored score, like the
 * Opportunity Radar: time can only take momentum away. Relevance, audience,
 * conversations, openings and confidence stay as scored.
 */
export function liveOpportunity(t: { opportunityScore: number | null; opportunityBreakdown: TrendOpportunityBreakdown | null }, lifecycle: TrendLifecycle): number {
  const stored = t.opportunityScore ?? 0;
  const momentum = t.opportunityBreakdown?.momentum;
  if (typeof momentum !== "number") return stored;
  return Math.max(0, Math.min(100, stored, stored - momentum + LIFECYCLE_OPPORTUNITY[lifecycle]));
}

/** The stored parts with momentum as liveOpportunity counts it: the parts add up to the live score */
export function liveBreakdown(b: TrendOpportunityBreakdown, lifecycle: TrendLifecycle): TrendOpportunityBreakdown {
  return { ...b, momentum: Math.min(b.momentum, LIFECYCLE_OPPORTUNITY[lifecycle]) };
}

// ---- One reading for every consumer (Day 59.1) ------------------------------------------

/**
 * Lifecycles Scout may put forward on its own as something to write about
 * (Home's post topic, the Daily Mission, Autopilot). Cooling and Insufficient
 * data aren't: weak evidence is for monitoring. A trend the user saved is
 * their choice and always stays available.
 */
export const PROMOTABLE: ReadonlySet<TrendLifecycle> = new Set<TrendLifecycle>(["emerging", "rising", "established"]);

/** Day 64: a saved trend whose posts were removed from X has nothing left to promote it on (until a scan refills it) */
export function isPromotable(t: { saved: boolean; lifecycle: TrendLifecycle; postCount?: number }): boolean {
  return t.postCount !== 0 && (t.saved || PROMOTABLE.has(t.lifecycle));
}

export type Ranked<T> = T & { lifecycle: TrendLifecycle; liveScore: number };

/**
 * Stored trends with their lifecycle and live opportunity score at `now`, in
 * the order every recommendation uses: saved first (the user's choice), then
 * the live score, relevance, the newer post, the id.
 */
export function rankTrends<T extends LifecycleInput & { id: string; saved: boolean; relevance: number; opportunityScore: number | null; opportunityBreakdown: TrendOpportunityBreakdown | null }>(
  rows: T[],
  now: Date,
): Ranked<T>[] {
  return rows
    .map((row) => {
      const lifecycle = trendLifecycle(row, now).lifecycle;
      return { ...row, lifecycle, liveScore: liveOpportunity(row, lifecycle) };
    })
    .sort(
      (a, b) =>
        Number(b.saved) - Number(a.saved) ||
        b.liveScore - a.liveScore ||
        b.relevance - a.relevance ||
        (b.lastPostAt.getTime() || 0) - (a.lastPostAt.getTime() || 0) ||
        a.id.localeCompare(b.id),
    );
}

/**
 * The status other modules name (automations, the growth strategy's
 * evidence), in the stored vocabulary: never a growth claim the lifecycle
 * doesn't support now. Anything else stays as stored.
 */
export function currentStatus(t: LifecycleInput, now: Date): TrendStatus {
  const lifecycle = trendLifecycle(t, now).lifecycle;
  if (lifecycle === "emerging" || lifecycle === "rising") return t.status === "newly_detected" ? "emerging" : t.status;
  if (lifecycle === "cooling") return "declining";
  if (t.status === "emerging" || t.status === "rising" || t.status === "newly_detected") return lifecycle === "established" ? "stable" : "insufficient_history";
  return t.status;
}

// ---- Relevance --------------------------------------------------------------------------

export type RelevanceLevel = "high" | "medium" | "low" | "unknown";

/** Personal relevance, kept apart from momentum. Without a Scout Brain it isn't personal yet. */
export function relevanceLevel(relevance: number, hasBrain: boolean): RelevanceLevel {
  if (!hasBrain) return "unknown";
  return relevance >= 70 ? "high" : relevance >= 45 ? "medium" : "low";
}

export const RELEVANCE_LABEL: Record<RelevanceLevel, string> = {
  high: "High",
  medium: "Medium",
  low: "Low",
  unknown: "Not personalised yet",
};

// ---- Evidence ---------------------------------------------------------------------------

export type TrendEvidence = {
  /** Facts Scout stored: counts, dates, X's engagement numbers */
  observed: string[];
  /** Scout's own read: lifecycle, relevance, confidence, coverage */
  assessed: string[];
};

export function trendEvidence(
  t: LifecycleInput & { engagement: number; relevance: number },
  read: LifecycleRead,
  ctx: { hasBrain: boolean; openings: number },
): TrendEvidence {
  const observed = [`${plural(t.postCount, "post", "posts")} from ${plural(t.authorCount, "account", "accounts")} in your scans`];
  if (t.momentum.comparable) observed.push(`${t.momentum.current} in the last ${t.momentum.windowHours} h vs ${t.momentum.previous} the ${t.momentum.windowHours} h before`);
  if (read.collectedDays > 0) {
    observed.push(
      read.scannedDays === null
        ? `Posts on ${read.activeDays} of the last ${plural(read.collectedDays, "day", "days")}`
        : `Posts on ${read.activeDays} of the last ${plural(read.collectedDays, "day", "days")}; Scout scanned on ${read.scannedDays} of them`,
    );
  }
  if (read.hoursSinceLast !== null) observed.push(`Latest post ${hoursLabel(read.hoursSinceLast)} ago`);
  observed.push(t.engagement > 0 ? `${t.engagement} likes, replies and reposts on X` : "No engagement numbers recorded");
  if (ctx.openings > 0) observed.push(`${plural(ctx.openings, "open conversation", "open conversations")} in your Opportunities`);

  const assessed = [`${LIFECYCLE_LABEL[read.lifecycle]}: ${read.reason}`];
  if (!ctx.hasBrain) assessed.push("Relevance isn't personal yet: Scout has no Scout Brain for you");
  else if (t.relevance >= 70) assessed.push(`Close to your Scout Brain (${t.relevance}/100)`);
  else if (t.relevance >= 45) assessed.push(`Partly relevant to you (${t.relevance}/100)`);
  else assessed.push(`Not close to your topics (${t.relevance}/100)`);
  if (t.confidence === "low") assessed.push("Thin data: few posts or accounts");
  assessed.push("A sample of your niche, not all of X");
  return { observed, assessed };
}

// ---- Next action ------------------------------------------------------------------------

export type TrendActionKind = "join" | "thread" | "post" | "expert" | "question" | "monitor";

export type TrendAction = {
  kind: TrendActionKind;
  title: string;
  text: string;
  /** Where the user does it inside Scout; null = nothing to open */
  href: string | null;
  cta: string | null;
  /** A short-form video idea: a suggestion only, Scout makes and posts no video */
  video: string | null;
  /** Set when doing it with Scout's help needs writing budget that's used up */
  budgetNote: string | null;
};

export const BUDGET_NOTE = "This month's writing budget is used up, so Scout can't draft it. You can still write it yourself.";

/** An open opportunity for this trend, and whether its post is still current */
export type TrendOpening = { opportunityId: string; postedAt: Date | null };

/**
 * One next step, from the lifecycle and stored facts. Weak evidence always
 * means "keep monitoring"; nothing is ever done for the user: every action
 * opens an existing flow (Opportunities, Content Studio) for them to decide.
 */
export function trendNextAction(
  t: { id: string; label: string; relevance: number; confidence: TrendConfidence; postCount: number; authorCount: number },
  read: LifecycleRead,
  ctx: { hasBrain: boolean; openings: TrendOpening[]; writingBudgetLeft: boolean; now: Date },
): TrendAction {
  const studio = `/studio?trend=${t.id}`;
  const budgetNote = ctx.writingBudgetLeft ? null : BUDGET_NOTE;
  // The best-scored open conversation whose post is still current (≤ 12 h, the Radar's "active")
  const opening = ctx.openings.find((o) => ["fresh", "active"].includes(timingOf(o.postedAt, ctx.now).state)) ?? null;
  const joinHref = opening ? `/opportunities/${opening.opportunityId}` : null;

  if (read.lifecycle === "insufficient" || read.lifecycle === "cooling" || t.confidence === "low") {
    const why =
      read.lifecycle === "cooling" ? "It's going quiet: not the moment for new content on it." : read.lifecycle === "insufficient" ? read.reason : "The data is still thin.";
    return {
      kind: "monitor",
      title: "Keep monitoring",
      text: `${why} Save it to keep it on your list; Scout updates it after your scans.`,
      href: joinHref,
      cta: joinHref ? "Its open conversation →" : null,
      video: null,
      budgetNote: null,
    };
  }

  const video =
    (read.lifecycle === "rising" || read.lifecycle === "established") && ctx.hasBrain && t.relevance >= 70
      ? `A 30–60 second video explaining "${t.label}" in your own words could also work. A suggestion only: Scout doesn't make or post videos.`
      : null;

  if (joinHref && (read.lifecycle === "emerging" || read.lifecycle === "rising")) {
    return { kind: "join", title: "Join the conversation", text: "One of its conversations is active now: a useful reply where people are already talking.", href: joinHref, cta: "Open the conversation →", video, budgetNote };
  }
  if (read.lifecycle === "emerging") {
    return { kind: "question", title: "Ask your audience", text: "It's early: a question about it can start the conversation in your own replies.", href: studio, cta: "Prepare content →", video, budgetNote };
  }
  if (read.lifecycle === "rising") {
    const thread = t.postCount >= 8 && t.authorCount >= 4;
    return thread
      ? { kind: "thread", title: "Write a thread", text: "Many accounts are adding to it: a thread can bring the threads together with your take.", href: studio, cta: "Prepare content →", video, budgetNote }
      : { kind: "post", title: "Write a post", text: "It's picking up: a short post with your view while it's active.", href: studio, cta: "Prepare content →", video, budgetNote };
  }
  // Established
  return ctx.hasBrain && t.relevance >= 70
    ? { kind: "expert", title: "Share your expert perspective", text: "A steady topic close to your expertise: a considered take matters more than speed.", href: studio, cta: "Prepare content →", video, budgetNote }
    : { kind: "post", title: "Write a post", text: "A steady topic in your niche: a post with your view when you have one.", href: studio, cta: "Prepare content →", video, budgetNote };
}

// ---- Everything a page shows ------------------------------------------------------------

export type TrendViewInput = LifecycleInput & {
  id: string;
  label: string;
  relevance: number;
  engagement: number;
  opportunityScore: number | null;
  opportunityBreakdown: TrendOpportunityBreakdown | null;
};

export type TrendRead = {
  lifecycle: LifecycleRead;
  score: number;
  relevance: RelevanceLevel;
  evidence: TrendEvidence;
  action: TrendAction;
};

export function readTrend(
  t: TrendViewInput,
  ctx: { hasBrain: boolean; openings: TrendOpening[]; writingBudgetLeft: boolean },
  now: Date,
): TrendRead {
  const lifecycle = trendLifecycle(t, now);
  return {
    lifecycle,
    score: liveOpportunity(t, lifecycle.lifecycle),
    relevance: relevanceLevel(t.relevance, ctx.hasBrain),
    evidence: trendEvidence(t, lifecycle, { hasBrain: ctx.hasBrain, openings: ctx.openings.length }),
    action: trendNextAction(t, lifecycle, { ...ctx, now }),
  };
}

/** Best first: live opportunity, then relevance, then the more recent post, then the id (stable) */
export function compareTrendReads<T extends { trend: { id: string; relevance: number; lastPostAt: Date }; read: TrendRead }>(a: T, b: T): number {
  return (
    b.read.score - a.read.score ||
    b.trend.relevance - a.trend.relevance ||
    (b.trend.lastPostAt.getTime() || 0) - (a.trend.lastPostAt.getTime() || 0) ||
    a.trend.id.localeCompare(b.trend.id)
  );
}
