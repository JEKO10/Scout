// Day 54 Agent Execution 1.0: one specialist task the user explicitly
// approved, run once, with a stored, inspectable result. The shapes and the
// deterministic briefs live here (pure: no database, no AI, no X).
//
// - Prepare Content: Content Studio writes one draft (its own AI call,
//   budget checks and reservation). Never approved, never published.
// - Research brief and Lead brief: built from stored Scout records only,
//   $0. Not enough evidence is said plainly, never filled in.

import type { ContentGoal } from "@/lib/content/types";
import {
  APPROACH_DETAIL,
  CUSTOMER_FIT_LABEL,
  customerFit,
  isActionable,
  LEAD_TIMING_LABEL,
  type LeadAssessment,
  leadTiming,
  SIGNAL_LABEL,
  UNKNOWN_NOTE,
} from "@/lib/leads/intent";

import type { SpecialistRole } from "./team";
import type { AutopilotTemplate } from "./types";

export const AGENT_TASK_TYPES = ["prepare_content", "research_brief", "lead_brief"] as const;
export type AgentTaskType = (typeof AGENT_TASK_TYPES)[number];

/**
 * running: claimed and executing (synchronously, in the user's request);
 * succeeded: the artifact exists; insufficient: it ran, the evidence was
 * too thin (not a finding); failed: it didn't produce the artifact;
 * interrupted: it never finished (the request died), the outcome of an AI
 * call it made is unknown, so it's never repeated by itself.
 */
export const AGENT_TASK_STATUSES = ["running", "succeeded", "insufficient", "failed", "interrupted"] as const;
export type AgentTaskStatus = (typeof AGENT_TASK_STATUSES)[number];

/**
 * Day 55: what the user is shown, one vocabulary everywhere (result,
 * history, live status). It refines the stored status: an interrupted
 * Prepare Content with no draft is "uncertain" (Scout can't confirm whether
 * the AI request completed), and a result whose source was deleted or
 * removed from X and can't be shown is "unavailable".
 */
export const TASK_DISPLAYS = ["running", "succeeded", "insufficient", "failed", "interrupted", "uncertain", "unavailable"] as const;
export type TaskDisplay = (typeof TASK_DISPLAYS)[number];

export const TASK_DISPLAY_LABEL: Record<TaskDisplay, string> = {
  running: "Running",
  succeeded: "Succeeded",
  insufficient: "Insufficient evidence",
  failed: "Failed",
  interrupted: "Interrupted",
  uncertain: "Outcome uncertain",
  unavailable: "Source unavailable",
};

const SUCCEEDED_NOTE: Record<AgentTaskType, string> = {
  prepare_content: "A draft exists in Content Studio. It isn't approved or posted.",
  research_brief: "A brief built only from what Scout already stored. It isn't verified external research.",
  lead_brief: "A brief about a possible customer. It doesn't mean they're a customer or that anything was sent.",
};

/** One line on what the status means, never more than Scout knows */
export function taskStatusNote(type: AgentTaskType, display: TaskDisplay): string {
  switch (display) {
    case "running":
      return "Scout accepted this task and is still working on it. This page updates when it ends.";
    case "succeeded":
      return SUCCEEDED_NOTE[type];
    case "insufficient":
      return "Scout built the brief, but the stored evidence doesn't support a conclusion yet. This isn't a finding.";
    case "failed":
      return "It ended without a result.";
    case "interrupted":
      return "It didn't finish, and nothing was changed.";
    case "uncertain":
      return "Scout can't confirm whether the draft was written. A draft may already exist in Content Studio, and the request may have used your AI writing budget.";
    case "unavailable":
      return "What this task was about was deleted or removed from X, so its result isn't shown.";
  }
}

/** Live status stops here: anything but running is final for the page */
export const isTerminalDisplay = (display: TaskDisplay) => display !== "running";

/**
 * What a task cost, as far as Scout can say. Content Studio's request isn't
 * tied to a task in the spend ledger, so no amount is shown per task, and a
 * paid task that may have reached OpenAI is never shown as $0.
 */
