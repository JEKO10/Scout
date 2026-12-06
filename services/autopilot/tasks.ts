import "server-only";

import { z } from "zod";

import {
  claimTask,
  conversationTopics,
  draftFromRun,
  existingTrendIds,
  finishTask,
  getLeadForBrief,
  getTask,
  getTaskByRequest,
  getTaskHistory,
  latestTaskFor,
  leadIntentTotals,
  resolveUncertain,
  staleRunning,
  unavailableLeadIds,
} from "@/db/queries/agentTasks";
import { getPlan } from "@/db/queries/autopilot";
import { getTrendsForContent } from "@/db/queries/content";
import { getActiveStrategy } from "@/db/queries/strategy";
import { getTrend } from "@/db/queries/trends";
import type { AgentTask, Profile } from "@/db/schema";
import {
  AGENT_TASK_TYPES,
  type AgentBrief,
  type AgentTaskStatus,
  type AgentTaskType,
  BRIEF_MAX_BYTES,
  CONTENT_GOAL_FOR,
  leadBrief,
  parseSourceKey,
  researchBrief,
  sourceKey,
  STALE_RUNNING_SECONDS,
  TASK,
  TASK_SOURCES,
  TASK_STATUS_LABEL,
  type TaskSource,
  visibleBrief,
} from "@/lib/autopilot/tasks";
import type { SpecialistRole } from "@/lib/autopilot/team";
import { type AutopilotTemplate, GOAL_LABEL, OPEN_STATUSES } from "@/lib/autopilot/types";
import { matchPreference } from "@/lib/scout/replyPreferences";
import { getUsageBudget } from "@/services/billing/budget";
import { loadCompetitorIntelligence } from "@/services/competitors/intelligence";
import { CONTENT_USD, createDraft } from "@/services/content/studio";
import { explicitPreferences } from "@/services/personalization/personalization";
import { resolveScoutBrain } from "@/services/scout-brain/resolveBrain";
import { userTopics } from "@/services/strategy/peers";

// Day 54 Agent Execution 1.0. One task per explicit user approval, run
// synchronously in that request, recorded in agent_tasks. Prepare Content
// goes through Content Studio's own createDraft (its lease, rate guard,
// budget check and the OpenAI spend reservation); the briefs read stored
// records only ($0). Nothing here posts, replies, messages, changes the CRM,
// approves a draft, starts another task or runs in the background.

export type TaskView = {
  id: string;
  type: AgentTaskType;
  label: string;
  role: SpecialistRole;
  status: AgentTaskStatus;
  statusLabel: string;
  planId: string | null;
  sourceKey: string;
  createdAt: Date;
  /** Prepare Content: the draft, while it exists */
  draftHref: string | null;
  draftGone: boolean;
  /** Briefs, with facts whose source is gone taken out */
  brief: AgentBrief | null;
  /** A lead brief whose lead is gone or removed from X: not shown */
  briefHidden: boolean;
  error: string | null;
  /** Explicit retry is offered (failed, interrupted, insufficient) */
  canRetry: boolean;
  /**
   * Prepare Content whose outcome is unknown (interrupted, no draft found):
   * writing again needs the user to check Content Studio first and say so
   */
  uncertain: boolean;
};

export type TaskResult = { ok: true; task: TaskView; already?: boolean } | { ok: false; message: string };

export const runTaskSchema = z.object({
  type: z.enum(AGENT_TASK_TYPES),
  source: z.string().min(3).max(200),
  planId: z.uuid().optional(),
  /** Minted when the preview opened: one approval, one run */
  requestId: z.uuid(),
  /** The user's explicit confirmation in the preview */
  confirm: z.literal(true),
  /** Run again on a source that already has a result */
  again: z.boolean().optional(),
  format: z.enum(["post", "thread"]).optional(),
  /** A paid task: the user ticked that it uses their AI writing budget (checked here, not only in the page) */
  acceptCost: z.literal(true).optional(),
  /** Writing again after an unknown outcome: that run's id, once the user checked Content Studio */
  resolve: z.uuid().optional(),
});

const UNCERTAIN =
  "Scout couldn't confirm whether the draft was written. Check Content Studio before trying again; trying again may use your AI budget again.";
const INTERRUPTED = "It didn't finish, and nothing was changed. You can try again.";
const CHECK_FIRST =
  "Scout couldn't confirm whether your last draft on this was written. Check Content Studio first, then confirm in the preview that you want a new one.";
