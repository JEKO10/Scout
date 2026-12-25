// Day 38 Approval Inbox: the shapes shared by the assembler, the service,
// the schema and the cards. No server code here.

import type { CustomerFit } from "@/lib/leads/intent";

export const INBOX_ITEM_TYPES = ["post", "reply", "conversation", "lead", "recommendation", "reminder", "publish"] as const;
export type InboxItemType = (typeof INBOX_ITEM_TYPES)[number];

/** What the user decided. "snoozed" is the only one that isn't final. */
export const INBOX_DECISIONS = ["approved", "declined", "saved", "dismissed", "accepted", "done", "snoozed"] as const;
export type InboxDecision = (typeof INBOX_DECISIONS)[number];

/**
 * The optional "Why wasn't this useful?" answers. Day 50: what each one
 * teaches Scout is decided in lib/inbox/learning.ts; timing, "already
 * handled" and "other" teach nothing about topics or writing.
 */
export const DECLINE_REASONS = ["not_relevant", "wrong_topic", "wrong_tone", "too_promotional", "low_quality", "poor_timing", "already_handled", "other"] as const;
export type DeclineReason = (typeof DECLINE_REASONS)[number];

export const DECLINE_LABEL: Record<DeclineReason, string> = {
  not_relevant: "Not relevant to my audience",
  wrong_topic: "Wrong topic",
  wrong_tone: "Wrong tone",
  too_promotional: "Too promotional",
  low_quality: "Low quality",
  poor_timing: "Poor timing",
  already_handled: "Already handled",
  other: "Other",
};

/** A reason's label on this card ("not relevant" reads "Not a fit" on a possible customer) */
export function declineLabel(type: InboxItemType, reason: DeclineReason): string {
  return type === "lead" && reason === "not_relevant" ? "Not a fit" : DECLINE_LABEL[reason];
}

/** The answers each card offers (writing answers only where Scout wrote something) */
export function declineReasonsFor(type: InboxItemType): DeclineReason[] {
  if (type === "lead") return ["not_relevant", "poor_timing", "already_handled", "other"];
  if (type === "conversation") return ["not_relevant", "wrong_topic", "low_quality", "poor_timing", "already_handled", "other"];
  return [...DECLINE_REASONS];
}

/** The four one-click AI edits */
export const QUICK_EDITS = ["shorter", "natural", "hook", "less_promo"] as const;
export type QuickEdit = (typeof QUICK_EDITS)[number];

export const QUICK_EDIT_LABEL: Record<QuickEdit, string> = {
  shorter: "Shorter",
  natural: "More natural",
  hook: "Stronger hook",
  less_promo: "Less promotional",
};

/** What a revision row was made by */
export type RevisionKind = "original" | "ai_edit" | "regenerate";

/**
 * Proposed daily caps for what the Inbox shows (free: it only organizes
 * stored data). More cards aren't more value: when nothing is good enough,
 * fewer show.
 */
export const INBOX_CAPS = {
  /** Conversations, prepared reply or not */
  conversations: 3,
  /** Of those, with a reply ready */
  replies: 2,
  posts: 1,
  leads: 2,
  reminders: 3,
  recommendations: 1,
} as const;

/** Day 52: the same caps, widened by Autopilot when it picks a plan's steps (Home keeps INBOX_CAPS) */
export type InboxCaps = { [K in keyof typeof INBOX_CAPS]: number };

/** Older than this, an item no longer shows (it's kept where it came from) */
export const INBOX_MAX_AGE_HOURS = {
  conversation: 48,
  lead: 72,
  /** Scout-prepared drafts nobody reviewed are archived after this */
  post: 7 * 24,
  reminder: 3 * 24,
  followUp: 14 * 24,
} as const;

/** Above this score and this fresh, a conversation is urgent (top of the Inbox) */
export const URGENT = { score: 80, hours: 12 } as const;

/** AI revisions (edits + regenerations) of one item */
export const MAX_REVISIONS_PER_ITEM = 6;
/** One AI revision at a time */
export const MIN_SECONDS_BETWEEN_REVISIONS = 3;

