// Day 43: what a prepared post is about, chosen from what Scout already
// stored for this user, in a fixed priority. Pure: the caller loads the data
// (all of it scoped to one profile), so nothing here fetches from X or calls
// an AI, and the same choice is testable without either.
//
// Order:
//   1. today's growth-plan writing task (the user's own plan)
//   2. a recent trend in their niche (saved, or recent enough to matter)
//   3. an area of expertise the Scout Brain found in their own posts
//   4. what they want to be known for (Brain goals)
//   5. topics the user picked themselves (onboarding answers)
//   6. generic Brain topics: an explicit, labelled fallback
// Automatic preparation stops after 2: below that it would be filler.
// With nothing at all, the user is asked to pick a topic instead.

import { LIFECYCLE_LABEL, PROMOTABLE, type TrendLifecycle } from "@/lib/trends/lifecycle";

const DAY_MS = 86_400_000;

/** A trend older than this is no longer "what's happening", unless the user saved it */
export const TREND_MAX_AGE_DAYS = 14;

export type BasisTrend = {
  id: string;
  label: string;
  saved: boolean;
  relevance: number;
  lastPostAt: Date;
  /**
   * Day 59: its lifecycle at `now` (lib/trends/lifecycle). Day 59.1: an
   * unsaved trend is put forward only when it's promotable (not cooling, not
   * insufficient data); a saved one is the user's choice.
   */
  lifecycle?: TrendLifecycle;
  postCount?: number;
};

export type BasisInput = {
  auto: boolean;
  now: Date;
  /** For rotating through equal choices day by day (YYYY-MM-DD, the user's local date) */
  localDate: string;
  planTasks: string[];
  trends: BasisTrend[];
  /** Brain expertise areas (evidence comes from the user's own posts) */
  expertise: string[];
  knownFor: string[];
  /** The user's own onboarding topics */
  chosenTopics: string[];
  brainTopics: string[];
  /** Audience labels, used only to say who a post is for */
  audience: string[];
  usedTopics: Set<string>;
  usedTrendIds: Set<string>;
  avoidTopics: Set<string>;
  /** Automatic runs: the minimum relevance for an unsaved trend */
  autoMinTrendRelevance: number;
};

export type PostBasisSource = "plan" | "trend" | "expertise" | "known_for" | "chosen_topic" | "brain_topic";

export type PostBasis =
  | { ok: true; source: PostBasisSource; topic: string; trendId?: string; why: string }
  | { ok: false; message: string };

export const PICK_TOPIC_MESSAGE = "Scout has nothing specific to write about yet. Pick a topic in Content Studio, or add your topics in Settings → Scout Brain.";
export const AUTO_NOTHING_MESSAGE = "nothing good enough to write about";

function clean(list: string[], avoid: Set<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const label = raw.trim().slice(0, 300);
    const key = label.toLowerCase();
    if (!label || avoid.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(label);
  }
  return out;
}

function dayIndex(localDate: string): number {
  const [y, m, d] = localDate.split("-").map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
}

/** Unused first, rotated by day; a used one only when every option was used */
function pick(options: string[], used: Set<string>, localDate: string, allowReuse: boolean): string | null {
  const fresh = options.filter((o) => !used.has(o.toLowerCase()));
  const pool = fresh.length ? fresh : allowReuse ? options : [];
  return pool.length ? pool[dayIndex(localDate) % pool.length] : null;
}

function forWhom(audience: string[]): string {
  const who = audience.map((a) => a.trim()).filter(Boolean)[0];
  return who ? ` Written for ${who}.` : "";
}

export function choosePostBasis(input: BasisInput): PostBasis {
  const avoid = input.avoidTopics;
  const audience = forWhom(input.audience);

  const task = clean(input.planTasks, avoid).find((t) => !input.usedTopics.has(t.toLowerCase()));
  if (task) return { ok: true, source: "plan", topic: task, why: "From today's growth plan." };

  const oldest = input.now.getTime() - TREND_MAX_AGE_DAYS * DAY_MS;
  const trend = input.trends.find(
    (t) =>
      !input.usedTrendIds.has(t.id) &&
      // Day 64: saved, but its posts were removed from X: nothing to write from until a scan refills it
      t.postCount !== 0 &&
      !avoid.has(t.label.trim().toLowerCase()) &&
      (t.saved || (t.lastPostAt.getTime() >= oldest && (t.lifecycle === undefined || PROMOTABLE.has(t.lifecycle)))) &&
      (!input.auto || t.saved || t.relevance >= input.autoMinTrendRelevance),
  );
  if (trend) {
    return {
      ok: true,
      source: "trend",
      topic: trend.label.trim().slice(0, 300),
      trendId: trend.id,
      why: trend.saved
        ? `A trend you saved: "${trend.label.trim()}".`
        : trend.lifecycle && trend.lifecycle !== "insufficient"
          ? `People in your niche are talking about "${trend.label.trim()}" (${LIFECYCLE_LABEL[trend.lifecycle].toLowerCase()} in your scans, ${trend.relevance}% relevant to you).`
          : `People in your niche are talking about "${trend.label.trim()}" (${trend.relevance}% relevant to you).`,
    };
  }

  if (input.auto) return { ok: false, message: AUTO_NOTHING_MESSAGE };

  // Personal sources: never a topic used in the last two weeks
  const expertise = pick(clean(input.expertise, avoid), input.usedTopics, input.localDate, false);
  if (expertise) return { ok: true, source: "expertise", topic: expertise, why: `Your posts show expertise in ${expertise}.${audience}` };

  const knownFor = pick(clean(input.knownFor, avoid), input.usedTopics, input.localDate, false);
  if (knownFor) return { ok: true, source: "known_for", topic: knownFor, why: `You want to be known for ${knownFor}.${audience}` };

  const chosen = pick(clean(input.chosenTopics, avoid), input.usedTopics, input.localDate, false);
  if (chosen) return { ok: true, source: "chosen_topic", topic: chosen, why: `A topic you chose: ${chosen}.${audience}` };

  // The fallback says it is one
  const general = pick(clean(input.brainTopics, avoid), input.usedTopics, input.localDate, true);
  if (general) return { ok: true, source: "brain_topic", topic: general, why: `A general topic from your Scout Brain (nothing more specific was available): ${general}.` };

  return { ok: false, message: PICK_TOPIC_MESSAGE };
}
