import "server-only";

import { competitorPostRows, recentConversationTexts } from "@/db/queries/competitors";
import { ingestPeerStats, listPeers, matchTopics } from "@/db/queries/peers";
import { getRankedTrends } from "@/db/queries/trends";
import type { Profile } from "@/db/schema";
import { sameSubject } from "@/lib/autopilot/tasks";
import {
  type Competitor,
  type CompetitorOverview,
  type CompetitorPost,
  type ContentGap,
  contentGaps,
  type FormatPattern,
  formatPatterns,
  type GapCandidate,
  overview,
  type OwnedTopic,
  type Period,
  period,
  type Recommendation,
  recommendations,
  type RejectedGap,
  topicCoverage,
  topicPreference,
  type TopicPreferences,
  type TopicStat,
  topicStats,
  type TopicTrend,
} from "@/lib/competitors/analysis";
import { classifyFormats, knownFormats } from "@/lib/competitors/formats";
import { patternFit } from "@/lib/content/patterns";
import { competitorIntelligenceEnabled } from "@/lib/features";
import { isPromotable } from "@/lib/trends/lifecycle";
import { type ContentPatterns, loadContentPatterns } from "@/services/content/patterns";
import { appliedPreferences, explicitPreferences } from "@/services/personalization/personalization";
import { resolveScoutBrain } from "@/services/scout-brain/resolveBrain";
import { isPeerRefreshEnabled, userTopics } from "@/services/strategy/peers";

// Day 51 Competitor Intelligence 2.0, built on Day 35 Peer Intelligence: the
// same tracked accounts and the same observations, read from the database
// only. Opening it makes no X or OpenAI call and spends nothing. The user's
// preferences change order and emphasis, never the stored data.

/** The user's audience's talk: conversations from their own scans, this far back */
export const CONVERSATION_DAYS = 30;

export type CompetitorIntelligence = {
  competitors: CompetitorOverview[];
  posts: CompetitorPost[];
  period: Period;
  topics: (TopicStat & { personalReason: string | null; avoided: boolean; trend: TopicTrend | null })[];
  /** Day 61: posts Scout could match to any of the user's topics (keyword rules, not AI) */
  topicCoverage: { tagged: number; total: number };
  patterns: FormatPattern[];
  gaps: ContentGap[];
  gapsInsufficient: string | null;
  /** Rarely covered by tracked accounts, but not shown as a gap, and why */
  gapsRejected: RejectedGap[];
  /** Positioning: topics the user already covers that tracked accounts rarely do */
  owned: OwnedTopic[];
  /** Whether a Scout Brain exists: without one, nothing is personalized into gaps or positioning */
  hasBrain: boolean;
  recommendations: Recommendation[];
  /** Day 60 hooks and formats from the same rows (Day 61: read once, shared with the page and Autopilot) */
  content: ContentPatterns;
  /** Posts whose text is gone (cache expired or removed): counted, never shown as text */
  textlessPosts: number;
  refreshEnabled: boolean;
};

/** What the user said and what Scout learned (when on), for ranking only */
export async function topicPreferencesFor(profile: Profile): Promise<TopicPreferences> {
  const explicit = explicitPreferences(profile);
  const applied = await appliedPreferences(profile);
  return { want: explicit.want, avoid: explicit.avoid, learnedPoints: applied.topicPoints };
}

