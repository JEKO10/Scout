// Day 51 Competitor Intelligence 2.0: what the posts Scout already read from
// the accounts a user tracks show. Pure and deterministic: no database, X or
// AI. Only public metrics Scout actually has (likes, replies, reposts) are
// used; impressions, reach and follower growth of other accounts are never
// shown or estimated. Small samples are labeled preliminary; absence from a
// sample is never treated as proof, and a gap needs positive evidence that
// the user's audience talks about the topic.

import { median } from "@/lib/growth/analyze";
import { matchPreference } from "@/lib/scout/replyPreferences";
import { PEER_MIN_POSTS } from "@/lib/strategy/types";

import { CONTENT_FORMATS, type ContentFormat, FORMAT_LABEL } from "./formats";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** Below this many posts in total, every finding is labeled preliminary */
export const PRELIMINARY_TOTAL = 30;
/** A group needs this many posts before Scout says anything about it */
export const MIN_PATTERN_POSTS = 5;
/** Newest data recorded within this many days: "recent" */
export const RECENT_DAYS = 7;
/** Posts younger than this may still be collecting engagement */
export const STILL_GROWING_HOURS = 48;
/** Within one account, a difference this large (25%) counts */
export const MIN_ACCOUNT_LIFT = 0.25;
/** A topic in at most this share of analyzed posts is "rarely covered" */
export const GAP_MAX_SHARE = 0.05;
/** A gap also needs this many conversations about it in the user's own scans */
export const GAP_MIN_CONVERSATIONS = 3;
/** And competitor data from this many accounts, this many posts in total */
export const GAP_MIN_ACCOUNTS = 2;
export const GAP_MIN_POSTS = PRELIMINARY_TOTAL;
export const MAX_RECOMMENDATIONS = 4;
export const MAX_PER_KIND = 2;
export const PRELIMINARY_TOPIC_NOTE = "preliminary: few posts";

export type CompetitorPost = {
  peerId: string;
  handle: string;
  platformPostId: string;
  postedAt: Date;
  /** When Scout recorded it (copied from a scan or refresh) */
  recordedAt: Date;
  /** Null once the 14-day post cache expired or the post was removed: numbers only */
  text: string | null;
  url: string;
  likes: number | null;
  replies: number | null;
  reposts: number | null;
  /** Day 60.1: the earliest its numbers could have been read (first cached); null or missing: unknown */
  metricsReadFrom?: Date | null;
  /** Null: recorded before formats existed and the text is gone (unknown, not "none") */
  formats: ContentFormat[] | null;
  /** The user's topic labels found in the post */
  topics: string[];
};

export type Competitor = {
  id: string;
  handle: string;
  displayName: string | null;
  /** Public follower count when the account was looked up (not live) */
  followers: number | null;
  lookedUpAt: Date;
};

export type Freshness = "none" | "insufficient" | "recent" | "older";

/** Likes + replies + reposts, only when all three are known */
export function publicEngagement(post: Pick<CompetitorPost, "likes" | "replies" | "reposts">): number | null {
  if (post.likes === null || post.replies === null || post.reposts === null) return null;
  return post.likes + post.replies + post.reposts;
}

const known = (values: (number | null)[]) => values.filter((v): v is number => v !== null);
const round = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);

export function freshness(posts: Pick<CompetitorPost, "recordedAt">[], now: Date): Freshness {
  if (posts.length === 0) return "none";
  if (posts.length < PEER_MIN_POSTS) return "insufficient";
  const newest = Math.max(...posts.map((p) => p.recordedAt.getTime()));
  return now.getTime() - newest <= RECENT_DAYS * DAY_MS ? "recent" : "older";
}

export const FRESHNESS_LABEL: Record<Freshness, string> = {
  none: "No posts observed yet",
  insufficient: "Not enough posts yet",
  recent: "Recently collected",
  older: "Older observations",
};

export type Period = { first: Date; last: Date; days: number } | null;

export function period(posts: Pick<CompetitorPost, "postedAt">[]): Period {
  if (posts.length === 0) return null;
  const times = posts.map((p) => p.postedAt.getTime());
  const first = new Date(Math.min(...times));
  const last = new Date(Math.max(...times));
  return { first, last, days: Math.floor((last.getTime() - first.getTime()) / DAY_MS) + 1 };
}

// ---- Overview ------------------------------------------------------------------------

