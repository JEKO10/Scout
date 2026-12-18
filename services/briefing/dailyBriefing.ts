import "server-only";

import { getBriefing, getOrCreateBriefing, publishedKeys, topUpBriefing } from "@/db/queries/briefings";
import { countDiscoveryTopics } from "@/db/queries/discovery";
import { getDecisions } from "@/db/queries/inbox";
import { getRecentScoutRuns } from "@/db/queries/scoutRuns";
import { getActiveStrategy } from "@/db/queries/strategy";
import { countActiveWatchlist } from "@/db/queries/watchlist";
import type { Profile } from "@/db/schema";
import { isMissingSchemaError, missingSchemaMessage } from "@/db/schemaErrors";
import {
  type BriefingEntry,
  briefingProgress,
  briefingSummary,
  describePriority,
  inLaneOrder,
  isActionable,
  LANE_LABEL,
  laneOf,
  MISSION_LANES,
  type MissionLane,
  priorityStatus,
  type PriorityView,
  scanLine,
  selectPriorities,
} from "@/lib/briefing/briefing";
import { guidanceLine } from "@/lib/content/patterns";
import { formatRelative } from "@/lib/format";
import type { InboxItem } from "@/lib/inbox/types";
import { getUsageBudget, writingBudgetSpent } from "@/services/billing/budget";
import { loadContentPatterns } from "@/services/content/patterns";
import { postBasisFor } from "@/services/inbox/inbox";
import { resolveScoutBrain } from "@/services/scout-brain/resolveBrain";
import { getXConnectionOverview } from "@/services/x/oauthConnection";

/** A real next step for a user without anything to review yet */
export type SetupStep =
  | { kind: "link"; label: string; detail: string; cta: string; href: string; external?: boolean }
  | { kind: "scan"; label: string; detail: string };

/**
 * Day 57: a mission lane with nothing to do today, and why, from stored
 * state only. The action is a link, a scan, or "Prepare a post" (the
 * existing button: the user's explicit request, from the writing budget).
 */
export type EmptyLane = {
  text: string;
  /** Stored evidence for the action, e.g. what a prepared post would be about */
  detail?: string;
  action?: { kind: "link"; href: string; cta: string } | { kind: "scan" } | { kind: "prepare" };
};

export type MissionLaneView = {
  /** "other": a priority kept from before Day 57 that has no lane (an automation reminder) */
  lane: MissionLane | "other";
  label: string;
  /** Today's priority in this lane (whatever its status), or null */
  priority: PriorityView | null;
  /** When there's no priority: what's missing and what the user can do */
  empty: EmptyLane | null;
};

export type DailyBriefing = {
  /** "plan": priorities to show; "setup": not enough set up to find any; "caught_up": nothing pending */
  state: "plan" | "setup" | "caught_up";
  summary: string;
  scan: string | null;
  /** In lane order (Day 57) */
  priorities: PriorityView[];
  /** Day 57: the four lanes of today's mission ("plan" state only; otherwise empty) */
  lanes: MissionLaneView[];
  progress: { reviewed: number; total: number };
  steps: SetupStep[];
  /** Caught up: whether a growth plan exists (link wording) and a scan can be started */
  hasStrategy: boolean;
  canScan: boolean;
};

type InboxForBriefing = {
  items: InboxItem[];
  summary: { parts: string[] };
  local: { tz: string; date: string; midnight: Date };
};

/**
 * Today's briefing, from what Home already loaded plus a few database
 * reads. No AI and no X call, whatever the user's budget. The day's
 * priorities are stored once per local day (only their keys); everything
 * else (status, progress, summary) is read fresh on every view.
 */
