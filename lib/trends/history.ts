// Day 62.5 Historical Trend Intelligence: what Scout recorded about a trend
// day by day, and what it was able to see on each day. History adds context
// to a trend's lifecycle (lib/trends/lifecycle), never changes it. A day
// without a scan is a gap, never a zero. Pure, no I/O.
import { type TrendDraft } from "./detect";
import type { DailyCount, TrendConfidence, TrendStatus } from "./types";

export const TREND_HISTORY = {
  /** Snapshot rows are kept this long (cleanup) */
  retentionDays: 35,
  /** At most this many trends are recorded per profile per day (the highest-scoring ones) */
  perProfileDay: 50,
  /** The longest view the trend page shows */
  days: 30,
  /**
   * Detection method version written with each row. Bump it whenever trend
   * keys or member keys (normalizeLabel) change: compliance removal then
   * treats older rows as unmatchable and removes them by day (62.5.1).
   */
  method: 1,
  /** Rows deleted per cleanup batch */
  cleanupBatch: 5000,
  /** A two-week comparison needs at least this many scanned days with known counts in each week */
  minDaysPerWeek: 4,
} as const;

export const HISTORY_VIEWS = [7, 14, 30] as const;
export type HistoryViewDays = (typeof HISTORY_VIEWS)[number];

const DAY_MS = 86_400_000;
const utcDay = (date: Date) => date.toISOString().slice(0, 10);

/** One snapshot row as written (db/schema trend_snapshots), without the profile */
export type SnapshotValues = {
  trendKey: string;
  day: string;
  label: string;
  memberKeys: string[];
  computedAt: Date;
  postsOnDay: number;
  postsInWindow: number;
  postsLast24h: number;
  authorCount: number;
  status: TrendStatus;
  confidence: TrendConfidence;
  comparable: boolean;
  scanHours: number;
  sourceCount: number | null;
  lastPostAt: Date;
  method: number;
};

/**
 * Today's rows for a fresh computation: the highest-scoring trends only, as
 * aggregate counts (no post IDs, authors or text). `scanHours`: distinct UTC
 * hours with a scan so far today; `sourceCount`: watched accounts + active
 * topics now (null: unknown).
 */
export function snapshotValues(
  drafts: Pick<TrendDraft, "key" | "memberKeys" | "label" | "score" | "dailyCounts" | "postCount" | "momentum" | "authorCount" | "status" | "confidence" | "lastPostAt">[],
  { now, scanHours, sourceCount }: { now: Date; scanHours: number; sourceCount: number | null },
): SnapshotValues[] {
  const day = utcDay(now);
  return [...drafts]
    .sort((a, b) => b.score - a.score)
    .slice(0, TREND_HISTORY.perProfileDay)
    .map((draft) => ({
      trendKey: draft.key,
      day,
      label: draft.label,
      memberKeys: draft.memberKeys.includes(draft.key) ? draft.memberKeys : [draft.key, ...draft.memberKeys],
      computedAt: now,
      postsOnDay: draft.dailyCounts.find((count) => count.day === day)?.posts ?? 0,
      postsInWindow: draft.postCount,
      postsLast24h: draft.momentum.current,
      authorCount: draft.authorCount,
      status: draft.status,
      confidence: draft.confidence,
      comparable: draft.momentum.comparable,
      scanHours: Math.max(0, Math.min(24, scanHours)),
      sourceCount: sourceCount === null ? null : Math.min(32_767, sourceCount),
      lastPostAt: draft.lastPostAt,
      method: TREND_HISTORY.method,
    }));
}

/**
 * Day 62.5.1: the reserved key of a day whose latest complete computation
 * found no trends. Its row (no counts) supersedes the day's earlier rows like
 * any newer computation, and keeps an older computation that lands late from
 * bringing them back. normalizeLabel never yields "#", so no trend has it.
 */
export const NO_TRENDS_KEY = "#no-trends";

export function noTrendsMarker({ now, scanHours, sourceCount }: { now: Date; scanHours: number; sourceCount: number | null }): SnapshotValues {
  return {
    trendKey: NO_TRENDS_KEY,
    day: utcDay(now),
    label: "",
    memberKeys: [],
    computedAt: now,
    postsOnDay: 0,
    postsInWindow: 0,
    postsLast24h: 0,
    authorCount: 0,
    status: "insufficient_history",
    confidence: "low",
    comparable: false,
    scanHours: Math.max(0, Math.min(24, scanHours)),
    sourceCount: sourceCount === null ? null : Math.min(32_767, sourceCount),
    lastPostAt: now,
    method: TREND_HISTORY.method,
  };
}

