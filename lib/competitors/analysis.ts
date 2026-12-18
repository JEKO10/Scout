// Day 51 Competitor Intelligence 2.0: what the posts Scout already read from
// the accounts a user tracks show. Pure and deterministic: no database, X or
// AI. Only public metrics Scout actually has (likes, replies, reposts) are
// used; impressions, reach and follower growth of other accounts are never
// shown or estimated. Small samples are labeled preliminary; absence from a
// sample is never treated as proof, and a gap needs positive evidence that
// the user's audience talks about the topic.
//
// Day 61: every performance claim (formats, topics) comes from the one shared
// comparison in lib/content/patterns (compareGroups): each post against the
// same account's other posts read at a similar age after posting, settled
// readings only. Pooled medians stay as labeled description, never a claim.

import { compareGroups, evidenceText, type GroupEvidence, PATTERN_FORMATS, type PatternFit, type PatternKey, type PatternPost, PATTERNS } from "@/lib/content/patterns";
import { median } from "@/lib/growth/analyze";
import { matchPreference } from "@/lib/scout/replyPreferences";
import { PEER_MIN_POSTS } from "@/lib/strategy/types";
import type { TrendLifecycle } from "@/lib/trends/lifecycle";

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
/** A topic in at most this share of analyzed posts is "rarely covered" */
export const GAP_MAX_SHARE = 0.05;
/** A gap also needs this many conversations about it in the user's own scans */
export const GAP_MIN_CONVERSATIONS = 3;
/** And competitor data from this many accounts, this many posts in total */
export const GAP_MIN_ACCOUNTS = 2;
export const GAP_MIN_POSTS = PRELIMINARY_TOTAL;
/** Newest observation older than this: the sample is stale, no gap is claimed */
export const GAP_MAX_STALE_DAYS = 14;
/** The user already wrote this many original posts on a topic (comparison window): it's covered, not a gap */
export const OWN_COVERED_POSTS = 3;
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
  /** Day 62.5: true when metricsReadFrom is the recorded read time, not only a lower bound */
  metricsExact?: boolean;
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

/** A tracked post for the shared comparison (lib/content/patterns): the same engagement definition everywhere */
export function toPatternPost(post: CompetitorPost): PatternPost {
  return {
    authorId: post.peerId,
    handle: post.handle,
    postedAt: post.postedAt,
    text: post.text,
    storedFormats: post.formats,
    engagement: publicEngagement(post),
    metricsAt: post.metricsReadFrom ?? null,
    metricsExact: post.metricsExact === true,
  };
}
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
  /** Descriptive only: pooled across accounts and reading ages, never compared */
  medianEngagement: number | null;
  otherMedianEngagement: number | null;
  /**
   * Day 61: the shared comparison (last PATTERNS.windowDays days, settled
   * readings, same account, similar reading age). Null: not compared
   * (threads: X's thread metadata isn't stored, so a thread is never verified).
   */
  evidence: GroupEvidence | null;
  /** Accounts whose own comparison points above / below; empty unless the evidence is at least limited */
  accountsHigher: string[];
  accountsLower: string[];
  examples: TopPost[];
  preliminary: boolean;
};

const COMPARED_FORMATS: ReadonlySet<ContentFormat> = new Set(PATTERN_FORMATS);