/** One card. `key` identifies the underlying event: one card per event. */
export type InboxItem = {
  key: string;
  type: InboxItemType;
  /** Ordering bucket: lower first */
  rank: number;
  /** Within a bucket: higher first */
  score: number;
  /** For sorting ties: newer first */
  at: string;
  /** Day 49: when Scout found or prepared it (conversations, leads, posts); "new today" is counted from this */
  foundAt?: string;
  /** "Post ready", "Reply ready"… */
  label: string;
  /** The prepared result (draft, reply) or what the card is about */
  text: string;
  /** One sentence: why Scout put it here */
  why: string;
  /** Day 44: up to two short facts behind it, from stored data only ("One of your core topics: …") */
  signals?: string[];
  /** Reply / conversation / lead: the post it's about */
  context?: { author: string | null; text: string; url: string | null };
  /** The Scout page with the details (built by Scout, never from AI output) */
  href?: string;
  /** Opened in a new tab (the conversation on X) */
  externalUrl?: string | null;
  /** Post / reply: the X post ID to reply to (X's own composer) */
  replyToPostId?: string | null;
  /** Small line under the label: "25 minutes ago", "Growth experiment" (formatted on the server) */
  meta?: string;
  /** Recommendation: its name ("Short vs. standard posts") */
  headline?: string;
  /** Recommendation: what the user does once it starts */
  steps?: string[];
  /**
   * Reminder asking for work Scout can do itself (a growth-plan "post 1 reply
   * and 1 baseline post"): what one click prepares. Only what isn't ready yet,
   * and a reply only when there's a conversation worth answering.
   */
  prepare?: ("post" | "reply")[];
  /** Day 40: an approved post on its way to X */
  publication?: PublicationCard;
  /** Day 63: its topic as Scout stored it, to match trends about exactly that topic */
  topic?: string | null;
  /** Day 63: the topic is one of the user's core topics */
  coreTopic?: boolean;
  /** Day 63, leads: how well the need matches the offer; absent when Scout didn't record it */
  fit?: CustomerFit;
  /** Day 63: why Scout shows it but doesn't recommend it (never a mission priority, a plan step or prepared automatically) */
  hold?: string;
};

/** What a "Ready to publish" card needs; formatted on the server, never a token */
export type PublicationCard = {
  id: string;
  draftId: string | null;
  status: "approved" | "scheduled" | "publishing" | "published" | "failed" | "unknown" | "cancelled";
  hasUrl: boolean;
  /** "Scheduled for Fri, Nov 21, 10:30" */
  scheduledLabel: string | null;
  error: string | null;
  /** Connected with publishing allowed */
  canPublish: boolean;
  /** The plan publishes from Scout at all */
  planAllows: boolean;
  postUrl: string | null;
  /** The schedule form's defaults, in the user's time zone */
  defaultDate: string;
  defaultTime: string;
  timeZone: string;
};

export type InboxSummary = {
  total: number;
  /** "2 conversations worth joining", in display order */
  parts: string[];
};

/** Day 50: how well a learned preference is supported. Words, never percentages. */
export type Confidence = "emerging" | "consistent";

/** One conclusion Scout drew from behavior, with its evidence (shown in Settings) */
export type LearnedPreference = {
  /** Stable id ("inbox:topic-:crypto"); removing it blocks it from being learned again */
  key: string;
  kind: "writing" | "topic" | "lead" | "content";
  /** "Shorter posts", "Less of: crypto" */
  label: string;
  /** "You shortened 4 drafts before approving them" */
  evidence: string;
  confidence: Confidence;
  /** The user's own rule or preference on the same subject: shown, never applied */
  overriddenBy?: string;
};

/** Learned from what the user did in the Inbox; shown and resettable */
export type InboxPreferences = {
  /** Drafts come out short */
  shorter: boolean;
  /** Day 70: the user keeps expanding drafts */
  longer: boolean;
  /** Promotional drafts are avoided */
  lessPromotional: boolean;
  /** Stay closer to their own voice (declined for tone) */
  closerToVoice: boolean;
  /** Topics the user kept declining as not relevant */
  avoidTopics: string[];
  /** Day 50: topics the user keeps approving or saving */
  favoredTopics: string[];
  /** Day 50: ranking nudges per topic (lowercased), bounded; never applied to the stored score */
  topicPoints: Record<string, number>;
  /** Day 50: ranking nudges per lead segment (Discovery topic name, lowercased), bounded */
  segmentPoints: Record<string, number>;
  /** Day 50: writing rules learned from edits, as prompt lines */
  style: string[];
  /** A content goal the user keeps approving */
  favoredGoal: string | null;
  /** Plain sentences: what Scout learned and from what (applied conclusions only) */
  evidence: string[];
  /** Day 50: every conclusion, applied or overridden by the user's own rules */
  items: LearnedPreference[];
};

export const NO_PREFERENCES: InboxPreferences = {
  shorter: false,
  longer: false,
  lessPromotional: false,
  closerToVoice: false,
  avoidTopics: [],
  favoredTopics: [],
  topicPoints: {},
  segmentPoints: {},
  style: [],
  favoredGoal: null,
  evidence: [],
  items: [],
};