export function taskCostNote(type: AgentTaskType, display: TaskDisplay): string {
  if (!TASK[type].paid) return "No AI and no X request: $0 of your budget.";
  if (display === "running") return "Uses your AI writing budget (one Content Studio request; the exact cost is known only afterwards).";
  if (display === "succeeded") return "Used your AI writing budget: one Content Studio request. Scout doesn't show a per-task amount.";
  if (display === "uncertain") return "May have used your AI writing budget even though no draft is shown.";
  return "May have used your AI writing budget, depending on how far the request got.";
}

export const TASK: Record<AgentTaskType, { label: string; role: SpecialistRole; purpose: string; result: string; paid: boolean; button: string }> = {
  prepare_content: {
    label: "Prepare draft",
    role: "writing",
    purpose: "Content Studio writes one draft on the topic you pick, in your voice, from your Scout Brain and preferences.",
    result: "One draft in Content Studio, for you to edit. It isn't approved or posted.",
    paid: true,
    button: "Write the draft",
  },
  research_brief: {
    label: "Prepare research brief",
    role: "research",
    purpose: "Puts together what Scout already knows for this plan: your Brain, trends, recent conversations and your strategy.",
    result: "A short brief: known facts with their sources, angles they support, what's missing and a suggested next step.",
    paid: false,
    button: "Prepare the brief",
  },
  lead_brief: {
    label: "Prepare lead brief",
    role: "engagement",
    purpose: "Summarizes one possible customer from Lead Scout and your CRM.",
    result: "Why Scout found them, their stored signals, your CRM status, what's unknown and a suggested next step. Nothing is sent and the CRM isn't changed.",
    paid: false,
    button: "Prepare the brief",
  },
};

/**
 * The longest a task's request can run: app/autopilot/page.tsx exports it
 * as maxDuration (its Server Actions inherit it), so on Vercel the platform
 * ends the function: Scout sends no further OpenAI attempt and saves
 * nothing after it. That doesn't prove OpenAI stopped processing a request
 * already sent (its cost stays reserved), hence the manual resolution of an
 * uncertain outcome. Content Studio's lease for a new draft is the same
 * 180 s, and a draft is only saved while that lease is held.
 */
export const TASK_MAX_SECONDS = 180;
/**
 * A running task older than this can no longer be executing (well past
 * TASK_MAX_SECONDS); only then is it settled, and only when the user starts
 * another task. Its outcome stays unknown unless its draft is found.
 */
export const STALE_RUNNING_SECONDS = 300;
/** Tasks shown in history, and how far "Show more" goes (bounded: no unbounded reads) */
export const TASK_HISTORY_LIMIT = 10;
export const TASK_HISTORY_MAX = 50;
/** Live status: how often the page checks a running task, and when it gives up (well past the stale limit) */
export const TASK_POLL_MS = 4_000;
export const TASK_POLL_HIDDEN_MS = 15_000;
export const TASK_POLL_MAX_MS = 8 * 60_000;

/** The ?history= value as a bounded page size (10, 20 … 50) */
export function historyLimit(raw: unknown): number {
  const n = typeof raw === "string" && /^\d{1,3}$/.test(raw) ? Number(raw) : TASK_HISTORY_LIMIT;
  return Math.min(TASK_HISTORY_MAX, Math.max(TASK_HISTORY_LIMIT, Math.ceil(n / TASK_HISTORY_LIMIT) * TASK_HISTORY_LIMIT));
}

/** The plan's goal as a Content Studio goal (no plan: building authority) */
export const CONTENT_GOAL_FOR: Record<AutopilotTemplate, ContentGoal> = {
  customer_discovery: "generate_leads",
  audience_growth: "grow_audience",
  authority_building: "build_authority",
  content_improvement: "educate",
};

// ---- Sources ---------------------------------------------------------------------------

/**
 * What a task runs on, as a stable key: "trend:<uuid>", "topic:<label>",
 * "lead:<uuid>", "plan:<uuid>". Parsed strictly; the service then checks
 * the record belongs to the user and is still available.
 */