export function formatPatterns(posts: CompetitorPost[], now: Date): FormatPattern[] {
  const classified = posts.filter((p) => p.formats !== null);
  const total = classified.length;
  // The same numbers as the Day 60 format patterns: one methodology, not two
  const compared = compareGroups<ContentFormat>(
    posts.map(toPatternPost),
    (p) => ({ keys: (p.storedFormats ?? []).filter((f) => COMPARED_FORMATS.has(f)), known: () => p.storedFormats !== null }),
    { scope: "tracked_accounts", now },
  );
  return CONTENT_FORMATS.flatMap((format) => {
    const has = (p: CompetitorPost) => p.formats?.includes(format) ?? false;
    const group = classified.filter(has);
    if (group.length === 0) return [];
    const evidence = COMPARED_FORMATS.has(format) ? (compared.get(format) ?? null) : null;
    return [
      {
        format,
        posts: group.length,
        share: group.length / total,
        medianEngagement: round(median(known(group.map(publicEngagement)))),
        otherMedianEngagement: round(median(known(classified.filter((p) => !has(p)).map(publicEngagement)))),
        evidence,
        accountsHigher: evidence?.authorsAbove ?? [],
        accountsLower: evidence?.authorsBelow ?? [],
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
  /** Day 61: performance from the shared comparison, separate from frequency and direction */
  evidence: GroupEvidence | null;
};

/** Enough data to compare the two halves of the window */
export const DIRECTION_MIN_POSTS = 20;
export const DIRECTION_MIN_DAYS = 14;

export function topicStats(posts: CompetitorPost[], now: Date): TopicStat[] {
  const compared = compareGroups<string, PatternPost & { topics: string[] }>(
    posts.map((p) => ({ ...toPatternPost(p), topics: p.topics })),
    (p) => ({ keys: p.topics, known: () => true }),
    { scope: "tracked_accounts", now },
  );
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
        evidence: compared.get(topic) ?? null,
      };
    })
    .sort((a, b) => b.posts - a.posts || a.topic.localeCompare(b.topic));
}

/** How much of the sample Scout could match to the user's topics at all (keyword matching, not AI) */
export function topicCoverage(posts: Pick<CompetitorPost, "topics">[]): { tagged: number; total: number } {
  return { tagged: posts.filter((p) => p.topics.length > 0).length, total: posts.length };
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

// ---- Content gaps (Day 61: positioning) ---------------------------------------------

/** A trend from the user's own scans about the same subject, with its Day 59 lifecycle */
export type TopicTrend = { id: string; label: string; lifecycle: TrendLifecycle; promotable: boolean };

/** A topic that could be the user's to own: only ever from their Scout Brain or their own words */
export type GapCandidate = {
  topic: string;
  /** Why it suits the user: positive evidence, required */
  suitability: string;
  /** Conversations about it in the user's own scans, last 30 days */
  conversations: number;
  trend: TopicTrend | null;
  /** The user's own original posts about it in the comparison window */
  ownPosts: number;
};

export type ContentGap = {
  topic: string;
  competitorPosts: number;
  analyzedPosts: number;
  accounts: string[];
  period: NonNullable<Period>;
  /** Conversations about it in the user's own scans, last 30 days */
  conversations: number;
  /** A trend Scout would put forward on the same subject (never a cooling one) */
  trend: TopicTrend | null;
  suitability: string;
  /** Facts only */
  evidence: string;
  personalReason: string | null;
};

/** A topic that looked like a gap (rarely posted by tracked accounts) but isn't shown as one, and why */
export type RejectedGap = { topic: string; reason: string };

/** Positioning: a topic the user already posts about that the accounts they track rarely do */
export type OwnedTopic = { topic: string; ownPosts: number; competitorPosts: number; analyzedPosts: number; evidence: string };

export type GapResult = { gaps: ContentGap[]; insufficient: string | null; rejected: RejectedGap[]; owned: OwnedTopic[] };

const shortDate = (date: Date) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(date);

/** The minimum a gap needs, shown on the page */
export const GAP_REQUIREMENTS = `A possible gap needs ${GAP_MIN_POSTS}+ posts whose text Scout still holds (so they're matched against your current topics) from ${GAP_MIN_ACCOUNTS}+ accounts with ${PEER_MIN_POSTS}+ posts each, observations from the last ${GAP_MAX_STALE_DAYS} days, a topic in at most ${Math.round(GAP_MAX_SHARE * 100)}% of them, a reason it suits you (your Scout Brain or your own words), and evidence your audience cares: ${GAP_MIN_CONVERSATIONS}+ conversations in your scans or a trend Scout would put forward. Topics you already post about aren't gaps.`;

/**
 * Topics that suit the user (Scout Brain, their wants) and are less
 * represented in the accounts they track, with positive evidence that their
 * audience cares. Absence from a sample alone is never a gap; a small, stale
 * or thin sample claims none; a cooling trend is no evidence; a topic the
 * user already covers is their positioning already, not a gap.
 *
 * Measured only on posts whose text Scout still holds: those are matched
 * against today's topics. A text-less post keeps the labels from when it was
 * read, which may predate a topic, and would make it look falsely rare.
 */
export function contentGaps(
  posts: CompetitorPost[],
  competitors: Competitor[],
  candidates: GapCandidate[],
  prefs: TopicPreferences,
  now: Date,
): GapResult {
  const sample = posts.filter((p) => p.text !== null);
  const withData = competitors.filter((c) => sample.filter((p) => p.peerId === c.id).length >= PEER_MIN_POSTS);
  const window = period(sample);
  const none = { gaps: [], rejected: [], owned: [] };
  if (withData.length < GAP_MIN_ACCOUNTS || sample.length < GAP_MIN_POSTS || !window) {
    return {
      ...none,
      insufficient: `Content gaps need at least ${GAP_MIN_POSTS} posts whose text Scout still holds, from ${GAP_MIN_ACCOUNTS}+ accounts with ${PEER_MIN_POSTS}+ posts each. So far: ${sample.length} posts, ${withData.length} ${withData.length === 1 ? "account" : "accounts"} with enough.`,
    };
  }
  const newest = Math.max(...sample.map((p) => p.recordedAt.getTime()));
  if (now.getTime() - newest > GAP_MAX_STALE_DAYS * DAY_MS) {
    return {
      ...none,
      insufficient: `The newest observation is from ${shortDate(new Date(newest))}: older than ${GAP_MAX_STALE_DAYS} days, so Scout doesn't claim gaps from it. Run Scout or refresh the accounts you track.`,
    };
  }
  const handles = withData.map((c) => `@${c.handle}`);
  const seen = new Set<string>();
  const gaps: (ContentGap & { rank: number })[] = [];
  const rejected: RejectedGap[] = [];
  const owned: OwnedTopic[] = [];
  for (const candidate of candidates) {
    const { topic } = candidate;
    const key = topic.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const pref = topicPreference(topic, prefs);
    if (pref.excluded) continue;
    const mentions = sample.filter((p) => p.topics.some((t) => t.toLowerCase() === key)).length;
    // Well represented: not a gap, nothing to explain
    if (mentions / sample.length > GAP_MAX_SHARE) continue;
    const share = `${mentions} of ${sample.length} posts`;
    if (candidate.ownPosts >= OWN_COVERED_POSTS) {
      owned.push({
        topic,
        ownPosts: candidate.ownPosts,
        competitorPosts: mentions,
        analyzedPosts: sample.length,
        evidence: `You posted about it ${candidate.ownPosts} times in the last ${PATTERNS.windowDays} days; it's in ${share} from the accounts you track.`,
      });
      continue;
    }
    const trend = candidate.trend?.promotable ? candidate.trend : null;
    const talk = candidate.conversations;
    if (talk < GAP_MIN_CONVERSATIONS && !trend) {
      const cooling = candidate.trend ? ` The related trend "${candidate.trend.label}" is ${candidate.trend.lifecycle.replace("_", " ")}, so it doesn't count.` : "";
      rejected.push({
        topic,
        reason: `Rare in the accounts you track (${share}), but Scout has no evidence your audience cares: ${talk} ${talk === 1 ? "conversation" : "conversations"} in your scans (needs ${GAP_MIN_CONVERSATIONS}) and no trend Scout would put forward.${cooling}`,
      });
      continue;
    }
    const audience = [
      talk > 0 ? `Your scans found ${talk} ${talk === 1 ? "conversation" : "conversations"} about it in the last 30 days.` : "",
      trend ? `Trend "${trend.label}" in your scans is ${trend.lifecycle}.` : "",
    ]
      .filter(Boolean)
      .join(" ");
    gaps.push({
      topic,
      competitorPosts: mentions,
      analyzedPosts: sample.length,
      accounts: handles,
      period: window,
      conversations: talk,
      trend,
      suitability: candidate.suitability,
      evidence: `Less represented in the accounts you track: mentioned in ${share} Scout analyzed from ${handles.join(", ")} (${shortDate(window.first)}–${shortDate(window.last)}). ${audience}`,
      personalReason: pref.reason,
      rank: Math.min(talk, 20) + (trend ? 5 : 0) + pref.bonus - mentions * 2,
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
    rejected,
    owned,
  };
}

// ---- Recommendations -----------------------------------------------------------------

export type Recommendation = {
  id: string;
  kind: "gap" | "shared_topic" | "rising_topic" | "format";
  action: string;
  /** Facts: what was observed, with sample sizes */
  evidence: string;
  /** Scout's read: why it matters, and its limits */
  why: string;
  /** Why it's relevant to this user (Scout Brain, their words, their own posts); null: nothing beyond being one of their topics */
  relevance: string | null;
  nextStep: { label: string; href: string };
  /** An existing trend or page this builds on */
  related: { label: string; href: string } | null;
  topic: string | null;
  preliminary: boolean;
};

export const studioHref = (topic: string) => `/studio?topic=${encodeURIComponent(topic)}&from=competitors`;

const trendLink = (trend: TopicTrend | null | undefined) => (trend?.promotable ? { label: `Trend: ${trend.label} (${trend.lifecycle})`, href: `/trends/${trend.id}` } : null);
const joined = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" ") || null;

/**
 * A few concrete actions, each from observed posts or topics, ranked by
 * evidence and the user's preferences (their own words first). Never a
 * promise of followers or engagement; one recommendation per topic. A
 * structure is only suggested with enough comparable evidence and when it
 * isn't against the user's style (`fit`, explicit rules first).
 */
export function recommendations(input: {
  gaps: ContentGap[];
  topics: (TopicStat & { trend?: TopicTrend | null })[];
  patterns: FormatPattern[];
  prefs: TopicPreferences;
  analyzedPosts: number;
  fit: (key: PatternKey) => PatternFit;
}): Recommendation[] {
  const candidates: (Recommendation & { rank: number })[] = [];
  const allowed = (topic: string) => topicPreference(topic, input.prefs);

  for (const gap of input.gaps) {
    const pref = allowed(gap.topic);
    candidates.push({
      id: `gap:${gap.topic.toLowerCase()}`,
      kind: "gap",
      action: `Write about "${gap.topic}": less represented in the accounts you track`,
      evidence: gap.evidence,
      why: "Your audience brings it up and few of the accounts you track post about it, so your view could stand out. Less represented in a sample isn't proof nobody covers it.",
      relevance: joined(`${gap.suitability}.`, pref.reason),
      nextStep: { label: "Create an original post on this topic", href: studioHref(gap.topic) },
      related: trendLink(gap.trend),
      topic: gap.topic,
      preliminary: gap.analyzedPosts < PRELIMINARY_TOTAL * 2,
      rank: 60 + Math.min(gap.conversations, 20) + (gap.trend ? 5 : 0) + pref.bonus,
    });
  }

  for (const topic of input.topics) {
    const pref = allowed(topic.topic);
    if (pref.excluded) continue;
    const performance =
      topic.evidence && topic.evidence.strength !== "insufficient"
        ? ` ${evidenceText({ ...topic.evidence, scope: "tracked_accounts" })}`
        : " How these posts perform isn't compared yet: too few comparable posts.";
    // A topic whose trend in the user's scans is cooling isn't pushed as picking up
    const stalled = topic.trend && !topic.trend.promotable;
    if (topic.direction === "more" && !stalled) {
      candidates.push({
        id: `rising:${topic.topic.toLowerCase()}`,
        kind: "rising_topic",
        action: `Add your view on "${topic.topic}"`,
        evidence: `Appearing more frequently among the accounts you track: ${topic.earlier} posts in the earlier half of the period, ${topic.later} in the later half (${topic.accounts} ${topic.accounts === 1 ? "account" : "accounts"}).`,
        why: "The conversation among the accounts you track is picking up. That's frequency, not performance, and only these accounts, not a trend across X.",
        relevance: joined("One of your topics.", pref.reason),
        nextStep: { label: "Draft your own take", href: studioHref(topic.topic) },
        related: trendLink(topic.trend),
        topic: topic.topic,
        preliminary: topic.preliminary,
        rank: 50 + topic.later + pref.bonus,
      });
    } else if (topic.accounts >= 2 && topic.posts >= MIN_PATTERN_POSTS && topic.share >= 0.15) {
      candidates.push({
        id: `shared:${topic.topic.toLowerCase()}`,
        kind: "shared_topic",
        action: `Publish a useful explanation of "${topic.topic}" in your own words`,
        evidence: `${topic.posts} of ${input.analyzedPosts} analyzed posts (${Math.round(topic.share * 100)}%) from ${topic.accounts} accounts mention it.${performance}`,
        why: "A frequent subject among the accounts you track, so their audiences expect it. Your angle, not theirs: Scout doesn't copy their posts.",
        relevance: joined("One of your topics.", pref.reason),
        nextStep: { label: "Create an original post on this topic", href: studioHref(topic.topic) },
        related: trendLink(topic.trend),
        topic: topic.topic,
        preliminary: topic.preliminary,
        rank: 30 + topic.accounts * 5 + pref.bonus,
      });
    }
  }

  for (const pattern of input.patterns) {
    const evidence = pattern.evidence;
    // Only the shared comparison counts: enough comparable posts, above the accounts' usual post
    if (!evidence || evidence.strength === "insufficient" || evidence.performance !== "above") continue;
    const key = `format:${pattern.format}` as PatternKey;
    const fit = input.fit(key);
    if (fit.level === "poor") continue;
    const label = FORMAT_LABEL[pattern.format].toLowerCase();
    candidates.push({
      id: `format:${pattern.format}`,
      kind: "format",
      action: `Test ${label} in your next posts`,
      evidence: `${evidenceText({ ...evidence, scope: "tracked_accounts" })}${evidence.authorsBelow.length ? ` Below the usual post at ${evidence.authorsBelow.map((h) => `@${h}`).join(", ")}.` : ""}`,
      why: "Each account is compared only with its own posts read at a similar age. An association to test on your own posts, not a result you'll get.",
      relevance: fit.reasons.join(" "),
      nextStep: { label: "Prepare a post with this structure", href: `/studio?from=competitors&pattern=${encodeURIComponent(key)}` },
      related: null,
      topic: null,
      preliminary: evidence.strength !== "supported",
      rank: 25 + evidence.comparableAuthors * 5 + (evidence.strength === "supported" ? 10 : 0),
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
