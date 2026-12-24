// Day 52 Autopilot: the planner and the state rules. Pure and deterministic:
// no AI, no X, nothing invented. A plan's record steps are Home cards (the
// Approval Inbox stays the source of truth for decisions); where a step
// stands is read from the stored facts of its source, never assumed.

import { describePriority, HIGH_INTENT, type PriorityStatus } from "@/lib/briefing/briefing";
import type { Recommendation } from "@/lib/competitors/analysis";
import { COMPETITORS_OFF, LEAD_SCOUT_OFF } from "@/lib/features";
import type { InboxDecision, InboxItem } from "@/lib/inbox/types";

import {
  type AutopilotPlanStatus,
  type AutopilotStep,
  type AutopilotTemplate,
  CUSTOM_GOAL_MAX,
  CUSTOM_GOAL_MIN,
  MANUAL_DONE_KINDS,
  MAX_STEPS,
  RECORD_KINDS,
  type StepKind,
  type StepStatus,
} from "./types";

// ---- Custom goal -------------------------------------------------------------------

/**
 * The user's own objective. Untrusted text: it's shown back (React escapes
 * it) and matched against their Brain topics; it's never sent to AI, never
 * written into the Scout Brain and never part of a link.
 */
export function parseCustomGoal(raw: unknown): { ok: true; text: string } | { ok: false; message: string } {
  if (typeof raw !== "string") return { ok: false, message: "Describe your goal in a few words." };
  const text = raw
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length < CUSTOM_GOAL_MIN) return { ok: false, message: `Describe your goal in at least ${CUSTOM_GOAL_MIN} characters.` };
  if (text.length > CUSTOM_GOAL_MAX) return { ok: false, message: `Keep your goal under ${CUSTOM_GOAL_MAX} characters.` };
  return { ok: true, text };
}

/** The user's Brain topics their custom goal names (whole words, case-insensitive) */
export function goalTopics(goal: string, topics: string[]): string[] {
  const lower = goal.toLowerCase();
  return topics.filter((topic) => {
    const t = topic.toLowerCase().trim();
    if (t.length < 3) return false;
    const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "u").test(lower);
  });
}

// ---- Planning ----------------------------------------------------------------------

export type PlanInputs = {
  template: AutopilotTemplate;
  /** Home cards in Home's own order (urgency, readiness, stored score with the user's applied preferences, recency) */
  items: InboxItem[];
  /** Brain topics named by a custom goal: matching records go first within their part of the plan */
  focusTopics: string[];
  /** Competitor Intelligence recommendations (already grounded and filtered by the user's preferences) */
  competitorRecs: Pick<Recommendation, "id" | "kind" | "action" | "evidence" | "topic" | "preliminary">[];
  setup: {
    hasBrain: boolean;
    /** X sign-in is available and the user hasn't connected */
    xMissing: boolean;
    watchlist: number;
    /** Leads Scout has ever stored for this user; null: Lead Scout is off (Day 66b1), so nothing about it is suggested */
    leads: number | null;
    /** Accounts to compare with; null: comparing accounts is off (Day 65), so nothing about it is suggested */
    peers: number | null;
    hasStrategy: boolean;
  };
  now: Date;
};

type Stage =
  | { part: "leads"; max: number }
  | { part: "conversations"; max: number }
  | { part: "post" }
  | { part: "experiment" }
  | { part: "competitor"; max: number; fallback: boolean }
  | { part: "strategy" }
  | { part: "growth" };

/** Each template's order. Stages without real data add a setup or page step, or nothing. */
const RECIPE: Record<AutopilotTemplate, Stage[]> = {
  customer_discovery: [{ part: "leads", max: 3 }, { part: "conversations", max: 2 }, { part: "post" }, { part: "growth" }],
  audience_growth: [{ part: "conversations", max: 3 }, { part: "post" }, { part: "experiment" }, { part: "growth" }],
  authority_building: [{ part: "strategy" }, { part: "competitor", max: 1, fallback: false }, { part: "post" }, { part: "conversations", max: 2 }, { part: "growth" }],
  content_improvement: [{ part: "competitor", max: 2, fallback: true }, { part: "post" }, { part: "strategy" }, { part: "growth" }],
};

