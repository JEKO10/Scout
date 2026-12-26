// Day 53 Scout Team: the specialist view of an Autopilot plan. Pure and
// deterministic: no AI, no X, no database, nothing stored. The six
// "specialists" are roles over Scout's existing tools, not separate AIs:
// each one reads the Day 52 plan's steps (statuses, completion provenance,
// destinations) and a few stored facts, and says what it has, what's
// ready, what it waits on and where the user continues. The plan stays the
// owner of goal, order, decisions, lifecycle and refresh.

import type { CompletedVia } from "./plan";
import type { AutopilotPlanStatus, AutopilotTemplate, StepKind, StepStatus } from "./types";

export const SPECIALIST_ROLES = ["trend", "research", "writing", "creative", "engagement", "analytics"] as const;
export type SpecialistRole = (typeof SPECIALIST_ROLES)[number];
/** A plan step's owner: a specialist, or the Chief of Staff for setup every role needs */
export type StepRole = SpecialistRole | "chief";

export const ROLE_LABEL: Record<SpecialistRole, string> = {
  trend: "Trend Specialist",
  research: "Research Specialist",
  writing: "Writing Specialist",
  creative: "Creative Specialist",
  engagement: "Engagement Specialist",
  analytics: "Analytics Specialist",
};

/** What each role adds, and from which existing Scout tool */
export const ROLE_CONTRIBUTION: Record<SpecialistRole, string> = {
  trend: "Topics gaining attention in posts Scout already collected (Trend Scout).",
  research: "What Scout knows: your Scout Brain and your growth strategy.",
  writing: "The post to write or review in Content Studio.",
  creative: "The format that fits. Scout doesn't make images or video.",
  engagement: "Possible customers and conversations worth your reply (Lead Scout, Opportunities).",
  analytics: "What can be measured, counting only what X or your CRM confirms (Growth Intelligence).",
};

export const READINESS = ["ready", "waiting_for_user", "blocked", "completed", "unavailable"] as const;
export type Readiness = (typeof READINESS)[number];

export const READINESS_LABEL: Record<Readiness, string> = {
  ready: "Ready",
  waiting_for_user: "Waiting for you",
  blocked: "Waiting on another step",
  completed: "Done",
  unavailable: "Not available",
};

/**
 * Who takes part in each template, in its order. Mirrors the Day 52 recipes
 * (lib/autopilot/plan.ts RECIPE): the stages a template plans, plus the
 * roles that feed them. A role with steps in a plan always takes part.
 */
export const TEAM: Record<AutopilotTemplate, SpecialistRole[]> = {
  customer_discovery: ["research", "engagement", "writing", "analytics"],
  audience_growth: ["trend", "research", "writing", "engagement", "analytics"],
  authority_building: ["research", "trend", "writing", "creative", "engagement", "analytics"],
  content_improvement: ["research", "writing", "creative", "analytics"],
};

/** Whose output a role builds on (shown as "Uses"; only creative and analytics can be blocked by it) */
export const DEPENDS_ON: Record<SpecialistRole, SpecialistRole[]> = {
  trend: [],
  research: [],
  writing: ["trend", "research"],
  creative: ["writing"],
  engagement: ["research"],
  analytics: ["writing", "engagement"],
};

/** The role that owns a plan step (a format insight is creative work; a topic insight is research) */
export function roleOf(step: { kind: StepKind; ref: string | null }): StepRole {
  switch (step.kind) {
    case "lead":
    case "conversation":
    case "setup_leads":
    case "setup_watchlist":
      return "engagement";
    case "post":
    case "studio":
      return "writing";
    case "competitor_topic":
      return step.ref?.startsWith("format:") ? "creative" : "research";
    case "strategy":
    case "competitors":
    case "setup_peers":
      return "research";
    case "growth":
    case "experiment":
      return "analytics";
    case "setup_brain":
    case "setup_x":
      return "chief";
  }
}

// ---- Inputs ----------------------------------------------------------------------------

