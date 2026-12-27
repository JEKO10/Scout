import "server-only";

import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";

import { setItemStatus, strategyTasksDue } from "@/db/queries/automations";
import { getDraft, getProfileTimeZone, getTrendsForContent, updateDraft } from "@/db/queries/content";
import {
  aiCostForOperationsSince,
  approvedTypesSince,
  archiveStalePreparedDrafts,
  claimDecision,
  claimPreparationSlot,
  claimProfilePreparation,
  closeAutomationItemsFor,
  discoveryTopicName,
  dueAutomationItems,
  dueFollowUps,
  finishPreparation,
  freshLeads,
  freshOpportunities,
  getDecision,
  getDecisions,
  getOriginal,
  getRevision,
  hasOriginal,
  insertRevision,
  lastAcceptedText,
  preparedDrafts,
  profilesToPrepare,
  proposedExperiments,
  recentDraftSources,
  releaseDecision,
  releasePreparationSlot,
  reserveAutoSpend,
  resolveRevision,
  revisionStats,
  setDeclineReason,
  settleAutoSpend,
  undoDraftDecision,
  undoOpportunityDecision,
} from "@/db/queries/inbox";
import { conversationLeadStates, getLead } from "@/db/queries/leads";
import { getOpportunityForProfile, setOpportunityStatus } from "@/db/queries/opportunities";
import { getProfileById } from "@/db/queries/profiles";
import { getActivePublicationForDraft, publicationsForHome } from "@/db/queries/publications";
import { discardReplyDrafts, getCurrentReplies, saveReplyDrafts, setReplyApproved, updateReplyContent } from "@/db/queries/replies";
import { countActiveExperiments, getActiveStrategy, getExperiment, updateExperiment, updatePlanTask } from "@/db/queries/strategy";
import type { InboxDecisionRow, Profile } from "@/db/schema";
import { isMissingSchemaError } from "@/db/schemaErrors";
import { AutoBudgetRefused, type AutoCallLimits } from "@/lib/ai/ceiling";
import { AI_MODELS, getOpenAI } from "@/lib/ai/client";
import { outputOrNull } from "@/lib/ai/limits";
import { withUntrustedRule } from "@/lib/ai/untrusted";
import { AiLimitError } from "@/lib/billing/limitError";
import { effectiveLimits } from "@/lib/billing/plans";
import { windowStart } from "@/lib/billing/windows";
import { isValidTimeZone, zonedParts, zonedTimeToUtc } from "@/lib/content/calendar";
import { type ContentGoal, MAX_POST_CHARS, xIntentUrl } from "@/lib/content/types";
import { contentQualityGateEnabled, inboxSpeedEnabled, LEAD_SCOUT_OFF, leadScoutEnabled, styleLearningEnabled } from "@/lib/features";
import { formatRelative } from "@/lib/format";
import { assembleInbox, compareItems, greeting, type InboxSources, RANK, summarizeInbox, taskNeeds } from "@/lib/inbox/assemble";
import { preferenceGuidance } from "@/lib/inbox/learning";
import { type BatchAction, type BeforeDecision, DECISION_OF, UNDO_MINUTES, type UndoAction } from "@/lib/inbox/speed";
import { approvalFacts, declineTraits } from "@/lib/inbox/style";
import {
  DECLINE_REASONS,
  INBOX_MAX_AGE_HOURS,
  type InboxCaps,
  type InboxDecision,
  type InboxItem,
  type InboxItemType,
  type InboxPreferences,
  MAX_REVISIONS_PER_ITEM,
  MIN_SECONDS_BETWEEN_REVISIONS,
  QUICK_EDITS,
  type QuickEdit,
} from "@/lib/inbox/types";
import { matchedExclusion } from "@/lib/leads/intent";
import { safeErrorMessage } from "@/lib/logging/safeError";
import { lengthIssue } from "@/lib/quality/checks";
import { replyIntentUrl } from "@/lib/replies/xIntent";
import { experimentWindow } from "@/lib/strategy/plan";
import { moduleLink } from "@/lib/strategy/types";
import { PUBLICATION_LABEL } from "@/lib/x/publishing";
import { acquireLease, assertStillHeld, BUSY_MESSAGE, type GenerationLease, LEASE_SECONDS } from "@/services/ai/lease";
import { recordAiUsage } from "@/services/ai/usage";
import { track } from "@/services/analytics/track";
import { replyStyles } from "@/services/automations/engine";
import { BUDGET_MESSAGES, getUsageBudget } from "@/services/billing/budget";
import { loadContentPatterns } from "@/services/content/patterns";
import { choosePostBasis } from "@/services/content/postBasis";
import { createDraft, RULES, userContext } from "@/services/content/studio";
import { loadGrowthGoal } from "@/services/fusion/goal";
import { finishFollowUp, saveLeadToCrm } from "@/services/leads/crm";
import { refreshLearning } from "@/services/learning/refreshLearning";
import { detectEditPatterns } from "@/services/memory/editPatterns";
import { appliedPreferences, type PersonalizationProfile } from "@/services/personalization/personalization";
import { generateReplies } from "@/services/replies/generateReply";
import { resolveScoutBrain } from "@/services/scout-brain/resolveBrain";
import { approveForPublishing, getPublishingState, publishingAvailable, toPublicationCard } from "@/services/x/publishing";

// Day 38 Approval Inbox: Scout does the work, the user makes the decisions.
// Organizing stored data is free (no AI, no X). AI writing happens only on
// a click (Write reply, Regenerate, an AI edit, Write a post) or, opted in
// and switched on, in the bounded daily preparation. Nothing here calls X,
// and nothing is ever posted: an approved post or reply is copied and
// posted by the user in X's own composer.

const HOUR = 3_600_000;
/** Most experiments running at once (the same limit as Growth Strategy) */
const MAX_ACTIVE_EXPERIMENTS = 3;
/** A revision's cost estimate (docs/cost-model.md), to keep inside the writing budget */
export const REVISION_USD = 0.015;

export type InboxResult<T = object> = ({ ok: true } & T) | { ok: false; message: string };

// ---- Keys ---------------------------------------------------------------------------

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const KEY_PATTERNS = {
  draft: new RegExp(`^draft:(${UUID})$`, "i"),
  opportunity: new RegExp(`^opportunity:(${UUID})$`, "i"),
  lead: new RegExp(`^lead:(${UUID})$`, "i"),
  experiment: new RegExp(`^experiment:(${UUID})$`, "i"),
  item: new RegExp(`^item:(${UUID})$`, "i"),
  followup: new RegExp(`^followup:(${UUID}):(\\d{1,15})$`, "i"),
  task: new RegExp(`^task:(${UUID}):(\\d{4}-\\d{2}-\\d{2})$`, "i"),
};
type KeyKind = keyof typeof KEY_PATTERNS;

/** A card's key → what it points at. Unknown shapes are refused (never trusted input). */
export function parseKey(key: string): { kind: KeyKind; id: string; extra?: string } | null {
  if (typeof key !== "string" || key.length > 120) return null;
  for (const [kind, pattern] of Object.entries(KEY_PATTERNS) as [KeyKind, RegExp][]) {
    const match = pattern.exec(key);
    if (match) return { kind, id: match[1].toLowerCase(), extra: match[2] };
  }
  return null;
}

// ---- Loading ------------------------------------------------------------------------

async function localNow(profileId: string, now: Date) {
  const saved = await getProfileTimeZone(profileId);
  const tz = saved && isValidTimeZone(saved) ? saved : "UTC";
  return { tz, ...zonedParts(now, tz) };
}