export type TaskSource = { kind: "trend"; id: string } | { kind: "topic"; label: string } | { kind: "lead"; id: string } | { kind: "plan"; id: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const TOPIC_MAX = 120;

export function parseSourceKey(key: unknown): TaskSource | null {
  if (typeof key !== "string" || key.length > 200) return null;
  const at = key.indexOf(":");
  if (at < 0) return null;
  const kind = key.slice(0, at);
  const rest = key.slice(at + 1);
  if (kind === "topic") {
    const label = rest.normalize("NFC").replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
    return label && label.length <= TOPIC_MAX ? { kind, label } : null;
  }
  if ((kind === "trend" || kind === "lead" || kind === "plan") && UUID.test(rest)) return { kind, id: rest.toLowerCase() };
  return null;
}

export const sourceKey = (source: TaskSource) => (source.kind === "topic" ? `topic:${source.label}` : `${source.kind}:${source.id}`);

/** Which sources each task accepts */
export const TASK_SOURCES: Record<AgentTaskType, TaskSource["kind"][]> = {
  prepare_content: ["trend", "topic"],
  research_brief: ["plan"],
  lead_brief: ["lead"],
};

// ---- Briefs --------------------------------------------------------------------------

/** A fact and the stored record it rests on (so it can be hidden if that record goes away) */
export type BriefItem = { text: string; ref?: { type: "trend" | "lead" | "brain" | "strategy" | "conversations" | "competitor" | "crm"; id?: string } };
export type BriefSection = { title: string; items: BriefItem[] };
export type AgentBrief = { kind: "research" | "lead"; title: string; sections: BriefSection[]; nextAction: string | null };

const TEXT_MAX = 300;
const ITEMS_MAX = 8;
const clip = (text: string, max = TEXT_MAX) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};
const section = (title: string, items: BriefItem[]): BriefSection => ({ title, items: items.slice(0, ITEMS_MAX).map((i) => ({ ...i, text: clip(i.text) })) });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const norm = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();

/** Two labels name the same subject: one contains the other as whole words */
export function sameSubject(a: string, b: string): boolean {
  const x = norm(a);
  const y = norm(b);
  if (x.length < 3 || y.length < 3) return false;
  return ` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `);
}

export type ResearchInputs = {
  objective: string;
  topics: string[];
  audience: string[];
  brainBasis: "posts" | "onboarding" | null;
  strategy: { objective: string; priorities: string[] } | null;
  trends: { id: string; label: string; opportunityScore: number; growthPct: number | null }[];
  /** Topics of the conversations Scout found in the last 14 days (removed ones excluded), most first */
  conversationTopics: { topic: string; count: number }[];
  /** Competitor Intelligence recommendations from stored stats (not refreshed) */
  competitor: { id: string; action: string; evidence: string; topic: string | null; preliminary: boolean }[];
  leads: { total: number; high: number };
  /** Day 60: hooks or formats worth trying (enough evidence, suits the user); a supporting fact, not a source of subjects */
  /** Day 65: false while comparing accounts is off: then its absence isn't something the user could add */
  comparing?: boolean;
  structures?: { label: string; approach: string; evidence: string }[];
};

/**
 * A research brief from stored evidence. The synthesis is where sources
 * agree: a subject named by two or more independent sources is a supported
 * angle. Fewer than two kinds of evidence: insufficient, with what's missing.
 */