const short = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

/**
 * The plan's steps, from stored data only: at most MAX_STEPS, one per
 * underlying record, in the template's order. Within a part, Home's order
 * stays (no new scores), except that records about a topic the custom goal
 * names go first. Missing data becomes a setup or page step, never an
 * invented lead, conversation or draft.
 */
export function planSteps({ items, ...rest }: PlanInputs): AutopilotStep[] {
  // Day 63: what Scout shows but doesn't recommend (a weak fit, "don't engage") never becomes a step
  const input = { ...rest, items: items.filter((item) => !item.hold) };
  const at = input.now.toISOString();
  const steps: Omit<AutopilotStep, "id">[] = [];
  const used = new Set<string>();
  const add = (kind: StepKind, ref: string | null, reason: string, facts: string[] = []) => {
    const key = `${kind}:${ref ?? ""}`;
    if (ref && used.has(ref)) return false;
    if (used.has(key)) return false;
    used.add(key);
    if (ref) used.add(ref);
    steps.push({ kind, ref, reason, facts: facts.slice(0, 2), addedAt: at, doneAt: null, skippedAt: null });
    return true;
  };
  // The record's own text, in memory only (never stored in the plan)
  const focusMatch = (item: InboxItem) => goalTopics(`${item.context?.text ?? ""} ${item.text}`, input.focusTopics)[0] ?? null;
  // Stable: Home's order, the goal's topics first
  const ordered = (items: InboxItem[]) => {
    const tagged = items.map((item, index) => ({ item, index, match: input.focusTopics.length ? focusMatch(item) : null }));
    return tagged.sort((a, b) => Number(Boolean(b.match)) - Number(Boolean(a.match)) || a.index - b.index);
  };
  const addRecord = (kind: StepKind, item: InboxItem, match: string | null) => {
    const view = describePriority({ key: item.key, type: item.type }, item, "pending");
    const facts = [...(match ? [`Matches your goal: ${match}`] : []), ...(item.signals ?? []).filter((s) => !s.startsWith(HIGH_INTENT))];
    return add(kind, item.key, view.selected, facts);
  };

  // What's missing first: without it, the rest of the plan stays thin
  const s = input.setup;
  const usesConversations = RECIPE[input.template].some((stage) => stage.part === "conversations");
  const setup: [StepKind, string][] = [];
  if (!s.hasBrain) setup.push(["setup_brain", "Scout learns your voice and topics from your posts; every other step uses it."]);
  if (s.xMissing) setup.push(["setup_x", "So Scout can learn from your own posts."]);
  if (usesConversations && s.watchlist === 0) setup.push(["setup_watchlist", "Scout finds conversations worth joining among the accounts you watch."]);
  for (const [kind, reason] of setup.slice(0, 2)) add(kind, null, reason);

  for (const stage of RECIPE[input.template]) {
    if (stage.part === "leads") {
      if (s.leads === null) continue;
      const leads = ordered(input.items.filter((i) => i.type === "lead")).slice(0, stage.max);
      for (const { item, match } of leads) addRecord("lead", item, match);
      if (leads.length === 0) {
        add(
          "setup_leads",
          null,
          s.leads === 0
            ? "Scout hasn't found possible customers yet. Lead Scout looks for people who need what you offer, when you start it."
            : "No fresh possible customers right now. Lead Scout shows the ones Scout found and can look for more when you start it.",
        );
      }
    } else if (stage.part === "conversations") {
      const conversations = ordered(input.items.filter((i) => i.type === "reply" || i.type === "conversation")).slice(0, stage.max);
      for (const { item, match } of conversations) addRecord("conversation", item, match);
    } else if (stage.part === "post") {
      const draft = input.items.find((i) => i.type === "post");
      if (!draft || !addRecord("post", draft, null)) {
        add("studio", null, "No prepared post is waiting. Content Studio drafts one with you; writing uses your AI budget, only when you click there.");
      }
    } else if (stage.part === "experiment") {
      const experiment = input.items.find((i) => i.type === "recommendation" && i.key.startsWith("experiment:"));
      if (experiment) addRecord("experiment", experiment, null);
    } else if (stage.part === "competitor") {
      const recs = input.competitorRecs.slice(0, stage.max);
      for (const rec of recs) {
        add("competitor_topic", rec.id, rec.action, [short(rec.evidence, 200), ...(rec.preliminary ? ["Preliminary: a small sample"] : [])]);
      }
      if (recs.length === 0 && stage.fallback && s.peers !== null) {
        if (s.peers === 0) add("setup_peers", null, "Competitor Intelligence needs a few accounts to compare with. Adding one looks up its public profile on X.");
        else add("competitors", null, `You track ${s.peers} ${s.peers === 1 ? "account" : "accounts"}; there isn't enough data for a specific recommendation yet.`);
      }
    } else if (stage.part === "strategy") {
      add(
        "strategy",
        null,
        s.hasStrategy
          ? "Your weekly growth plan has your strategic topics and this week's tasks."
          : "You don't have a weekly growth plan yet. Creating one uses your AI budget, only when you click there.",
      );
    } else {
      add("growth", null, "See how your posts and audience changed after these steps.");
    }
  }

  // At most MAX_STEPS: the last conversations, then the last leads give way (the review step stays)
  while (steps.length > MAX_STEPS) {
    const index = steps.findLastIndex((step) => step.kind === "conversation");
    steps.splice(index >= 0 ? index : steps.findLastIndex((step) => step.kind === "lead"), 1);
  }
  return steps.map((step, i) => ({ id: `s${i + 1}`, ...step }));
}

