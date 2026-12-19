/**
 * Day 65 release controls: two features that stay off until X's platform
 * terms and the legal questions about them are settled. Server only in
 * effect (never NEXT_PUBLIC_), read at the moment of use, and fail closed:
 * anything but "true" is off.
 *
 * Off means: nothing new is collected, nothing stored is read into a page, a
 * plan or an AI prompt. What's already stored isn't deleted by the switch;
 * retention, removal requests and account deletion never look at it.
 */

/** Comparing other accounts: Competitor and Peer Intelligence, and hooks or formats observed in their posts */
export function competitorIntelligenceEnabled(): boolean {
  return process.env.COMPETITOR_INTELLIGENCE_ENABLED === "true";
}

/** Daily aggregate snapshots of trends and the 30-day history built from them (Trend Scout itself doesn't use them) */
export function trendHistoryEnabled(): boolean {
  return process.env.TREND_HISTORY_ENABLED === "true";
}

export const COMPETITORS_OFF = "Comparing accounts isn't available right now.";