/**
 * What the Inbox applies from learning (Day 50: one shared source, see
 * services/personalization; nothing when the user turned personalization off).
 */
export async function loadPreferences(profile: PersonalizationProfile): Promise<InboxPreferences> {
  return appliedPreferences(profile);
}

function isHidden(decision: InboxDecisionRow, now: Date): boolean {
  return decision.decision !== "snoozed" || (decision.snoozedUntil !== null && decision.snoozedUntil > now);
}

/** Everything the Inbox shows, from stored data. No AI, no X. */
export async function loadInbox(profile: Profile, now = new Date(), caps?: InboxCaps) {
  const local = await localNow(profile.id, now);
  const [opportunities, leads, drafts, autoItems, followUps, tasks, experiments, prefs] = await Promise.all([
    freshOpportunities(profile.id, now, INBOX_MAX_AGE_HOURS.conversation),
    freshLeads(profile.id, now, INBOX_MAX_AGE_HOURS.lead),
    preparedDrafts(profile.id, now, INBOX_MAX_AGE_HOURS.post),
    dueAutomationItems(profile.id, now, INBOX_MAX_AGE_HOURS.reminder),
    dueFollowUps(profile.id, now, INBOX_MAX_AGE_HOURS.followUp),
    strategyTasksDue(profile.id, local.date, local.date, 5),
    proposedExperiments(profile.id),
    loadPreferences(profile),
  ]);
  const opportunityIds = opportunities.map((o) => o.id);
  const [replies, leadStates] = await Promise.all([getCurrentReplies(profile.id, opportunityIds), conversationLeadStates(profile.id, opportunityIds)]);

  const sources: InboxSources = {
    conversations: opportunities.map((o) => {
      const reply = replies.get(o.id)?.find((r) => r.status !== "discarded");
      return { ...o, reply: reply ? { id: reply.id, content: reply.content } : null, leadState: leadStates.get(o.id) };
    }),
    // Day 62.1: exclusions the user added after a post was checked count too
    leads: leads.filter((lead) => !matchedExclusion(lead.content, lead.authorHandle, profile.leadProfile?.excluded ?? [])),
    posts: drafts.map((d) => ({ id: d.id, text: d.posts[0] ?? "", why: d.idea?.why || "Based on what you talk about.", topic: d.topic, createdAt: d.createdAt })),
    reminders: [
      ...followUps
        .filter((l) => l.followUpAt)
        .map((l) => ({
          key: `followup:${l.id}:${l.followUpAt!.getTime()}`,
          entityId: l.id,
          title: `Follow up with @${l.authorHandle}`,
          body: l.followUpNote,
          href: `/crm/${l.id}`,
          at: l.followUpAt!,
        })),
      ...tasks.map(({ task }) => ({
        key: `task:${task.id}:${task.day}`,
        entityId: task.id,
        title: `${task.title} (~${task.effortMinutes} min)`,
        body: task.activity,
        href: moduleLink(task.module, leadScoutEnabled())?.href ?? "/strategy",
        at: new Date(`${task.day}T00:00:00Z`),
        needs: taskNeeds(task.module, `${task.title} ${task.activity}`),
      })),
      ...autoItems.map((item) => ({
        key: `item:${item.id}`,
        entityId: item.entityId,
        title: item.title,
        body: item.body,
        href: item.href,
        at: item.dueAt ?? item.createdAt,
        // Automation reminders of growth-plan tasks link to the task's module
        needs: item.entityType === "strategy_task" ? taskNeeds(item.href.replace(/^\//, ""), `${item.title} ${item.body ?? ""}`) : undefined,
      })),
    ],
    recommendations: experiments.map((e) => ({
      key: `experiment:${e.id}`,
      title: e.title,
      text: e.hypothesis,
      why: `A ${e.durationDays}-day experiment from your growth plan.`,
      at: e.createdAt,
      steps: e.actions.slice(0, 3),
    })),
  };

  const keys = [
    ...sources.conversations.map((c) => `opportunity:${c.id}`),
    ...sources.leads.flatMap((l) => [`lead:${l.id}`, ...(l.opportunityId ? [`opportunity:${l.opportunityId}`] : [])]),
    ...sources.posts.map((p) => `draft:${p.id}`),
    ...sources.reminders.map((r) => r.key),
    ...sources.recommendations.map((r) => r.key),
  ];
  const hidden = new Set(
    (await getDecisions(profile.id, keys)).filter((d) => isHidden(d, now)).map((d) => d.itemKey),
  );
  const midnight = zonedTimeToUtc(local.date, "00:00", local.tz) ?? new Date(now.getTime() - 24 * HOUR);
  const approved = await approvedTypesSince(profile.id, midnight);
  const handledToday = new Set<"post" | "reply">([
    ...(approved.has("post") ? (["post"] as const) : []),
    ...(approved.has("reply") ? (["reply"] as const) : []),
  ]);
  const brain = resolveScoutBrain(profile);
  const coreTopics = new Set(
    [...(brain?.interests.topics.map((t) => t.label) ?? []), ...(brain?.interests.expertise?.map((e) => e.area) ?? [])].map((t) => t.trim().toLowerCase()).filter(Boolean),
  );
  const items = [
    ...assembleInbox(sources, hidden, prefs, now, handledToday, coreTopics, caps).map((item) => ({ ...item, meta: metaFor(item) })),
    ...(await publishItems(profile, now, local.tz)),
  ].sort(compareItems);
  // Day 49: the user's local day, for the Daily Briefing (same time zone and fallback as above)
  return { items, summary: summarizeInbox(items), greeting: greeting(local.time), prefs, local: { tz: local.tz, date: local.date, midnight } };
}

/**
 * Day 40: approved posts on their way to X (ready, scheduled within a week,
 * being checked, or failed recently). Nothing when publishing is off.
 */
async function publishItems(profile: Profile, now: Date, tz: string): Promise<InboxItem[]> {
  if (!publishingAvailable()) return [];
  let rows: Awaited<ReturnType<typeof publicationsForHome>>;
  try {
    rows = await publicationsForHome(profile.id, now);
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    console.error("Publishing is unavailable: the database is missing migration 'x_publishing'.");
    return [];
  }
  if (rows.length === 0) return [];
  const state = await getPublishingState(profile);
  const when = new Intl.DateTimeFormat("en", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz });
  return rows.map((p) => ({
    key: `publication:${p.id}`,
    type: "publish" as const,
    // Waiting for the user's click comes before what's already scheduled
    rank: p.status === "scheduled" ? RANK.scheduled : RANK.publish,
    score: 0,
    at: (p.scheduledAt ?? p.approvedAt).toISOString(),
    label: p.status === "scheduled" && p.scheduledAt ? `Scheduled for ${when.format(p.scheduledAt)}` : PUBLICATION_LABEL[p.status],
    text: p.text,
    why:
      p.error ??
      (p.status === "unknown"
        ? "X didn't confirm it. Scout is checking your profile; don't publish it again yet."
        : p.hasUrl
          ? "Has a link: X charges $0.20 to publish a post with a link ($0.015 without)."
          : "You approved this exact text. Scout publishes it as it is."),
    meta: p.status === "scheduled" ? "Approved by you" : `Approved ${formatRelative(p.approvedAt)}`,
    publication: toPublicationCard(p, state, tz, now),
  }));
}

/** The small line under a card's label, formatted here so the client renders the same text */
function metaFor(item: InboxItem): string | undefined {
  if (item.type === "recommendation") return "Growth experiment";
  if (item.type === "reminder") return item.prepare?.length ? "From your growth plan" : undefined;
  return formatRelative(new Date(item.at));
}

// ---- Acting -------------------------------------------------------------------------

export const INBOX_ACTIONS = ["approve", "decline", "save", "dismiss", "accept", "done", "snooze", "write_reply", "prepare"] as const;
export type InboxAction = (typeof INBOX_ACTIONS)[number];

export type ActOutcome = {
  /** What happened, in plain words (never "Published") */
  outcome: string;
  /** Already decided before: nothing ran again */
  already?: boolean;
  /** Approved post / reply: what to copy, and X's own composer to post it */
  copyText?: string;
  openUrl?: string | null;
  /** Approved reply: recorded as opened on X / copied when the user does it (never as posted) */
  opportunityId?: string;
  replyId?: string;
  /** Day 40: approved for publishing; the card becomes "Ready to publish" */
  publicationId?: string;
};

/** Which actions each card offers: anything else is refused */
const ALLOWED: Record<KeyKind, InboxAction[]> = {
  draft: ["approve", "decline"],
  opportunity: ["approve", "decline", "save", "dismiss", "write_reply"],
  lead: ["save", "dismiss"],
  experiment: ["accept", "dismiss"],
  item: ["done", "snooze", "prepare"],
  followup: ["done", "snooze"],
  task: ["done", "snooze", "prepare"],
};

const ALREADY: ActOutcome = { outcome: "Already done.", already: true };

/**
 * Runs `effect` only if this request recorded the decision: a second click,
 * a retry or another tab finds the decision taken and runs nothing. If the
 * effect fails, the decision is released so the user can try again.
 */
async function decideOnce(
  profile: Profile,
  key: string,
  itemType: InboxItemType,
  decision: InboxDecision,
  effect: () => Promise<ActOutcome | { error: string }>,
  extra: { meta?: InboxDecisionRow["meta"]; snoozedUntil?: Date } = {},
): Promise<InboxResult<ActOutcome>> {
  const claimed = await claimDecision({ profileId: profile.id, itemKey: key, itemType, decision, ...extra });
  if (!claimed) return { ok: true, ...ALREADY };
  try {
    const result = await effect();
    if ("error" in result) {
      await releaseDecision(profile.id, claimed.id);
      return { ok: false, message: result.error };
    }
    await track("inbox_action", { profileId: profile.id, props: { type: itemType, action: decision } });
    return { ok: true, ...result };
  } catch (error) {
    await releaseDecision(profile.id, claimed.id);
    throw error;
  }
}

async function currentReply(profileId: string, opportunityId: string) {
  return (await getCurrentReplies(profileId, [opportunityId])).get(opportunityId)?.find((r) => r.status !== "discarded");
}

/** Day 69: why this text can't be approved (X wouldn't take it); null when it can, or the gate is off */
const approvalProblem = (text: string) => (contentQualityGateEnabled() ? (lengthIssue([text])?.message ?? null) : null);

/**
 * What an approval teaches about writing (Day 50): lengths and the names of
 * what the user changed, never the text. Day 70: compared with the last AI
 * version they took (Home or Studio), so an edit Scout's AI made isn't read as
 * their habit, plus what they left as it was. Asking for "Shorter" or "Less
 * promotional" counts on its own; other requests, and what the user typed
 * before taking an AI version, teach nothing.
 */
async function learnedFromApproval(profileId: string, key: string, original: string, final: string, since: Date) {
  const edited = original !== final;
  if (!styleLearningEnabled()) return { originalLength: original.length, finalLength: final.length, edited, patterns: detectEditPatterns(original, final) as string[] };
  // Approved as first written, also after undoing an AI version: they changed nothing
  const scoutText = (edited ? await lastAcceptedText(profileId, key, since) : null) ?? original;
  return { originalLength: scoutText.length, finalLength: final.length, edited, ...approvalFacts(scoutText, final) };
}

/** Day 70: what the declined text had, as names; read only if the user says its tone was wrong */
const learnedFromDecline = (text: string) => (styleLearningEnabled() ? { traits: declineTraits(text) } : {});

/** Day 71: what the decision is about to change, so it can be undone; nothing is kept while the flag is off */
const undoInfo = (now: Date, before: Omit<BeforeDecision, "at">): { before?: BeforeDecision } => (inboxSpeedEnabled() ? { before: { at: now.toISOString(), ...before } } : {});

export async function actOnItem(profile: Profile, key: string, action: InboxAction, now = new Date()): Promise<InboxResult<ActOutcome>> {
  const parsed = parseKey(key);
  if (!parsed || !ALLOWED[parsed.kind].includes(action)) return { ok: false, message: "That action isn't available here." };
  const { kind, id } = parsed;

  if (action === "prepare") return prepareForReminder(profile, key, now);

  if (action === "snooze") {
    const until = new Date(now.getTime() + 24 * HOUR);
    return decideOnce(profile, key, "reminder", "snoozed", async () => ({ outcome: "Snoozed until tomorrow." }), { snoozedUntil: until });
  }

  if (kind === "draft") {
    const draft = await getDraft(profile.id, id);
    if (!draft) return { ok: false, message: "This draft is gone." };
    const text = draft.posts[0] ?? "";
    const undo = undoInfo(now, { status: draft.status, archivedAt: draft.archivedAt?.toISOString() ?? null });
    if (action === "approve") {
      const original = (await getOriginal(profile.id, key)) ?? text;
      const learned = await learnedFromApproval(profile.id, key, original, text, draft.createdAt);
      return decideOnce(
        profile,
        key,
        "post",
        "approved",
        async () => {
          const problem = approvalProblem(text);
          if (problem) return { error: problem };
          await updateDraft(profile.id, id, { status: "ready", archivedAt: null });
          // Day 40: with publishing available on the plan, this exact text is approved for X too
          const publishing = await getPublishingState(profile);
          if (publishing.available && publishing.planAllows && draft.format === "post") {
            const approved = await approveForPublishing(profile, id, { onlyIfReady: true });
            if (approved.ok) return { outcome: "Approved. Ready to publish.", copyText: text, publicationId: approved.publication.id };
            // Day 79: undone at the same moment (another tab): it isn't approved, so don't say it is
            if (!(await getDecision(profile.id, key))) return { error: "This approval was just undone. Refresh to see the draft." };
          }
          return { outcome: "Approved. It's in Content, ready for you to post.", copyText: text, openUrl: xIntentUrl(text) };
        },
        // Day 50: what the user changed, as pattern names only (never the text)
        { meta: { topic: draft.topic, goal: draft.goal, ...learned, ...undo } },
      );
    }
    return decideOnce(
      profile,
      key,
      "post",
      "declined",
      async () => {
        await updateDraft(profile.id, id, { archivedAt: now });
        return { outcome: "Declined." };
      },
      { meta: { topic: draft.topic, goal: draft.goal, ...learnedFromDecline(text), ...undo } },
    );
  }

  if (kind === "opportunity") {
    const opportunity = await getOpportunityForProfile(profile.id, id);
    if (!opportunity) return { ok: false, message: "This conversation is gone." };
    const meta = { topic: opportunity.topic };
    // Day 44: nothing is written for, or approved against, a post that's no longer on X
    if (opportunity.contentRemovedAt && (action === "write_reply" || action === "approve")) {
      return { ok: false, message: "This post is no longer available on X." };
    }
    if (action === "write_reply") {
      // Decided in another tab: no paid reply for it
      if ((await decided(profile, key)) || opportunity.status === "dismissed") return { ok: true, ...ALREADY };
      return writeReply(profile, id);
    }
    if (action === "approve") {
      // Declined in another tab (its draft discarded): say it's decided, not that there's nothing to approve
      if (await decided(profile, key)) return { ok: true, ...ALREADY };
      const reply = await currentReply(profile.id, id);
      if (!reply) return { ok: false, message: "There's no reply to approve yet." };
      const learned = await learnedFromApproval(profile.id, key, reply.originalContent, reply.content, reply.createdAt);
      return decideOnce(
        profile,
        key,
        "reply",
        "approved",
        async () => {
          const problem = approvalProblem(reply.content);
          if (problem) return { error: problem };
          await setReplyApproved(profile.id, reply.id);
          // Handled, not sent: it leaves "new" in Opportunities (a reply opened or confirmed on X is never downgraded)
          if (opportunity.status === "new") await setOpportunityStatus(profile.id, id, "saved");
          await closeAutomationItemsFor(profile.id, [id], "reviewed", now);
          await track("first_useful_recommendation", { profileId: profile.id });
          return {
            outcome: "Approved. Copy it and post it on X yourself.",
            opportunityId: id,
            replyId: reply.id,
            copyText: reply.content,
            openUrl: replyIntentUrl(opportunity.platformPostId, reply.content) ?? opportunity.postUrl,
          };
        },
        { meta: { ...meta, ...learned, ...undoInfo(now, { status: opportunity.status, replyIds: reply.status === "draft" ? [reply.id] : [] }) } },
      );
    }
    const replies = (await getCurrentReplies(profile.id, [id])).get(id) ?? [];
    const reply = replies.find((r) => r.status !== "discarded");
    const hasReply = Boolean(reply);
    const undo = undoInfo(now, { status: opportunity.status, replyIds: action === "save" ? [] : replies.filter((r) => r.status === "draft").map((r) => r.id) });
    const decision: InboxDecision = action === "save" ? "saved" : action === "decline" ? "declined" : "dismissed";
    return decideOnce(
      profile,
      key,
      hasReply ? "reply" : "conversation",
      decision,
      async () => {
        if (action === "save") {
          await setOpportunityStatus(profile.id, id, "saved");
          await closeAutomationItemsFor(profile.id, [id], "reviewed", now);
          await track("first_useful_recommendation", { profileId: profile.id });
          return { outcome: "Saved to Opportunities." };
        }
        await discardReplyDrafts(profile.id, id);
        await setOpportunityStatus(profile.id, id, "dismissed");
        await closeAutomationItemsFor(profile.id, [id], "dismissed", now);
        return { outcome: action === "decline" ? "Declined." : "Dismissed." };
      },
      { meta: { ...meta, ...(reply && action === "decline" ? learnedFromDecline(reply.content) : {}), ...undo } },
    );
  }

  if (kind === "lead") {
    // Day 66b1: Home shows no lead while Lead Scout is off; a card left open in a tab can't be acted on either
    if (!leadScoutEnabled()) return { ok: false, message: LEAD_SCOUT_OFF };
    const lead = await getLead(profile.id, id);
    if (!lead) return { ok: false, message: "This lead is gone." };
    // Day 50: the lead's segment (the Discovery topic it came from), for learning; no personal data
    const meta = { topic: lead.discoveryTopicId ? await discoveryTopicName(profile.id, lead.discoveryTopicId) : null };
    if (action === "save") {
      return decideOnce(
        profile,
        key,
        "lead",
        "saved",
        async () => {
          const saved = await saveLeadToCrm(profile, id, true);
          if (!saved.ok) return { error: saved.message };
          await closeAutomationItemsFor(profile.id, [id], "reviewed", now);
          return { outcome: "Saved to your CRM." };
        },
        { meta },
      );
    }
    return decideOnce(
      profile,
      key,
      "lead",
      "dismissed",
      async () => {
        await closeAutomationItemsFor(profile.id, [id], "dismissed", now);
        return { outcome: "Dismissed." };
      },
      { meta },
    );
  }

  if (kind === "experiment") {
    const experiment = await getExperiment(profile.id, id);
    if (!experiment) return { ok: false, message: "This suggestion is gone." };
    if (action === "accept") {
      return decideOnce(profile, key, "recommendation", "accepted", async () => {
        if (experiment.status !== "proposed") return { outcome: "Already started." };
        if ((await countActiveExperiments(profile.id)) >= MAX_ACTIVE_EXPERIMENTS) {
          return { error: `You're already running ${MAX_ACTIVE_EXPERIMENTS} experiments. Finish one in Growth Strategy first.` };
        }
        await updateExperiment(profile.id, id, { status: "active", ...experimentWindow(experiment.durationDays) });
        const next = experiment.actions[0];
        return { outcome: `Started. Runs for ${experiment.durationDays} days${next ? `. First step: ${next}` : ", and Scout compares your posts"}.` };
      });
    }
    return decideOnce(profile, key, "recommendation", "dismissed", async () => {
      if (experiment.status === "proposed") await updateExperiment(profile.id, id, { status: "stopped", conclusion: null, endsAt: now });
      return { outcome: "Dismissed." };
    });
  }

  // Reminders: done
  return decideOnce(profile, key, "reminder", "done", async () => {
    if (kind === "item") {
      // Day 79: a reminder that isn't there (deleted, or not theirs) is said so, not recorded as done
      if (!(await setItemStatus(profile.id, id, "done", now))) return { error: "This reminder is gone." };
    } else if (kind === "followup") {
      const done = await finishFollowUp(profile, id);
      if (!done.ok && done.message !== "No follow-up to complete.") return { error: done.message };
      await closeAutomationItemsFor(profile.id, [id], "done", now);
    } else {
      if (!(await updatePlanTask(profile.id, id, { status: "done" }, now))) return { error: "This reminder is gone." };
      await closeAutomationItemsFor(profile.id, [id], "done", now);
    }
    return { outcome: "Done." };
  });
}

export type ItemResult = { key: string; result: InboxResult<ActOutcome> };

/** Each card on its own: one that fails doesn't stop or undo the others */
async function eachItem(keys: string[], run: (key: string) => Promise<InboxResult<ActOutcome>>): Promise<ItemResult[]> {
  const results: ItemResult[] = [];
  for (const key of new Set(keys)) {
    try {
      results.push({ key, result: await run(key) });
    } catch (error) {
      console.error("Inbox action failed", safeErrorMessage(error));
      results.push({ key, result: { ok: false, message: "Something went wrong. Try again." } });
    }
  }
  return results;
}

/**
 * Day 71: approves or declines the drafts the user picked, one by one through
 * actOnItem (same checks, same learning, nothing posted). Drafts only: a post
 * or a prepared reply.
 */
export async function actOnItems(profile: Profile, keys: string[], action: BatchAction, now = new Date()): Promise<ItemResult[]> {
  return eachItem(keys, async (key) => {
    const kind = parseKey(key)?.kind;
    if (!inboxSpeedEnabled() || (kind !== "draft" && kind !== "opportunity")) return { ok: false, message: "That action isn't available here." };
    return actOnItem(profile, key, action, now);
  });
}

/**
 * Day 71: takes back decisions on posts, replies and conversations, for
 * UNDO_MINUTES. The card returns as it was and the decision teaches nothing.
 * Refused once something happened with it: a reply opened on X or copied, a
 * post approved for publishing, published or changed in Content.
 */
export async function undoDecisions(profile: Profile, keys: string[], action: UndoAction, now = new Date()): Promise<ItemResult[]> {
  return eachItem(keys, async (key) => {
    const parsed = parseKey(key);
    if (!inboxSpeedEnabled() || !parsed || (parsed.kind !== "draft" && parsed.kind !== "opportunity")) return { ok: false, message: "This can't be undone here." };
    const decision = await getDecision(profile.id, key);
    if (!decision) return { ok: true, outcome: "Already undone.", already: true };
    if (decision.decision !== DECISION_OF[action]) return { ok: false, message: "This was decided differently since (maybe in another tab). Refresh to see where it is." };
    const before = decision.meta?.before;
    const where = parsed.kind === "draft" ? "Content" : "Opportunities";
    if (!before || now.getTime() - Date.parse(before.at) > UNDO_MINUTES * 60_000) return { ok: false, message: `It's too late to undo this here. Look for it in ${where}.` };
    const undone = await (parsed.kind === "draft" ? undoDraftDecision : undoOpportunityDecision)(profile.id, decision, parsed.id, before);
    if (!undone) {
      // Another tab may have undone it between the two reads
      if (!(await getDecision(profile.id, key))) return { ok: true, outcome: "Already undone.", already: true };
      return { ok: false, message: `It was used or changed since, so it can't be undone here. Look for it in ${where}.` };
    }
    if (parsed.kind === "opportunity") await unlearnUndone(profile.id, before.at);
    await track("inbox_action", { profileId: profile.id, props: { type: decision.itemType, action: "undone" } });
    return { ok: true, outcome: "Undone." };
  });
}

/** Day 79: reply learning stored since the decision may rest on it, so it's rebuilt without it (stored data only). Best effort: the undo stands. */
async function unlearnUndone(profileId: string, decidedAt: string): Promise<void> {
  try {
    const learned = (await getProfileById(profileId))?.learningProfile;
    if (learned && Date.parse(learned.updatedAt) >= Date.parse(decidedAt)) await refreshLearning(profileId, { force: true });
  } catch (error) {
    console.error("Rebuilding reply learning after an undo failed", safeErrorMessage(error));
  }
}

/**
 * "Prepare post & reply" on a growth-plan reminder: Scout does the task's
 * work (a post, a reply to the strongest conversation on Home) from the
 * writing budget, and the results arrive as cards to approve. What it
 * prepares is read from the reminder on the server, never from the client.
 * The reminder isn't marked done: the user still approves and posts.
 */
async function prepareForReminder(profile: Profile, key: string, now: Date): Promise<InboxResult<ActOutcome>> {
  const { items } = await loadInbox(profile, now);
  const reminder = items.find((i) => i.key === key && i.type === "reminder");
  if (!reminder?.prepare?.length) return { ok: true, outcome: "Already prepared.", already: true };
  const prepared: string[] = [];
  const problems: string[] = [];
  if (reminder.prepare.includes("post")) {
    const post = await preparePost(profile, now);
    if (post.ok) prepared.push("a post");
    else problems.push(post.message);
  }
  if (reminder.prepare.includes("reply")) {
    // Items are ranked: the first conversation is the strongest
    const target = items.find((i) => i.type === "conversation");
    const reply = target ? await writeReply(profile, parseKey(target.key)!.id) : null;
    if (reply?.ok) prepared.push("a reply");
    else problems.push(reply?.message ?? "No conversation worth replying to right now.");
  }
  if (prepared.length === 0) return { ok: false, message: problems[0] ?? "Nothing to prepare right now." };
  await track("inbox_action", { profileId: profile.id, props: { type: "reminder", action: "prepare" } });
  return { ok: true, outcome: `Prepared ${prepared.join(" and ")}. ${prepared.length > 1 ? "They're" : "It's"} ready to review.` };
}

/** The optional "why wasn't this useful?" after a decline. No AI call. */
export async function recordDeclineReason(profile: Profile, key: string, reason: string): Promise<InboxResult> {
  const parsed = z.enum(DECLINE_REASONS).safeParse(reason);
  if (!parseKey(key) || !parsed.success) return { ok: false, message: "Invalid request." };
  return (await setDeclineReason(profile.id, key, parsed.data)) ? { ok: true } : { ok: false, message: "Decline it first." };
}

/** "Write reply" on a conversation: one draft (Home shows one) from the writing budget, through the reply engine */
async function writeReply(profile: Profile, opportunityId: string, auto?: AutoCallLimits): Promise<InboxResult<ActOutcome>> {
  if (await currentReply(profile.id, opportunityId)) return { ok: true, outcome: "Reply ready.", already: true };
  const result = await generateReplies(profile.id, opportunityId, { styles: await replyStyles(profile.id), auto, drafts: 1 });
  if (result.status === "budget_exhausted") return { ok: false, message: BUDGET_MESSAGES.replies };
  if (result.status === "no_brain") return { ok: false, message: "Scout needs your Scout Brain first (Settings)." };
  if (result.status === "not_found") return { ok: false, message: "This conversation is gone." };
  if (result.status === "busy") return { ok: false, message: BUSY_MESSAGE };
  await track("inbox_action", { profileId: profile.id, props: { type: "conversation", action: "write_reply" } });
  return { ok: true, outcome: "Reply ready." };
}

// ---- Editing ------------------------------------------------------------------------

const textSchema = z.string().trim().min(1, "It can't be empty.").max(MAX_POST_CHARS, "That's too long to save.");

/** A final decision (approved, declined…) on this card, made here or in another tab */
async function decided(profile: Profile, key: string): Promise<boolean> {
  const decision = await getDecision(profile.id, key);
  return Boolean(decision && decision.decision !== "snoozed");
}

export const DECIDED_MESSAGE = "This was already approved or declined (maybe in another tab). Refresh to see where it is.";

/**
 * The draft or reply behind a card, owned by the profile. Day 44: null once
 * the card is decided (an approved text stays exactly as approved) or the
 * post it answers was removed from X. The one exception is Day 40's "Edit"
 * on a post approved for publishing: that edit cancels the approval (see
 * invalidateApprovalsForDraft) and the post needs approving again.
 */
async function editable(profile: Profile, key: string) {
  const parsed = parseKey(key);
  if (await decided(profile, key)) {
    // Only before it goes out: being published (or unconfirmed) can't be edited away
    const publication = parsed?.kind === "draft" ? await getActivePublicationForDraft(profile.id, parsed.id) : undefined;
    if (publication?.status !== "approved" && publication?.status !== "scheduled") return null;
  }
  if (parsed?.kind === "draft") {
    const draft = await getDraft(profile.id, parsed.id);
    if (!draft || draft.format !== "post") return null;
    return { kind: "draft" as const, id: parsed.id, text: draft.posts[0] ?? "", draft };
  }
  if (parsed?.kind === "opportunity") {
    const opportunity = await getOpportunityForProfile(profile.id, parsed.id);
    const reply = opportunity && !opportunity.contentRemovedAt ? await currentReply(profile.id, parsed.id) : undefined;
    if (!opportunity || !reply) return null;
    return { kind: "reply" as const, id: parsed.id, text: reply.content, reply, opportunity };
  }
  return null;
}

/** The first version is kept before anything changes it */
async function keepOriginal(profile: Profile, key: string, text: string) {
  if (!(await hasOriginal(profile.id, key))) await insertRevision({ profileId: profile.id, itemKey: key, kind: "original", text });
}

/** Autosave of a manual edit. The original stays in the version history. */
export async function saveText(profile: Profile, key: string, raw: string): Promise<InboxResult> {
  const text = textSchema.safeParse(raw);
  if (!text.success) return { ok: false, message: text.error.issues[0]?.message ?? "Check the text." };
  const target = await editable(profile, key);
  if (!target) return { ok: false, message: (await decided(profile, key)) ? DECIDED_MESSAGE : "This draft is gone." };
  if (target.text === text.data) return { ok: true };
  await keepOriginal(profile, key, target.text);
  if (target.kind === "draft") await updateDraft(profile.id, target.id, { posts: [text.data] });
  else await updateReplyContent(profile.id, target.reply.id, text.data);
  return { ok: true };
}

const QUICK_GUIDE: Record<QuickEdit, string> = {
  shorter: "Make it noticeably shorter. Keep the point and the details that matter.",
  natural: "Make it sound more natural, the way they'd actually say it. Same point.",
  hook: "Give it a stronger first line that makes the right people stop and read. Same point, no clickbait.",
  less_promo: "Make it less promotional: lead with what's useful, drop pitching and salesy words.",
};
const REGENERATE_GUIDE = "Write a different version: the same purpose and context, a different way in. Not a paraphrase of the current text.";

const REVISE_RULES = `${RULES}
You edit the CURRENT text given, never write about something else. Preserve its facts, numbers, links (URLs) and @mentions exactly unless the user explicitly asked to change them. Never add results, experiences, numbers, quotes or claims that aren't in the current text or their profile. Use a [placeholder] for anything only the user knows.`;

const REPLY_RULES = "It's a reply on X to the post given: talk to its author about their post. No hashtags, links or self-promotion unless the current text already has them.";

const revisionSchema = z.object({ text: z.string() });

export type ReviseRequest = { type: "quick"; edit: string } | { type: "custom"; instruction: string } | { type: "regenerate" };

const URL_OR_MENTION = /https?:\/\/\S+|@\w{1,15}/gi;

/** Links and @mentions the AI dropped: shown as a warning on the preview */
export function droppedReferences(before: string, after: string): string[] {
  const kept = new Set((after.match(URL_OR_MENTION) ?? []).map((m) => m.toLowerCase()));
  return [...new Set((before.match(URL_OR_MENTION) ?? []).filter((m) => !kept.has(m.toLowerCase())))];
}

/**
 * One AI edit or regeneration of the text on screen, saved as a preview:
 * nothing changes until the user picks "Use this". Writing budget, per-item
 * cap, daily cap and pacing are checked before the call.
 */
export async function reviseText(
  profile: Profile,
  key: string,
  request: ReviseRequest,
  rawCurrent: string,
  now = new Date(),
): Promise<InboxResult<{ revisionId: string; text: string; warning: string | null }>> {
  // Day 47.1: one paid revision per card at a time, across tabs and instances
  const lease = await acquireLease(profile.id, "inbox_revision", key, LEASE_SECONDS.revision);
  if (!lease) return { ok: false, message: BUSY_MESSAGE };
  try {
    return await reviseLeased(profile, key, request, rawCurrent, now, lease);
  } catch (error) {
    if (error instanceof AiLimitError) return { ok: false, message: error.message };
    throw error;
  } finally {
    await lease.release();
  }
}

async function reviseLeased(
  profile: Profile,
  key: string,
  request: ReviseRequest,
  rawCurrent: string,
  now: Date,
  lease: GenerationLease,
): Promise<InboxResult<{ revisionId: string; text: string; warning: string | null }>> {
  const current = textSchema.safeParse(rawCurrent);
  if (!current.success) return { ok: false, message: current.error.issues[0]?.message ?? "Check the text." };
  let instruction: string;
  let guide: string;
  if (request.type === "quick") {
    const edit = z.enum(QUICK_EDITS).safeParse(request.edit);
    if (!edit.success) return { ok: false, message: "Unknown edit." };
    instruction = edit.data;
    guide = QUICK_GUIDE[edit.data];
  } else if (request.type === "custom") {
    const text = z.string().trim().min(2, "Tell Scout what to change.").max(300, "Keep it under 300 characters.").safeParse(request.instruction);
    if (!text.success) return { ok: false, message: text.error.issues[0]?.message ?? "Check the instruction." };
    instruction = text.data;
    guide = `The user asked: "${text.data}". Change what they asked for and keep everything else.`;
  } else {
    instruction = "regenerate";
    guide = REGENERATE_GUIDE;
  }

  // Checked before any AI call: nothing is paid for a card that's decided or gone
  const target = await editable(profile, key);
  if (!target) return { ok: false, message: (await decided(profile, key)) ? DECIDED_MESSAGE : "This draft is gone." };
  const limits = effectiveLimits(profile.plan, profile.usageLimitOverrides);
  const stats = await revisionStats(profile.id, key, new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())));
  if (stats.forItem >= MAX_REVISIONS_PER_ITEM) return { ok: false, message: "That's enough versions of this one. Edit it yourself, or decline it." };
  if (stats.today >= limits.maxInboxRevisionsPerDay) return { ok: false, message: "You've used today's AI edits. Edit it yourself, or try again tomorrow." };
  if (stats.lastAt && now.getTime() - stats.lastAt.getTime() < MIN_SECONDS_BETWEEN_REVISIONS * 1000) return { ok: false, message: "One at a time. Try again in a few seconds." };
  if ((await getUsageBudget(profile, now)).remaining.replyUsd < REVISION_USD) return { ok: false, message: BUDGET_MESSAGES.replies };

  const prefs = await loadPreferences(profile);
  const learned = preferenceGuidance(prefs);
  const response = await getOpenAI(profile.id).responses.parse({
    model: AI_MODELS.reply,
    instructions: withUntrustedRule(`${REVISE_RULES}${target.kind === "reply" ? `\n${REPLY_RULES}` : ""}
${guide}
Return only the new text.${learned.length ? `\nLearned from this user's own choices:\n${learned.map((line) => `- ${line}`).join("\n")}` : ""}`),
    input: JSON.stringify({
      user: userContext(profile),
      kind: target.kind === "reply" ? "reply" : "post",
      replyingTo: target.kind === "reply" ? { author: target.opportunity.authorHandle, text: target.opportunity.content } : null,
      goal: target.kind === "draft" ? target.draft.goal : null,
      current: current.data,
    }),
    max_output_tokens: 1200,
    text: { format: zodTextFormat(revisionSchema, "inbox_revision") },
  });
  await recordAiUsage(
    target.kind === "reply"
      ? { profileId: profile.id, operation: "reply_generation", scoutRunId: target.opportunity.scoutRunId }
      : { profileId: profile.id, operation: "content_generation" },
    response,
  );
  const text = revisionSchema.safeParse(outputOrNull(response, "inbox_revision")).data?.text.trim().slice(0, MAX_POST_CHARS);
  if (!text) return { ok: false, message: "Couldn't write a new version this time. Try again." };
  await assertStillHeld(lease);
  await keepOriginal(profile, key, target.text);
  const revision = await insertRevision({
    profileId: profile.id,
    itemKey: key,
    kind: request.type === "regenerate" ? "regenerate" : "ai_edit",
    instruction,
    text,
    outcome: "pending",
  });
  await track("inbox_revision", { profileId: profile.id, props: { type: target.kind, edit: request.type === "quick" ? instruction : request.type } });
  const dropped = droppedReferences(current.data, text);
  return { ok: true, revisionId: revision.id, text, warning: dropped.length ? `This version leaves out ${dropped.join(", ")}.` : null };
}

