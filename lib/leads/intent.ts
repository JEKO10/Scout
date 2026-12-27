// Day 62 Lead Intent Intelligence: what kind of signal a post is, whether
// it's still open, how well it fits, how fresh it is, and how to engage.
// Pure and deterministic (no I/O, no AI, no X): the AI's judgment from the
// one existing lead-classification call goes in, and conservative rules
// decide what Scout may claim. Every time-dependent function takes `now`.
//
// Kept apart, never blended into one number:
//   intent (what the post asks for), customer fit (does the need match the
//   offer), timing (how old the post is), evidence (what was actually said).
// Nothing here is a chance of buying.
//
// Platform-independent: it works on text, an author and a time. The X-only
// part is where the posts come from (scans) and the stored lead row.

import { REMOVED_POST_TEXT } from "@/lib/compliance/retention";
import { postAgeHours } from "@/lib/opportunities/radar";

import { type LeadStatus, STATUS_LABEL } from "./crm";
import type { LeadIntent, LeadProfile, LeadScoreBreakdown } from "./types";

// ---- Signals ------------------------------------------------------------------------------

/**
 * The kind of signal, most to least direct. Maps onto the stored intent
 * (high / medium / low) as its ceiling, so the Day 27 intent, filters and
 * CRM keep working; older leads simply have no signal recorded.
 */
export const LEAD_SIGNALS = ["buying", "recommendation", "switching", "evaluation", "problem", "general", "not_a_lead"] as const;
export type LeadSignal = (typeof LEAD_SIGNALS)[number];

export const SIGNAL_LABEL: Record<LeadSignal, string> = {
  buying: "Looking for a solution",
  recommendation: "Asking for recommendations",
  switching: "Open to switching",
  evaluation: "Comparing options",
  problem: "Describes a problem",
  general: "General interest",
  not_a_lead: "Not a lead",
};

/** The highest intent each signal can support: describing a problem isn't asking to buy */
export const SIGNAL_CEILING: Record<Exclude<LeadSignal, "not_a_lead">, LeadIntent> = {
  buying: "high",
  recommendation: "high",
  switching: "high",
  evaluation: "high",
  problem: "medium",
  general: "low",
};

/** Whose need it is. Only "self" (and, capped, "on_behalf") can be a customer */
export const SPEAKERS = ["self", "on_behalf", "quoting", "vendor", "commentator", "job_post"] as const;
export type Speaker = (typeof SPEAKERS)[number];

// ---- Engagement -------------------------------------------------------------------------------

export const ENGAGEMENT_APPROACHES = ["helpful_answer", "clarify", "practical_suggestion", "product_intro", "monitor", "do_not_engage"] as const;
export type EngagementApproach = (typeof ENGAGEMENT_APPROACHES)[number];

export const APPROACH_LABEL: Record<EngagementApproach, string> = {
  helpful_answer: "Answer their question",
  clarify: "Ask what they need",
  practical_suggestion: "Share a practical suggestion",
  product_intro: "Mention what you offer, if it fits",
  monitor: "Keep an eye on it",
  do_not_engage: "Don't engage",
};

export const APPROACH_DETAIL: Record<EngagementApproach, string> = {
  helpful_answer: "Reply with a direct, useful answer from your own experience. No pitch.",
  clarify: "Their need isn't clear yet: ask one relevant question before suggesting anything.",
  practical_suggestion: "Share a technique or resource that helps with the problem they describe. Leave your product out.",
  product_intro: "Help first; mention what you offer once, briefly, only where it answers what they asked.",
  monitor: "The signal or the fit is too weak to reach out now. Watch for a clearer need.",
  do_not_engage: "They've solved it or don't want suggestions. Leave it.",
};

// ---- Assessment -------------------------------------------------------------------------------

