// Day 58 Opportunity Radar 2.0: when a conversation is worth joining, in
// deterministic code over data Scout already stored. Pure (no I/O, no AI, no
// X): every function takes the reference time it judges against.
//
// The stored score (Day 9) is the scoring's judgment at scan time: AI factors
// (relevance, goals, expertise, audience, novelty) plus a freshness part
// (0–15) computed when the post was scored, plus the learning nudge. The AI
// part doesn't age; the freshness part does. So a conversation is ranked by
// its stored score with the freshness part recomputed for now: a post scored
// 85 two days ago no longer outranks a post scored 80 an hour ago. Engagement
// is never a ranking factor: a viral post that doesn't fit stays low.

import { INBOX_MAX_AGE_HOURS, URGENT } from "@/lib/inbox/types";
import type { OpportunityScoreBreakdown } from "@/lib/scout/types";
import { freshnessPoints } from "@/services/opportunities/score";

const HOUR_MS = 3_600_000;

/**
 * A post time this far in the future is clock skew (X's clock vs this
 * server's): treated as just posted. Further in the future it's invalid and
 * the post's age is unknown.
 */
export const CLOCK_SKEW_MS = 5 * 60_000;

/**
 * Timing states, from thresholds Scout already uses (no new numbers):
 * - fresh ≤ 2 h: the scoring's full-freshness window (services/opportunities/score.ts)
 * - active ≤ 12 h: Home's "Join now" window for strong matches (URGENT.hours)
 * - aging ≤ 48 h: the last hours Home still offers a conversation (INBOX_MAX_AGE_HOURS)
 * - stale > 48 h: Home no longer offers it; the feed keeps it, ranked lower
 * A state describes the post's age only, never its quality or what it will do.
 */
export const TIMING_HOURS = { fresh: 2, active: URGENT.hours, aging: INBOX_MAX_AGE_HOURS.conversation } as const;

export type TimingState = "fresh" | "active" | "aging" | "stale" | "unknown";

export const TIMING_LABEL: Record<TimingState, string> = {
  fresh: "Fresh",
  active: "Active",
  aging: "Aging",
  stale: "Stale",
  unknown: "Time unknown",
};

/** Hours since the post went up; null when the time is missing, invalid or too far in the future */
export function postAgeHours(postedAt: Date | null | undefined, now: Date): number | null {
  if (!postedAt || Number.isNaN(postedAt.getTime()) || Number.isNaN(now.getTime())) return null;
  const ms = now.getTime() - postedAt.getTime();
  if (ms < -CLOCK_SKEW_MS) return null;
  return Math.max(0, ms) / HOUR_MS;
}

export function timingOf(postedAt: Date | null | undefined, now: Date): { state: TimingState; ageHours: number | null } {
  const ageHours = postAgeHours(postedAt, now);
  if (ageHours === null) return { state: "unknown", ageHours };
  const state = ageHours <= TIMING_HOURS.fresh ? "fresh" : ageHours <= TIMING_HOURS.active ? "active" : ageHours <= TIMING_HOURS.aging ? "aging" : "stale";
  return { state, ageHours };
}

type Scored = { score: number | null; scoreBreakdown?: OpportunityScoreBreakdown | null; postedAt: Date | null };

/**
 * The ranking score (0–100) at `now`: the stored score with its freshness
 * part recomputed. An unknown post time earns no freshness (Scout can't claim
 * it's fresh). Without a breakdown (no scoring record) the stored score is
 * used as it is.
 *
 * Day 58.1: never above the stored score. Freshness only decays after the
 * scan, so this holds anyway; the cap makes it hold by construction (a clock
 * that moved backwards can't lift a post), and lets queries use the stored
 * score as an upper bound (the High filter, Home's selection).
 */
export function liveScore(o: Scored, now: Date): number {
  const stored = o.score ?? 0;
  const scoredFreshness = o.scoreBreakdown?.freshness;
  if (typeof scoredFreshness !== "number") return stored;
  const age = postAgeHours(o.postedAt, now);
  const freshness = age === null ? 0 : freshnessPoints(new Date(now.getTime() - age * HOUR_MS), now);
  return Math.max(0, Math.min(100, stored, Math.round(stored - scoredFreshness + freshness)));
}

