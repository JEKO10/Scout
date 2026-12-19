// Day 49 Daily Briefing, Day 57 Daily Mission: today's priorities, picked
// from the Home inbox items (already ordered by lib/inbox/assemble). Pure and
// deterministic: no AI, no X, nothing new is invented. The inbox stays the
// source of truth for decisions; a priority is a pointer to one of its cards.

import type { InboxDecision, InboxItem, InboxItemType } from "@/lib/inbox/types";

export type BriefingEntry = { key: string; type: InboxItemType };

// ---- Day 57: the mission's lanes ----------------------------------------------------

/** One priority per lane, in this order */
export const MISSION_LANES = ["engage", "create", "convert", "improve"] as const;
export type MissionLane = (typeof MISSION_LANES)[number];

/** At most one priority per lane a day. Fewer when fewer real items exist. */
export const BRIEFING_SIZE = MISSION_LANES.length;

export const LANE_LABEL: Record<MissionLane, string> = {
  engage: "Engage",
  create: "Create",
  convert: "Convert",
  improve: "Improve",
};

/**
 * The lane of an inbox card, from its stored type and key alone (a priority
 * whose card left Home still has one). Conversations and replies engage;
 * posts create; leads and CRM follow-ups convert; growth-plan experiments
 * and tasks improve. Automation reminders belong to none: they stay on Home
 * but never take a mission slot.
 */
export function laneOf(entry: BriefingEntry): MissionLane | null {
  switch (entry.type) {
    case "reply":
    case "conversation":
      return "engage";
    case "post":
    case "publish":
      return "create";
    case "lead":
      return "convert";
    case "recommendation":
      return "improve";
    case "reminder":
      return entry.key.startsWith("followup:") ? "convert" : entry.key.startsWith("task:") ? "improve" : null;
  }
}

/**
 * A card the user can act on right now. A post that's scheduled, being
 * published or that X didn't confirm needs nothing from the user today.
 */
export function isActionable(item: Pick<InboxItem, "type" | "publication" | "hold">): boolean {
  // Day 63: shown on Home with a caution, never recommended
  if (item.hold) return false;
  if (item.type !== "publish") return true;
  const status = item.publication?.status;
  return status === "approved" || status === "failed";
}

/**
 * Today's mission: the entries already chosen today stay, in their order (a
 * baseline never reshuffles or shrinks), and each lane no entry covers yet
 * takes the first actionable card of that lane in the inbox order. One per
 * lane: a lane whose priority was decided isn't refilled the same day, and
 * an empty lane stays empty rather than borrowing another kind of work.
 */
export function selectPriorities(items: InboxItem[], kept: BriefingEntry[] = []): BriefingEntry[] {
  const chosen = [...kept];
  const taken = new Set(chosen.map((e) => e.key));
  const covered = new Set(chosen.map(laneOf));
  for (const lane of MISSION_LANES) {
    if (covered.has(lane)) continue;
    const item = items.find((i) => isActionable(i) && !taken.has(i.key) && laneOf(i) === lane);
    if (!item) continue;
    chosen.push({ key: item.key, type: item.type });
    taken.add(item.key);
    covered.add(lane);
  }
  return chosen;
}

/** For display: lane order, then the order chosen (so a lane filled later never moves another) */
export function inLaneOrder<T extends BriefingEntry>(entries: T[]): T[] {
  const rank = (e: T) => {
    const lane = laneOf(e);
    return lane ? MISSION_LANES.indexOf(lane) : MISSION_LANES.length;
  };
  return entries.map((e, i) => ({ e, i })).sort((a, b) => rank(a.e) - rank(b.e) || a.i - b.i).map(({ e }) => e);
}

// ---- Status & progress -----------------------------------------------------------

/**
 * Where a priority stands, from stored state only:
 * - a final decision on its inbox card (approved, declined, saved, dismissed, done, started);
 * - "snoozed": moved to tomorrow (not reviewed);
 * - "pending": its card is on Home, undecided;
 * - "gone": no decision and no card any more (expired, deleted, handled elsewhere);
 * - "published": X confirmed the post (from the publication record, never inferred from an approval).
 * Reviewed ≠ approved ≠ published: each is its own stored fact.
 */