export type CompetitorOverview = {
  competitor: Competitor;
  postsAnalyzed: number;
  period: Period;
  lastRecordedAt: Date | null;
  freshness: Freshness;
  topTopics: { topic: string; posts: number }[];
  /** Among posts whose format is known */
  formatMix: { format: ContentFormat; posts: number; share: number }[];
  formatsKnown: number;
  medians: { likes: number | null; replies: number | null; reposts: number | null; engagement: number | null };
};

export function overview(competitor: Competitor, posts: CompetitorPost[], now: Date): CompetitorOverview {
  const own = posts.filter((p) => p.peerId === competitor.id);
  const topicCounts = new Map<string, number>();
  for (const post of own) for (const topic of post.topics) topicCounts.set(topic, (topicCounts.get(topic) ?? 0) + 1);
  const classified = own.filter((p) => p.formats !== null);
  return {
    competitor,
    postsAnalyzed: own.length,
    period: period(own),
    lastRecordedAt: own.length ? new Date(Math.max(...own.map((p) => p.recordedAt.getTime()))) : null,
    freshness: freshness(own, now),
    topTopics: [...topicCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 3)
      .map(([topic, n]) => ({ topic, posts: n })),
    formatMix: CONTENT_FORMATS.map((format) => {
      const n = classified.filter((p) => p.formats!.includes(format)).length;
      return { format, posts: n, share: classified.length ? n / classified.length : 0 };
    })
      .filter((f) => f.posts > 0)
      .sort((a, b) => b.posts - a.posts),
    formatsKnown: classified.length,
    medians: {
      likes: round(median(known(own.map((p) => p.likes)))),
      replies: round(median(known(own.map((p) => p.replies)))),
      reposts: round(median(known(own.map((p) => p.reposts)))),
      engagement: round(median(known(own.map(publicEngagement)))),
    },
  };
}

// ---- Top posts -----------------------------------------------------------------------

export const TOP_SORTS = ["engagement", "likes", "reposts", "replies", "recent"] as const;
export type TopSort = (typeof TOP_SORTS)[number];

export const TOP_SORT_LABEL: Record<TopSort, string> = {
  engagement: "Public engagement",
  likes: "Likes",
  reposts: "Reposts",
  replies: "Replies",
  recent: "Most recent",
};

export type TopPost = CompetitorPost & { engagement: number | null; stillGrowing: boolean };

/** Posts with the chosen metric known, best first; "recent" is newest first */
export function topPosts(posts: CompetitorPost[], sort: TopSort, now: Date, limit = 10): TopPost[] {
  const value = (p: CompetitorPost) => (sort === "engagement" ? publicEngagement(p) : sort === "recent" ? p.postedAt.getTime() : p[sort]);
  return posts
    .filter((p) => value(p) !== null)
    .sort((a, b) => value(b)! - value(a)! || b.postedAt.getTime() - a.postedAt.getTime() || a.platformPostId.localeCompare(b.platformPostId))
    .slice(0, limit)
    .map((p) => ({ ...p, engagement: publicEngagement(p), stillGrowing: now.getTime() - p.postedAt.getTime() < STILL_GROWING_HOURS * HOUR_MS }));
}

// ---- Content patterns ----------------------------------------------------------------

export type FormatPattern = {
  format: ContentFormat;
  posts: number;
  /** Of posts whose format is known */
  share: number;
  medianEngagement: number | null;
  otherMedianEngagement: number | null;
  /** Accounts where this format did 25%+ better / worse than the same account's other posts (5+ posts each side) */
  accountsHigher: string[];
  accountsLower: string[];
  examples: TopPost[];
  preliminary: boolean;
};

function accountLift(posts: CompetitorPost[], inGroup: (p: CompetitorPost) => boolean): number | null {
  const a = known(posts.filter(inGroup).map(publicEngagement));
  const b = known(posts.filter((p) => !inGroup(p)).map(publicEngagement));
  if (a.length < MIN_PATTERN_POSTS || b.length < MIN_PATTERN_POSTS) return null;
  const rest = median(b)!;
  if (rest <= 0) return null;
  return (median(a)! - rest) / rest;
}

