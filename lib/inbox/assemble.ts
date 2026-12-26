// Day 38: turns stored Scout data into the Inbox, deterministically. Pure:
// the service loads the rows, this decides what shows, in what order, once.

import { assessmentOf, type CustomerFit, customerFit, SIGNAL_LABEL } from "@/lib/leads/intent";
import type { LeadScoreBreakdown } from "@/lib/leads/types";
import { liveScore } from "@/lib/opportunities/radar";
import type { OpportunityScoreBreakdown } from "@/lib/scout/types";

import { POINTS } from "./learning";
import { INBOX_CAPS, type InboxCaps, type InboxItem, type InboxPreferences, type InboxSummary, URGENT } from "./types";

/**
 * Day 63: what's known about a conversation whose post is also a lead:
 * - "dismissed": the user said this person isn't a fit;
 * - "in_crm": saved or worked on in the CRM;
 * - "leave_alone": Lead Scout read it as solved, or not wanting suggestions.
 */
export type ConversationLeadState = "dismissed" | "in_crm" | "leave_alone";

/** Names no feature: the hold also stays, on purpose, while Lead Scout is off */
export const LEAVE_ALONE_HOLD = "Better left alone: they solved it or don't want suggestions.";
export const WEAK_FIT_HOLD = "Weak fit: they're asking for something, but it doesn't match what you offer well.";

/** A lead's fit, only when its parts were recorded (older rows may lack them: unknown isn't weak) */
export function recordedFit(b: LeadScoreBreakdown | undefined): CustomerFit | undefined {
  return b && Number.isFinite(b.icpFit) && Number.isFinite(b.problemFit) ? customerFit(b) : undefined;
}

export type InboxSources = {
  conversations: {
    id: string;
    authorHandle: string | null;
    content: string;
    postUrl: string | null;
    platformPostId: string;
    score: number | null;
    /** Day 58: the scoring's parts, so the freshness part can be recomputed for now (Radar) */
    scoreBreakdown?: OpportunityScoreBreakdown | null;
    topic: string | null;
    reason: string | null;
    postedAt: Date | null;
    createdAt: Date;
    /** The first live reply draft, if one exists */
    reply: { id: string; content: string } | null;
    /** Day 63: what Lead Scout or the user already concluded about this same post */
    leadState?: ConversationLeadState;
  }[];
  leads: {
    id: string;
    authorHandle: string;
    content: string;
    postUrl: string;
    platformPostId: string;
    opportunityId: string | null;
    score: number;
    reason: string;
    createdAt: Date;
    /** Day 50: the Discovery topic it came from (its segment), for learned lead preferences */
    segment?: string | null;
    /** Day 62: Lead Scout's assessment lives in the stored breakdown (absent before Day 62) */
    scoreBreakdown?: LeadScoreBreakdown;
  }[];
  posts: { id: string; text: string; why: string; topic: string | null; createdAt: Date }[];
  reminders: {
    key: string;
    /** The entity it reminds about (lead, task…): a duplicate of another reminder or card is dropped */
    entityId: string;
    title: string;
    body: string | null;
    href: string;
    at: Date;
    /** A growth-plan task asking for work Scout prepares itself (see taskNeeds) */
    needs?: ("post" | "reply")[];
  }[];
  recommendations: { key: string; title: string; text: string; why: string; at: Date; steps?: string[] }[];
};

const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/**
 * Day 44 order, lowest first: what's time-sensitive, then what's ready for a
 * decision (a prepared reply, a post, an approved post waiting to go out),
 * then what still needs preparing, then the rest. Within a bucket: the
 * stored score (scoring's relevance to the Brain and goals), then newer,
 * then the key, so the order is the same on every refresh.
 */
export const RANK = {
  urgent: 1,
  lead: 2,
  reply: 3,
  publish: 3,
  post: 4,
  conversation: 5,
  reminder: 6,
  scheduled: 6,
  recommendation: 7,
} as const;

/** The Inbox order (assembled cards and publishing cards alike) */
export function compareItems(a: Pick<InboxItem, "rank" | "score" | "at" | "key">, b: Pick<InboxItem, "rank" | "score" | "at" | "key">): number {
  return a.rank - b.rank || b.score - a.score || b.at.localeCompare(a.at) || a.key.localeCompare(b.key);
}

/** A strong match by the stored score (never shown as a prediction) */
const STRONG_SCORE = 80;