/** What the classification call returns per post (services/leads/classify.ts) */
export type LeadJudgment = {
  intent: LeadIntent | "not_a_lead";
  signal: LeadSignal;
  speaker: Speaker;
  sarcastic: boolean;
  resolved: boolean;
  declinesHelp: boolean;
  icpFit: number;
  intentStrength: number;
  problemFit: number;
  evidence: number;
  /** Exact words from the post */
  evidenceQuote: string;
  problemQuote: string;
  requestQuote: string;
  currentSolution: string;
  constraintQuotes: string[];
  approach: EngagementApproach;
  reason: string;
  suggestedAction: string;
};

/**
 * Day 62, stored with the lead (inside the score breakdown's jsonb: no
 * migration). Only words found in the post are kept as "stated"; anything
 * the AI paraphrased or invented is dropped, never shown as their words.
 */
export type LeadAssessment = {
  version: 1;
  signal: Exclude<LeadSignal, "not_a_lead">;
  speaker: "self" | "on_behalf";
  /** They said it's solved or already bought */
  resolved: boolean;
  stated: { problem: string | null; request: string | null; currentSolution: string | null; constraints: string[] };
  approach: EngagementApproach;
  /** Why Scout claimed less than the AI suggested, in words; null when nothing was lowered */
  lowered: string | null;
};

export type StoredBreakdown = LeadScoreBreakdown & { assessment?: LeadAssessment };

export type Rejection = { rejected: true; why: string };
export type Assessed = { rejected: false; intent: LeadIntent; intentStrength: number; assessment: LeadAssessment };

const RANK: Record<LeadIntent, number> = { low: 0, medium: 1, high: 2 };
const lower = (a: LeadIntent, b: LeadIntent): LeadIntent => (RANK[a] <= RANK[b] ? a : b);
/** The intent-strength points an intent can carry, so a lowered intent can't keep a high score */
export const INTENT_STRENGTH_CEILING: Record<LeadIntent, number> = { high: 35, medium: 24, low: 12 };

/** Words copied from the post, or null (case-insensitive, whitespace-tolerant) */
export function statedIn(text: string, quote: string | null | undefined): string | null {
  const q = (quote ?? "").replace(/\s+/g, " ").trim();
  if (q.length < 3) return null;
  return text.replace(/\s+/g, " ").toLowerCase().includes(q.toLowerCase()) ? q : null;
}

/** A user exclusion (whole words, case-insensitive) found in the post or the handle */
export function matchedExclusion(text: string, handle: string, excluded: string[]): string | null {
  const hay = ` ${`${text} @${handle}`.toLowerCase().replace(/[^\p{L}\p{N}@]+/gu, " ")} `;
  return (
    excluded.find((term) => {
      const t = term.toLowerCase().replace(/[^\p{L}\p{N}@]+/gu, " ").trim();
      return t.length >= 2 && hay.includes(` ${t} `);
    }) ?? null
  );
}

/** Customer fit from the AI's two fit parts (0–50), judged from the post: separate from intent */
export type CustomerFit = "strong" | "partial" | "weak";
export const FIT_THRESHOLDS = { strong: 35, partial: 20 } as const;
export const CUSTOMER_FIT_LABEL: Record<CustomerFit, string> = { strong: "Strong fit", partial: "Partial fit", weak: "Weak fit" };

export function customerFit(b: Pick<LeadScoreBreakdown, "icpFit" | "problemFit">): CustomerFit {
  const points = b.icpFit + b.problemFit;
  return points >= FIT_THRESHOLDS.strong ? "strong" : points >= FIT_THRESHOLDS.partial ? "partial" : "weak";
}

const COMMERCIAL: ReadonlySet<LeadSignal> = new Set(["buying", "recommendation", "switching", "evaluation"]);

/**
 * The conservative reading of one AI judgment. Rejects what isn't the
 * author's own open need (quotes, vendors, commentary, job ads, jokes,
 * "no recommendations please", the user's exclusions); caps intent by the
 * kind of signal; keeps only words the post contains; and picks an
 * approach that fits the evidence. Ambiguity lowers, never raises.
 */