export function formatPatterns(posts: CompetitorPost[], competitors: Competitor[], now: Date): FormatPattern[] {
  const classified = posts.filter((p) => p.formats !== null);
  const total = classified.length;
  return CONTENT_FORMATS.flatMap((format) => {
    const has = (p: CompetitorPost) => p.formats?.includes(format) ?? false;
    const group = classified.filter(has);
    if (group.length === 0) return [];
    const higher: string[] = [];
    const lower: string[] = [];
    // Each account is compared only with itself: audiences of different sizes aren't mixed
    for (const competitor of competitors) {
      const own = classified.filter((p) => p.peerId === competitor.id);
      const lift = accountLift(own, has);
      if (lift === null) continue;
      if (lift >= MIN_ACCOUNT_LIFT) higher.push(competitor.handle);
      else if (lift <= -MIN_ACCOUNT_LIFT) lower.push(competitor.handle);
    }
    return [
      {
        format,
        posts: group.length,
        share: group.length / total,
        medianEngagement: round(median(known(group.map(publicEngagement)))),
        otherMedianEngagement: round(median(known(classified.filter((p) => !has(p)).map(publicEngagement)))),
        accountsHigher: higher,
        accountsLower: lower,
        examples: topPosts(group.filter((p) => p.text), "engagement", now, 2),
        preliminary: total < PRELIMINARY_TOTAL || group.length < MIN_PATTERN_POSTS,
      },
    ];
  }).sort((a, b) => b.posts - a.posts);
}

// ---- Topics --------------------------------------------------------------------------

export type TopicDirection = "more" | "less" | "steady";

export type TopicStat = {
  topic: string;
  posts: number;
  /** Of all analyzed posts */
  share: number;
  accounts: number;
  medianEngagement: number | null;
  lastPostAt: Date;
  /** Earlier vs later half of the observation window; null: too little data to say */
  direction: TopicDirection | null;
  earlier: number;
  later: number;
  preliminary: boolean;
};

/** Enough data to compare the two halves of the window */
export const DIRECTION_MIN_POSTS = 20;
export const DIRECTION_MIN_DAYS = 14;

export function topicStats(posts: CompetitorPost[]): TopicStat[] {
  const window = period(posts);
  const canCompare = window !== null && posts.length >= DIRECTION_MIN_POSTS && window.days >= DIRECTION_MIN_DAYS;
  const midpoint = window ? (window.first.getTime() + window.last.getTime()) / 2 : 0;
  const earlierAll = posts.filter((p) => p.postedAt.getTime() < midpoint).length;
  const laterAll = posts.length - earlierAll;
  const byTopic = new Map<string, CompetitorPost[]>();
  for (const post of posts) for (const topic of post.topics) byTopic.set(topic, [...(byTopic.get(topic) ?? []), post]);
  return [...byTopic.entries()]
    .map(([topic, group]) => {
      const earlier = group.filter((p) => p.postedAt.getTime() < midpoint).length;
      const later = group.length - earlier;
      let direction: TopicDirection | null = null;
      if (canCompare && earlierAll > 0 && laterAll > 0) {
        const before = earlier / earlierAll;
        const after = later / laterAll;
        direction = later >= 3 && after >= before * 1.5 ? "more" : earlier >= 3 && after <= before / 1.5 ? "less" : "steady";
      }
      return {
        topic,
        posts: group.length,
        share: group.length / posts.length,
        accounts: new Set(group.map((p) => p.peerId)).size,
        medianEngagement: round(median(known(group.map(publicEngagement)))),
        lastPostAt: new Date(Math.max(...group.map((p) => p.postedAt.getTime()))),
        direction,
        earlier,
        later,
        preliminary: posts.length < PRELIMINARY_TOTAL || group.length < MIN_PATTERN_POSTS,
      };
    })
    .sort((a, b) => b.posts - a.posts || a.topic.localeCompare(b.topic));
}

// ---- Personalization (presentation and ranking only) ------------------------------------

export type TopicPreferences = {
  /** The user's own words: always win */
  want: string[];
  avoid: string[];
  /** Learned nudges by lowercased topic (Personalization 2.0, when on) */
  learnedPoints: Record<string, number>;
};

export const NO_TOPIC_PREFERENCES: TopicPreferences = { want: [], avoid: [], learnedPoints: {} };

/** "avoid" (explicit, excluded), or a ranking bonus; explicit beats learned */
export function topicPreference(topic: string, prefs: TopicPreferences): { excluded: boolean; bonus: number; reason: string | null } {
  if (matchPreference(topic, prefs.avoid)) return { excluded: true, bonus: 0, reason: "You chose to avoid this topic." };
  if (matchPreference(topic, prefs.want)) return { excluded: false, bonus: 30, reason: "A topic you said you want." };
  const learned = prefs.learnedPoints[topic.trim().toLowerCase()] ?? 0;
  if (learned > 0) return { excluded: false, bonus: 10, reason: "You often approve this topic." };
  if (learned < 0) return { excluded: false, bonus: -15, reason: null };
  return { excluded: false, bonus: 0, reason: null };
}