export type PriorityStatus = Exclude<InboxDecision, "accepted"> | "started" | "pending" | "gone" | "published";

/** Reviewed = a final decision. Opening a page, editing or snoozing isn't one. */
export const REVIEWED: ReadonlySet<PriorityStatus> = new Set(["approved", "published", "declined", "saved", "dismissed", "done", "started"]);

export const STATUS_LABEL: Record<PriorityStatus, string> = {
  pending: "Waiting for you",
  // Approving is a decision, not a post: nothing reaches X without another step
  approved: "Approved by you",
  // Only when X confirmed it: the publication record says "published"
  published: "Published on X",
  declined: "Declined",
  saved: "Saved",
  dismissed: "Dismissed",
  done: "Marked done",
  started: "Experiment started",
  snoozed: "Moved to tomorrow",
  gone: "No longer available",
};

/** Day 63: a pick that left without a decision stays in today's mission, and says so */
export const GONE_NOTE = "Picked earlier today, but it has expired, was removed or was handled elsewhere. There's nothing to do here.";

export function priorityStatus(
  entry: BriefingEntry,
  decision: { decision: InboxDecision; snoozedUntil: Date | null } | undefined,
  onHome: boolean,
  now: Date,
  /** The post's publication record says X published it */
  published = false,
): PriorityStatus {
  if (published) return "published";
  if (decision) {
    if (decision.decision === "snoozed") {
      if (decision.snoozedUntil && decision.snoozedUntil > now) return "snoozed";
    } else return decision.decision === "accepted" ? "started" : decision.decision;
  }
  return onHome ? "pending" : "gone";
}

/** "1 of 3 reviewed": what's gone without a decision isn't counted either way */
export function briefingProgress(statuses: PriorityStatus[]): { reviewed: number; total: number } {
  const counted = statuses.filter((s) => s !== "gone");
  return { reviewed: counted.filter((s) => REVIEWED.has(s)).length, total: counted.length };
}

// ---- Words ---------------------------------------------------------------------------

const short = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

const handle = (item: InboxItem) => (item.context?.author ? `@${item.context.author.replace(/^@/, "")}` : null);

/** The card's next step, as the inbox card names it. Every one points at the card on Home. */
export const ACTION_LABEL: Record<InboxItemType, string> = {
  reply: "Review reply",
  conversation: "View conversation",
  lead: "Review lead",
  post: "Review post",
  publish: "Review post",
  reminder: "Open reminder",
  recommendation: "Review idea",
};

/** Generic names for a priority whose card has left Home (its content isn't stored here) */
export const TYPE_NAME: Record<InboxItemType, string> = {
  reply: "Prepared reply",
  conversation: "Conversation",
  lead: "Possible customer",
  post: "Post draft",
  publish: "Approved post",
  reminder: "Reminder",
  recommendation: "Growth idea",
};

export type PriorityView = {
  key: string;
  type: InboxItemType;
  title: string;
  /** What it's about: the post, the draft or the reminder, shortened */
  context: string | null;
  /** The stored reason (scoring, growth plan, the user's own note) */
  why: string | null;
  /** Why it's in today's top three, from stored facts (score, age, readiness) */
  selected: string;
  /** Up to two stored facts behind it, plus when */
  source: string[];
  status: PriorityStatus;
};

/** How a lead's first signal starts (lib/inbox/assemble), followed by the kind of signal when Lead Scout recorded one */
export const HIGH_INTENT = "Scout rated the buying intent high";