export function assessJudgment(j: LeadJudgment, post: { text: string; handle: string }, icp: Pick<LeadProfile, "excluded">): Rejection | Assessed {
  if (j.intent === "not_a_lead" || j.signal === "not_a_lead") return { rejected: true, why: "Not a lead." };
  if (j.sarcastic) return { rejected: true, why: "A joke or sarcasm, not a need." };
  if (j.speaker === "quoting") return { rejected: true, why: "Quotes someone else's request." };
  if (j.speaker === "vendor") return { rejected: true, why: "Promotes their own product or service." };
  if (j.speaker === "commentator") return { rejected: true, why: "News or commentary, not their own need." };
  if (j.speaker === "job_post") return { rejected: true, why: "A job ad." };
  if (j.declinesHelp) return { rejected: true, why: "They said they don't want recommendations." };
  const excluded = matchedExclusion(post.text, post.handle, icp.excluded);
  if (excluded) return { rejected: true, why: `Matches your exclusion "${excluded}".` };

  const reasons: string[] = [];
  let intent: LeadIntent = j.intent;
  const ceiling = SIGNAL_CEILING[j.signal];
  if (RANK[ceiling] < RANK[intent]) {
    intent = ceiling;
    reasons.push(`${SIGNAL_LABEL[j.signal].toLowerCase()} supports at most ${ceiling} intent`);
  }
  if (j.speaker === "on_behalf" && RANK[intent] > RANK.medium) {
    intent = "medium";
    reasons.push("they ask on someone else's behalf");
  }
  if (j.resolved && RANK[intent] > RANK.low) {
    intent = "low";
    reasons.push("they say it's already solved");
  }
  intent = lower(intent, j.intent);

  const fit = customerFit(j);
  let approach: EngagementApproach = j.approach;
  if (j.resolved) approach = "do_not_engage";
  else if (intent === "low" || fit === "weak") approach = approach === "do_not_engage" ? approach : "monitor";
  // The product comes up only for a commercial request from a strong fit
  else if (approach === "product_intro" && !(COMMERCIAL.has(j.signal) && fit === "strong" && j.speaker === "self")) approach = "practical_suggestion";

  return {
    rejected: false,
    intent,
    intentStrength: Math.min(j.intentStrength, INTENT_STRENGTH_CEILING[intent]),
    assessment: {
      version: 1,
      signal: j.signal,
      speaker: j.speaker === "on_behalf" ? "on_behalf" : "self",
      resolved: j.resolved,
      stated: {
        problem: statedIn(post.text, j.problemQuote),
        request: statedIn(post.text, j.requestQuote),
        currentSolution: statedIn(post.text, j.currentSolution),
        constraints: j.constraintQuotes.map((c) => statedIn(post.text, c)).filter((c): c is string => c !== null).slice(0, 3),
      },
      approach,
      lowered: reasons.length ? `Scout lowered the intent: ${reasons.join("; ")}.` : null,
    },
  };
}

// ---- Timing -----------------------------------------------------------------------------------

/**
 * A buying request stays answerable longer than a conversation (Opportunity
 * Radar: 48 h). Thresholds Scout already uses: 24 h, the 3 days after which
 * the CRM's next step warns the post is old (lib/leads/crm.ts), and the 7
 * days Lead Scout checks posts for at all (MAX_POST_AGE_DAYS).
 */
export const LEAD_TIMING_HOURS = { fresh: 24, recent: 72, aging: 7 * 24 } as const;
export type LeadTiming = "fresh" | "recent" | "aging" | "stale" | "unknown";
export const LEAD_TIMING_LABEL: Record<LeadTiming, string> = {
  fresh: "Fresh",
  recent: "Recent",
  aging: "Aging",
  stale: "Stale",
  unknown: "Time unknown",
};

/** Invalid, missing or far-future times are unknown (the Radar's clock-skew rule) */
export function leadTiming(postedAt: Date | null | undefined, now: Date): LeadTiming {
  const hours = postAgeHours(postedAt, now);
  if (hours === null) return "unknown";
  return hours <= LEAD_TIMING_HOURS.fresh ? "fresh" : hours <= LEAD_TIMING_HOURS.recent ? "recent" : hours <= LEAD_TIMING_HOURS.aging ? "aging" : "stale";
}