/** "Use this" / "Keep original" on an AI preview; once per preview */
export async function decideRevision(profile: Profile, revisionId: string, accept: boolean): Promise<InboxResult<{ text: string | null; already?: boolean }>> {
  if (!z.uuid().safeParse(revisionId).success) return { ok: false, message: "Invalid request." };
  const pending = await getRevision(profile.id, revisionId);
  if (!pending) return { ok: false, message: "This version is gone." };
  const target = await editable(profile, pending.itemKey);
  if (!target) return { ok: false, message: "This draft is gone." };
  const resolved = await resolveRevision(profile.id, revisionId, accept ? "accepted" : "rejected");
  if (!resolved) return { ok: true, text: null, already: true };
  if (accept) {
    if (target.kind === "draft") await updateDraft(profile.id, target.id, { posts: [resolved.text] });
    else if (resolved.kind === "regenerate") {
      // A new AI draft (the previous one is kept as discarded), so reply learning reads it as Scout's, not the user's
      await saveReplyDrafts(target.id, [{ style: target.reply.variant, text: resolved.text }], null);
    } else await updateReplyContent(profile.id, target.reply.id, resolved.text);
  }
  return { ok: true, text: accept ? resolved.text : null };
}

// ---- Preparation --------------------------------------------------------------------

/** Automatic preparation runs only with this switched on (and the user opted in) */
export function autoPrepareAvailable(): boolean {
  return process.env.INBOX_AUTO_PREPARE_ENABLED === "true";
}

