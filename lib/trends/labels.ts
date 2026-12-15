import type { TrendConfidence, TrendMomentum, TrendOpportunityBreakdown } from "./types";

export const CONFIDENCE_LABEL: Record<TrendConfidence, string> = {
  low: "Low confidence",
  medium: "Medium confidence",
  high: "High confidence",
};

/** "26 posts in the last 24 h vs 8 the 24 h before (+225%)", or why there's no comparison */
export function momentumText(momentum: TrendMomentum): string {
  const window = `${momentum.windowHours} h`;
  if (!momentum.comparable) {
    return `${momentum.current} posts in the last ${window}. Not enough scan history yet to compare with the ${window} before.`;
  }
  const growth = momentum.growthPct === null ? "" : ` (${momentum.growthPct > 0 ? "+" : ""}${momentum.growthPct}%)`;
  return `${momentum.current} posts in the last ${window} vs ${momentum.previous} in the ${window} before${growth}.`;
}

export function opportunityExplanation(b: TrendOpportunityBreakdown): string {
  return `relevance to you ${b.relevance}/35 · momentum ${b.momentum}/20 · audience fit ${b.audience}/15 · real conversations ${b.conversation}/10 · open opportunities ${b.openings}/10 · data confidence ${b.confidence}/10`;
}