/** Radar order: live score, then the newer post (unknown time last), then the id (stable) */
export function compareOpportunities<T extends Scored & { id: string }>(a: T, b: T, now: Date): number {
  const time = (o: T) => (postAgeHours(o.postedAt, now) === null ? -Infinity : o.postedAt!.getTime());
  return liveScore(b, now) - liveScore(a, now) || time(b) - time(a) || a.id.localeCompare(b.id);
}

export function rankOpportunities<T extends Scored & { id: string }>(items: T[], now: Date): T[] {
  return [...items].sort((a, b) => compareOpportunities(a, b, now));
}

// ---- Why it matters ------------------------------------------------------------

/**
 * A factor counts as a reason when it reached 70% of its maximum in the
 * scoring (e.g. 14 of 20 for expertise): clearly above the middle, the same
 * bar for every factor.
 */
const STRONG_SHARE = 0.7;
const strong = (points: number | undefined, max: number) => typeof points === "number" && points >= STRONG_SHARE * max;

export type Engagement = { likes?: number; replies?: number; reposts?: number } | null;

export type RadarEvidence = {
  /** Facts Scout stored: the post's age, its text, X's counts when Scout read it */
  observed: string[];
  /** Scout's own assessments: the scoring at scan time, Lead Scout */
  assessed: string[];
};

export function ageLabel(ageHours: number): string {
  if (ageHours < 1) return `Posted ${Math.max(1, Math.round(ageHours * 60))} min ago`;
  if (ageHours < 48) return `Posted ${Math.round(ageHours)} h ago`;
  return `Posted ${Math.round(ageHours / 24)} days ago`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Why a conversation is worth joining, from stored evidence only. Observed
 * facts and Scout's assessments are kept apart; nothing predicts reach.
 */
export function opportunityEvidence(
  o: { content: string; postedAt: Date | null; scoreBreakdown?: OpportunityScoreBreakdown | null; topic: string | null; contentRemovedAt?: Date | null },
  { now, engagement = null, lead = false }: { now: Date; engagement?: Engagement; lead?: boolean },
): RadarEvidence {
  const observed: string[] = [];
  const timing = timingOf(o.postedAt, now);
  observed.push(timing.ageHours === null ? "Post time unknown" : ageLabel(timing.ageHours));
  if (!o.contentRemovedAt && o.content.includes("?")) observed.push("Asks a question");
  if (engagement) {
    const replies = engagement.replies ?? 0;
    // X's counts when Scout read the post, not now; no count means none was recorded
    observed.push(replies > 0 ? `${plural(replies, "reply", "replies")} when Scout read it` : "No replies yet when Scout read it");
  }

  const assessed: string[] = [];
  const b = o.scoreBreakdown;
  if (lead) assessed.push("Lead Scout saw a possible buying-intent signal");
  if (strong(b?.relevance, 25)) assessed.push(o.topic ? `Relevant to your topic: ${o.topic}` : "Relevant to your topics");
  if (strong(b?.expertiseFit, 20)) assessed.push("Matches your expertise");
  if (strong(b?.audienceValue, 10)) assessed.push("Useful to your audience");
  if (strong(b?.goalAlignment, 20)) assessed.push("Fits your goals");
  return { observed, assessed: assessed.slice(0, 3) };
}

/** What an opportunity card shows from the Radar (serializable, for the client card) */
export type RadarView = { score: number; timing: TimingState; timingLabel: string } & RadarEvidence;

export function radarView(
  o: Scored & { content: string; topic: string | null; contentRemovedAt?: Date | null },
  context: { now: Date; engagement?: Engagement; lead?: boolean },
): RadarView {
  const { state } = timingOf(o.postedAt, context.now);
  return { score: liveScore(o, context.now), timing: state, timingLabel: TIMING_LABEL[state], ...opportunityEvidence(o, context) };
}