export async function loadCompetitorIntelligence(
  profile: Profile,
  now = new Date(),
  /** Day 52: false reads the stored stats only (no write at all), for read-only callers like Autopilot */
  { ingest = true }: { ingest?: boolean } = {},
): Promise<CompetitorIntelligence> {
  // Day 65: off, there are no tracked accounts to speak of, so nothing about them is computed (the user's own posts still are)
  const peers = competitorIntelligenceEnabled() ? await listPeers(profile.id) : [];
  const topics = userTopics(profile);
  const lowerTopics = new Map(topics.map((t) => [t.toLowerCase(), t]));
  // Copies posts Scout already read (scans, refreshes) into stats: database only, no X call
  if (ingest && peers.length) await ingestPeerStats(peers, topics, now);
  const [rows, conversationRows, prefs, trends] = await Promise.all([
    peers.length ? competitorPostRows(profile.id, now) : Promise.resolve([]),
    recentConversationTexts(profile.id, CONVERSATION_DAYS, now),
    topicPreferencesFor(profile),
    getRankedTrends(profile.id, now),
  ]);

  const posts: CompetitorPost[] = rows.map((row) => ({
    peerId: row.peerId,
    handle: row.handle,
    platformPostId: row.platformPostId,
    postedAt: row.postedAt,
    recordedAt: row.recordedAt,
    text: row.text ?? null,
    url: row.url ?? `https://x.com/${row.handle}/status/${row.platformPostId}`,
    likes: row.likes,
    replies: row.replies,
    reposts: row.reposts,
    // Day 62.5: the recorded read time when known, else the earliest it could have been (first cached)
    metricsReadFrom: row.metricsFetchedAt ?? row.fetchedAt ?? null,
    metricsExact: row.metricsFetchedAt !== null,
    // With the text at hand, today's rules; otherwise what was stored (null: unknown)
    formats: row.text ? classifyFormats(row.text) : knownFormats(row.formats),
    // Today's Scout Brain topics: from the text when cached, else the stored labels still in use
    topics: row.text ? matchTopics(row.text, topics) : row.topics.flatMap((t) => lowerTopics.get(t.toLowerCase()) ?? []),
  }));

  const competitors: Competitor[] = peers.map((peer) => ({
    id: peer.id,
    handle: peer.handle,
    displayName: peer.displayName,
    followers: peer.followers,
    lookedUpAt: peer.lookedUpAt,
  }));

  const conversations: Record<string, number> = {};
  for (const row of conversationRows) {
    for (const topic of matchTopics(`${row.topic ?? ""} ${row.content}`, topics)) {
      const key = topic.toLowerCase();
      conversations[key] = (conversations[key] ?? 0) + 1;
    }
  }

  // Day 60 patterns and the user's own posts, from the rows above (no second read of them)
  const content = await loadContentPatterns(profile, now, { tracked: posts });

  // A trend from the user's own scans about the same subject: the best ranked one (Day 59.1 order)
  const trendFor = (topic: string): TopicTrend | null => {
    const trend = trends.find((t) => sameSubject(t.label, topic));
    return trend ? { id: trend.id, label: trend.label, lifecycle: trend.lifecycle, promotable: isPromotable(trend) } : null;
  };
  const ownPostsAbout = new Map<string, number>();
  for (const post of content.ownPosts) {
    for (const topic of matchTopics(post.text ?? "", topics)) ownPostsAbout.set(topic.toLowerCase(), (ownPostsAbout.get(topic.toLowerCase()) ?? 0) + 1);
  }

  const stats = topicStats(posts, now);
  const patterns = formatPatterns(posts, now);
  // Shown in full (it's what competitors post); marked when the user chose to avoid it
  const ranked = stats.map((stat) => {
    const pref = topicPreference(stat.topic, prefs);
    return { ...stat, avoided: pref.excluded, personalReason: pref.reason, trend: trendFor(stat.topic) };
  });

  // Positioning needs the Scout Brain: without it, nothing is claimed about what suits the user
  const brain = resolveScoutBrain(profile);
  const knownFor = brain?.goals.knownFor.map((k) => k.label) ?? [];
  const candidates: GapCandidate[] = (brain?.interests.topics ?? []).map((t) => {
    const why =
      t.source === "user" ? "You added it to your Scout Brain" : t.detail?.startsWith("core") ? "A core topic of your own posts (Scout Brain)" : "A recurring topic in your own posts (Scout Brain)";
    const goal = knownFor.find((k) => sameSubject(k, t.label));
    return {
      topic: t.label,
      suitability: goal ? `${why}, and part of what you want to be known for ("${goal}")` : why,
      conversations: conversations[t.label.toLowerCase()] ?? 0,
      trend: trendFor(t.label),
      ownPosts: ownPostsAbout.get(t.label.toLowerCase()) ?? 0,
    };
  });
  const gapResult = brain
    ? contentGaps(posts, competitors, candidates, prefs, now)
    : { gaps: [], rejected: [], owned: [], insufficient: "Build your Scout Brain first: Scout only suggests where you could differentiate from what it knows about your expertise and topics." };

  return {
    competitors: competitors.map((c) => overview(c, posts, now)),
    posts,
    period: period(posts),
    topics: ranked,
    topicCoverage: topicCoverage(posts),
    patterns,
    gaps: gapResult.gaps,
    gapsInsufficient: gapResult.insufficient,
    gapsRejected: gapResult.rejected,
    owned: gapResult.owned,
    hasBrain: brain !== null,
    recommendations: recommendations({
      gaps: gapResult.gaps,
      topics: ranked,
      patterns,
      prefs,
      analyzedPosts: posts.length,
      // Explicit rules first, then the Brain voice and the user's own posts (Day 60)
      fit: (key) => patternFit(key, content.ctx),
    }),
    content,
    textlessPosts: posts.filter((p) => p.text === null).length,
    refreshEnabled: isPeerRefreshEnabled(),
  };
}