const OBJECTIVE_GOAL: Record<string, ContentGoal> = {
  find_customers: "generate_leads",
  generate_leads: "generate_leads",
  build_authority: "build_authority",
  grow_audience: "grow_audience",
  meaningful_engagement: "start_conversations",
};

/** Unreviewed Scout drafts (a decided one doesn't count) */
async function waitingDraftIds(profileId: string, now: Date): Promise<string[]> {
  const drafts = await preparedDrafts(profileId, now, INBOX_MAX_AGE_HOURS.post);
  const decided = new Set((await getDecisions(profileId, drafts.map((d) => `draft:${d.id}`))).filter((d) => d.decision !== "snoozed").map((d) => d.itemKey));
  return drafts.filter((d) => !decided.has(`draft:${d.id}`)).map((d) => d.id);
}

/** What automatic preparation counts as good enough; below it, Scout prepares less, not filler */
export const AUTO_QUALITY = {
  /** Replies: only for conversations this strong and this fresh */
  replyMinScore: 75,
  replyMaxAgeHours: 24,
  /** Posts: only from a growth-plan task, a saved trend, or a trend at least this relevant */
  trendMinRelevance: 60,
} as const;

/** Output caps for automatic calls: they bound each call's worst-case cost */
export const AUTO_OUTPUT_TOKENS = { post: 600, reply: 1200 } as const;