/** What Scout's scans did on one UTC day (scout_runs, scan_jobs) */
export type DayCoverage = {
  day: string;
  /** Distinct UTC hours with a completed scan */
  scanHours: number;
  failedRuns: number;
  /** Completed scans that stopped early (budget, X limits) or skipped scoring */
  limitedRuns: number;
  /** Automatic scans skipped for budget */
  budgetSkips: number;
};

export type HistoryDayState =
  /** Posts about the trend were recorded */
  | "observed"
  /** Scanned, and no posts about it */
  | "quiet"
  /** Scanned, but the trend wasn't recorded that day (not detected, not among the day's top trends, or its record was removed with a post deleted on X) */
  | "not_recorded"
  /** Scans ran and failed */
  | "failed"
  /** Automatic scans were skipped for budget */
  | "budget_limited"
  /** No scan */
  | "not_collected"
  /** Before Scout started collecting for this user */
  | "before_start";

export type HistoryDay = {
  day: string;
  state: HistoryDayState;
  /** Null when unknown: never a made-up zero */
  posts: number | null;
  /** Some scans that day failed or stopped early: the count may be low */
  partial: boolean;
  /** Today: later scans can still change it */
  provisional: boolean;
};

export type HistoryView = {
  days: HistoryViewDays;
  /** Scout has collected for at least this many days */
  available: boolean;
  collectedDays: number;
  scannedDays: number;
  observedDays: number;
  gapDays: number;
  posts: number;
  peak: { day: string; posts: number } | null;
};

export type HistoryDirection = "building" | "steady" | "cooling" | "new" | "insufficient";

export type TrendHistory = {
  days: HistoryDay[];
  views: HistoryView[];
  direction: HistoryDirection;
  /** In words; context only, the lifecycle stays as computed from the last 48 hours */
  note: string;
  /** When the most recent snapshot was computed; null: none yet */
  latestAt: Date | null;
  /** Detection changed within the range: days before and after aren't directly comparable */
  methodChanged: boolean;
};

export const HISTORY_STATE_LABEL: Record<HistoryDayState, string> = {
  observed: "Posts recorded",
  quiet: "Scanned, no posts about it",
  not_recorded: "Scanned, no record kept for this trend that day",
  failed: "Scan failed",
  budget_limited: "Skipped for budget",
  not_collected: "No scan",
  before_start: "Before Scout started collecting",
};

/**
 * The day-by-day history of one trend over the last `TREND_HISTORY.days`
 * days. The last 7 days come from the trend's live daily counts (recomputed
 * after every scan); older days from snapshots, as recorded on that day.
 * `snapshots`: this trend's rows (same key or overlapping member keys), any
 * number per day; the one with the trend's own key wins, then the largest.
 */