const RESOLVED = "Outcome unknown. You checked Content Studio and chose to write a new draft.";
const PAID_BUSY = "Scout is still writing another draft for you. Wait for it to finish (up to 3 minutes), then try again.";

/** A Prepare Content run whose outcome is unknown: interrupted with no draft found */
const isUncertain = (task: Pick<AgentTask, "type" | "status" | "draftId">) => task.type === "prepare_content" && task.status === "interrupted" && !task.draftId;

const stale = (task: AgentTask, now: Date) => task.status === "running" && now.getTime() - task.startedAt.getTime() > STALE_RUNNING_SECONDS * 1000;

/** The topic a Prepare Content source writes about (the stored label, never client text) */
async function topicOf(profile: Profile, source: TaskSource, planTopics: string[]): Promise<{ topic: string; trendId: string | null } | null> {
  if (source.kind === "trend") {
    const trend = await getTrend(profile.id, source.id);
    return trend ? { topic: trend.label, trendId: trend.id } : null;
  }
  if (source.kind !== "topic") return null;
  const allowed = [...userTopics(profile), ...explicitPreferences(profile).want, ...planTopics];
  const match = allowed.find((label) => label.trim().toLowerCase() === source.label.toLowerCase());
  return match ? { topic: match.trim(), trendId: null } : null;
}

/** Topics a plan's competitor insights name ("gap:onboarding" → "onboarding") */
function planTopics(steps: { kind: string; ref: string | null }[]): string[] {
  return steps
    .filter((s) => s.kind === "competitor_topic" && s.ref && !s.ref.startsWith("format:") && s.ref.includes(":"))
    .map((s) => s.ref!.slice(s.ref!.indexOf(":") + 1));
}

/**
 * Settles runs whose request died (only while starting a new run, never on
 * a page view). An interrupted Prepare Content whose draft did get saved
 * is completed with it; otherwise it's interrupted and never repeated by
 * itself.
 */
async function settleStale(profile: Profile, now: Date): Promise<void> {
  for (const task of await staleRunning(profile.id, now)) {
    if (task.type === "prepare_content") {
      const source = parseSourceKey(task.sourceKey);
      const topic = source?.kind === "topic" ? source.label : source?.kind === "trend" ? (await getTrend(profile.id, source.id))?.label : undefined;
      const draftId = topic ? await draftFromRun(profile.id, topic, task.startedAt, new Date(task.startedAt.getTime() + STALE_RUNNING_SECONDS * 1000)) : null;
      await finishTask(profile.id, task.id, draftId ? { status: "succeeded", draftId } : { status: "interrupted", error: UNCERTAIN });
    } else {
      await finishTask(profile.id, task.id, { status: "interrupted", error: INTERRUPTED });
    }
  }
}

async function researchInputs(profile: Profile, objective: string, now: Date) {
  const brain = resolveScoutBrain(profile);
  const explicit = explicitPreferences(profile);
  const [trendRows, conversations, strategy, leads, competitors] = await Promise.all([
    getTrendsForContent(profile.id, 10),
    conversationTopics(profile.id, new Date(now.getTime() - 14 * 86_400_000)),
    getActiveStrategy(profile.id),
    leadIntentTotals(profile.id),
    // Stored stats only: never ingests or refreshes (the Day 52 rule)
    loadCompetitorIntelligence(profile, now, { ingest: false }),
  ]);
  const trends = trendRows
    .filter((t) => !matchPreference([t.label, ...t.terms].join(" "), explicit.avoid))
    .slice(0, 3)
    .map((t) => ({ id: t.id, label: t.label, opportunityScore: t.opportunityScore, growthPct: t.momentum.comparable ? t.momentum.growthPct : null }));
  return {
    objective,
    topics: userTopics(profile),
    audience: brain?.goals.targetAudience.map((a) => a.label) ?? (profile.targetAudience ? [profile.targetAudience] : []),
    brainBasis: brain?.basis ?? null,
    strategy: strategy?.content ? { objective: strategy.objective, priorities: strategy.content.priorities.map((p) => p.title) } : null,
    trends,
    conversationTopics: conversations.filter((c) => !matchPreference(c.topic, explicit.avoid)),
    competitor: competitors.recommendations.map((r) => ({ id: r.id, action: r.action, evidence: r.evidence, topic: r.topic, preliminary: r.preliminary })),
    leads,
  };
}

/**
 * Runs one task the user approved in its preview. Same requestId: the
 * same run (never a second). Same task already running on this source, or
 * already done (unless the user asked to run it again): that run.
 */