/**
 * Day 57: what a prepared post would be about (choosePostBasis over this
 * profile's stored plan tasks, trends, drafts and Brain). Database reads
 * only: no AI, no X. preparePost writes from it; the Daily Mission shows it
 * before the user asks, so both say the same thing.
 */
export async function postBasisFor(profile: Profile, now: Date, auto: boolean) {
  const local = await localNow(profile.id, now);
  const [prefs, tasks, trends, recentDrafts, strategy] = await Promise.all([
    loadPreferences(profile),
    strategyTasksDue(profile.id, local.date, local.date, 5),
    // Day 59.1: ranked with their lifecycle at `now` (the Trends page's reading)
    getTrendsForContent(profile.id, 20, now),
    recentDraftSources(profile.id, new Date(now.getTime() - 14 * 24 * HOUR)),
    getActiveStrategy(profile.id),
  ]);
  const brain = resolveScoutBrain(profile);
  const split = (text: string | null) => (text ?? "").split(",");
  const basis = choosePostBasis({
    auto,
    now,
    localDate: local.date,
    planTasks: tasks.filter(({ task: t }) => t.module === "studio").map(({ task: t }) => t.activity),
    trends,
    expertise: brain?.interests.expertise?.map((e) => e.area) ?? [],
    knownFor: brain?.goals.knownFor.map((k) => k.label) ?? split(profile.knownFor),
    chosenTopics: split(profile.topics),
    brainTopics: brain?.interests.topics.map((t) => t.label) ?? [],
    audience: brain?.goals.targetAudience.map((a) => a.label) ?? split(profile.targetAudience),
    usedTopics: new Set(recentDrafts.map((d) => d.topic?.toLowerCase()).filter((t): t is string => Boolean(t))),
    usedTrendIds: new Set(recentDrafts.map((d) => d.sourceTrendId).filter((t): t is string => Boolean(t))),
    avoidTopics: new Set(prefs.avoidTopics.map((t) => t.toLowerCase())),
    autoMinTrendRelevance: AUTO_QUALITY.trendMinRelevance,
  });
  return { basis, prefs, strategy };
}