export async function loadDailyBriefing(profile: Profile, inbox: InboxForBriefing, now = new Date()): Promise<DailyBriefing> {
  const { items, local } = inbox;
  const [entries, runs] = await Promise.all([todaysEntries(profile.id, local.date, items), getRecentScoutRuns(profile.id, 5)]);
  const lastScan = runs.find((run) => run.status === "completed" && run.completedAt)?.completedAt ?? null;
  const scan = scanLine(lastScan, local.midnight, local.tz, formatRelative);

  const byKey = new Map(items.map((item) => [item.key, item]));
  const [decisionRows, published] = await Promise.all([getDecisions(profile.id, entries.map((e) => e.key)), publishedFor(profile.id, entries)]);
  const decisions = new Map(decisionRows.map((d) => [d.itemKey, d]));
  const priorities = inLaneOrder(entries).map((entry) => {
    const item = byKey.get(entry.key);
    const status = priorityStatus(entry, decisions.get(entry.key), Boolean(item), now, published.has(entry.key));
    // A card that left Home is described by its kind only: no stale text, no link
    return describePriority(entry, status === "pending" ? item : undefined, status);
  });
  const progress = briefingProgress(priorities.map((p) => p.status));
  const summary = briefingSummary(items, inbox.summary.parts, local.midnight);
  const base = { summary, scan, priorities, lanes: [] as MissionLaneView[], progress, steps: [], hasStrategy: false, canScan: false };
  if (priorities.length > 0) {
    const lanes = await missionLanes(profile, priorities, lastScan, now);
    return { ...base, lanes, state: "plan" };
  }

  // Nothing to prioritize: what's really missing, from stored state only
  const [activeAccounts, strategy, x] = await Promise.all([countActiveWatchlist(profile.id), getActiveStrategy(profile.id), getXConnectionOverview(profile)]);
  const steps: SetupStep[] = [];
  if (!resolveScoutBrain(profile)) {
    steps.push({ kind: "link", label: "Build your Scout Brain", detail: "Scout learns your voice and topics from your posts.", cta: "Open your Brain", href: "/dashboard/overview#brain-title" });
  }
  if (x.enabled && !x.connection) {
    steps.push({ kind: "link", label: "Connect your X account", detail: "So Scout can learn from your own posts.", cta: "Connect X", href: "/api/x/oauth/start", external: true });
  }
  if (activeAccounts === 0) {
    steps.push({ kind: "link", label: "Add accounts to watch", detail: "Scout finds conversations worth joining among them.", cta: "Add accounts", href: "/watchlist" });
  } else if (!lastScan) {
    steps.push({ kind: "scan", label: "Run your first scan", detail: "Scout reads recent posts from your watchlist and ranks them." });
  }
  const isNew = steps.length > 0;
  if (!strategy) {
    steps.push({ kind: "link", label: "Create your growth plan", detail: "A weekly plan Scout turns into daily tasks.", cta: "Create plan", href: "/strategy" });
  }
  return {
    ...base,
    state: isNew ? "setup" : "caught_up",
    steps: isNew ? steps.slice(0, 3) : [],
    hasStrategy: Boolean(strategy),
    canScan: activeAccounts > 0,
  };
}

/**
 * Day 57: one row per lane. A lane with a priority shows it; an empty lane
 * says what's missing, from stored state only (database reads, no AI, no
 * X), and offers the existing next step. Nothing here runs anything.
 */