/** Which part of a plan a step covers (a page or setup step stands in for missing records) */
const PART: Record<StepKind, string> = {
  lead: "leads",
  setup_leads: "leads",
  conversation: "conversations",
  setup_watchlist: "conversations",
  post: "post",
  studio: "post",
  experiment: "experiment",
  competitor_topic: "competitor",
  competitors: "competitor",
  setup_peers: "competitor",
  strategy: "strategy",
  growth: "growth",
  setup_brain: "brain",
  setup_x: "x",
};

/**
 * A manual refresh (the user's click): steps the user acted on and steps
 * still valid stay where they are; unavailable ones nobody touched leave;
 * new steps from today's data are added after them, never reshuffled.
 */
export function refreshSteps(current: AutopilotStep[], statuses: Map<string, StepStatus>, fresh: AutopilotStep[]): AutopilotStep[] {
  const kept = current.filter((step) => statuses.get(step.id) !== "unavailable" || step.skippedAt || step.doneAt);
  const present = new Set(kept.flatMap((step) => [`${step.kind}:${step.ref ?? ""}`, ...(step.ref ? [step.ref] : [])]));
  const parts = new Set(kept.map((step) => PART[step.kind]));
  let next = Math.max(0, ...current.map((step) => Number(step.id.slice(1)) || 0));
  const added: AutopilotStep[] = [];
  for (const step of fresh) {
    if (kept.length + added.length >= MAX_STEPS) break;
    if (present.has(`${step.kind}:${step.ref ?? ""}`) || (step.ref && present.has(step.ref))) continue;
    // A page or setup step stands in for missing records: not added where that part is already covered
    if (!RECORD_KINDS.has(step.kind) && step.kind !== "competitor_topic" && parts.has(PART[step.kind])) continue;
    present.add(`${step.kind}:${step.ref ?? ""}`);
    added.push({ ...step, id: `s${++next}` });
  }
  return [...kept, ...added];
}

// ---- Where a step stands ---------------------------------------------------------------