export async function runTask(profile: Profile, raw: unknown, now = new Date()): Promise<TaskResult> {
  const parsed = runTaskSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: "Confirm the task in its preview first." };
  const input = parsed.data;
  if (TASK[input.type].paid && input.acceptCost !== true) return { ok: false, message: "Confirm that this uses your AI writing budget." };
  if (profile.deletionRequestedAt) return { ok: false, message: "Your account is being deleted." };
  const source = parseSourceKey(input.source);
  if (!source || !TASK_SOURCES[input.type].includes(source.kind)) return { ok: false, message: "That isn't something this task can use." };

  // The plan: the user's own and still in progress
  const plan = input.planId ? await getPlan(profile.id, input.planId) : undefined;
  if (input.planId && !plan) return { ok: false, message: "That plan isn't available." };
  if (plan && !OPEN_STATUSES.includes(plan.status)) return { ok: false, message: "This plan is no longer in progress. Refresh the page." };
  if (source.kind === "plan" && (!plan || plan.id !== source.id)) return { ok: false, message: "That plan isn't available." };

  // The source: the user's own and still available, checked here, not trusted from the page
  let topic: { topic: string; trendId: string | null } | null = null;
  if (input.type === "prepare_content") {
    topic = await topicOf(profile, source, plan ? planTopics(plan.steps) : []);
    if (!topic) return { ok: false, message: source.kind === "trend" ? "That trend isn't available any more." : "Pick one of your own topics." };
  }
  if (source.kind === "lead") {
    const found = await getLeadForBrief(profile.id, source.id);
    if (!found) return { ok: false, message: "That lead isn't available." };
    if (found.lead.contentRemovedAt) return { ok: false, message: "That lead's post is no longer available on X." };
  }

  const spec = TASK[input.type];
  // A preliminary check only (an exhausted budget leaves no orphaned record): what the request may
  // really cost is reserved later, by Content Studio's guard and the OpenAI spend reservation
  if (spec.paid &&(await getUsageBudget(profile, now)).remaining.replyUsd < CONTENT_USD) {
    return { ok: false, message: "Your monthly writing budget is used up, so Scout can't write a draft. It resets next month." };
  }

  await settleStale(profile, now);
  const key = sourceKey(source);

  // An unknown outcome on this source is never repeated by itself: only after the user checked Content Studio
  if (spec.paid) {
    const last = await latestTaskFor(profile.id, input.type, key);
    if (last && isUncertain(last) && last.requestId !== input.requestId) {
      if (input.resolve !== last.id) return { ok: false, message: CHECK_FIRST };
      await resolveUncertain(profile.id, last.id, RESOLVED);
    }
  }
  const claimed = await claimTask(profile.id, { type: input.type, role: spec.role, planId: plan?.id ?? null, sourceKey: key, requestId: input.requestId, paid: spec.paid }, Boolean(input.again));
  if (!claimed) {
    const existing = (await getTaskByRequest(profile.id, input.requestId)) ?? (await latestTaskFor(profile.id, input.type, key));
    if (existing && (existing.requestId === input.requestId || existing.status === "running" || existing.status === "succeeded")) {
      return { ok: true, task: (await describe(profile, [existing], now))[0], already: true };
    }
    if (spec.paid) return { ok: false, message: PAID_BUSY };
    return { ok: false, message: "Something changed. Refresh and try again." };
  }

  let finished: AgentTask | null;
  try {
    finished = await execute(profile, claimed, input, source, topic, plan?.template ?? null, plan ? (plan.customGoal ?? GOAL_LABEL[plan.goal]) : null, now);
  } catch (error) {
    console.error("Agent task failed", error instanceof Error ? error.message : "unknown");
    if (claimed.type === "prepare_content") {
      // The AI call may have happened: look for its draft before saying anything
      const draftId = topic ? await draftFromRun(profile.id, topic.topic, claimed.startedAt, new Date()) : null;
      finished = await finishTask(profile.id, claimed.id, draftId ? { status: "succeeded", draftId } : { status: "interrupted", error: UNCERTAIN }, { draftSaved: Boolean(draftId) });
    } else {
      finished = await finishTask(profile.id, claimed.id, { status: "failed", error: "Something went wrong; nothing was changed. You can try again." });
    }
  }
  const row = finished ?? (await getTask(profile.id, claimed.id));
  return row ? { ok: true, task: (await describe(profile, [row], now))[0] } : { ok: false, message: "Something changed. Refresh and try again." };
}

