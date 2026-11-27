import "server-only";

import { getBriefing, getOrCreateBriefing, publishedKeys, topUpBriefing } from "@/db/queries/briefings";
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
  isActionable,
  priorityStatus,
  type PriorityView,
  scanLine,
  selectPriorities,
} from "@/lib/briefing/briefing";
import { formatRelative } from "@/lib/format";
import type { InboxItem } from "@/lib/inbox/types";
import { resolveScoutBrain } from "@/services/scout-brain/resolveBrain";
import { getXConnectionOverview } from "@/services/x/oauthConnection";

/** A real next step for a user without anything to review yet */
export type SetupStep =
  | { kind: "link"; label: string; detail: string; cta: string; href: string; external?: boolean }
  | { kind: "scan"; label: string; detail: string };

export type DailyBriefing = {
  /** "plan": priorities to show; "setup": not enough set up to find any; "caught_up": nothing pending */
  state: "plan" | "setup" | "caught_up";
  summary: string;
  scan: string | null;
  priorities: PriorityView[];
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
  const priorities = entries.map((entry) => {
    const item = byKey.get(entry.key);
    const status = priorityStatus(entry, decisions.get(entry.key), Boolean(item), now, published.has(entry.key));
    // A card that left Home is described by its kind only: no stale text, no link
    return describePriority(entry, status === "pending" ? item : undefined, status);
  });
  const progress = briefingProgress(priorities.map((p) => p.status));
  const summary = briefingSummary(items, inbox.summary.parts, local.midnight);
  const base = { summary, scan, priorities, progress, steps: [], hasStrategy: false, canScan: false };
  if (priorities.length > 0) return { ...base, state: "plan" };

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

