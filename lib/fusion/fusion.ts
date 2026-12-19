// Day 63 Intelligence Fusion: how what Scout already knows (leads,
// conversations, trends, competitor gaps, patterns, experiments) comes
// together in one recommendation per lane of the Daily Mission. Pure and
// deterministic: no AI, no X, no database, nothing stored.
//
// Three rules hold everywhere here:
// - No combined score. Intent, fit, timing and trend momentum stay separate
//   facts; the Home order (lib/inbox/assemble) is only refined within a rank.
// - One post is one piece of evidence. A conversation inside a trend isn't
//   counted again as that trend's support, and a trend backs one lane a day.
// - Missing evidence is said or left out, never filled in. Nothing here is a
//   chance, a forecast or a promise of a result.

import { AUTOPILOT_GOALS, type AutopilotGoal, type AutopilotPlanStatus, type AutopilotTemplate, GOAL_LABEL } from "@/lib/autopilot/types";
import { laneOf, type MissionLane } from "@/lib/briefing/briefing";
import type { InboxItem } from "@/lib/inbox/types";
import { CUSTOMER_FIT_LABEL, UNKNOWN_NOTE } from "@/lib/leads/intent";
import { OBJECTIVE_LABEL, type StrategyObjective } from "@/lib/strategy/types";
import { normalizeLabel } from "@/lib/trends/detect";
import { LIFECYCLE_LABEL, PROMOTABLE, type TrendLifecycle } from "@/lib/trends/lifecycle";

// ---- The goal -------------------------------------------------------------------------

export type GoalKind = Exclude<AutopilotGoal, "custom"> | "meaningful_engagement";

export type GrowthGoal = {
  kind: GoalKind;
  /** As the user chose or wrote it */
  label: string;
  /** Where the user set it */
  source: "autopilot" | "strategy";
  /** Brain topics the user's own custom goal names */
  focusTopics: string[];
};

const TEMPLATE_KIND: Record<AutopilotTemplate, GoalKind> = {
  customer_discovery: "find_customers",
  audience_growth: "grow_audience",
  authority_building: "build_authority",
  content_improvement: "improve_content",
};

const OBJECTIVE_KIND: Record<StrategyObjective, GoalKind> = {
  find_customers: "find_customers",
  generate_leads: "find_customers",
  build_authority: "build_authority",
  grow_audience: "grow_audience",
  meaningful_engagement: "meaningful_engagement",
};

type PlanGoal = { goal: AutopilotGoal; customGoal: string | null; template: AutopilotTemplate; status: AutopilotPlanStatus; focusTopics: string[] };

/**
 * The goal the user set: a started Autopilot plan, else the active growth
 * plan. A draft plan is only a preview, so it doesn't count. The free text
 * from onboarding is never turned into a goal: guessing one would quietly
 * reorder the day around something the user didn't choose.
 */
export function resolveGoal(plan: PlanGoal | null | undefined, objective: string | null | undefined): GrowthGoal | null {
  if (plan && (plan.status === "active" || plan.status === "paused") && AUTOPILOT_GOALS.includes(plan.goal)) {
    const kind = plan.goal === "custom" ? TEMPLATE_KIND[plan.template] : plan.goal;
    if (kind) return { kind, label: plan.customGoal ?? GOAL_LABEL[plan.goal], source: "autopilot", focusTopics: plan.focusTopics };
  }
  const known = objective as StrategyObjective;
  if (objective && Object.hasOwn(OBJECTIVE_KIND, objective)) return { kind: OBJECTIVE_KIND[known], label: OBJECTIVE_LABEL[known], source: "strategy", focusTopics: [] };
  return null;
}

/** The lane that serves each goal most directly: it leads when its priority is waiting */
export const GOAL_LANE: Record<GoalKind, MissionLane> = {
  find_customers: "convert",
  grow_audience: "engage",
  build_authority: "create",
  improve_content: "improve",
  meaningful_engagement: "engage",
};