/** A plan step as the Day 52 view computed it: status and provenance are never re-derived here */
export type TeamStep = {
  id: string;
  kind: StepKind;
  role: StepRole;
  title: string;
  status: StepStatus;
  detail: string | null;
  via: CompletedVia | null;
  href: string | null;
  actionLabel: string;
  external: boolean;
};

export type TeamPlan = { id: string; status: AutopilotPlanStatus; template: AutopilotTemplate; steps: TeamStep[] };

/** Stored facts, read by the service for this user only. Counts are real records, never estimates. */
export type TeamEvidence = {
  now: Date;
  /** The user's topics (Scout Brain, else onboarding) and audience */
  topics: string[];
  audience: string[];
  /** Built from posts or onboarding; null: no Brain yet */
  brainBasis: "posts" | "onboarding" | null;
  hasStrategy: boolean;
  /** Trend Scout's stored trends, the user's avoided topics left out, wanted topics first */
  trends: { id: string; label: string; saved: boolean; opportunityScore: number; lastPostAt: Date }[];
  /** The plan's own draft, if the Writing stage has one */
  draft: { format: "post" | "thread"; state: "open" | "created" | "approved" | "published"; href: string | null } | null;
  /** Outcomes of this plan's own records that something outside Autopilot confirmed */
  outcomes: { published: number; crm: number; experiments: number };
  /** When Growth Intelligence last read the account's public numbers; null: never */
  latestSnapshotAt: Date | null;
  /** Day 79: Lead Scout and the CRM are off, so no role mentions them */
  leadsOff?: boolean;
};

// ---- Output ----------------------------------------------------------------------------

export type SourceRef = { type: "step" | "trend" | "brain" | "strategy" | "draft" | "account_snapshot"; id: string | null };

export type SpecialistStage = {
  /** Stable within a plan: one stage per role */
  id: string;
  role: SpecialistRole;
  planId: string;
  label: string;
  contribution: string;
  /** What the stage is for in this plan */
  objective: string;
  /** The plan steps this stage owns, in the plan's order */
  stepIds: string[];
  inputs: SourceRef[];
  /** Short facts from stored records (counts, labels, ages) */
  evidence: string[];
  dependsOn: SpecialistRole[];
  status: Readiness;
  /** One sentence: where the stage stands */
  summary: string;
  /** Why it waits or isn't available */
  blockedReason: string | null;
  /** The stage it waits on */
  blockedBy: SpecialistRole | null;
  /** Where the user continues (an existing Scout route) */
  action: { title: string; href: string; label: string; external: boolean; stepId: string | null } | null;
  /** What completed it, from the plan's provenance (approved ≠ published ≠ marked done by you) */
  completion: { via: CompletedVia | null; detail: string } | null;
};

export type NextBestAction = { stageId: string | null; stepId: string | null; title: string; href: string; label: string; external: boolean };

export type TeamView = {
  planId: string;
  chief: { message: string; next: NextBestAction | null };
  stages: SpecialistStage[];
};

// ---- Helpers ---------------------------------------------------------------------------

const DAY = 86_400_000;

