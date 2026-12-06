import "server-only";

import { countPeers, draftsCreatedSince, getOpenPlan, getPlan, getPlanHistory, insertDraftPlan, leadTotals, stepSources, updatePlan } from "@/db/queries/autopilot";
import { getBriefing, publishedKeys } from "@/db/queries/briefings";
import { getProfileTimeZone } from "@/db/queries/content";
import { getDecisions } from "@/db/queries/inbox";
import { getActiveStrategy } from "@/db/queries/strategy";
import { countActiveWatchlist } from "@/db/queries/watchlist";
import type { AutopilotPlan, Profile } from "@/db/schema";
import {
  applyStepAction,
  type CompletedVia,
  goalTopics,
  isOpen,
  parseCustomGoal,
  type PlanAction,
  planProgress,
  planSteps,
  refreshSteps,
  type StepAction,
  type StepFacts,
  stepState,
  TRANSITIONS,
} from "@/lib/autopilot/plan";
import {
  type AutopilotGoal,
  type AutopilotPlanStatus,
  type AutopilotStep,
  type AutopilotTemplate,
  GOAL_LABEL,
  GOAL_TEMPLATE,
  MANUAL_DONE_KINDS,
  NEXT_ACTIONS,
  PLAN_SOURCE_CAPS,
  PLAN_STATUS_LABEL,
  type StepKind,
  type StepStatus,
  TEMPLATE_LABEL,
} from "@/lib/autopilot/types";
import { cardAnchor } from "@/lib/briefing/briefing";
import { studioHref } from "@/lib/competitors/analysis";
import { isValidTimeZone, zonedParts } from "@/lib/content/calendar";
import { track } from "@/services/analytics/track";
import { loadCompetitorIntelligence } from "@/services/competitors/intelligence";
import { loadInbox } from "@/services/inbox/inbox";
import { resolveScoutBrain } from "@/services/scout-brain/resolveBrain";
import { userTopics } from "@/services/strategy/peers";
import { getXConnectionOverview } from "@/services/x/oauthConnection";

// Day 52 Autopilot 1.0: orchestrates what Scout already has into a plan for
// one growth goal. Building, viewing and changing a plan read and write
// Scout's own database only: no OpenAI call, no X call, no background job.
// Decisions on records happen in their existing workflows (Home, Lead
// Scout, Opportunities, Content Studio); a plan only points at them.

export type AutopilotResult<T = object> = ({ ok: true } & T) | { ok: false; message: string };

export type StepView = {
  id: string;
  kind: StepKind;
  title: string;
  reason: string;
  facts: string[];
  status: StepStatus;
  detail: string | null;
  /** What completed it (approved ≠ published ≠ marked done by hand) */
  via: CompletedVia | null;
  /** The Scout page where the user acts on it; null when its source is gone */
  href: string | null;
  actionLabel: string;
  /** A sign-in redirect, not a Scout page */
  external: boolean;
  /** Also one of today's Daily Briefing priorities: its card on Home */
  homeHref: string | null;
  canSkip: boolean;
  canUnskip: boolean;
  canMarkDone: boolean;
  canUndoDone: boolean;
};

export type PlanView = {
  id: string;
  goal: AutopilotGoal;
  goalLabel: string;
  customGoal: string | null;
  template: AutopilotTemplate;
  templateLabel: string;
  status: AutopilotPlanStatus;
  statusLabel: string;
  createdAt: Date;
  activatedAt: Date | null;
  finishedAt: Date | null;
  steps: StepView[];
  progress: ReturnType<typeof planProgress>;
  /** The next 1–3 open steps, in the plan's order (active plans only) */
  next: StepView[];
  canComplete: boolean;
};

export type AutopilotData = {
  plan: PlanView | null;
  /** A completed or archived plan the user opened from history */
  viewing: PlanView | null;
  history: { id: string; goalLabel: string; customGoal: string | null; status: AutopilotPlanStatus; statusLabel: string; steps: number; at: Date }[];
  /** The goal the user set in onboarding (context only; Autopilot never changes it) */
  profileGoal: string | null;
};

// ---- Building --------------------------------------------------------------------------

export type BuildInput = { goal: AutopilotGoal; customGoal?: string; template?: AutopilotTemplate };