/**
 * Why a conversation is on Home, in short facts Scout has stored: its topic
 * is one of the user's core topics (Brain topics or expertise), the scoring
 * rated it a strong match, a topic the user kept declining. Nothing else.
 */
export function conversationSignals(
  c: { topic: string | null; score: number | null },
  coreTopics: ReadonlySet<string>,
  avoided: boolean,
  /** Day 50: the user keeps approving this topic */
  favored = false,
): string[] {
  const signals: string[] = [];
  const topic = c.topic?.trim();
  if (topic && coreTopics.has(topic.toLowerCase())) signals.push(`One of your core topics: ${topic}`);
  if ((c.score ?? 0) >= STRONG_SCORE && !avoided) signals.push("Strong match for your Scout Brain");
  if (avoided) signals.push("Shown lower: you declined this topic before");
  if (favored) signals.push("Shown higher: you often approve this topic");
  return signals.slice(0, 2);
}

/** Of the conversations on Home, at most this many may owe their place to a learned favorite topic */
export const MAX_FAVORED_CONVERSATIONS = 2;

/**
 * Builds the cards: one per underlying event (a lead and the opportunity
 * behind it are one card; a reminder about an entity already on screen is
 * dropped), hidden when decided (or snoozed), capped per type, ordered.
 */
export function assembleInbox(
  sources: InboxSources,
  hidden: Set<string>,
  /** Day 50: learned nudges (bounded). Missing points for an avoided topic: the consistent penalty. */
  prefs: Pick<InboxPreferences, "avoidTopics"> & Partial<Pick<InboxPreferences, "topicPoints" | "segmentPoints">>,
  now: Date,
  /** Work of that kind the user already approved today: its reminder is done in spirit */
  handledToday: ReadonlySet<"post" | "reply"> = new Set(),
  /** Day 44: the user's Brain topics and expertise, lowercased, for "why" */
  coreTopics: ReadonlySet<string> = new Set(),
  /** Day 52: Autopilot reads a wider selection in the same order; Home always uses INBOX_CAPS */
  caps: InboxCaps = INBOX_CAPS,
): InboxItem[] {
  const items: InboxItem[] = [];
  const shownEntities = new Set<string>();
  const avoid = new Set(prefs.avoidTopics.map((topic) => topic.toLowerCase()));
  const topicPoints = (topic: string | null) => {
    const key = topic?.trim().toLowerCase();
    if (!key) return 0;
    return prefs.topicPoints?.[key] ?? (avoid.has(key) ? POINTS.avoidedTopic.consistent : 0);
  };
  const segmentPoints = (segment: string | null | undefined) => (segment ? (prefs.segmentPoints?.[segment.trim().toLowerCase()] ?? 0) : 0);

  // Leads first: a lead and its conversation are the same event. Day 50: learned segment nudges reorder, bounded.
  // Day 63: a weak fit never takes a slot from a lead that fits, however strong its intent
  const weak = (l: InboxSources["leads"][number]) => recordedFit(l.scoreBreakdown) === "weak";
  const leads = [...sources.leads].sort(
    (a, b) => Number(weak(a)) - Number(weak(b)) || b.score + segmentPoints(b.segment) - (a.score + segmentPoints(a.segment)) || b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id),
  );
  const leadPosts = new Set<string>();
  for (const lead of leads) {
    const key = `lead:${lead.id}`;
    if (hidden.has(key)) continue;
    if (lead.opportunityId && hidden.has(`opportunity:${lead.opportunityId}`)) continue;
    if (items.filter((i) => i.type === "lead").length >= caps.leads) break;
    leadPosts.add(lead.platformPostId);
    if (lead.opportunityId) leadPosts.add(`opportunity:${lead.opportunityId}`);
    shownEntities.add(lead.id);
    if (lead.opportunityId) shownEntities.add(lead.opportunityId);
    const fit = recordedFit(lead.scoreBreakdown);
    items.push({
      key,
      type: "lead",
      // Day 63: high intent alone doesn't put a weak fit at the top of Home
      rank: fit === "weak" ? RANK.reminder : RANK.lead,
      // Day 50: the order Home shows (bounded nudge); the stored lead score never changes
      score: lead.score + segmentPoints(lead.segment),
      at: lead.createdAt.toISOString(),
      foundAt: lead.createdAt.toISOString(),
      label: "Possible customer",
      text: lead.content,
      why: short(lead.reason, 160),
      signals: [
        // Day 62: what kind of signal, when Lead Scout recorded one
        (() => {
          const a = lead.scoreBreakdown ? assessmentOf({ scoreBreakdown: lead.scoreBreakdown }) : null;
          return a ? `Scout rated the buying intent high: ${SIGNAL_LABEL[a.signal].toLowerCase()}` : "Scout rated the buying intent high";
        })(),
        ...(segmentPoints(lead.segment) > 0
          ? [`Shown higher: you often save leads from "${lead.segment}"`]
          : segmentPoints(lead.segment) < 0
            ? [`Shown lower: you marked leads from "${lead.segment}" not a fit`]
            : []),
        ...(fit === "weak" ? [WEAK_FIT_HOLD] : []),
      ],
      ...(fit ? { fit } : {}),
      ...(fit === "weak" ? { hold: WEAK_FIT_HOLD } : {}),
      context: { author: lead.authorHandle, text: lead.content, url: lead.postUrl },
      href: `/crm/${lead.id}`,
      externalUrl: lead.postUrl,
    });
  }

  // Conversations: the best fresh ones; learned topics nudge the order (bounded), the stored score stays.
  // Day 58: "best" is the Radar's live score (freshness recomputed for now), not the score at scan time
  type RankedConversation = { id: string; adjusted: number; createdAt: Date; leadState?: ConversationLeadState };
  // Day 63: one Lead Scout advises leaving alone never takes a slot from one worth joining
  const held = (c: RankedConversation) => Number(c.leadState === "leave_alone");
  const byLive = (a: RankedConversation, b: RankedConversation) => held(a) - held(b) || b.adjusted - a.adjusted || b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id);
  const ranked = sources.conversations
    .filter((c) => !hidden.has(`opportunity:${c.id}`) && !leadPosts.has(c.platformPostId) && !leadPosts.has(`opportunity:${c.id}`))
    // Day 63: a dismissed person doesn't come back as a conversation, and work in the CRM isn't offered twice (a reply already written stays)
    .filter((c) => c.leadState !== "dismissed" && !(c.leadState === "in_crm" && !c.reply))
    .map((c) => {
      const points = topicPoints(c.topic);
      const live = liveScore(c, now);
      return { ...c, live, avoided: points < 0, favored: points > 0, adjusted: live + points };
    })
    .sort(byLive);
  // Day 50: variety. A learned favorite fills at most two of the slots while other good conversations wait
  const conversations: typeof ranked = [];
  for (const pass of [MAX_FAVORED_CONVERSATIONS, Infinity]) {
    for (const c of ranked) {
      if (conversations.length >= caps.conversations || conversations.includes(c)) continue;
      if (c.favored && conversations.filter((x) => x.favored).length >= pass) continue;
      conversations.push(c);
    }
  }
  conversations.sort(byLive);
  let replies = 0;
  for (const c of conversations) {
    const ageHours = (now.getTime() - (c.postedAt ?? c.createdAt).getTime()) / 3_600_000;
    const hold = c.leadState === "leave_alone" ? LEAVE_ALONE_HOLD : null;
    const urgent = !hold && c.live >= URGENT.score && ageHours <= URGENT.hours;
    const withReply = c.reply && replies < caps.replies;
    if (withReply) replies++;
    shownEntities.add(c.id);
    const base = {
      key: `opportunity:${c.id}`,
      score: c.adjusted,
      // The conversation's own age, not when Scout found it
      at: (c.postedAt ?? c.createdAt).toISOString(),
      foundAt: c.createdAt.toISOString(),
      context: { author: c.authorHandle, text: c.content, url: c.postUrl },
      href: `/opportunities/${c.id}`,
      externalUrl: c.postUrl,
      replyToPostId: c.platformPostId,
      signals: hold ? [hold] : conversationSignals(c, coreTopics, c.avoided, c.favored),
      topic: c.topic,
      coreTopic: Boolean(c.topic && coreTopics.has(c.topic.trim().toLowerCase())),
      ...(hold ? { hold } : {}),
    };
    // Why it matters: the scoring's own stored reason, never a prediction
    const reason = short(c.reason ?? "It fits what you talk about.", 160);
    items.push(
      withReply
        ? {
            ...base,
            type: "reply",
            rank: urgent ? RANK.urgent : RANK.reply,
            label: "Reply ready",
            text: c.reply!.content,
            why: reason,
          }
        : {
            ...base,
            type: "conversation",
            rank: urgent ? RANK.urgent : RANK.conversation,
            label: hold ? "Conversation" : urgent ? "Join now" : "Worth joining",
            text: c.content,
            why: reason,
          },
    );
  }

  const posts = sources.posts.filter((p) => !hidden.has(`draft:${p.id}`)).slice(0, caps.posts);
  for (const post of posts) {
    items.push({
      key: `draft:${post.id}`,
      type: "post",
      rank: RANK.post,
      score: 0,
      at: post.createdAt.toISOString(),
      foundAt: post.createdAt.toISOString(),
      label: "Post ready",
      text: post.text,
      why: post.why,
      href: `/studio/${post.id}`,
      topic: post.topic,
    });
  }

  // A reminder to do work Scout already prepared (or the user approved today) is replaced by that work
  const ready = {
    post: items.some((i) => i.type === "post") || handledToday.has("post"),
    reply: items.some((i) => i.type === "reply") || handledToday.has("reply"),
  };
  // A reply can only be prepared for a conversation that's on Home
  const canPrepare = { post: true, reply: items.some((i) => i.type === "conversation") };
  let reminders = 0;
  for (const reminder of sources.reminders) {
    if (hidden.has(reminder.key) || shownEntities.has(reminder.entityId)) continue;
    const missing = (reminder.needs ?? []).filter((need) => !ready[need]);
    if (reminder.needs?.length && missing.length === 0) continue;
    const prepare = missing.filter((need) => canPrepare[need]);
    if (reminders >= caps.reminders) break;
    reminders++;
    shownEntities.add(reminder.entityId);
    items.push({
      key: reminder.key,
      type: "reminder",
      rank: RANK.reminder,
      score: 0,
      at: reminder.at.toISOString(),
      label: "Reminder",
      text: reminder.title,
      why: reminder.body ? short(reminder.body, 200) : "Due now.",
      href: reminder.href,
      // Honest: nothing is prepared yet, so offer to prepare it (one click, writing budget)
      ...(prepare.length ? { prepare } : {}),
    });
  }

  for (const rec of sources.recommendations.filter((r) => !hidden.has(r.key)).slice(0, caps.recommendations)) {
    items.push({
      key: rec.key,
      type: "recommendation",
      rank: RANK.recommendation,
      score: 0,
      at: rec.at.toISOString(),
      label: "Try this",
      headline: rec.title,
      text: rec.text,
      why: rec.why,
      steps: rec.steps,
      href: "/strategy",
    });
  }

  return items.sort(compareItems);
}