async function execute(
  profile: Profile,
  task: AgentTask,
  input: z.infer<typeof runTaskSchema>,
  source: TaskSource,
  topic: { topic: string; trendId: string | null } | null,
  template: AutopilotTemplate | null,
  objective: string | null,
  now: Date,
): Promise<AgentTask | null> {
  if (task.type === "prepare_content" && topic) {
    // Content Studio's own path: its lease, rate and budget checks, the spend reservation, and a draft only
    const result = await createDraft(
      profile,
      {
        goal: template ? CONTENT_GOAL_FOR[template] : "build_authority",
        format: input.format ?? "post",
        tone: "conversational",
        length: "medium",
        topic: topic.topic,
        ...(topic.trendId ? { trendId: topic.trendId } : {}),
      },
      { origin: "studio" },
    );
    return result.ok
      ? finishTask(profile.id, task.id, { status: "succeeded", draftId: result.draftId }, { draftSaved: true })
      : finishTask(profile.id, task.id, { status: "failed", error: result.message });
  }
  if (task.type === "research_brief") {
    const { status, brief } = researchBrief(await researchInputs(profile, objective ?? "Your growth plan", now));
    if (JSON.stringify(brief).length > BRIEF_MAX_BYTES) return finishTask(profile.id, task.id, { status: "failed", error: "The brief came out too long to keep. Try again." });
    return finishTask(profile.id, task.id, { status, result: brief });
  }
  if (task.type === "lead_brief" && source.kind === "lead") {
    const found = await getLeadForBrief(profile.id, source.id);
    if (!found || found.lead.contentRemovedAt) return finishTask(profile.id, task.id, { status: "failed", error: "That lead isn't available any more." });
    const { lead } = found;
    const brief = leadBrief({
      id: lead.id,
      handle: lead.authorHandle,
      intent: lead.intent,
      score: lead.score,
      breakdown: lead.scoreBreakdown,
      reason: lead.reason,
      suggestedAction: lead.suggestedAction,
      postedAt: lead.postedAt,
      saved: lead.saved,
      status: lead.status,
      notes: found.notes,
      lastActivityAt: lead.lastActivityAt,
      followUpAt: lead.followUpDoneAt ? null : lead.followUpAt,
      conversations: found.conversations,
      hasLeadProfile: Boolean(profile.leadProfile),
      now,
    });
    return finishTask(profile.id, task.id, { status: "succeeded", result: brief });
  }
  return finishTask(profile.id, task.id, { status: "failed", error: "That isn't something this task can use." });
}

// ---- Reading -----------------------------------------------------------------------

/**
 * Tasks as the page shows them, read only: a run whose request died shows
 * as interrupted (settled for real on the next start), a deleted draft
 * says so, facts whose source is gone are left out, and a lead brief whose
 * lead is gone or removed from X isn't shown.
 */
async function describe(profile: Profile, tasks: AgentTask[], now: Date): Promise<TaskView[]> {
  const trendIds = tasks.flatMap((t) => t.result?.sections.flatMap((s) => s.items.flatMap((i) => (i.ref?.type === "trend" && i.ref.id ? [i.ref.id] : []))) ?? []);
  const leadIds = tasks.filter((t) => t.type === "lead_brief").flatMap((t) => {
    const s = parseSourceKey(t.sourceKey);
    return s?.kind === "lead" ? [s.id] : [];
  });
  const [trendsLeft, leadsGone] = await Promise.all([existingTrendIds(profile.id, [...new Set(trendIds)]), unavailableLeadIds(profile.id, [...new Set(leadIds)])]);
  return tasks.map((t) => {
    const status: AgentTaskStatus = stale(t, now) ? "interrupted" : t.status;
    const src = parseSourceKey(t.sourceKey);
    const leadGone = src?.kind === "lead" && leadsGone.has(src.id);
    const brief = t.result ? visibleBrief(t.result, { trends: new Set(trendIds.filter((id) => !trendsLeft.has(id))), leadGone }) : null;
    return {
      id: t.id,
      type: t.type,
      label: TASK[t.type].label,
      role: t.role,
      status,
      statusLabel: TASK_STATUS_LABEL[status],
      planId: t.planId,
      sourceKey: t.sourceKey,
      createdAt: t.createdAt,
      draftHref: t.draftId ? `/studio/${t.draftId}` : null,
      draftGone: t.type === "prepare_content" && status === "succeeded" && !t.draftId,
      brief,
      briefHidden: Boolean(t.result) && !brief,
      error: status === "interrupted" && t.status === "running" ? (t.type === "prepare_content" ? UNCERTAIN : INTERRUPTED) : t.error,
      canRetry: status === "failed" || status === "interrupted" || status === "insufficient",
      uncertain: isUncertain({ type: t.type, status, draftId: t.draftId }),
    };
  });
}