// ---- Content gaps --------------------------------------------------------------------

export type ContentGap = {
  topic: string;
  competitorPosts: number;
  analyzedPosts: number;
  accounts: string[];
  period: NonNullable<Period>;
  /** Conversations about it in the user's own scans, last 30 days: the positive evidence */
  conversations: number;
  evidence: string;
  personalReason: string | null;
};

export type GapResult = { gaps: ContentGap[]; insufficient: string | null };

const shortDate = (date: Date) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(date);

/**
 * Topics the user cares about (Scout Brain, their wants) that tracked
 * competitors rarely mention, but that people in the user's own scans do
 * talk about. Both are needed: missing from a sample alone is not a gap.
 */
export function contentGaps(
  posts: CompetitorPost[],
  competitors: Competitor[],
  candidateTopics: string[],
  conversations: Record<string, number>,
  prefs: TopicPreferences,
): GapResult {
  const withData = competitors.filter((c) => posts.filter((p) => p.peerId === c.id).length >= PEER_MIN_POSTS);
  const window = period(posts);
  if (withData.length < GAP_MIN_ACCOUNTS || posts.length < GAP_MIN_POSTS || !window) {
    return {
      gaps: [],
      insufficient: `Content gaps need at least ${GAP_MIN_POSTS} analyzed posts from ${GAP_MIN_ACCOUNTS}+ accounts with ${PEER_MIN_POSTS}+ posts each. So far: ${posts.length} posts, ${withData.length} ${withData.length === 1 ? "account" : "accounts"} with enough.`,
    };
  }
  const handles = withData.map((c) => `@${c.handle}`);
  const seen = new Set<string>();
  const gaps: (ContentGap & { rank: number })[] = [];
  for (const topic of candidateTopics) {
    const key = topic.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const pref = topicPreference(topic, prefs);
    if (pref.excluded) continue;
    const mentions = posts.filter((p) => p.topics.some((t) => t.toLowerCase() === key)).length;
    const talk = conversations[key] ?? 0;
    if (mentions / posts.length > GAP_MAX_SHARE || talk < GAP_MIN_CONVERSATIONS) continue;
    gaps.push({
      topic,
      competitorPosts: mentions,
      analyzedPosts: posts.length,
      accounts: handles,
      period: window,
      conversations: talk,
      evidence: `Mentioned in ${mentions} of ${posts.length} posts Scout analyzed from ${handles.join(", ")} (${shortDate(window.first)}–${shortDate(window.last)}). Your scans found ${talk} conversations about it in the last 30 days.`,
      personalReason: pref.reason,
      rank: talk + pref.bonus - mentions * 2,
    });
  }
  return {
    gaps: gaps
      .sort((a, b) => b.rank - a.rank || a.topic.localeCompare(b.topic))
      .slice(0, 5)
      .map(({ rank, ...gap }) => {
        void rank;
        return gap;
      }),
    insufficient: null,
  };
}

// ---- Recommendations -----------------------------------------------------------------

export type Recommendation = {
  id: string;
  kind: "gap" | "shared_topic" | "rising_topic" | "format";
  action: string;
  evidence: string;
  why: string;
  nextStep: { label: string; href: string };
  topic: string | null;
  preliminary: boolean;
};

export const studioHref = (topic: string) => `/studio?topic=${encodeURIComponent(topic)}&from=competitors`;

/**
 * Concrete actions, each from observed posts or topics, ranked by evidence
 * and the user's preferences (their own words first). Never a promise of
 * followers or engagement; one recommendation per topic.
 */