/**
 * What a growth-plan task asks for that Scout can prepare: a post ("1
 * baseline post", "a short post", a thread) and/or a reply ("1 reply",
 * "join conversations"). Read from its module and words, deterministically.
 * "Reply to two posts" asks for replies, not a post.
 */
export function taskNeeds(module: string | null | undefined, text: string): ("post" | "reply")[] {
  const t = text.toLowerCase();
  const needs = new Set<"post" | "reply">();
  if (module === "studio") needs.add("post");
  if (module === "opportunities") needs.add("reply");
  if (/\brepl(?:y|ies)\b|\bconversations?\b/.test(t)) needs.add("reply");
  if (/(?<!\bto\s)\b(?:\d+|one|two|three|a|an|your)\s+(?:[a-z-]+\s+)?posts?\b|\bthreads?\b/.test(t)) needs.add("post");
  return [...needs];
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "2 conversations worth joining · 1 post ready for review": counted, no AI */
export function summarizeInbox(items: InboxItem[]): InboxSummary {
  const count = (...types: InboxItem["type"][]) => items.filter((i) => types.includes(i.type)).length;
  const parts = [
    count("reply") && plural(count("reply"), "reply ready", "replies ready"),
    count("conversation") && plural(count("conversation"), "conversation worth joining", "conversations worth joining"),
    count("lead") && plural(count("lead"), "possible customer", "possible customers"),
    count("post") && plural(count("post"), "post ready for review", "posts ready for review"),
    count("reminder") && plural(count("reminder"), "reminder", "reminders"),
    count("recommendation") && plural(count("recommendation"), "idea to try", "ideas to try"),
  ].filter((part): part is string => Boolean(part));
  return { total: items.length, parts };
}

/** Good morning / afternoon / evening, by the user's local hour */
export function greeting(localTime: string): string {
  const hour = Number(localTime.slice(0, 2));
  return hour < 5 ? "Good evening" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}