export function researchBrief(input: ResearchInputs): { status: "succeeded" | "insufficient"; brief: AgentBrief } {
  const facts: BriefItem[] = [];
  if (input.topics.length) facts.push({ text: `Your topics (${input.brainBasis === "posts" ? "learned from your posts" : "from your own answers"}): ${input.topics.slice(0, 6).join(", ")}`, ref: { type: "brain" } });
  if (input.audience.length) facts.push({ text: `Your audience: ${input.audience.slice(0, 3).join(", ")}`, ref: { type: "brain" } });
  for (const t of input.trends.slice(0, 3)) {
    const growth = t.growthPct !== null ? `, ${t.growthPct > 0 ? "+" : ""}${t.growthPct}% posts vs the previous window` : "";
    facts.push({ text: `Trend in your scans: ${t.label} (opportunity ${t.opportunityScore}/100${growth})`, ref: { type: "trend", id: t.id } });
  }
  const convTotal = input.conversationTopics.reduce((sum, c) => sum + c.count, 0);
  if (convTotal) {
    facts.push({
      text: `${plural(convTotal, "conversation")} found in the last 14 days, most about: ${input.conversationTopics.slice(0, 3).map((c) => `${c.topic} (${c.count})`).join(", ")}`,
      ref: { type: "conversations" },
    });
  }
  for (const c of input.competitor.slice(0, 2)) {
    facts.push({ text: `${c.action}: ${c.evidence}${c.preliminary ? " (small sample)" : ""}`, ref: { type: "competitor", id: c.id } });
  }
  if (input.strategy) {
    facts.push({ text: `Your growth strategy: ${input.strategy.objective}${input.strategy.priorities[0] ? `; first priority: ${input.strategy.priorities[0]}` : ""}`, ref: { type: "strategy" } });
  }
  // Day 62: "high" is actionable high intent (recent, open, worth reaching out to), as Lead Scout and Home read it
  if (input.leads.total) facts.push({ text: `${plural(input.leads.total, "possible customer")} found by Lead Scout, ${input.leads.high} with high buying intent and still open`, ref: { type: "crm" } });
  for (const s of (input.structures ?? []).slice(0, 2)) {
    facts.push({ text: `Structure to try: ${s.label}. ${s.approach} ${s.evidence}`, ref: { type: "competitor" } });
  }

  // Synthesis: subjects at least two independent sources name
  const sources: { name: string; labels: string[] }[] = [
    { name: "your Brain", labels: input.topics },
    { name: "your trends", labels: input.trends.map((t) => t.label) },
    { name: "recent conversations", labels: input.conversationTopics.map((c) => c.topic) },
    { name: "Competitor Intelligence", labels: input.competitor.map((c) => c.topic).filter((t): t is string => Boolean(t)) },
  ];
  const angles: { subject: string; by: string[] }[] = [];
  for (const candidate of sources.flatMap((s) => s.labels)) {
    if (angles.some((a) => sameSubject(a.subject, candidate))) continue;
    const by = sources.filter((s) => s.labels.some((l) => sameSubject(l, candidate))).map((s) => s.name);
    if (by.length >= 2) angles.push({ subject: candidate, by });
  }
  const implications = angles.slice(0, 4).map((a) => ({ text: `${a.subject}: supported by ${a.by.join(" and ")}. A grounded angle for a post or a reply.` }));

  const missing: BriefItem[] = [];
  if (!input.topics.length) missing.push({ text: "Your topics: build your Scout Brain or add topics in onboarding." });
  if (!input.trends.length) missing.push({ text: "Trends: Trend Scout finds them in posts from your scans." });
  if (!convTotal) missing.push({ text: "Recent conversations: none found in the last 14 days." });
  if (!input.competitor.length && input.comparing !== false) missing.push({ text: "Competitor evidence: add accounts to compare with and open Competitor Intelligence." });
  if (!input.strategy) missing.push({ text: "A growth strategy: create one in Growth Strategy." });
  if (input.competitor.some((c) => c.preliminary)) missing.push({ text: "Competitor evidence is from a small sample; treat it as a hint." });

  const kinds = [input.topics.length || input.audience.length, input.trends.length, convTotal, input.competitor.length, input.strategy ? 1 : 0, input.leads.total].filter(Boolean).length;
  const sufficient = kinds >= 2;
  const nextAction = !sufficient
    ? "Add the missing evidence first; Scout won't guess."
    : angles[0]
      ? `Prepare a draft about ${angles[0].subject}: it's supported by ${angles[0].by.join(" and ")}.`
      : "No subject is backed by two sources yet. Review your trends or recent conversations to choose an angle.";
  return {
    status: sufficient ? "succeeded" : "insufficient",
    brief: {
      kind: "research",
      title: `Research brief: ${clip(input.objective, 140)}`,
      sections: [
        section("Objective", [{ text: input.objective }]),
        section("What Scout knows", facts),
        ...(sufficient ? [section("Supported angles", implications.length ? implications : [{ text: "No subject is named by two independent sources yet." }])] : []),
        section("Missing information", missing.length ? missing : [{ text: "Nothing essential is missing." }]),
      ],
      nextAction,
    },
  };
}