/** "today", "yesterday", "5 days ago" (whole days, so tests and pages agree) */
export function ageText(at: Date, now: Date): string {
  const days = Math.floor((now.getTime() - at.getTime()) / DAY);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `${days} days ago`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (items: string[], max = 3) => items.slice(0, max).join(", ") + (items.length > max ? ` and ${items.length - max} more` : "");

/**
 * A destination the team may link to: a Scout page (one leading slash, no
 * scheme, no protocol-relative "//"), or X sign-in, which is the one
 * redirect a step may use.
 */
export function isSafeHref(href: string | null | undefined): href is string {
  if (!href) return false;
  if (!href.startsWith("/") || href.startsWith("//") || href.includes("\\")) return false;
  return !/^\/[^/?#]*:/.test(href);
}

const isOpen = (status: StepStatus) => status === "pending" || status === "ready";

// ---- The team ----------------------------------------------------------------------

const OBJECTIVE: Record<AutopilotTemplate, Partial<Record<SpecialistRole, string>>> = {
  customer_discovery: {
    research: "Know who you're looking for.",
    engagement: "Review possible customers and conversations.",
    writing: "Publish something useful for them.",
    analytics: "See which leads moved forward.",
  },
  audience_growth: {
    trend: "Find what people are talking about now.",
    research: "Keep it to your topics.",
    writing: "Prepare your next post.",
    engagement: "Join conversations worth joining.",
    analytics: "See what changed.",
  },
  authority_building: {
    research: "Choose the topics you want to be known for.",
    trend: "See which of them are active now.",
    writing: "Create educational content.",
    creative: "Pick the format that fits.",
    engagement: "Join relevant discussions.",
    analytics: "See what changed.",
  },
  content_improvement: {
    research: "Find what to improve.",
    writing: "Create a better post.",
    creative: "Use the formats that work in your niche.",
    analytics: "Review performance.",
  },
};

/** Day 79: the same roles while Lead Scout and the CRM are off (LEAD_SCOUT_ENABLED) */
const WITHOUT_LEADS: Partial<Record<SpecialistRole, { contribution: string; discovery: string }>> = {
  engagement: { contribution: "Conversations worth your reply (Opportunities).", discovery: "Review conversations worth joining." },
  analytics: { contribution: "What can be measured, counting only what X confirms (Growth Intelligence).", discovery: "See what changed." },
};

type Draft = Omit<SpecialistStage, "status" | "summary" | "blockedReason" | "blockedBy" | "action" | "completion">;

function stepAction(step: TeamStep): SpecialistStage["action"] {
  return isSafeHref(step.href) ? { title: step.title, href: step.href, label: step.actionLabel, external: step.external, stepId: step.id } : null;
}

/**
 * A stage's readiness from its own plan steps (skipped stays skipped,
 * unavailable stays unavailable, done keeps its provenance).
 */
function fromSteps(own: TeamStep[]): Pick<SpecialistStage, "status" | "summary" | "action" | "completion" | "blockedReason"> {
  const live = own.filter((s) => s.status !== "skipped");
  const firstOpen = live.find((s) => s.status === "ready") ?? live.find((s) => s.status === "pending");
  if (live.length === 0) {
    return { status: "unavailable", summary: "You skipped this part of the plan.", action: null, completion: null, blockedReason: "Skipped by you" };
  }
  const done = live.filter((s) => s.status === "completed");
  if (firstOpen) {
    const waiting = live.filter((s) => isOpen(s.status)).length;
    const ready = firstOpen.status === "ready";
    const summary = ready
      ? `${plural(waiting, "item")} prepared for your review.`
      : waiting === 1
        ? `${firstOpen.title}.`
        : `${plural(waiting, "step")} waiting for you; start with: ${firstOpen.title}.`;
    return {
      status: ready ? "ready" : "waiting_for_user",
      summary: done.length ? `${summary} ${done.length} done.` : summary,
      action: stepAction(firstOpen),
      completion: null,
      blockedReason: null,
    };
  }
  if (done.length) {
    // The provenance of the stage's last completed step, as the plan recorded it
    const last = done[done.length - 1];
    return {
      status: "completed",
      summary: done.length === 1 ? (last.detail ?? "Done.") : `${plural(done.length, "step")} done.`,
      action: null,
      completion: { via: last.via, detail: last.detail ?? "Done" },
      blockedReason: null,
    };
  }
  return {
    status: "unavailable",
    summary: "What this stage pointed at is no longer available.",
    action: null,
    completion: null,
    blockedReason: live[0]?.detail ?? "Source no longer available",
  };
}

/**
 * The Scout Team for an open plan. One stage per role, in the template's
 * order; each derived from the plan's steps and stored evidence only.
 */
export function buildTeam(plan: TeamPlan, ev: TeamEvidence): TeamView {
  const roles = [...TEAM[plan.template]];
  // Every step is represented: a role with steps joins even if the template doesn't list it
  for (const step of plan.steps) if (step.role !== "chief" && !roles.includes(step.role)) roles.push(step.role);

  const stages: SpecialistStage[] = [];
  for (const role of roles) {
    const own = plan.steps.filter((s) => s.role === role);
    const noLeads = ev.leadsOff ? WITHOUT_LEADS[role] : undefined;
    const contribution = noLeads?.contribution ?? ROLE_CONTRIBUTION[role];
    const base: Draft = {
      id: `${plan.id}:${role}`,
      role,
      planId: plan.id,
      label: ROLE_LABEL[role],
      contribution,
      objective: (plan.template === "customer_discovery" ? noLeads?.discovery : undefined) ?? OBJECTIVE[plan.template][role] ?? contribution,
      stepIds: own.map((s) => s.id),
      inputs: own.map((s) => ({ type: "step" as const, id: s.id })),
      evidence: [],
      dependsOn: DEPENDS_ON[role].filter((d) => roles.includes(d)),
    };
    stages.push(stageFor(role, base, own, plan, ev, roles));
  }
  return { planId: plan.id, chief: chiefOfStaff(plan, stages), stages };
}

function stageFor(role: SpecialistRole, base: Draft, own: TeamStep[], plan: TeamPlan, ev: TeamEvidence, roles: SpecialistRole[]): SpecialistStage {
  const none = { blockedReason: null, blockedBy: null, completion: null } as const;

  if (role === "trend") {
    const t = ev.trends;
    if (t.length === 0) {
      return {
        ...base,
        ...none,
        status: "unavailable",
        summary: "No trends yet. Trend Scout finds them in posts from your scans; nothing was searched for this plan.",
        blockedReason: "No trend data",
        action: { title: "Open Trend Scout", href: "/trends", label: "Open Trend Scout", external: false, stepId: null },
      };
    }
    const top = t[0];
    const saved = t.filter((x) => x.saved).length;
    return {
      ...base,
      ...none,
      inputs: t.map((x) => ({ type: "trend" as const, id: x.id })),
      evidence: [
        `Top: ${top.label} (opportunity ${top.opportunityScore}/100)`,
        `Latest post ${ageText(top.lastPostAt, ev.now)}`,
        ...(saved ? [`${plural(saved, "trend")} you saved`] : []),
      ],
      status: "ready",
      summary: `${plural(t.length, "trend")} from your scans ${t.length === 1 ? "is" : "are"} available for this goal.`,
      action: { title: `Review the trend: ${top.label}`, href: `/trends/${top.id}`, label: "Review trend", external: false, stepId: null },
    };
  }

  if (role === "research") {
    const evidence = [
      ...(ev.topics.length ? [`Your topics: ${list(ev.topics)}`] : []),
      ...(ev.audience.length ? [`Your audience: ${list(ev.audience, 2)}`] : []),
      ...(ev.hasStrategy ? ["Your weekly growth plan"] : []),
    ];
    const inputs: SourceRef[] = [
      ...base.inputs,
      ...(ev.brainBasis ? [{ type: "brain" as const, id: null }] : []),
      ...(ev.hasStrategy ? [{ type: "strategy" as const, id: null }] : []),
    ];
    if (own.length) return { ...base, ...none, inputs, evidence, ...fromSteps(own), blockedBy: null };
    if (!ev.topics.length && !ev.audience.length) {
      return {
        ...base,
        ...none,
        inputs,
        status: "unavailable",
        summary: "Scout doesn't know your topics or audience yet.",
        blockedReason: "No Scout Brain or onboarding topics",
        action: { title: "Build your Scout Brain", href: "/dashboard/overview#brain-title", label: "Open your Brain", external: false, stepId: null },
      };
    }
    return {
      ...base,
      ...none,
      inputs,
      evidence,
      status: "ready",
      summary: ev.brainBasis === "posts" ? "Your Scout Brain, learned from your posts, sets the topics." : "Your stated topics and audience set the direction.",
      action: { title: "Review your Scout Brain", href: "/dashboard/overview#brain-title", label: "Review your Brain", external: false, stepId: null },
    };
  }

  if (role === "creative") {
    if (own.length) return { ...base, ...none, ...fromSteps(own), evidence: ["From Competitor Intelligence format insights"] };
    const d = ev.draft;
    const visuals = "Scout doesn't create images or video; add any yourself when you post.";
    if (!d) {
      return {
        ...base,
        ...none,
        status: "blocked",
        summary: "Waits for a draft from the Writing stage.",
        blockedReason: "No draft in this plan yet",
        blockedBy: "writing",
        action: null,
        evidence: ["Content Studio writes single posts and threads", visuals],
      };
    }
    const fmt = d.format === "thread" ? "a thread" : "a single post";
    const inputs = [...base.inputs, { type: "draft" as const, id: null }];
    if (d.state === "approved" || d.state === "published") {
      return {
        ...base,
        ...none,
        inputs,
        status: "completed",
        summary: `Format set: ${fmt}.`,
        evidence: [visuals],
        completion: { via: d.state === "published" ? "published" : "approved", detail: d.state === "published" ? "Published on X" : "Approved by you, not published yet" },
        action: null,
      };
    }
    return {
      ...base,
      ...none,
      inputs,
      status: "ready",
      summary: `Your draft is ${fmt}. You can change the format in Content Studio.`,
      evidence: [visuals],
      action: d.href && isSafeHref(d.href) ? { title: "Check the format of your draft", href: d.href, label: "Open draft", external: false, stepId: null } : null,
    };
  }

  if (role === "analytics") {
    const o = ev.outcomes;
    const evidence = [
      ...(o.published ? [`${plural(o.published, "post")} from this plan confirmed published by X`] : []),
      ...(o.crm ? [`${plural(o.crm, "possible customer")} moved forward in your CRM`] : []),
      ...(o.experiments ? [`${plural(o.experiments, "experiment")} started`] : []),
      ev.latestSnapshotAt ? `Account numbers last read ${ageText(ev.latestSnapshotAt, ev.now)}` : "Account numbers not read yet",
    ];
    const inputs = [...base.inputs, ...(ev.latestSnapshotAt ? [{ type: "account_snapshot" as const, id: null }] : [])];
    const measurable = o.published + o.crm + o.experiments;
    const fromPlan = own.length ? fromSteps(own) : null;
    if (fromPlan?.status === "completed" || fromPlan?.status === "unavailable") return { ...base, ...none, inputs, evidence, ...fromPlan };
    if (measurable === 0) {
      // Day 79: without leads, only a published post can be measured, also in customer discovery
      const by: SpecialistRole = plan.template === "customer_discovery" && !(ev.leadsOff && roles.includes("writing")) && roles.includes("engagement") ? "engagement" : "writing";
      return {
        ...base,
        ...none,
        inputs,
        evidence,
        status: "blocked",
        summary:
          by === "engagement" && !ev.leadsOff
            ? "Not yet measurable: no post from this plan is confirmed published and no lead from it moved in your CRM."
            : "Not yet measurable: no post from this plan is confirmed published on X.",
        blockedReason: "No confirmed outcome yet",
        blockedBy: by,
        action: null,
      };
    }
    return {
      ...base,
      ...none,
      inputs,
      evidence,
      status: fromPlan?.status ?? "ready",
      summary: `${plural(measurable, "outcome")} from this plan can be measured.`,
      action: fromPlan?.action ?? { title: "Review your results", href: "/growth", label: "Open Growth Intelligence", external: false, stepId: null },
      completion: null,
    };
  }

  // writing, engagement: their plan steps are the work
  if (own.length === 0) {
    return { ...base, ...none, status: "unavailable", summary: "Nothing for this role in the plan right now.", blockedReason: "No steps", action: null };
  }
  const evidence =
    role === "writing" && ev.draft
      ? [`Draft: ${ev.draft.format === "thread" ? "thread" : "single post"}`]
      : role === "engagement"
        ? [plural(ev.leadsOff ? 0 : own.filter((s) => s.kind === "lead").length, "possible customer"), plural(own.filter((s) => s.kind === "conversation").length, "conversation")].filter((x) => !x.startsWith("0 "))
        : [];
  return { ...base, ...none, evidence, ...fromSteps(own) };
}

/**
 * One next step, deterministically: the first open plan step (the plan's
 * own order, which already holds Home's ranking and the user's
 * preferences) whose stage isn't waiting on another; then a ready stage's
 * handoff in the team's order. Nothing is scored anew.
 */
function chiefOfStaff(plan: TeamPlan, stages: SpecialistStage[]): TeamView["chief"] {
  if (plan.status === "draft") {
    return { message: "This plan is a preview. Start it when it looks right; starting doesn't post or send anything.", next: null };
  }
  if (plan.status === "paused") return { message: "This plan is paused. Resume it to continue where you left off.", next: null };
  if (plan.status !== "active") return { message: "This plan is finished.", next: null };

  const blocked = new Set(stages.filter((s) => s.status === "blocked").map((s) => s.role));
  const stageOf = (role: StepRole) => stages.find((s) => s.role === role) ?? null;
  for (const step of plan.steps) {
    if (!isOpen(step.status) || (step.role !== "chief" && blocked.has(step.role)) || !isSafeHref(step.href)) continue;
    const stage = step.role === "chief" ? null : stageOf(step.role);
    const who = stage ? ` (${stage.label})` : "";
    return {
      message: step.role === "chief" ? `First, some setup: ${lower(step.title)}. Every specialist uses it.` : `Your next step${who}: ${lower(step.title)}.`,
      next: { stageId: stage?.id ?? null, stepId: step.id, title: step.title, href: step.href, label: step.actionLabel, external: step.external },
    };
  }
  const handoff = stages.find((s) => s.status === "ready" && s.action);
  if (handoff?.action) {
    return {
      message: `Nothing in your plan is waiting for you. ${handoff.label} has something you can use: ${lower(handoff.action.title)}.`,
      next: { stageId: handoff.id, stepId: handoff.action.stepId, title: handoff.action.title, href: handoff.action.href, label: handoff.action.label, external: handoff.action.external },
    };
  }
  const waiting = stages.find((s) => s.status === "blocked");
  if (waiting) {
    return { message: `Nothing is waiting for you right now. ${waiting.label}: ${lower(waiting.summary)}`, next: null };
  }
  return { message: "Every step is done or set aside. Finish the plan, or refresh it with today's data.", next: null };
}

const lower = (text: string) => (text ? text[0].toLowerCase() + text.slice(1) : text);

/**
 * How the plan's own lists read next to the Chief of Staff, so they never
 * disagree: same order and statuses as the plan; the Chief's pick is the
 * recommended one; steps of a stage that waits on another are marked as
 * waiting (still shown, never offered as the thing to do now).
 */
export function stepGuidance(team: TeamView | null): Map<string, { recommended: boolean; waitingOn: string | null }> {
  const out = new Map<string, { recommended: boolean; waitingOn: string | null }>();
  if (!team) return out;
  const labels = new Map(team.stages.map((s) => [s.role, s.label]));
  for (const stage of team.stages) {
    if (stage.status !== "blocked") continue;
    const waitingOn = (stage.blockedBy && labels.get(stage.blockedBy)) ?? stage.label;
    for (const id of stage.stepIds) out.set(id, { recommended: false, waitingOn });
  }
  const pick = team.chief.next?.stepId;
  if (pick) out.set(pick, { recommended: true, waitingOn: null });
  return out;
}