/** How a lane serves the goal. Only where the link is direct; no results are promised. */
const GOAL_FIT: Record<GoalKind, Partial<Record<MissionLane, string>>> = {
  find_customers: {
    convert: "The most direct step toward finding customers.",
    engage: "A way to be useful where possible customers may be reading.",
    create: "Shows people who may need your offer what you know.",
  },
  grow_audience: {
    engage: "Puts you in front of people outside your current audience.",
    create: "Gives new visitors something to follow you for.",
    improve: "Helps you learn what your audience responds to.",
  },
  build_authority: {
    create: "The most direct way to show your expertise.",
    engage: "A chance to show your expertise in someone else's discussion.",
  },
  improve_content: {
    improve: "The most direct way to learn what works in your content.",
    create: "Each new post is another one to compare.",
  },
  meaningful_engagement: {
    engage: "The most direct step toward better conversations.",
    create: "Gives people something to discuss with you.",
  },
};

export const goalFit = (goal: GrowthGoal | null, lane: MissionLane): string | null => (goal ? (GOAL_FIT[goal.kind][lane] ?? null) : null);

// ---- Order ------------------------------------------------------------------------------

const mentions = (item: InboxItem, topics: string[]) => {
  const text = ` ${`${item.topic ?? ""} ${item.context?.text ?? ""} ${item.text}`.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  return topics.some((topic) => {
    const words = topic.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    return words.length >= 3 && text.includes(` ${words} `);
  });
};

/** What the goal prefers among cards Home ranks alike: yes or no, never points */
function preferred(item: InboxItem, goal: GrowthGoal): boolean {
  if (goal.focusTopics.length) return mentions(item, goal.focusTopics);
  if (goal.kind === "find_customers") return item.type === "lead" && item.fit === "strong";
  if (goal.kind === "build_authority") return Boolean(item.coreTopic);
  return false;
}

/**
 * Home's order for picking priorities, refined by the goal: inside one rank
 * bucket, cards that serve the goal go first. It never crosses a bucket, so
 * something urgent or ready stays ahead. Without a goal, Home's order is kept.
 */
export function orderForGoal(items: InboxItem[], goal: GrowthGoal | null): InboxItem[] {
  if (!goal) return items;
  return items
    .map((item, index) => ({ item, index, first: preferred(item, goal) }))
    .sort((a, b) => a.item.rank - b.item.rank || Number(b.first) - Number(a.first) || a.index - b.index)
    .map(({ item }) => item);
}

// ---- Evidence ------------------------------------------------------------------------------

/** Same bar as automatic posts (AUTO_QUALITY.trendMinRelevance): popular but irrelevant supports nothing */
export const TREND_MIN_RELEVANCE = 60;
const FRESH_HOURS = 12;

export type FusionTrend = { id: string; key: string; label: string; relevance: number; lifecycle: TrendLifecycle; postCount: number };

/** What the mission says about one lane, beyond the card itself */
export type Insight = {
  /** Up to three short labels, each backed by a stored fact */
  chips: string[];
  /** Facts from other parts of Scout */
  facts: string[];
  /** What Scout doesn't know, or why it's cautious */
  unknown: string | null;
  goalFit: string | null;
};

export const EXPERIMENT_UNKNOWN = "Scout needs more comparable posts with measured results before it can say whether this works for you.";

/** The trend about exactly this topic, if it's relevant enough to the user to matter */
export function trendFor(topic: string | null | undefined, trends: FusionTrend[]): FusionTrend | null {
  const key = topic ? normalizeLabel(topic) : "";
  if (!key) return null;
  return trends.find((t) => t.relevance >= TREND_MIN_RELEVANCE && (t.key === key || normalizeLabel(t.label) === key)) ?? null;
}

const posts = (n: number) => `${n} ${n === 1 ? "post" : "posts"}`;

/**
 * What a trend adds to a recommendation. `own`: the recommendation is itself
 * a post Scout saw, so it's taken out of the trend's count. Cooling never
 * supports; not enough data says nothing.
 */
function trendEvidence(trend: FusionTrend, own: boolean): { chip: string | null; fact: string | null } {
  if (PROMOTABLE.has(trend.lifecycle)) {
    const others = trend.postCount - (own ? 1 : 0);
    if (others < 1) return { chip: null, fact: null };
    return {
      chip: `Relevant ${LIFECYCLE_LABEL[trend.lifecycle].toLowerCase()} trend`,
      fact: `${posts(others)}${own ? " besides this one" : ""} about "${trend.label}" in your recent scans.`,
    };
  }
  if (trend.lifecycle === "cooling") {
    return { chip: null, fact: own ? `"${trend.label}" is cooling in your scans; this conversation is here on its own merit.` : `"${trend.label}" is cooling in your scans, so the post has to stand on its own.` };
  }
  return { chip: null, fact: null };
}

export type FusionContext = {
  goal: GrowthGoal | null;
  trends: FusionTrend[];
  /** Trends another lane already used as evidence today */
  claimed: Set<string>;
  now: Date;
};

/** One waiting priority: the facts other modules add to its card */
export function insightFor(item: InboxItem, ctx: FusionContext): Insight {
  const lane = laneOf(item);
  const insight: Insight = { chips: [], facts: [], unknown: null, goalFit: lane ? goalFit(ctx.goal, lane) : null };

  if (item.type === "lead") {
    if (item.fit) insight.chips.push(CUSTOMER_FIT_LABEL[item.fit]);
    insight.unknown = UNKNOWN_NOTE;
  }
  if (item.type === "conversation" || item.type === "reply") {
    const hours = (ctx.now.getTime() - Date.parse(item.at)) / 3_600_000;
    if (hours >= 0 && hours <= FRESH_HOURS) insight.chips.push("Fresh conversation");
  }
  if (item.key.startsWith("experiment:")) insight.unknown = EXPERIMENT_UNKNOWN;

  if (lane === "engage" || lane === "create") {
    const trend = trendFor(item.topic, ctx.trends);
    if (trend && !ctx.claimed.has(trend.id)) {
      const { chip, fact } = trendEvidence(trend, lane === "engage");
      if (chip) insight.chips.push(chip);
      if (fact) insight.facts.push(fact);
      if (chip) ctx.claimed.add(trend.id);
    }
  }

  // Picked earlier today, and something has changed since: the pick stays, the caution is said
  if (item.hold) {
    insight.facts.unshift(item.hold);
    insight.goalFit = null;
  }
  return insight;
}

/** The post Scout would write: its topic's trend, a supported gap and a structure. Only what's there. */
export function createInsight(
  input: { topic: string; trendId?: string; gap: { competitorPosts: number; analyzedPosts: number; accounts: number } | null; structure: string | null },
  ctx: FusionContext,
): Insight {
  const insight: Insight = { chips: [], facts: [], unknown: null, goalFit: goalFit(ctx.goal, "create") };
  const trend = ctx.trends.find((t) => t.id === input.trendId && t.relevance >= TREND_MIN_RELEVANCE) ?? trendFor(input.topic, ctx.trends);
  if (trend && !ctx.claimed.has(trend.id)) {
    const { chip, fact } = trendEvidence(trend, false);
    if (chip) insight.chips.push(chip);
    if (fact) insight.facts.push(fact);
    if (chip) ctx.claimed.add(trend.id);
  }
  if (input.gap) {
    insight.chips.push("Possible content gap");
    insight.facts.push(`${input.gap.competitorPosts} of ${posts(input.gap.analyzedPosts)} from the ${input.gap.accounts} accounts you track cover it.`);
    insight.unknown = "A gap among the accounts you track doesn't prove there's demand.";
  }
  if (input.structure) insight.chips.push(`${input.structure} structure`);
  return insight;
}