export type LeadInputs = {
  id: string;
  handle: string;
  intent: "high" | "medium" | "low";
  score: number;
  breakdown: { icpFit: number; intentStrength: number; problemFit: number; evidence: number; recency: number };
  /** Lead Scout's stored explanation (Scout's words, not the post) */
  reason: string;
  suggestedAction: string;
  postedAt: Date;
  saved: boolean;
  status: string;
  notes: number;
  lastActivityAt: Date | null;
  followUpAt: Date | null;
  /** Other conversations of this author Scout found for the user */
  conversations: number;
  /** The user's ideal-customer profile is set up */
  hasLeadProfile: boolean;
  /** Day 62: Lead Scout's assessment (null for leads found before Day 62) */
  assessment?: LeadAssessment | null;
  now: Date;
};

const day = (d: Date) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(d);

const NEXT_BY_STATUS: Record<string, string> = {
  new: "Read their post and decide: save them to your CRM, or dismiss.",
  researching: "Look at their profile on X and add a note with what you learn.",
  contacted: "Wait for their answer; log it in the CRM when it comes.",
  replied: "Answer them and decide whether they qualify.",
  qualified: "Agree on a next step with them and note it in the CRM.",
  won: "Nothing to do here; consider asking for feedback.",
  lost: "Nothing to do; keep the note of why for later.",
};

/**
 * A lead brief from Lead Scout's and the CRM's stored records. Only what's
 * stored is said; company, role, budget and anything personal are listed
 * as unknown, never guessed. The post's own text isn't repeated.
 */
export function leadBrief(input: LeadInputs): AgentBrief {
  const b = input.breakdown;
  // Day 62: the same reading as Lead Scout (lib/leads/intent): stated words, signal, fit, timing
  const a = input.assessment ?? null;
  const timing = leadTiming(input.postedAt, input.now);
  const open = isActionable({ intent: input.intent, postedAt: input.postedAt, scoreBreakdown: { ...b, ...(a ? { assessment: a } : {}) } }, input.now);
  const strongest = (
    [
      ["fits your ideal customer", b.icpFit / 30],
      ["clearly signals a need", b.intentStrength / 35],
      ["has a problem your product solves", b.problemFit / 20],
      ["says it explicitly", b.evidence / 10],
    ] as const
  )
    .filter(([, share]) => share >= 0.6)
    .map(([text]) => text);
  return {
    kind: "lead",
    title: `Lead brief: @${input.handle.replace(/^@/, "")}`,
    sections: [
      section("Who", [{ text: `@${input.handle.replace(/^@/, "")} on X: ${input.intent} buying intent, score ${input.score}/100`, ref: { type: "lead", id: input.id } }]),
      section("Why Scout found them", [
        { text: `Lead Scout: ${input.reason}`, ref: { type: "lead", id: input.id } },
        ...(a ? [{ text: `Signal: ${SIGNAL_LABEL[a.signal].toLowerCase()}; ${CUSTOMER_FIT_LABEL[customerFit(b)].toLowerCase()} with your offer.${a.lowered ? ` ${a.lowered}` : ""}`, ref: { type: "lead" as const, id: input.id } }] : []),
        ...(a?.stated.request ? [{ text: `They asked for: "${clip(a.stated.request, 120)}"`, ref: { type: "lead" as const, id: input.id } }] : []),
        { text: `Their post is from ${day(input.postedAt)} (${LEAD_TIMING_LABEL[timing].toLowerCase()}).${open ? "" : " Lead Scout doesn't count it as an open opportunity now."}`, ref: { type: "lead", id: input.id } },
      ]),
      section("Stored signals", [
        { text: strongest.length ? `The post ${strongest.join(", ")}.` : "No single signal is strong; the score comes from several weaker ones.", ref: { type: "lead", id: input.id } },
        ...(input.conversations ? [{ text: `Scout also found ${plural(input.conversations, "conversation")} of theirs worth joining.` }] : []),
      ]),
      section("In your CRM", [
        { text: input.saved ? `Saved; status: ${input.status}` : `Not saved yet; status: ${input.status}`, ref: { type: "crm", id: input.id } },
        { text: input.notes ? `${plural(input.notes, "note")} from you` : "No notes yet" },
        ...(input.lastActivityAt ? [{ text: `Last activity: ${day(input.lastActivityAt)}` }] : []),
        ...(input.followUpAt ? [{ text: `Follow-up planned: ${day(input.followUpAt)}` }] : []),
      ]),
      section("Unknown", [
        { text: `${UNKNOWN_NOTE} Check their profile yourself.` },
        ...(input.hasLeadProfile ? [] : [{ text: "Your ideal-customer profile isn't set up, so the fit is less certain." }]),
      ]),
    ],
    nextAction:
      a && (a.approach === "do_not_engage" || a.approach === "monitor")
        ? `${NEXT_BY_STATUS[input.status] ?? NEXT_BY_STATUS.new} Lead Scout's read: ${APPROACH_DETAIL[a.approach]}`
        : `${NEXT_BY_STATUS[input.status] ?? NEXT_BY_STATUS.new} Lead Scout suggested: ${clip(input.suggestedAction, 200)}`,
  };
}