/** The steps for a template from today's stored data (no AI, no X) */
async function computeSteps(profile: Profile, template: AutopilotTemplate, focusTopics: string[], now: Date): Promise<AutopilotStep[]> {
  const usesCompetitors = template === "content_improvement" || template === "authority_building";
  const [inbox, x, watchlist, leads, peers, strategy] = await Promise.all([
    loadInbox(profile, now, PLAN_SOURCE_CAPS),
    getXConnectionOverview(profile, now),
    countActiveWatchlist(profile.id),
    leadTotals(profile.id),
    countPeers(profile.id),
    getActiveStrategy(profile.id),
  ]);
  // Only what Competitor Intelligence already supports with its stored stats: read only, no ingestion, $0
  const competitorRecs = usesCompetitors && peers > 0 ? (await loadCompetitorIntelligence(profile, now, { ingest: false })).recommendations : [];
  return planSteps({
    template,
    items: inbox.items,
    focusTopics,
    competitorRecs,
    setup: {
      hasBrain: Boolean(resolveScoutBrain(profile)),
      xMissing: x.enabled && !x.connection,
      watchlist,
      leads: leads.total,
      peers,
      hasStrategy: Boolean(strategy),
    },
    now,
  });
}

/**
 * "Build My Plan": a draft plan from stored data, for the user to look at
 * and start. Only one open plan: a draft is rebuilt in place, an active or
 * paused plan is never replaced (finish, archive or refresh it instead).
 */
export async function buildPlan(profile: Profile, input: BuildInput, now = new Date()): Promise<AutopilotResult<{ planId: string; already?: boolean }>> {
  let customGoal: string | null = null;
  let template: AutopilotTemplate;
  if (input.goal === "custom") {
    const parsed = parseCustomGoal(input.customGoal);
    if (!parsed.ok) return parsed;
    if (!input.template) return { ok: false, message: "Choose which kind of plan fits your goal." };
    customGoal = parsed.text;
    template = input.template;
  } else {
    template = GOAL_TEMPLATE[input.goal];
  }
  const focusTopics = customGoal ? goalTopics(customGoal, userTopics(profile)) : [];

  const open = await getOpenPlan(profile.id);
  if (open && open.status !== "draft") {
    return { ok: false, message: "You already have a plan in progress. Finish or archive it first, or refresh it with today's data." };
  }
  const steps = await computeSteps(profile, template, focusTopics, now);
  const values = { goal: input.goal, customGoal, template, steps, focusTopics };
  const props = { goal: input.goal, template, steps: steps.length };

  if (open) {
    const rebuilt = await updatePlan(profile.id, open.id, { version: open.version, statuses: ["draft"] }, values);
    if (!rebuilt) return { ok: true, planId: open.id, already: true };
    await track("autopilot_plan_built", { profileId: profile.id, props: { ...props, rebuilt: true } });
    return { ok: true, planId: rebuilt.id };
  }
  const created = await insertDraftPlan(profile.id, values);
  if (!created) {
    // Another tab created one at the same moment: that one is the plan
    const winner = await getOpenPlan(profile.id);
    return winner ? { ok: true, planId: winner.id, already: true } : { ok: false, message: "Something changed. Refresh and try again." };
  }
  await track("autopilot_plan_built", { profileId: profile.id, props });
  return { ok: true, planId: created.id };
}

// ---- Reading -----------------------------------------------------------------------

const idOf = (ref: string | null) => (ref ? ref.slice(ref.indexOf(":") + 1) : "");

async function localDate(profileId: string, now: Date): Promise<string> {
  const saved = await getProfileTimeZone(profileId);
  return zonedParts(now, saved && isValidTimeZone(saved) ? saved : "UTC").date;
}