/**
 * Prepares one post for review, from the writing budget (Content Studio's
 * generator). What it's about comes from choosePostBasis (Day 43): today's
 * growth-plan task, a recent trend, then (on request only) the user's
 * expertise, goals and own topics, with generic Brain topics as a labelled
 * last resort; with nothing, the user is asked to pick a topic. Never when a
 * prepared post is still waiting: no duplicate drafts, no pile-up. Automatic
 * runs (`auto`) take no personal-topic filler and go through the budget gate.
 */
export async function preparePost(
  profile: Profile,
  now = new Date(),
  auto?: AutoCallLimits,
): Promise<InboxResult<{ draftId: string; already?: boolean }>> {
  await archiveStalePreparedDrafts(profile.id, now, INBOX_MAX_AGE_HOURS.post);
  const [waiting] = await waitingDraftIds(profile.id, now);
  if (waiting) return { ok: true, draftId: waiting, already: true };

  const { basis, prefs, strategy } = await postBasisFor(profile, now, Boolean(auto));
  if (!basis.ok) return basis;
  const { topic, trendId, why } = basis;
  // Day 63: the structure the Daily Mission names before the click (on request only; the reason says which one was used)
  const [growthGoal, patterns] = await Promise.all([loadGrowthGoal(profile.id, { strategy: async () => strategy }), auto ? null : loadContentPatterns(profile, now)]);
  const structure = patterns?.guidance[0];

  // Day 63: a started Autopilot plan's goal is the user's explicit choice, so it comes before what Scout learned
  const planGoal = growthGoal?.source === "autopilot" ? OBJECTIVE_GOAL[growthGoal.kind] : undefined;
  let goal: ContentGoal = planGoal ?? (prefs.favoredGoal as ContentGoal | null) ?? OBJECTIVE_GOAL[strategy?.objective ?? ""] ?? "build_authority";
  if (prefs.lessPromotional && goal === "promote_product") goal = "build_authority";
  const result = await createDraft(
    profile,
    {
      goal,
      format: "post",
      tone: "conversational",
      length: prefs.shorter ? "short" : "medium",
      topic,
      trendId,
      idea: { hook: topic.slice(0, 280), description: "", format: "post", audience: "", why: structure ? `${why} Structure: ${structure.label}.` : why },
      pattern: structure?.key,
    },
    { origin: "scout", guidance: preferenceGuidance(prefs), auto },
  );
  if (!result.ok) return result;
  const draft = await getDraft(profile.id, result.draftId);
  if (draft) await keepOriginal(profile, `draft:${draft.id}`, draft.posts[0] ?? "");
  await track("inbox_prepared", { profileId: profile.id, props: { kind: "post", auto: Boolean(auto) } });
  return { ok: true, draftId: result.draftId };
}

