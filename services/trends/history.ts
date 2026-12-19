import "server-only";

import { getTrendHistoryRows } from "@/db/queries/trends";
import type { Trend } from "@/db/schema";
import { isMissingSchemaError, missingSchemaMessage } from "@/db/schemaErrors";
import { trendHistoryEnabled } from "@/lib/features";
import { buildTrendHistory, TREND_HISTORY, type TrendHistory } from "@/lib/trends/history";

/**
 * Day 62.5: one trend's last 30 days, for its page only (never Home or the
 * Daily Mission). Database reads only. Null while the snapshot migration is
 * pending, or while the feature is off (Day 65).
 */
export async function loadTrendHistory(profileId: string, trend: Pick<Trend, "key" | "dailyCounts">, now = new Date()): Promise<TrendHistory | null> {
  if (!trendHistoryEnabled()) return null;
  const sinceDay = new Date(now.getTime() - (TREND_HISTORY.days - 1) * 86_400_000).toISOString().slice(0, 10);
  try {
    const { snapshots, coverage, collectingSince } = await getTrendHistoryRows(profileId, trend.key, sinceDay);
    return buildTrendHistory({ trendKey: trend.key, dailyCounts: trend.dailyCounts, snapshots, coverage, collectingSince, now });
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    console.error(missingSchemaMessage("Trend history", "20261218104839_trend_snapshots"));
    return null;
  }
}