export function recommendations(input: {
  gaps: ContentGap[];
  topics: TopicStat[];
  patterns: FormatPattern[];
  prefs: TopicPreferences;
  analyzedPosts: number;
}): Recommendation[] {
  const candidates: (Recommendation & { rank: number })[] = [];
  const allowed = (topic: string) => topicPreference(topic, input.prefs);

  for (const gap of input.gaps) {
    const pref = allowed(gap.topic);
    candidates.push({
      id: `gap:${gap.topic.toLowerCase()}`,
      kind: "gap",
      action: `Write about "${gap.topic}", a topic tracked competitors rarely cover`,
      evidence: gap.evidence,
      why: `People in your scans talk about it, and it's on your Scout Brain${pref.reason ? `. ${pref.reason}` : ""}. A missing topic in a sample isn't proof nobody covers it.`,
      nextStep: { label: "Create an original post on this topic", href: studioHref(gap.topic) },
      topic: gap.topic,
      preliminary: gap.analyzedPosts < PRELIMINARY_TOTAL * 2,
      rank: 60 + Math.min(gap.conversations, 20) + pref.bonus,
    });
  }

  for (const topic of input.topics) {
    const pref = allowed(topic.topic);
    if (pref.excluded) continue;
    if (topic.direction === "more") {
      candidates.push({
        id: `rising:${topic.topic.toLowerCase()}`,
        kind: "rising_topic",
        action: `Add your view on "${topic.topic}"`,
        evidence: `Appearing more frequently among tracked competitors: ${topic.earlier} posts in the earlier half of the period, ${topic.later} in the later half (${topic.accounts} ${topic.accounts === 1 ? "account" : "accounts"}).`,
        why: `It's one of your topics and the conversation among the accounts you track is picking up${pref.reason ? `. ${pref.reason}` : ""}. This is only what these accounts post, not a trend across X.`,
        nextStep: { label: "Draft your own take", href: studioHref(topic.topic) },
        topic: topic.topic,
        preliminary: topic.preliminary,
        rank: 50 + topic.later + pref.bonus,
      });
    } else if (topic.accounts >= 2 && topic.posts >= MIN_PATTERN_POSTS && topic.share >= 0.15) {
      candidates.push({
        id: `shared:${topic.topic.toLowerCase()}`,
        kind: "shared_topic",
        action: `Publish a useful explanation of "${topic.topic}" in your own words`,
        evidence: `${topic.posts} of ${input.analyzedPosts} analyzed posts (${Math.round(topic.share * 100)}%) from ${topic.accounts} accounts mention it${topic.medianEngagement !== null ? `; median public engagement ${topic.medianEngagement}` : ""}.`,
        why: `It's a frequent subject among the accounts you track and one of your topics${pref.reason ? `. ${pref.reason}` : ""}. Your angle, not theirs: Scout doesn't copy their posts.`,
        nextStep: { label: "Create an original post on this topic", href: studioHref(topic.topic) },
        topic: topic.topic,
        preliminary: topic.preliminary,
        rank: 30 + topic.accounts * 5 + pref.bonus,
      });
    }
  }

  for (const pattern of input.patterns) {
    if (pattern.accountsHigher.length === 0 || pattern.accountsLower.length >= pattern.accountsHigher.length) continue;
    const label = FORMAT_LABEL[pattern.format].toLowerCase();
    candidates.push({
      id: `format:${pattern.format}`,
      kind: "format",
      action: `Test ${label} in your next posts`,
      evidence: `At ${pattern.accountsHigher.map((h) => `@${h}`).join(", ")}, ${label} got 25%+ more public engagement than the same account's other posts (5+ posts each).${pattern.accountsLower.length ? ` At ${pattern.accountsLower.map((h) => `@${h}`).join(", ")} they did worse.` : ""}`,
      why: "Each account is compared only with itself. It suggests something to test on your own posts, not a result you'll get.",
      nextStep: { label: "Write one and compare", href: "/studio?from=competitors" },
      topic: null,
      preliminary: pattern.preliminary || pattern.accountsHigher.length < 2,
      rank: 25 + pattern.accountsHigher.length * 10,
    });
  }

  const usedTopics = new Set<string>();
  const perKind = new Map<Recommendation["kind"], number>();
  const chosen: Recommendation[] = [];
  for (const candidate of candidates.sort((a, b) => b.rank - a.rank || a.id.localeCompare(b.id))) {
    const key = candidate.topic?.toLowerCase();
    if (key && usedTopics.has(key)) continue;
    // Variety: at most two of one kind, so the list isn't the same advice four times
    if ((perKind.get(candidate.kind) ?? 0) >= MAX_PER_KIND) continue;
    perKind.set(candidate.kind, (perKind.get(candidate.kind) ?? 0) + 1);
    if (key) usedTopics.add(key);
    const { rank, ...rec } = candidate;
    void rank;
    chosen.push(rec);
    if (chosen.length >= MAX_RECOMMENDATIONS) break;
  }
  return chosen;
}