/** One priority, described from the inbox item and nothing else */
export function describePriority(entry: BriefingEntry, item: InboxItem | undefined, status: PriorityStatus): PriorityView {
  if (!item) {
    return { key: entry.key, type: entry.type, title: TYPE_NAME[entry.type], context: null, why: null, selected: "", source: [], status };
  }
  const who = handle(item);
  const urgent = item.rank === 1;
  const title =
    item.type === "reply"
      ? who
        ? `Reply to ${who}`
        : "Review a prepared reply"
      : item.type === "conversation"
        ? who
          ? `Join ${who}'s conversation`
          : "Join this conversation"
        : item.type === "lead"
          ? who
            ? `Possible customer: ${who}`
            : "Review a possible customer"
          : item.type === "post"
            ? "Review your next post"
            : item.type === "publish"
              ? item.publication?.status === "failed"
                ? "Your approved post didn't publish"
                : "Your approved post is waiting"
              : item.type === "recommendation"
                ? (item.headline ?? "Try a growth experiment")
                : item.text;
  // Day 63: the recorded signal is the fuller version of the same fact, so it's said once
  const intent = item.type === "lead" ? item.signals?.find((s) => s.startsWith(HIGH_INTENT)) : undefined;
  const selected = urgent
    ? "Posted in the last 12 hours and scored 80+ for your Scout Brain."
    : {
        reply: "A reply is already written; it only needs your decision.",
        conversation: "Scored relevant to your Scout Brain. No reply is written yet.",
        lead: `${intent ?? HIGH_INTENT}.`,
        post: "Scout prepared this draft; it's waiting for your review.",
        publish: "You approved it; it hasn't been published yet.",
        reminder: item.key.startsWith("followup:")
          ? "A follow-up you set is due."
          : item.key.startsWith("task:")
            ? "Scheduled for today in your growth plan."
            : "Due from your automations.",
        recommendation: "Proposed by your growth plan.",
      }[item.type];
  const context =
    item.type === "reminder" ? (item.why === "Due now." ? null : short(item.why, 140)) : short(item.context?.text ?? item.text, 140);
  const why = item.type === "reminder" ? null : short(item.why, 160);
  // Facts behind it that "selected" doesn't already say
  const repeated = new Set([...(intent ? [intent] : []), ...(urgent ? ["Strong match for your Scout Brain"] : [])]);
  const source = [...(item.signals ?? []).filter((s) => !repeated.has(s) && s !== item.hold), item.meta].filter((s): s is string => Boolean(s)).slice(0, 2);
  return { key: entry.key, type: entry.type, title: short(title, 90), context, why, selected, source, status };
}

/** The inbox card's anchor on Home (a key is "draft:<uuid>", "task:<uuid>:<day>"…) */
export function cardAnchor(key: string): string {
  return `card-${key.replace(/[^a-z0-9-]/gi, "-")}`;
}

// ---- Summary -------------------------------------------------------------------------

const list = (parts: string[]) => (parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);

/**
 * One sentence from counts: what's on Home, and how much of it is new
 * since the user's local midnight versus waiting from earlier days. Never
 * says Scout searched today: that's the scan line's job, from the run record.
 */
export function briefingSummary(items: Pick<InboxItem, "foundAt">[], parts: string[], midnight: Date): string {
  if (items.length === 0 || parts.length === 0) return "";
  const fresh = items.filter((i) => i.foundAt && new Date(i.foundAt) >= midnight).length;
  const what = list(parts);
  if (fresh === 0) return `Waiting from earlier: ${what}.`;
  if (fresh === items.length) return `New today: ${what}.`;
  return `On Home: ${what}. ${fresh} of ${items.length} ${items.length === 1 ? "is" : "are"} new today.`;
}

/** When Scout last scanned, from the stored run: "today at 9:14" only if it really was today */
export function scanLine(lastCompletedAt: Date | null, midnight: Date, tz: string, relative: (d: Date) => string): string | null {
  if (!lastCompletedAt) return null;
  if (lastCompletedAt >= midnight) {
    const time = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit", timeZone: tz }).format(lastCompletedAt);
    return `Scout last scanned your watchlist today at ${time}.`;
  }
  return `Scout last scanned your watchlist ${relative(lastCompletedAt)}.`;
}
