import "server-only";

import { getTrendOpenings, getTrends, type TrendFilters } from "@/db/queries/trends";
import type { Profile, Trend } from "@/db/schema";
import { compareTrendReads, readTrend, type TrendLifecycle, type TrendRead } from "@/lib/trends/lifecycle";
import { getUsageBudget, writingBudgetSpent } from "@/services/billing/budget";
import { resolveScoutBrain } from "@/services/scout-brain/resolveBrain";

/**
 * Day 59: the user's trends as the Trends page shows them: lifecycle, live
 * opportunity score, evidence and one next step each, best first. Database
 * reads only (trends, their open opportunities, the budget): opening the
 * page costs no OpenAI or X call.
 */
export type TrendView = { trend: Trend; read: TrendRead };

export async function loadTrendViews(
  profile: Profile,
  filters: Omit<TrendFilters, "status"> & { lifecycle?: TrendLifecycle },
  now = new Date(),
): Promise<{ views: TrendView[]; writingBudgetLeft: boolean; hasBrain: boolean }> {
  const { lifecycle, ...stored } = filters;
  const [trends, budget] = await Promise.all([getTrends(profile.id, stored, now), getUsageBudget(profile, now)]);
  const openings = await getTrendOpenings(profile.id, trends);
  const hasBrain = resolveScoutBrain(profile) !== null;
  const writingBudgetLeft = !writingBudgetSpent(budget);
  const views = trends
    .map((trend) => ({ trend, read: readTrend(trend, { hasBrain, openings: openings.get(trend.id) ?? [], writingBudgetLeft }, now) }))
    // The filter and the badge come from the same lifecycle read
    .filter((view) => !lifecycle || view.read.lifecycle.lifecycle === lifecycle)
    .sort(compareTrendReads);
  return { views, writingBudgetLeft, hasBrain };
}

/** One trend's view (its detail page), from the same reads */
export async function loadTrendView(profile: Profile, trend: Trend, now = new Date()): Promise<TrendView> {
  const [openings, budget] = await Promise.all([getTrendOpenings(profile.id, [trend]), getUsageBudget(profile, now)]);
  const hasBrain = resolveScoutBrain(profile) !== null;
  return { trend, read: readTrend(trend, { hasBrain, openings: openings.get(trend.id) ?? [], writingBudgetLeft: !writingBudgetSpent(budget) }, now) };
}