/** Everything stored about a plan's sources, in a fixed number of queries (no N+1) */
async function factsFor(profile: Profile, plan: AutopilotPlan, now: Date): Promise<StepFacts> {
  const ids = (kind: StepKind) => plan.steps.filter((s) => s.kind === kind).map((s) => idOf(s.ref));
  const recordKeys = plan.steps.filter((s) => ["lead", "conversation", "post", "experiment"].includes(s.kind) && s.ref).map((s) => s.ref!);
  const since = new Date(Math.min(now.getTime(), ...plan.steps.map((s) => new Date(s.addedAt).getTime())));
  const needsSetup = plan.steps.some((s) => s.kind.startsWith("setup_"));
  // Whether a competitor insight still holds is checked only while it can still be acted on
  const openPlan = plan.status === "draft" || plan.status === "active" || plan.status === "paused";
  const needsCompetitors = openPlan && plan.steps.some((s) => s.kind === "competitor_topic" && !s.skippedAt && !s.doneAt);

  const [sources, decisions, published, newDrafts, setup, competitorRecs] = await Promise.all([
    stepSources(profile.id, { leads: ids("lead"), conversations: ids("conversation"), drafts: ids("post"), experiments: ids("experiment") }),
    getDecisions(profile.id, recordKeys),
    publishedKeys(profile.id, ids("post"), []),
    draftsCreatedSince(profile.id, since),
    needsSetup
      ? Promise.all([getXConnectionOverview(profile, now), countActiveWatchlist(profile.id), leadTotals(profile.id), countPeers(profile.id)]).then(
          ([x, watchlist, leads, peers]) => ({ hasBrain: Boolean(resolveScoutBrain(profile)), xConnected: Boolean(x.connection), watchlist, latestLeadAt: leads.latestAt, peers }),
        )
      : Promise.resolve({ hasBrain: true, xConnected: true, watchlist: 1, latestLeadAt: null, peers: 1 }),
    needsCompetitors ? loadCompetitorIntelligence(profile, now, { ingest: false }).then((data) => new Set(data.recommendations.map((r) => r.id))) : Promise.resolve(null),
  ]);

  const repliesBy = new Map<string, string[]>();
  for (const r of sources.replies) repliesBy.set(r.opportunityId, [...(repliesBy.get(r.opportunityId) ?? []), r.status]);
  return {
    now,
    decisions: new Map(decisions.map((d) => [d.itemKey, { decision: d.decision, snoozedUntil: d.snoozedUntil }])),
    published,
    leads: new Map(sources.leads.map((l) => [l.id, l])),
    conversations: new Map(
      sources.conversations.map((c) => {
        const statuses = repliesBy.get(c.id) ?? [];
        return [c.id, { ...c, replyApproved: statuses.includes("approved"), replyPosted: statuses.includes("posted"), replyReady: statuses.includes("draft") }];
      }),
    ),
    drafts: new Map(sources.drafts.map((d) => [d.id, d])),
    experiments: new Map(sources.experiments.map((e) => [e.id, e])),
    newDrafts,
    setup,
    competitorRecs,
  };
}

const at = (handle: string | null | undefined) => (handle ? `@${handle.replace(/^@/, "")}` : null);

/** Title, destination and action of a step, built by Scout from its kind and current source */
function present(step: AutopilotStep, facts: StepFacts, status: StepStatus, hasStrategy: boolean): Pick<StepView, "title" | "href" | "actionLabel" | "external"> {
  const id = idOf(step.ref);
  const gone = status === "unavailable";
  switch (step.kind) {
    case "lead": {
      const who = at(facts.leads.get(id)?.authorHandle);
      return { title: who ? `Review possible customer ${who}` : "Review a possible customer", href: gone ? null : `/crm/${id}`, actionLabel: "Open lead", external: false };
    }
    case "conversation": {
      const c = facts.conversations.get(id);
      const who = at(c?.authorHandle);
      const title = c?.replyReady ? (who ? `Review your prepared reply to ${who}` : "Review your prepared reply") : who ? `Join ${who}'s conversation` : "Join this conversation";
      return { title, href: gone ? null : `/opportunities/${id}`, actionLabel: "Open conversation", external: false };
    }
    case "post": {
      const title = facts.drafts.get(id)?.title;
      return { title: title ? `Review your post draft: ${title}` : "Review your post draft", href: gone ? null : `/studio/${id}`, actionLabel: "Open draft", external: false };
    }
    case "experiment": {
      const title = facts.experiments.get(id)?.title;
      return { title: title ? `Consider the experiment: ${title}` : "Consider a growth experiment", href: gone ? null : "/strategy#experiments-title", actionLabel: "Open Growth Strategy", external: false };
    }
    case "studio":
      return { title: "Prepare a post in Content Studio", href: "/studio", actionLabel: "Open Content Studio", external: false };
    case "competitor_topic": {
      const ref = step.ref ?? "";
      const href = ref.startsWith("format:") ? "/studio?from=competitors" : studioHref(id);
      return { title: step.reason, href: gone ? "/competitors" : href, actionLabel: gone ? "Open Competitor Intelligence" : "Open Content Studio", external: false };
    }
    case "strategy":
      return { title: hasStrategy ? "Review your growth strategy" : "Create your weekly growth plan", href: "/strategy", actionLabel: "Open Growth Strategy", external: false };
    case "competitors":
      return { title: "Review Competitor Intelligence", href: "/competitors", actionLabel: "Open Competitor Intelligence", external: false };
    case "growth":
      return { title: "Review your results in Growth Intelligence", href: "/growth", actionLabel: "Open Growth Intelligence", external: false };
    case "setup_brain":
      return { title: "Build your Scout Brain", href: "/dashboard/overview#brain-title", actionLabel: "Open your Brain", external: false };
    case "setup_x":
      return { title: "Connect your X account", href: "/api/x/oauth/start", actionLabel: "Connect X", external: true };
    case "setup_watchlist":
      return { title: "Add accounts to watch", href: "/watchlist", actionLabel: "Add accounts", external: false };
    case "setup_leads":
      return { title: "Find possible customers in Lead Scout", href: "/leads", actionLabel: "Open Lead Scout", external: false };
    case "setup_peers":
      return { title: "Add accounts to compare with", href: "/strategy#peers-title", actionLabel: "Open Growth Strategy", external: false };
  }
}