export type PreparationResult = { posts: number; replies: number; skipped: string[] };

/** The plan's counting windows (shared with X publishing) */
export { windowStart } from "@/lib/billing/windows";

type StepOutcome = { status: "done" | "skipped"; entityId?: string | null; note?: string | null };
export type StepResult = "done" | "cap" | "refused" | "skipped" | "failed";

/**
 * One automatic generation under both limits. The item limit: a unique slot
 * in the plan's window. The money limit: the call's worst-case cost is
 * reserved in one conditional statement (never past the monthly cap, never
 * into the writing budget kept for the user) before the call, then settled
 * to the cost actually recorded. A slot that spent nothing is given back.
 */
async function autoStep(profile: Profile, kind: "post" | "reply", now: Date, run: (auto: AutoCallLimits) => Promise<StepOutcome>): Promise<StepResult> {
  const limits = effectiveLimits(profile.plan, profile.usageLimitOverrides);
  const max = kind === "post" ? limits.maxAutoPosts : limits.maxAutoReplySets;
  const slot = await claimPreparationSlot(profile.id, windowStart(limits.autoPrepareWindow, now), kind, max);
  if (!slot) return "cap";

  const month = windowStart("month", now);
  let reserved = 0;
  const gate = async (ceilingUsd: number | null) => {
    if (ceilingUsd === null) throw new AutoBudgetRefused("model has no price: its cost can't be bounded");
    const budget = await getUsageBudget(profile, now);
    if (budget.monthRemaining.replyUsd - ceilingUsd < limits.reservedManualWritingUsd) throw new AutoBudgetRefused("writing budget kept for you");
    if (!(await reserveAutoSpend(profile.id, month, ceilingUsd, limits.maxAutoPrepareUsdPerMonth))) throw new AutoBudgetRefused("monthly automatic limit");
    reserved = ceilingUsd;
  };

  const since = new Date(Date.now() - 1000);
  let outcome: StepOutcome | null = null;
  let refusal: string | null = null;
  let failure: string | null = null;
  try {
    outcome = await run({ maxOutputTokens: AUTO_OUTPUT_TOKENS[kind], gate });
  } catch (error) {
    if (error instanceof AutoBudgetRefused) refusal = error.message;
    else failure = error instanceof Error ? error.message.slice(0, 160) : "error";
  }
  const actual = reserved > 0 ? await aiCostForOperationsSince(profile.id, since, [kind === "post" ? "content_generation" : "reply_generation"]) : 0;
  if (reserved > 0) await settleAutoSpend(profile.id, month, actual - reserved);

  if (actual === 0 && (refusal || failure || outcome?.status !== "done")) {
    await releasePreparationSlot(slot.id);
    return refusal ? "refused" : failure ? "failed" : "skipped";
  }
  const status = failure ? "failed" : (outcome?.status ?? "failed");
  await finishPreparation(slot.id, { status, entityId: outcome?.entityId ?? null, note: failure ?? outcome?.note ?? null, costUsd: actual });
  return status;
}