/** What's stored about each step's source, read once per view (no AI, no X) */
export type StepFacts = {
  now: Date;
  /** Home decisions by key */
  decisions: Map<string, { decision: InboxDecision; snoozedUntil: Date | null }>;
  /** Home keys whose post X really published (from the publication record) */
  published: Set<string>;
  leads: Map<string, { saved: boolean; status: string; contentRemovedAt: Date | null; authorHandle: string }>;
  conversations: Map<
    string,
    { status: string; contentRemovedAt: Date | null; authorHandle: string | null; replyApproved: boolean; replyPosted: boolean; replyReady: boolean }
  >;
  drafts: Map<string, { title: string; status: string; archivedAt: Date | null; publishedConfirmedAt: Date | null; format?: "post" | "thread" }>;
  experiments: Map<string, { title: string; status: string }>;
  /** Content Studio drafts created since the plan's first step (topic, when) */
  newDrafts: { id?: string; topic: string | null; format?: "post" | "thread"; createdAt: Date }[];
  setup: { hasBrain: boolean; xConnected: boolean; watchlist: number; latestLeadAt: Date | null; peers: number };
  /** Competitor recommendation ids supported by today's data; null: not loaded (no open competitor step) */
  competitorRecs: Set<string> | null;
  /** Day 65: comparing accounts is off: steps about it can't be acted on */
  competitorsOff?: boolean;
  /** Day 66b1: Lead Scout is off: steps about leads can't be acted on */
  leadsOff?: boolean;
};

/** Steps that came from, or point to, Lead Scout */
export const isLeadStep = (kind: StepKind): boolean => PART[kind] === "leads";

/** Steps that lead to, or came from, comparing other accounts */
export const isCompetitorStep = (kind: StepKind): boolean => PART[kind] === "competitor";

/**
 * What completed a step, kept apart on purpose:
 * - "published": X confirmed the post (the publication record);
 * - "approved": the user approved a draft or reply (nothing reached X);
 * - "decision": another final decision on the record (saved, dismissed, declined, a CRM status, a started experiment);
 * - "created": a draft the user created in Content Studio (not published);
 * - "manual": the user marked a review step done (Scout checks nothing; not a result);
 * - "setup": what was missing now exists.
 */
export type CompletedVia = "published" | "approved" | "decision" | "created" | "manual" | "setup";

export type StepState = { status: StepStatus; detail: string | null; via?: CompletedVia };

const BRIEFING_DETAIL: Partial<Record<PriorityStatus, string>> = {
  approved: "Approved by you",
  declined: "Declined",
  saved: "Saved",
  dismissed: "Dismissed",
  done: "Marked done",
  started: "Experiment started",
};

/** A step the user marked done themselves: Scout doesn't check it, and it isn't a result */
export const MANUAL_DETAIL = "Marked done by you (Scout doesn't verify this)";

const idOf = (ref: string | null) => (ref ? ref.slice(ref.indexOf(":") + 1) : "");

/**
 * One step's status, from stored facts only. Opening a page completes
 * nothing; approving isn't publishing; moved to tomorrow isn't done; a
 * source that's gone is unavailable, never "completed".
 */