/** A plan as the page shows it: every status read fresh from its source */
async function describePlan(profile: Profile, plan: AutopilotPlan, now: Date): Promise<PlanView> {
  const [facts, strategy, day] = await Promise.all([factsFor(profile, plan, now), getActiveStrategy(profile.id), localDate(profile.id, now)]);
  // Daily Briefing: read only (never created or changed from here)
  const briefing = await getBriefing(profile.id, day);
  const todays = new Set((briefing?.items ?? []).map((i) => i.key));
  const editable = plan.status === "draft" || plan.status === "active";

  const steps: StepView[] = plan.steps.map((step) => {
    const state = stepState(step, facts);
    const manual = MANUAL_DONE_KINDS.has(step.kind);
    return {
      id: step.id,
      kind: step.kind,
      ...present(step, facts, state.status, Boolean(strategy)),
      reason: step.reason,
      facts: step.facts,
      status: state.status,
      detail: state.detail,
      via: state.via ?? null,
      homeHref: step.ref && todays.has(step.ref) && isOpen(state.status) ? `/dashboard#${cardAnchor(step.ref)}` : null,
      canSkip: editable && isOpen(state.status),
      canUnskip: editable && state.status === "skipped",
      canMarkDone: plan.status === "active" && manual && state.status === "pending",
      canUndoDone: plan.status === "active" && manual && Boolean(step.doneAt) && !step.skippedAt,
    };
  });
  const progress = planProgress(steps.map((s) => s.status));
  return {
    id: plan.id,
    goal: plan.goal,
    goalLabel: GOAL_LABEL[plan.goal],
    customGoal: plan.customGoal,
    template: plan.template,
    templateLabel: TEMPLATE_LABEL[plan.template],
    status: plan.status,
    statusLabel: PLAN_STATUS_LABEL[plan.status],
    createdAt: plan.createdAt,
    activatedAt: plan.activatedAt,
    finishedAt: plan.completedAt ?? plan.archivedAt,
    steps,
    progress,
    next: plan.status === "active" ? steps.filter((s) => isOpen(s.status)).slice(0, NEXT_ACTIONS) : [],
    canComplete: (plan.status === "active" || plan.status === "paused") && !steps.some((s) => isOpen(s.status)),
  };
}

/** The Autopilot page: from the database only, whatever the user's budget */
export async function loadAutopilot(profile: Profile, { viewId, now = new Date() }: { viewId?: string; now?: Date } = {}): Promise<AutopilotData> {
  const [open, history] = await Promise.all([getOpenPlan(profile.id), getPlanHistory(profile.id)]);
  const viewed = viewId ? history.find((p) => p.id === viewId) : undefined;
  const [plan, viewing] = await Promise.all([open ? describePlan(profile, open, now) : null, viewed ? describePlan(profile, viewed, now) : null]);
  return {
    plan,
    viewing,
    history: history.map((p) => ({
      id: p.id,
      goalLabel: GOAL_LABEL[p.goal],
      customGoal: p.customGoal,
      status: p.status,
      statusLabel: PLAN_STATUS_LABEL[p.status],
      steps: p.steps.length,
      at: p.completedAt ?? p.archivedAt ?? p.updatedAt,
    })),
    profileGoal: profile.primaryGoal ?? null,
  };
}