export type TaskOption = {
  type: AgentTaskType;
  label: string;
  purpose: string;
  result: string;
  paid: boolean;
  cost: string;
  button: string;
  planId: string;
  sources: { key: string; label: string }[];
  /** Why it can't run now (null: it can) */
  unavailable: string | null;
};

export type AutopilotTasks = { options: Partial<Record<SpecialistRole, TaskOption>>; history: TaskView[]; selected: TaskView | null };

const PAID_COST =
  "Uses your monthly writing budget: one Content Studio request. The exact cost isn't known in advance. Before sending it, Scout reserves the request's worst case and refuses when that would pass your monthly cap or Scout's daily AI cap.";
const FREE_COST = "Free: no AI and no X request. Built from what Scout already stored.";

/**
 * What the Scout Team can run for an open plan, and why not when it can't.
 * Read only: nothing runs from here.
 */
export async function taskOptions(
  profile: Profile,
  plan: { id: string; status: string; steps: { kind: string; ref?: string | null; status: string; title: string; href: string | null }[]; rawSteps: { kind: string; ref: string | null }[] },
  trends: { id: string; label: string }[],
  now = new Date(),
): Promise<AutopilotTasks["options"]> {
  const active = plan.status === "active";
  const notActive = plan.status === "paused" ? "Resume the plan to run tasks." : "Start the plan to run tasks.";
  const budgetLeft = active ? (await getUsageBudget(profile, now)).remaining.replyUsd >= CONTENT_USD : false;

  const seen = new Set<string>();
  const contentSources = [
    ...trends.map((t) => ({ key: `trend:${t.id}`, label: `Trend: ${t.label}`, name: t.label })),
    ...planTopics(plan.rawSteps).map((topic) => ({ key: `topic:${topic}`, label: `Competitor insight: ${topic}`, name: topic })),
    ...userTopics(profile).slice(0, 5).map((topic) => ({ key: `topic:${topic}`, label: `Your topic: ${topic}`, name: topic })),
  ]
    .filter((s) => {
      const k = s.name.trim().toLowerCase();
      if (seen.has(k) || s.key.length > 200) return false;
      seen.add(k);
      return true;
    })
    .slice(0, 6)
    .map(({ key, label }) => ({ key, label }));

  const leadSources = plan.steps
    .filter((s) => s.kind === "lead" && s.status !== "unavailable" && s.href?.startsWith("/crm/"))
    .map((s) => ({ key: `lead:${s.href!.slice("/crm/".length)}`, label: s.title.replace(/^Review (a )?possible customer ?/, "") || "Possible customer" }))
    .filter((s) => parseSourceKey(s.key));

  const option = (type: AgentTaskType, sources: { key: string; label: string }[], none: string): TaskOption => ({
    type,
    label: TASK[type].label,
    purpose: TASK[type].purpose,
    result: TASK[type].result,
    paid: TASK[type].paid,
    cost: TASK[type].paid ? PAID_COST : FREE_COST,
    button: TASK[type].button,
    planId: plan.id,
    sources,
    unavailable: !active ? notActive : sources.length === 0 ? none : TASK[type].paid && !budgetLeft ? "Your monthly writing budget is used up; it resets next month." : null,
  });
  return {
    writing: option("prepare_content", contentSources, "No topic to write about yet: add topics to your Scout Brain or wait for trends."),
    research: option("research_brief", [{ key: `plan:${plan.id}`, label: "This plan" }], "No plan."),
    engagement: option("lead_brief", leadSources, "No possible customer in this plan."),
  };
}

/** Task history and one opened result, for the Autopilot page (read only, $0) */
export async function loadTasks(profile: Profile, taskId: string | undefined, now = new Date()): Promise<Pick<AutopilotTasks, "history" | "selected">> {
  const [history, opened] = await Promise.all([getTaskHistory(profile.id), taskId ? getTask(profile.id, taskId) : Promise.resolve(undefined)]);
  const rows = opened && !history.some((h) => h.id === opened.id) ? [opened, ...history] : history;
  const views = await describe(profile, rows, now);
  return { history: views.filter((v) => history.some((h) => h.id === v.id)), selected: opened ? (views.find((v) => v.id === opened.id) ?? null) : null };
}
