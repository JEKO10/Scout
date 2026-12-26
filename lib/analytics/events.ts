// Day 24 launch analytics: the only events Scout records. Names are fixed
// here so nothing else (and nothing a browser sends) can be stored.

/** Events a browser may report (public pages, no account needed) */
export const CLIENT_EVENTS = [
  "landing_view",
  "start_free_click",
  "pricing_view",
  "see_how_click",
  // Day 48 private beta acquisition (which button, never who)
  "hero_cta_click",
  "beta_cta_click",
  "pricing_cta_click",
  "beta_request_submitted",
  // Day 75: the landing page's founding offer
  "founding_cta_click",
  // Day 77: interest in Scout for Instagram, which doesn't exist (demand signal)
  "instagram_waitlist_click",
] as const;

/** Events recorded on the server, tied to the signed-in profile */
export const SERVER_EVENTS = [
  "signup_completed",
  "onboarding_completed",
  "first_scan_completed",
  "first_reply_generated",
  "first_reply_on_x",
  "checkout_started",
  "subscription_activated",
  "waitlist_joined",
  // Day 68: the first conversation Scout found that the user saved, or whose reply they approved, copied or opened on X
  "first_useful_recommendation",
  // Day 25
  "first_watchlist_added",
  "first_opportunity_viewed",
  "reply_on_x_clicked",
  "feedback_submitted",
  // Day 27 Lead Scout
  "lead_saved",
  "lead_reply_started",
  "lead_opened_on_x",
  // Day 29 Trend Scout
  "trend_viewed",
  "trend_conversation_opened",
  // Day 30
  "trend_saved",
  "trend_insight_generated",
  // Day 31 Content Studio
  "content_ideas_generated",
  "content_draft_created",
  "content_draft_edited",
  "content_reviewed",
  "content_copied",
  "content_opened_on_x",
  "content_publish_confirmed",
  // Day 32 Content Calendar
  "content_planned",
  "content_rescheduled",
  "content_marked_ready",
  "content_published_url_saved",
  "content_plan_missed",
  // Day 33 Growth Intelligence
  "growth_viewed",
  "growth_refreshed",
  // Day 34 Growth Strategist
  "growth_strategy_viewed",
  "growth_strategy_generated",
  // Day 38 Approval Inbox (type and action only, never text)
  "inbox_viewed",
  "inbox_action",
  "inbox_revision",
  "inbox_prepared",
  // Day 40 X publishing (never text)
  "x_publish_approved",
  "x_publish_scheduled",
  "x_post_published",
  // Day 48: a new private beta request was stored (no email, no profile)
  "beta_request_created",
  // Day 50: personalization switched on/off (the switch only, never preferences)
  "personalization_toggled",
  // Day 52 Autopilot (goal key, counts and actions only; never the custom goal's words)
  "autopilot_plan_built",
  "autopilot_plan_action",
  // Day 66: one signed-in visit per account and UTC day (return visits); nothing about what was opened
  "app_active",
  // Day 73: the weekly review was opened, at most once per account and UTC day
  "weekly_review_viewed",
  // Day 78: openings suggested in Content Studio (from a topic or a trend; never the words)
  "content_hooks_generated",
  // P2: the user's own writing reworked (into what, and from a paste or a draft; never the words)
  "content_repurposed",
  // P3: a video script written (its length, setup, and from typed text or a draft; never the words)
  "content_video_scripted",
] as const;

export type ClientEvent = (typeof CLIENT_EVENTS)[number];
export type ServerEvent = (typeof SERVER_EVENTS)[number];
export type AnalyticsEvent = ClientEvent | ServerEvent;

/** Milestones: counted once per profile (the funnel), whatever happens later */
export const ONCE_EVENTS = new Set<AnalyticsEvent>([
  "signup_completed",
  "onboarding_completed",
  "first_scan_completed",
  "first_reply_generated",
  "first_reply_on_x",
  "waitlist_joined",
  "first_watchlist_added",
  "first_opportunity_viewed",
  "first_useful_recommendation",
]);

/** The launch funnel, in order, for the internal dashboard */
export const FUNNEL: AnalyticsEvent[] = [
  "landing_view",
  "hero_cta_click",
  "beta_cta_click",
  "pricing_cta_click",
  "founding_cta_click",
  "instagram_waitlist_click",
  "beta_request_submitted",
  "beta_request_created",
  "start_free_click",
  "signup_completed",
  "onboarding_completed",
  "first_watchlist_added",
  "first_scan_completed",
  "first_opportunity_viewed",
  "first_useful_recommendation",
  "first_reply_generated",
  "first_reply_on_x",
  "reply_on_x_clicked",
  "feedback_submitted",
  "lead_saved",
  "lead_reply_started",
  "lead_opened_on_x",
  "trend_viewed",
  "trend_conversation_opened",
  "trend_saved",
  "trend_insight_generated",
  "content_ideas_generated",
  "content_hooks_generated",
  "content_repurposed",
  "content_video_scripted",
  "content_draft_created",
  "content_reviewed",
  "content_opened_on_x",
  "content_publish_confirmed",
  "content_planned",
  "content_plan_missed",
  "pricing_view",
  "checkout_started",
  "subscription_activated",
  "waitlist_joined",
];