/** For Home: whether there's a plan to link to (no statuses computed) */
export async function openPlanSummary(profileId: string): Promise<{ goalLabel: string; status: AutopilotPlanStatus } | null> {
  const plan = await getOpenPlan(profileId);
  return plan ? { goalLabel: plan.customGoal ?? GOAL_LABEL[plan.goal], status: plan.status } : null;
}

// ---- Changing --------------------------------------------------------------------------

const CHANGED = "This plan changed in another tab. Refresh to see where it is.";

/** activate / pause / resume / complete / archive: server-checked, idempotent, compare-and-set */
export async function planAction(profile: Profile, planId: string, action: PlanAction, now = new Date()): Promise<AutopilotResult> {
  const plan = await getPlan(profile.id, planId);
  if (!plan) return { ok: false, message: "That plan isn't available." };
  const rule = TRANSITIONS[action];
  if (plan.status === rule.to) return { ok: true };
  if (!rule.from.includes(plan.status)) return { ok: false, message: `A ${PLAN_STATUS_LABEL[plan.status].toLowerCase()} plan can't do that.` };
  if (action === "complete") {
    const view = await describePlan(profile, plan, now);
    if (!view.canComplete) return { ok: false, message: "Some steps are still open. Complete or skip them first." };
  }
  const set =
    action === "activate"
      ? { status: rule.to, activatedAt: now }
      : action === "complete"
        ? { status: rule.to, completedAt: now }
        : action === "archive"
          ? { status: rule.to, archivedAt: now }
          : { status: rule.to };
  const updated = await updatePlan(profile.id, plan.id, { version: plan.version, statuses: rule.from }, set);
  if (!updated) {
    const current = await getPlan(profile.id, plan.id);
    return current?.status === rule.to ? { ok: true } : { ok: false, message: CHANGED };
  }
  await track("autopilot_plan_action", { profileId: profile.id, props: { action } });
  return { ok: true };
}

/** Skip, unskip, mark done or undo on one step (the user's decision on the plan, nothing else) */
export async function stepAction(profile: Profile, planId: string, stepId: string, action: StepAction, now = new Date()): Promise<AutopilotResult> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const plan = await getPlan(profile.id, planId);
    if (!plan) return { ok: false, message: "That plan isn't available." };
    const step = plan.steps.find((s) => s.id === stepId);
    const status = step ? stepState(step, await factsFor(profile, { ...plan, steps: [step] }, now)).status : "pending";
    const result = applyStepAction(plan, stepId, action, status, now);
    if (!result.ok) return result;
    if (!result.steps) return { ok: true };
    const updated = await updatePlan(profile.id, plan.id, { version: plan.version, statuses: [plan.status] }, { steps: result.steps });
    if (updated) {
      await track("autopilot_plan_action", { profileId: profile.id, props: { action: `step_${action}` } });
      return { ok: true };
    }
    // Another tab changed the plan between the read and the write: read again once
  }
  return { ok: false, message: CHANGED };
}

/**
 * The user's manual refresh: today's stored data fills the places of steps
 * whose source is gone. Order and decisions stay; nothing paid runs.
 */
export async function refreshPlan(profile: Profile, planId: string, now = new Date()): Promise<AutopilotResult<{ added: number; removed: number }>> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const plan = await getPlan(profile.id, planId);
    if (!plan || !["draft", "active", "paused"].includes(plan.status)) return { ok: false, message: "Only a plan in progress can be refreshed." };
    const [facts, fresh] = await Promise.all([factsFor(profile, plan, now), computeSteps(profile, plan.template, plan.focusTopics, now)]);
    const statuses = new Map(plan.steps.map((s) => [s.id, stepState(s, facts).status]));
    const steps = refreshSteps(plan.steps, statuses, fresh);
    const kept = new Set(steps.map((s) => s.id));
    const removed = plan.steps.filter((s) => !kept.has(s.id)).length;
    const added = steps.length - (plan.steps.length - removed);
    if (added === 0 && removed === 0) return { ok: true, added, removed };
    const updated = await updatePlan(profile.id, plan.id, { version: plan.version, statuses: [plan.status] }, { steps });
    if (updated) {
      await track("autopilot_plan_action", { profileId: profile.id, props: { action: "refresh", added, removed } });
      return { ok: true, added, removed };
    }
    // Another tab refreshed or changed the plan first: start again from its version (usually nothing left to do)
  }
  return { ok: false, message: CHANGED };
}