// ---- Reading a stored lead ------------------------------------------------------------------------

export type LeadLike = {
  intent: LeadIntent;
  postedAt: Date;
  scoreBreakdown: LeadScoreBreakdown;
  contentRemovedAt?: Date | null;
};

export function assessmentOf(lead: Pick<LeadLike, "scoreBreakdown">): LeadAssessment | null {
  const a = (lead.scoreBreakdown as StoredBreakdown).assessment;
  return a && a.version === 1 ? a : null;
}

/**
 * Worth offering now (Home, the Convert lane, Autopilot's counts): high
 * intent, a post young enough to answer, not solved, an approach that means
 * reaching out, and a post Scout still holds. A lead from before Day 62 has
 * no assessment: only its intent and timing are judged.
 */
export function isActionable(lead: LeadLike, now: Date): boolean {
  if (lead.intent !== "high" || lead.contentRemovedAt) return false;
  const timing = leadTiming(lead.postedAt, now);
  if (timing === "stale" || timing === "unknown") return false;
  const a = assessmentOf(lead);
  return !a || (!a.resolved && a.approach !== "monitor" && a.approach !== "do_not_engage");
}

/**
 * Lead Scout advised against reaching out (monitor, don't engage, solved),
 * or the post is gone: nothing may prepare outreach for it automatically.
 * The user can still open it and write a reply themselves.
 */
export function advisesAgainstOutreach(lead: Pick<LeadLike, "scoreBreakdown" | "contentRemovedAt">): boolean {
  if (lead.contentRemovedAt) return true;
  const a = assessmentOf(lead);
  return Boolean(a && (a.resolved || a.approach === "monitor" || a.approach === "do_not_engage"));
}

/** What Scout can't know from a public post: always listed, never guessed */
export const UNKNOWN_NOTE = "Budget, company size, role and who decides aren't known unless they wrote them. Scout doesn't guess.";

/** The facts a lead card shows: only words from the post and stored times */
export function leadFacts(lead: LeadLike & { evidence: string }, now: Date): string[] {
  // Day 62.1: a post removed from X or past retention is never rebuilt from stored quotes
  if (lead.contentRemovedAt) return [REMOVED_POST_TEXT];
  const a = assessmentOf(lead);
  const timing = leadTiming(lead.postedAt, now);
  const facts: string[] = [];
  if (a?.stated.request) facts.push(`Asks for: "${a.stated.request}"`);
  if (a?.stated.problem) facts.push(`Problem in their words: "${a.stated.problem}"`);
  if (a?.stated.currentSolution) facts.push(`Mentions what they use now: "${a.stated.currentSolution}"`);
  for (const c of a?.stated.constraints ?? []) facts.push(`Constraint they mention: "${c}"`);
  // Empty when the words came from a quoted post that was removed (Day 90)
  if (!a?.stated.request && !a?.stated.problem && lead.evidence) facts.push(`In their words: "${lead.evidence}"`);
  facts.push(timing === "unknown" ? "When it was posted isn't known." : `Posted ${LEAD_TIMING_LABEL[timing].toLowerCase()} (${timing === "stale" ? "over 7 days ago" : timing === "aging" ? "3–7 days ago" : timing === "recent" ? "1–3 days ago" : "within a day"}).`);
  if (a?.resolved) facts.push("They say it's already solved.");
  return facts;
}

// ---- Lead Scout card ------------------------------------------------------------------------------

/** What the user already did with this person (db/queries/leads authorHistory) */
export type AuthorHistory = {
  /** Other leads Scout found from the same X account (this profile only) */
  otherLeads: number;
  /** The one in the CRM, if any: its status is the user's, never changed by a scan */
  saved: { id: string; status: LeadStatus } | null;
  /** The user dismissed a lead from them on Home (this one or another), ever: shown for history */
  dismissed: boolean;
  /** …within DISMISSED_AUTHOR_DAYS: not offered as an open opportunity anywhere */
  dismissedRecently: boolean;
};

