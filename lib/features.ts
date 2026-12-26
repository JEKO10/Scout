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

/**
 * Day 75: the landing page's founding offer section. It only tells people
 * about the offer (the button is the beta request); selling it is
 * foundingPlanEnabled above. Read when the page is built: redeploy to change it.
 */
export function foundingSectionEnabled(): boolean {
  return process.env.FOUNDING_SECTION_ENABLED === "true";
}

/**
 * Day 77: "Would you use Scout for Instagram?" on the landing page. Scout for
 * Instagram doesn't exist and the section says so: it only counts clicks, to
 * see whether anyone wants it. Read when the page is built.
 */
export function instagramWaitlistEnabled(): boolean {
  return process.env.INSTAGRAM_WAITLIST_ENABLED === "true";
}

/** Day 68: the first-run checklist and the sample mission (Home and onboarding's last screen). Off, neither is shown. */
export function firstRunGuideEnabled(): boolean {
  return process.env.FIRST_RUN_GUIDE_ENABLED === "true";
}

/**
 * Day 69: the Content Quality Gate (lib/quality/checks.ts). On, drafts show
 * what the checks found, and a text X wouldn't take can't be approved on
 * Home. No AI and no X calls.
 */
export function contentQualityGateEnabled(): boolean {
  return process.env.CONTENT_QUALITY_GATE_ENABLED === "true";
}

/**
 * Day 70: learning writing style from every decision (lib/inbox/style.ts) and
 * using it in replies too. Off, what is learned follows the Day 50 rules and
 * none of the new facts are stored or read. No AI and no X calls of its own.
 */
export function styleLearningEnabled(): boolean {
  return process.env.STYLE_LEARNING_ENABLED === "true";
}

/**
 * Day 71: keyboard shortcuts, deciding several drafts at once and undo on
 * Home. Off, Home works as before and the batch and undo actions refuse. No
 * AI and no X calls.
 */
export function inboxSpeedEnabled(): boolean {
  return process.env.INBOX_SPEED_ENABLED === "true";
}

/**
 * Day 72: X's answer about a handle is kept in the database for a day and
 * shared by everyone who looks it up (services/x/lookupHandle.ts). Needs the
 * x_handle_cache migration. Off, every lookup asks X as before.
 */
export function sharedHandleCacheEnabled(): boolean {
  return process.env.SHARED_HANDLE_CACHE_ENABLED === "true";
}

/**
 * Day 72: a smaller model for the low-risk steps (lightStepModel in
 * lib/ai/client.ts). Off, they use the same model as before.
 */
export function lightModelEnabled(): boolean {
  return process.env.LIGHT_MODEL_ENABLED === "true";
}

/**
 * Day 73: the Weekly review page (/review) and its links on Home and in the
 * navigation. Off, the page is a 404. Stored data only: no AI and no X calls,
 * and no email is sent (lib/email/provider.ts has no provider).
 */
export function weeklyReviewEnabled(): boolean {
  return process.env.WEEKLY_REVIEW_ENABLED === "true";
}

/**
 * Day 78: the Hook Generator in Content Studio, for a topic or a trend Scout
 * already found (services/content/hooks.ts). One paid call per click, from the
 * writing budget; no X calls and no trend history. Off, the button isn't shown
 * and the action refuses.
 */
export function hookGeneratorEnabled(): boolean {
  return process.env.HOOK_GENERATOR_ENABLED === "true";
}

/**
 * P2 prototype: turning the user's own writing into X drafts or an Instagram
 * caption, in Content Studio (services/content/repurpose.ts). One paid call
 * per click, from the writing budget; no X or Instagram calls. Off, the panel
 * isn't shown and the action refuses.
 */
export function contentRepurposingEnabled(): boolean {
  return process.env.CONTENT_REPURPOSING_ENABLED === "true";
}

/**
 * P3 prototype: a short video's script and storyboard in Content Studio
 * (services/content/video.ts). One paid call per click, from the writing
 * budget; words only, nothing is generated, stored or sent anywhere else. Off,
 * the panel isn't shown and the action refuses.
 */
export function videoScriptEnabled(): boolean {
  return process.env.VIDEO_SCRIPT_ENABLED === "true";
}

/** Day 69: "Check with AI" on a draft: a paid call on the user's click. Never without the gate itself. */
export function contentQualityAiCheckEnabled(): boolean {
  return contentQualityGateEnabled() && process.env.CONTENT_QUALITY_AI_CHECK_ENABLED === "true";
}
