import "server-only";

import { and, desc, eq, gte, isNull } from "drizzle-orm";

import db from "@/db";
import { growthPeersTable, opportunitiesTable, peerPostStatsTable, xPostsTable } from "@/db/schema";
import { competitorIntelligenceEnabled } from "@/lib/features";
import { PEER_STATS_RETENTION_DAYS } from "@/lib/strategy/types";

// Day 51 Competitor Intelligence: reads only. Every query is scoped by the
// user's profile; competitor posts are the derived stats Scout already keeps
// for the user's own tracked accounts, with the post text only while it's
// still in the shared 14-day cache.

const DAY_MS = 86_400_000;

/**
 * One row per observed post of this user's tracked accounts, in one query.
 * Day 60.1: `days` narrows the window (content patterns only compare 60 days).
 */
export async function competitorPostRows(profileId: string, now = new Date(), { days = PEER_STATS_RETENTION_DAYS }: { days?: number } = {}) {
  // Day 65: the one read behind competitor pages, patterns, plans, briefs and prompts
  if (!competitorIntelligenceEnabled()) return [];
  return db
    .select({
      peerId: peerPostStatsTable.peerId,
      handle: growthPeersTable.handle,
      platformPostId: peerPostStatsTable.platformPostId,
      postedAt: peerPostStatsTable.postedAt,
      recordedAt: peerPostStatsTable.createdAt,
      topics: peerPostStatsTable.topics,
      formats: peerPostStatsTable.formats,
      likes: peerPostStatsTable.likes,
      replies: peerPostStatsTable.replies,
      reposts: peerPostStatsTable.reposts,
      text: xPostsTable.content,
      url: xPostsTable.url,
      /** Day 62.5: when these numbers were read from X; null: recorded before Day 62.5 */
      metricsFetchedAt: peerPostStatsTable.metricsFetchedAt,
      /** When Scout first cached the post: the earliest its numbers could have been read (null once the text is gone) */
      fetchedAt: xPostsTable.fetchedAt,
    })
    .from(peerPostStatsTable)
    .innerJoin(growthPeersTable, eq(growthPeersTable.id, peerPostStatsTable.peerId))
    .leftJoin(xPostsTable, eq(xPostsTable.platformPostId, peerPostStatsTable.platformPostId))
    .where(and(eq(growthPeersTable.profileId, profileId), gte(peerPostStatsTable.postedAt, new Date(now.getTime() - days * DAY_MS))))
    .orderBy(desc(peerPostStatsTable.postedAt))
    .limit(2000);
}

/** Topics and text of conversations Scout found for this user recently (their audience's talk) */
export async function recentConversationTexts(profileId: string, days: number, now = new Date()) {
  return db
    .select({ topic: opportunitiesTable.topic, content: opportunitiesTable.content })
    .from(opportunitiesTable)
    .where(
      and(
        eq(opportunitiesTable.profileId, profileId),
        gte(opportunitiesTable.createdAt, new Date(now.getTime() - days * DAY_MS)),
        isNull(opportunitiesTable.contentRemovedAt),
      ),
    )
    .orderBy(desc(opportunitiesTable.createdAt))
    .limit(1000);
}