export function buildTrendHistory({
  trendKey,
  dailyCounts,
  snapshots,
  coverage,
  collectingSince,
  now,
}: {
  trendKey: string;
  dailyCounts: DailyCount[];
  snapshots: Pick<SnapshotValues, "trendKey" | "day" | "postsOnDay" | "computedAt" | "method">[];
  coverage: DayCoverage[];
  collectingSince: Date | null;
  now: Date;
}): TrendHistory {
  const today = utcDay(now);
  const start = collectingSince ? utcDay(collectingSince) : null;
  const live = new Map(dailyCounts.map((count) => [count.day, count]));
  const covered = new Map(coverage.map((c) => [c.day, c]));
  // Per day: the trend's own key first, then the most posts
  const rank = (row: (typeof snapshots)[number]) => (row.trendKey === trendKey ? 1e9 : 0) + row.postsOnDay;
  const byDay = new Map<string, (typeof snapshots)[number]>();
  for (const row of snapshots) {
    const held = byDay.get(row.day);
    if (!held || rank(row) > rank(held)) byDay.set(row.day, row);
  }

  const days: HistoryDay[] = [];
  for (let i = TREND_HISTORY.days - 1; i >= 0; i--) {
    const day = utcDay(new Date(now.getTime() - i * DAY_MS));
    const provisional = day === today;
    if (start === null || day < start) {
      days.push({ day, state: "before_start", posts: null, partial: false, provisional });
      continue;
    }
    const c = covered.get(day);
    const liveCount = live.get(day);
    const scanned = (c?.scanHours ?? 0) > 0 || liveCount?.scanned === true;
    const posts = liveCount ? liveCount.posts : (byDay.get(day)?.postsOnDay ?? null);
    const partial = scanned && ((c?.failedRuns ?? 0) > 0 || (c?.limitedRuns ?? 0) > 0);
    let state: HistoryDayState;
    if (posts !== null && posts > 0) state = "observed";
    else if (scanned) state = posts === 0 ? "quiet" : "not_recorded";
    else if ((c?.failedRuns ?? 0) > 0) state = "failed";
    else if ((c?.budgetSkips ?? 0) > 0) state = "budget_limited";
    else state = "not_collected";
    // A day without a scan has no count of its own: posts found there later still show, a zero never does
    days.push({ day, state, posts: state === "observed" || state === "quiet" ? posts : null, partial, provisional });
  }

  const views = HISTORY_VIEWS.map((n): HistoryView => {
    const window = days.slice(-n).filter((d) => d.state !== "before_start");
    const known = window.filter((d) => d.posts !== null);
    const peak = known.filter((d) => d.posts! > 0).sort((a, b) => b.posts! - a.posts! || b.day.localeCompare(a.day))[0];
    return {
      days: n,
      available: window.length >= n,
      collectedDays: window.length,
      scannedDays: window.filter((d) => d.state === "observed" || d.state === "quiet" || d.state === "not_recorded").length,
      observedDays: window.filter((d) => d.state === "observed").length,
      gapDays: window.filter((d) => d.state === "not_collected" || d.state === "failed" || d.state === "budget_limited").length,
      posts: known.reduce((sum, d) => sum + d.posts!, 0),
      peak: peak ? { day: peak.day, posts: peak.posts! } : null,
    };
  });

  const { direction, note } = describeDirection(days);
  const latest = snapshots.reduce<Date | null>((at, row) => (at === null || row.computedAt > at ? row.computedAt : at), null);
  return { days, views, direction, note, latestAt: latest, methodChanged: new Set(snapshots.map((row) => row.method)).size > 1 };
}

/**
 * The last 7 days against the 7 before, as posts per scanned day with a known
 * count (gaps and unrecorded days are left out, not counted as zero). Needs
 * `minDaysPerWeek` such days in each week.
 */
function describeDirection(days: HistoryDay[]): { direction: HistoryDirection; note: string } {
  const weekOf = (from: number, to: number) => days.slice(from, to).filter((d) => d.posts !== null && (d.state === "observed" || d.state === "quiet"));
  const recent = weekOf(-7, days.length);
  const previous = weekOf(-14, -7);
  const min = TREND_HISTORY.minDaysPerWeek;
  if (recent.length < min || previous.length < min) {
    return {
      direction: "insufficient",
      note: `Not enough history to compare weeks yet: ${previous.length} of the 7 days before last week and ${recent.length} of the last 7 have a scan and a recorded count (${min} each needed).`,
    };
  }
  const rate = (week: HistoryDay[]) => week.reduce((sum, d) => sum + d.posts!, 0) / week.length;
  const last = rate(recent);
  const before = rate(previous);
  const per = (value: number) => `${Math.round(value * 10) / 10}/day`;
  const basis = `on days Scout scanned (${recent.length} and ${previous.length} days)`;
  if (before === 0 && last > 0) return { direction: "new", note: `Absent the week before, ${per(last)} in the last 7 days ${basis}.` };
  if (before === 0) return { direction: "steady", note: `No posts about it in the last two weeks ${basis}.` };
  const ratio = last / before;
  if (ratio <= 0.5) return { direction: "cooling", note: `Cooling over two weeks: ${per(last)} in the last 7 days against ${per(before)} the week before, ${basis}.` };
  if (ratio >= 2) return { direction: "building", note: `Building over two weeks: ${per(last)} in the last 7 days against ${per(before)} the week before, ${basis}.` };
  return { direction: "steady", note: `About as active as the week before: ${per(last)} against ${per(before)}, ${basis}.` };
}

export const HISTORY_NOTE =
  "History adds context only: a trend's status comes from the last 48 hours. Counts are from your scans, not all of X; days over a week ago show what was recorded that day.";
