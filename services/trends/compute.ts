import "server-only";

import { countScanSources, getOpenOpportunityPostIds, getScanCoverage, getTrendCandidates, replaceTrends } from "@/db/queries/trends";
import { isMissingSchemaError, missingSchemaMessage } from "@/db/schemaErrors";
import { trendHistoryEnabled } from "@/lib/features";
import { buildTrends, OBSERVATION_DAYS, WINDOW_HOURS } from "@/lib/trends/detect";
import { noTrendsMarker, snapshotValues } from "@/lib/trends/history";

/**
 * Day 29: recomputes a user's trends from the posts their scans already
 * collected and scored. Runs after each scan (not on page loads); no X or AI
 * calls, so it costs only a database read and write.
 * Day 62.5: also records today's snapshot of the top trends (aggregates
 * only), in the same transaction as the trends themselves.
 */
export async function computeTrends(
  profileId: string,
  now = new Date(),
  /**
   * Day 62.5.1: the scan behind this computation finished with nothing cut
   * short (every account read, no budget or X stop, scoring not skipped).
   * Only then does finding no trends clear the day's earlier snapshot rows.
   */
  { complete = false }: { complete?: boolean } = {},
): Promise<{ trends: number }> {
  const hour = 3_600_000;
  const [candidates, coverage, sourceCount] = await Promise.all([
    getTrendCandidates(profileId, new Date(now.getTime() - OBSERVATION_DAYS * 24 * hour)),
    getScanCoverage(profileId, {
      currentStart: new Date(now.getTime() - WINDOW_HOURS * hour),
      previousStart: new Date(now.getTime() - 2 * WINDOW_HOURS * hour),
      // From the start of the first UTC day the daily counts show
      observedSince: new Date(`${new Date(now.getTime() - (OBSERVATION_DAYS - 1) * 24 * hour).toISOString().slice(0, 10)}T00:00:00.000Z`),
      dayStart: new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`),
    }),
    countScanSources(profileId),
  ]);
  const open = await getOpenOpportunityPostIds(
    profileId,
    candidates.map((candidate) => candidate.platformPostId),
  );
  const drafts = buildTrends(
    candidates.map((candidate) => ({
      shouldEngage: candidate.shouldEngage,
      openOpportunity: open.has(candidate.platformPostId),
      id: candidate.id,
      label: candidate.topic,
      content: candidate.content,
      authorKey: candidate.authorPlatformUserId ?? candidate.authorHandle.toLowerCase(),
      postedAt: candidate.postedAt,
      score: candidate.score ?? 0,
      metrics: candidate.metrics,
      discoveryTopicId: candidate.discoveryTopicId,
      reason: candidate.reason,
    })),
    coverage,
    now,
  );
  const values = drafts.map((draft) => ({
    key: draft.key,
    label: draft.label,
    terms: draft.terms,
    summary: draft.summary,
    why: draft.why,
    discoveryTopicId: draft.discoveryTopicId,
    status: draft.status,
    confidence: draft.confidence,
    score: draft.score,
    relevance: draft.relevance,
    scoreBreakdown: draft.scoreBreakdown,
    momentum: draft.momentum,
    dailyCounts: draft.dailyCounts,
    postCount: draft.postCount,
    authorCount: draft.authorCount,
    engagement: draft.engagement,
    representativeCandidateIds: draft.representativeIds,
    firstPostAt: draft.firstPostAt,
    lastPostAt: draft.lastPostAt,
    opportunityScore: draft.opportunityScore,
    opportunityBreakdown: draft.opportunityBreakdown,
    timing: draft.timing,
  }));
  const context = { now, scanHours: coverage.scanHoursToday, sourceCount };
  const top = snapshotValues(drafts, context);
  // No trends, from a complete scan: a marker row supersedes the day's earlier rows (an incomplete one changes nothing)
  // Day 65: history off, the trends are still computed and no snapshot is made
  const snapshots = !trendHistoryEnabled() ? [] : top.length === 0 && complete ? [noTrendsMarker(context)] : top;
  try {
    await replaceTrends(profileId, values, snapshots);
  } catch (error) {
    // Trends still update while the snapshot migration is pending (history waits for it)
    if (!isMissingSchemaError(error) || snapshots.length === 0) throw error;
    console.error(missingSchemaMessage("Trend history", "20261218104839_trend_snapshots"));
    await replaceTrends(profileId, values);
  }
  return { trends: drafts.length };
}
