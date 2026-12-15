import "server-only";

import { competitorPostRows, recentConversationTexts } from "@/db/queries/competitors";
import { ingestPeerStats, listPeers, matchTopics } from "@/db/queries/peers";
import type { Profile } from "@/db/schema";
import {
  type Competitor,
  type CompetitorOverview,
  type CompetitorPost,
  type ContentGap,
  contentGaps,
  type FormatPattern,
  formatPatterns,
  overview,
  type Period,
  period,
  type Recommendation,
  recommendations,
  topicPreference,
  type TopicPreferences,
  type TopicStat,
  topicStats,
} from "@/lib/competitors/analysis";
import { classifyFormats, knownFormats } from "@/lib/competitors/formats";
import { appliedPreferences, explicitPreferences } from "@/services/personalization/personalization";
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
  topics: (TopicStat & { personalReason: string | null; avoided: boolean })[];
  patterns: FormatPattern[];
  gaps: ContentGap[];
  gapsInsufficient: string | null;
  recommendations: Recommendation[];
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
  const peers = await listPeers(profile.id);
  const topics = userTopics(profile);
  const lowerTopics = new Map(topics.map((t) => [t.toLowerCase(), t]));
  // Copies posts Scout already read (scans, refreshes) into stats: database only, no X call
  if (ingest && peers.length) await ingestPeerStats(peers, topics, now);
  const [rows, conversationRows, prefs] = await Promise.all([
    peers.length ? competitorPostRows(profile.id, now) : Promise.resolve([]),
    recentConversationTexts(profile.id, CONVERSATION_DAYS, now),
    topicPreferencesFor(profile),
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
    metricsReadFrom: row.fetchedAt ?? null,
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

  const stats = topicStats(posts);
  const patterns = formatPatterns(posts, competitors, now);
  const candidates = [...topics, ...prefs.want];
  const gapResult = contentGaps(posts, competitors, candidates, conversations, prefs);
  // Shown in full (it's what competitors post); marked when the user chose to avoid it
  const ranked = stats.map((stat) => {
    const pref = topicPreference(stat.topic, prefs);
    return { ...stat, avoided: pref.excluded, personalReason: pref.reason };
  });

  return {
    competitors: competitors.map((c) => overview(c, posts, now)),
    posts,
    period: period(posts),
    topics: ranked,
    patterns,
    gaps: gapResult.gaps,
    gapsInsufficient: gapResult.insufficient,
    recommendations: recommendations({ gaps: gapResult.gaps, topics: stats, patterns, prefs, analyzedPosts: posts.length }),
    textlessPosts: posts.filter((p) => p.text === null).length,
    refreshEnabled: isPeerRefreshEnabled(),
  };
}