/**
 * A dismissal on Home pauses that person for 30 days, everywhere Scout
 * recommends leads (Home, the Convert lane, Autopilot, Growth Strategy,
 * Lead Scout's "open" mark). After that a genuinely new request from them
 * is offered again; the dismissal itself stays in the history.
 */
export const DISMISSED_AUTHOR_DAYS = 30;

export type ReadingContext = {
  history?: AuthorHistory;
  /** The user's exclusion the post matches now (exclusions added after the check count too) */
  exclusion?: string | null;
};

export type LeadReading = {
  /** The kind of signal; null for leads from before Day 62 */
  signalLabel: string | null;
  fit: CustomerFit;
  timing: LeadTiming;
  actionable: boolean;
  /** Only words from the post and stored times */
  facts: string[];
  /** Scout's interpretation, kept apart from the facts */
  read: string[];
  approach: { label: string; detail: string } | null;
};

/**
 * Everything a Lead Scout card says, from the stored lead alone: Facts,
 * Scout's read and the approach stay separate, and nothing here is new AI
 * output (a page view costs no AI call).
 */
export function leadReading(lead: LeadLike & { evidence: string; reason: string }, now: Date, ctx: ReadingContext = {}): LeadReading {
  const a = assessmentOf(lead);
  const timing = leadTiming(lead.postedAt, now);
  const open = isActionable(lead, now);
  const paused = Boolean(ctx.history?.dismissedRecently);
  const actionable = open && !paused && !ctx.exclusion;
  const read = lead.contentRemovedAt || !lead.reason ? [] : [lead.reason];
  if (ctx.exclusion) read.push(`Matches your exclusion "${ctx.exclusion}", so Scout doesn't offer it.`);
  if (paused) read.push(`You dismissed a lead from them on Home in the last ${DISMISSED_AUTHOR_DAYS} days, so Scout doesn't offer them again yet.`);
  if (a?.speaker === "on_behalf") read.push("They ask on someone else's behalf: the person who decides may not be the author.");
  if (a?.lowered) read.push(a.lowered);
  if (lead.contentRemovedAt) read.push("The post isn't available anymore, so Scout doesn't offer it.");
  else if (lead.intent === "high" && !open) {
    read.push(
      a?.resolved
        ? "They say it's solved, so Scout doesn't count it as an open opportunity."
        : timing === "stale" || timing === "unknown"
          ? "Too old (or its time is unknown) to count as an open opportunity now."
          : "Scout doesn't count it as an open opportunity now.",
    );
  }
  return {
    signalLabel: a ? SIGNAL_LABEL[a.signal] : null,
    fit: customerFit(lead.scoreBreakdown),
    timing,
    actionable,
    facts: leadFacts(lead, now),
    read,
    approach: a ? { label: APPROACH_LABEL[a.approach], detail: APPROACH_DETAIL[a.approach] } : null,
  };
}

/** The CRM relationship in words; null when Scout knows of none */
export function authorRelation(history: AuthorHistory | undefined, leadId: string): string | null {
  if (!history) return null;
  const parts: string[] = [];
  if (history.saved && history.saved.id !== leadId) parts.push(`This person is already in your CRM (${STATUS_LABEL[history.saved.status]}).`);
  if (history.saved && history.saved.id === leadId && history.saved.status !== "new") parts.push(`In your CRM: ${STATUS_LABEL[history.saved.status]}.`);
  if (history.dismissed && !history.dismissedRecently) parts.push("You dismissed a lead from them on Home earlier.");
  if (history.otherLeads > 0) parts.push(`Scout found ${history.otherLeads} other post${history.otherLeads === 1 ? "" : "s"} from them.`);
  return parts.length ? parts.join(" ") : null;
}