export function stepState(step: AutopilotStep, facts: StepFacts): StepState {
  if (step.skippedAt) return { status: "skipped", detail: null };
  const created = new Date(step.addedAt);
  if (facts.competitorsOff && isCompetitorStep(step.kind) && !step.doneAt) return { status: "unavailable", detail: COMPETITORS_OFF };
  if (facts.leadsOff && isLeadStep(step.kind) && !step.doneAt) return { status: "unavailable", detail: LEAD_SCOUT_OFF };

  if (RECORD_KINDS.has(step.kind)) {
    const key = step.ref ?? "";
    const id = idOf(step.ref);
    if (facts.published.has(key)) return { status: "completed", detail: "Published on X", via: "published" };
    const decision = facts.decisions.get(key);
    let snoozed = false;
    if (decision) {
      if (decision.decision === "snoozed") snoozed = Boolean(decision.snoozedUntil && decision.snoozedUntil > facts.now);
      else {
        const status: PriorityStatus = decision.decision === "accepted" ? "started" : decision.decision;
        const approved = status === "approved";
        const detail =
          step.kind === "post" && approved
            ? "Approved by you, not published yet"
            : step.kind === "conversation" && approved
              ? "Reply approved by you; you post it on X"
              : step.kind === "lead" && status === "saved"
                ? "Saved to your CRM"
                : BRIEFING_DETAIL[status];
        return { status: "completed", detail: detail ?? null, via: approved ? "approved" : "decision" };
      }
    }
    const pending = (detail: string | null = null): StepState => ({ status: "ready", detail: snoozed ? "Moved to tomorrow" : detail });

    if (step.kind === "lead") {
      const lead = facts.leads.get(id);
      if (!lead) return { status: "unavailable", detail: "This lead was deleted" };
      if (lead.saved) return { status: "completed", detail: "Saved to your CRM", via: "decision" };
      if (lead.status !== "new") return { status: "completed", detail: `Moved to "${lead.status}" in your CRM`, via: "decision" };
      if (lead.contentRemovedAt) return { status: "unavailable", detail: "The post is no longer available on X" };
      return pending();
    }
    if (step.kind === "conversation") {
      const c = facts.conversations.get(id);
      if (!c) return { status: "unavailable", detail: "This conversation was deleted" };
      if (c.status === "replied" || c.replyPosted) return { status: "completed", detail: "You said you replied on X", via: "decision" };
      if (c.status === "reply_opened") return { status: "completed", detail: "Reply opened on X (not confirmed as posted)", via: "decision" };
      if (c.replyApproved) return { status: "completed", detail: "Reply approved by you; you post it on X", via: "approved" };
      if (c.status === "saved") return { status: "completed", detail: "Saved", via: "decision" };
      if (c.status === "dismissed") return { status: "completed", detail: "Dismissed", via: "decision" };
      if (c.contentRemovedAt) return { status: "unavailable", detail: "The post is no longer available on X" };
      return pending(c.replyReady ? "A reply is written; it needs your decision" : null);
    }
    if (step.kind === "post") {
      const d = facts.drafts.get(id);
      if (!d) return { status: "unavailable", detail: "This draft was deleted" };
      if (d.publishedConfirmedAt) return { status: "completed", detail: "You marked it posted (not confirmed by X)", via: "decision" };
      if (d.status === "ready") return { status: "completed", detail: "Approved by you, not published yet", via: "approved" };
      if (d.archivedAt) return { status: "unavailable", detail: "This draft was archived" };
      return pending();
    }
    const e = facts.experiments.get(id);
    if (!e) return { status: "unavailable", detail: "This experiment was deleted" };
    if (e.status === "active") return { status: "completed", detail: "Experiment started", via: "decision" };
    if (e.status === "completed") return { status: "completed", detail: "Experiment finished", via: "decision" };
    if (e.status === "stopped") return { status: "completed", detail: "Dismissed", via: "decision" };
    return pending();
  }

  if (step.kind === "competitor_topic") {
    const topic = step.ref?.includes(":") && !step.ref.startsWith("format:") ? idOf(step.ref) : null;
    if (topic && facts.newDrafts.some((d) => d.createdAt >= created && d.topic?.trim().toLowerCase() === topic)) {
      return { status: "completed", detail: "You created a draft on this topic (not published)", via: "created" };
    }
    if (step.doneAt) return { status: "completed", detail: MANUAL_DETAIL, via: "manual" };
    if (facts.competitorRecs && !facts.competitorRecs.has(step.ref ?? "")) {
      return { status: "unavailable", detail: "Competitor Intelligence no longer supports this with current data" };
    }
    return { status: "pending", detail: null };
  }

  if (MANUAL_DONE_KINDS.has(step.kind)) {
    if (step.kind === "studio" && facts.newDrafts.some((d) => d.createdAt >= created)) {
      return { status: "completed", detail: "You created a draft in Content Studio (not published)", via: "created" };
    }
    if (step.doneAt) return { status: "completed", detail: MANUAL_DETAIL, via: "manual" };
    return { status: "pending", detail: null };
  }

  // Setup: done when what was missing exists (or, for Lead Scout, a lead arrived after the step)
  const s = facts.setup;
  const done =
    step.kind === "setup_brain"
      ? s.hasBrain
      : step.kind === "setup_x"
        ? s.xConnected
        : step.kind === "setup_watchlist"
          ? s.watchlist > 0
          : step.kind === "setup_leads"
            ? Boolean(s.latestLeadAt && s.latestLeadAt >= created)
            : s.peers > 0;
  return done ? { status: "completed", detail: "Set up", via: "setup" } : { status: "pending", detail: null };
}