/**
 * Automatic preparation for one profile (scheduler; opt-in, switched on).
 * Replies first, for the strongest fresh conversations only; then a post,
 * only from a real basis and only when none is waiting. Fewer items when
 * nothing is good enough: no filler.
 */
export async function prepareInbox(profile: Profile, now = new Date()): Promise<PreparationResult> {
  const result: PreparationResult = { posts: 0, replies: 0, skipped: [] };
  await archiveStalePreparedDrafts(profile.id, now, INBOX_MAX_AGE_HOURS.post);
  if (!autoPrepareAvailable() || !profile.autoPrepareEnabled) {
    result.skipped.push("off");
    return result;
  }
  const limits = effectiveLimits(profile.plan, profile.usageLimitOverrides);

  if (limits.maxAutoReplySets > 0) {
    const { items } = await loadInbox(profile, now);
    const strong = items.filter(
      (i) => i.type === "conversation" && i.score >= AUTO_QUALITY.replyMinScore && now.getTime() - Date.parse(i.at) <= AUTO_QUALITY.replyMaxAgeHours * HOUR,
    );
    if (strong.length === 0) result.skipped.push("no strong conversation");
    // Day 62.1: never automatically around Lead Scout's "don't engage" for the same post (the user can still write one)
    for (const item of strong) {
      const opportunityId = parseKey(item.key)!.id;
      if (item.hold) {
        result.skipped.push("reply: Lead Scout advises not engaging");
        continue;
      }
      const step = await autoStep(profile, "reply", now, async (auto) => {
        const reply = await writeReply(profile, opportunityId, auto);
        return reply.ok && !reply.already
          ? { status: "done", entityId: opportunityId }
          : { status: "skipped", entityId: opportunityId, note: reply.ok ? "already drafted" : reply.message.slice(0, 160) };
      });
      if (step === "done") result.replies++;
      else if (step !== "skipped") {
        result.skipped.push(`reply ${step}`);
        if (step === "cap" || step === "refused") break;
      }
    }
  }

  if ((await waitingDraftIds(profile.id, now)).length > 0) result.skipped.push("post waiting");
  else if (limits.maxAutoPosts > 0) {
    const step = await autoStep(profile, "post", now, async (auto) => {
      const post = await preparePost(profile, now, auto);
      return post.ok && !post.already ? { status: "done", entityId: post.draftId } : { status: "skipped", note: post.ok ? "already waiting" : post.message.slice(0, 160) };
    });
    if (step === "done") result.posts++;
    else result.skipped.push(`post ${step}`);
  }
  return result;
}

export const PREPARATION = {
  /** Profiles per scheduler tick */
  maxProfiles: 10,
  /**
   * A profile is looked at again after this: the 5-minute cron doesn't
   * re-run it every tick (and the caps hold even if it did)
   */
  spacingHours: 6,
};

/** Scheduler step: off unless INBOX_AUTO_PREPARE_ENABLED=true; one worker per profile */
export async function runInboxPreparation({ now = new Date(), timeBudgetMs = 60_000, maxProfiles = PREPARATION.maxProfiles } = {}) {
  if (!autoPrepareAvailable()) return { disabled: true as const, profiles: 0, posts: 0, replies: 0 };
  const started = Date.now();
  const totals = { profiles: 0, posts: 0, replies: 0 };
  for (const { id } of await profilesToPrepare(now, PREPARATION.spacingHours, maxProfiles)) {
    if (Date.now() - started > timeBudgetMs) break;
    if (!(await claimProfilePreparation(id, now, PREPARATION.spacingHours))) continue;
    const profile = await getProfileById(id);
    if (!profile) continue;
    totals.profiles++;
    try {
      const prepared = await prepareInbox(profile, now);
      totals.posts += prepared.posts;
      totals.replies += prepared.replies;
    } catch (error) {
      // Day 66b3: never the draft text a failed query carries
      console.error("Inbox preparation failed", id, safeErrorMessage(error));
    }
  }
  return totals;
}

/** For tests and the settings card */
export async function getItemDecision(profile: Profile, key: string) {
  return getDecision(profile.id, key);
}
