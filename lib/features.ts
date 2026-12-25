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

/**
 * Day 66b1: Lead Scout (judging which authors may be customers) and the CRM
 * built on it. Off in the private beta while X's rule on individual
 * profiling is unclear (Day 66 question 7). Same contract as above: off, no
 * post is checked, no customer profile drafted, and no stored lead reaches
 * Home, Autopilot, automations, plans, replies or an AI prompt. Deleting a
 * lead or a note still works.
 */
export function leadScoutEnabled(): boolean {
  return process.env.LEAD_SCOUT_ENABLED === "true";
}

export const LEAD_SCOUT_OFF = "Lead Scout isn't available right now.";

/** Day 67: selling the founding plan (lib/billing/founding.ts). Off, nobody new can buy it; who has it keeps it. */
export function foundingPlanEnabled(): boolean {
  return process.env.FOUNDING_PLAN_ENABLED === "true";
}

/** Day 68: the first-run checklist and the sample mission (Home and onboarding's last screen). Off, neither is shown. */
export function firstRunGuideEnabled(): boolean {
  return process.env.FIRST_RUN_GUIDE_ENABLED === "true";
}