/** "2 of 5 steps completed": skipped and unavailable steps count neither way */
export function planProgress(statuses: StepStatus[]): { completed: number; total: number; skipped: number; unavailable: number } {
  const counted = statuses.filter((s) => s !== "skipped" && s !== "unavailable");
  return {
    completed: counted.filter((s) => s === "completed").length,
    total: counted.length,
    skipped: statuses.filter((s) => s === "skipped").length,
    unavailable: statuses.filter((s) => s === "unavailable").length,
  };
}

/** A step that still asks something of the user */
export const isOpen = (status: StepStatus) => status === "pending" || status === "ready";

// ---- Lifecycle -----------------------------------------------------------------------

export const PLAN_ACTIONS = ["activate", "pause", "resume", "complete", "archive"] as const;
export type PlanAction = (typeof PLAN_ACTIONS)[number];

/** Which states each action leaves from, and where it goes */
export const TRANSITIONS: Record<PlanAction, { from: readonly AutopilotPlanStatus[]; to: AutopilotPlanStatus }> = {
  activate: { from: ["draft"], to: "active" },
  pause: { from: ["active"], to: "paused" },
  resume: { from: ["paused"], to: "active" },
  complete: { from: ["active", "paused"], to: "completed" },
  archive: { from: ["draft", "active", "paused", "completed"], to: "archived" },
};

export const STEP_ACTIONS = ["skip", "unskip", "done", "undone"] as const;
export type StepAction = (typeof STEP_ACTIONS)[number];

/**
 * A step change on a plan, or why it isn't allowed. Returns null when the
 * step is already in that state (a second tab's click is a no-op).
 */
export function applyStepAction(
  plan: { status: AutopilotPlanStatus; steps: AutopilotStep[] },
  stepId: string,
  action: StepAction,
  status: StepStatus,
  now: Date,
): { ok: true; steps: AutopilotStep[] | null } | { ok: false; message: string } {
  const step = plan.steps.find((s) => s.id === stepId);
  if (!step) return { ok: false, message: "That step isn't in this plan." };
  const editable = action === "skip" || action === "unskip" ? ["draft", "active"] : ["active"];
  if (!editable.includes(plan.status)) {
    return { ok: false, message: plan.status === "paused" ? "Resume the plan to change its steps." : "This plan can't be changed any more." };
  }
  const at = now.toISOString();
  let changed: AutopilotStep | null = null;
  if (action === "skip") {
    if (step.skippedAt) return { ok: true, steps: null };
    if (status === "completed") return { ok: false, message: "This step is already completed." };
    changed = { ...step, skippedAt: at };
  } else if (action === "unskip") {
    if (!step.skippedAt) return { ok: true, steps: null };
    changed = { ...step, skippedAt: null };
  } else {
    if (!MANUAL_DONE_KINDS.has(step.kind)) return { ok: false, message: "This step is completed by your decision in Scout, not by hand." };
    if (step.skippedAt) return { ok: false, message: "Unskip this step first." };
    if (action === "done") {
      if (step.doneAt) return { ok: true, steps: null };
      changed = { ...step, doneAt: at };
    } else {
      if (!step.doneAt) return { ok: true, steps: null };
      changed = { ...step, doneAt: null };
    }
  }
  return { ok: true, steps: plan.steps.map((s) => (s.id === stepId ? changed! : s)) };
}