/**
 * A stored brief as it may still be shown: facts whose record is gone are
 * taken out. A lead brief whose lead is gone or removed from X is not
 * shown at all (null).
 */
export function visibleBrief(brief: AgentBrief, gone: { trends: Set<string>; leadGone: boolean; competitors?: boolean; leads?: boolean }): AgentBrief | null {
  // Day 66b1: Lead Scout off: no lead brief, and no fact from Lead Scout or the CRM in another brief
  if (brief.kind === "lead" && (gone.leadGone || gone.leads)) return null;
  // Day 65: a research brief kept from when comparing accounts was on: those facts, and what rested on them, aren't shown
  const competitor = (text: string) => brief.kind === "research" && /\bcompetitor (intelligence|evidence)\b/i.test(text);
  const trendGone = (i: BriefItem) => i.ref?.type === "trend" && Boolean(i.ref.id) && gone.trends.has(i.ref.id!);
  // Day 79: an angle or next step supported by "your trends" goes with the trend it names, unless another trend still says the same
  const trendItems = brief.kind === "research" ? brief.sections.flatMap((s) => s.items).filter((i) => i.ref?.type === "trend") : [];
  const labels = (items: BriefItem[]) => items.flatMap((i) => TREND_FACT.exec(i.text)?.[1] ?? []);
  const lost = labels(trendItems.filter(trendGone));
  const left = labels(trendItems.filter((i) => !trendGone(i)));
  /** The text without that trend's support; null when fewer than the two sources an angle needs are left */
  const withoutLostTrend = (text: string): string | null => {
    const [, subject, by] = SUPPORTED.exec(text) ?? [];
    if (!subject || !by.includes("your trends")) return text;
    if (!lost.some((label) => sameSubject(label, subject)) || left.some((label) => sameSubject(label, subject))) return text;
    const others = by.split(" and ").filter((name) => name !== "your trends");
    return others.length >= 2 ? text.replace(`supported by ${by}`, `supported by ${others.join(" and ")}`) : null;
  };
  const hidden = (i: BriefItem) =>
    trendGone(i) ||
    withoutLostTrend(i.text) === null ||
    (Boolean(gone.competitors) && (i.ref?.type === "competitor" || competitor(i.text))) ||
    (Boolean(gone.leads) && (i.ref?.type === "lead" || i.ref?.type === "crm"));
  const next = brief.nextAction;
  return {
    ...brief,
    sections: brief.sections
      .map((s) => ({ ...s, items: s.items.filter((i) => !hidden(i)).map((i) => ({ ...i, text: withoutLostTrend(i.text) ?? i.text })) }))
      .filter((s) => s.items.length > 0),
    nextAction: next && !(gone.competitors && competitor(next)) ? withoutLostTrend(next) : null,
  };
}

/** How researchBrief words a trend, and what an angle or the next step rests on (stored briefs keep only the words) */
const TREND_FACT = /^Trend in your scans: (.+) \(opportunity \d/;
const SUPPORTED = /^(?:Prepare a draft about )?(.+): (?:it's )?supported by ([^.]+)\./;

/** Brief size guard: the stored JSON stays small */
export const BRIEF_MAX_BYTES = 8_000;