async function missionLanes(profile: Profile, priorities: PriorityView[], lastScan: Date | null, now: Date): Promise<MissionLaneView[]> {
  // Day 57.1: every stored priority gets a row. A day kept from before Day 57
  // may hold two in one lane, or one without a lane: none is hidden, so the
  // rows and the progress count always agree.
  const byLane = new Map<MissionLane, PriorityView[]>();
  for (const p of priorities) {
    const lane = laneOf(p);
    if (lane) byLane.set(lane, [...(byLane.get(lane) ?? []), p]);
  }
  const empty = MISSION_LANES.filter((lane) => !byLane.has(lane));
  const need = (lane: MissionLane) => empty.includes(lane);
  const [activeAccounts, create, leadTopics, strategy] = await Promise.all([
    need("engage") ? countActiveWatchlist(profile.id) : 0,
    need("create") ? createLane(profile, now) : null,
    need("convert") ? countDiscoveryTopics(profile.id) : 0,
    need("improve") ? getActiveStrategy(profile.id) : null,
  ]);
  const emptyFor = (lane: MissionLane): EmptyLane => {
    switch (lane) {
      case "engage":
        if (activeAccounts === 0) return { text: "Add accounts to watch, so Scout can find conversations worth joining.", action: { kind: "link", href: "/watchlist", cta: "Add accounts" } };
        if (!lastScan) return { text: "Scout hasn't scanned your watchlist yet.", action: { kind: "scan" } };
        return { text: "No conversation worth joining right now. Scout shows one when a scan finds it." };
      case "create":
        return create!;
      case "convert":
        if (leadTopics === 0) return { text: "Lead Scout isn't set up: tell it what you offer to find people asking for it.", action: { kind: "link", href: "/leads", cta: "Set up Lead Scout" } };
        return { text: "No open high-intent lead right now. Scout only offers recent requests that aren't solved, and never a weak lead to fill the lane." };
      case "improve":
        if (!strategy) return { text: "No growth plan yet: Scout turns one into daily steps and experiments.", action: { kind: "link", href: "/strategy", cta: "Create a growth plan" } };
        return { text: "Nothing new from your growth plan today.", action: { kind: "link", href: "/strategy", cta: "Review your growth plan" } };
    }
  };
  const rows = MISSION_LANES.flatMap((lane): MissionLaneView[] => {
    const inLane = byLane.get(lane);
    if (!inLane) return [{ lane, label: LANE_LABEL[lane], priority: null, empty: emptyFor(lane) }];
    return inLane.map((priority) => ({ lane, label: LANE_LABEL[lane], priority, empty: null }));
  });
  const other = priorities.filter((p) => !laneOf(p)).map((priority) => ({ lane: "other" as const, label: "Other", priority, empty: null }));
  return [...rows, ...other];
}

/**
 * No post waiting: what one would be about (the same topic choice Home's
 * "Prepare a post" makes, database reads only) and whether the writing
 * budget still allows one. Preparing stays the user's click; nothing is
 * written here.
 */
async function createLane(profile: Profile, now: Date): Promise<EmptyLane> {
  const [{ basis }, budget] = await Promise.all([postBasisFor(profile, now, false), getUsageBudget(profile, now)]);
  if (!basis.ok) return { text: "Nothing prepared yet.", detail: basis.message, action: { kind: "link", href: "/studio", cta: "Open Content Studio" } };
  const spent = writingBudgetSpent(budget);
  // Day 60: a structure worth trying, only when the evidence supports one (explanation only: the lane's priority doesn't change).
  // Day 60.1: read only here, when there's a post to explain; a lane with a priority or no topic never gets this far
  const patterns = await loadContentPatterns(profile, now);
  const structure = patterns.guidance[0] ? ` Structure to try: ${guidanceLine(patterns.guidance[0])}.` : "";
  const detail = `Scout would write about "${basis.topic}". ${basis.why}${structure}`;
  if (spent) return { text: "This month's writing budget is used up, so Scout can't prepare a post.", detail, action: { kind: "link", href: "/studio", cta: "Write it yourself" } };
  return { text: "No post prepared yet.", detail, action: { kind: "prepare" } };
}

/**
 * The day's priority keys. Made once per user and local day; free slots
 * (a quiet morning, a scan at noon) are filled later, but a chosen priority
 * never moves or disappears, so progress means the same thing all day.
 * Without the daily_briefings table (migration pending) the picks are
 * computed per view and simply not remembered.
 */
async function todaysEntries(profileId: string, day: string, items: InboxItem[]): Promise<BriefingEntry[]> {
  const actionable = items.filter(isActionable);
  try {
    const row = await getBriefing(profileId, day);
    if (!row) return (await getOrCreateBriefing(profileId, day, selectPriorities(actionable))).items;
    const next = selectPriorities(actionable, row.items);
    if (next.length === row.items.length) return row.items;
    return (await topUpBriefing(profileId, day, row.items, next)).items;
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    console.error(missingSchemaMessage("Daily Briefing", "daily_briefings"));
    return selectPriorities(actionable);
  }
}

/** Posts among the priorities that X really published (publishing tables missing: none) */
async function publishedFor(profileId: string, entries: BriefingEntry[]): Promise<Set<string>> {
  const ids = (prefix: string) => entries.filter((e) => e.key.startsWith(prefix)).map((e) => e.key.slice(prefix.length));
  try {
    return await publishedKeys(profileId, ids("draft:"), ids("publication:"));
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    console.error(missingSchemaMessage("Daily Briefing publishing status", "x_publishing"));
    return new Set();
  }
}

