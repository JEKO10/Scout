// What Scout learns from the Approval Inbox (Day 38, extended on Day 50).
// Deterministic counting over the user's own decisions and edits: no AI
// call, nothing sent anywhere. One action never changes anything; a
// preference needs repeated, consistent, recent evidence.
//
// Signal rules (Day 50):
// - Explicit feedback (a decline reason, an "AI edit" the user asked for and
//   kept) weighs more than inferred feedback (an approval, an edit's length).
// - A decline teaches only through its stated reason: "not relevant to my
//   audience" and "wrong topic" are about the topic (for a lead, its
//   segment), "too promotional" and "wrong tone" about the writing.
// - Neutral: a decline without a reason, "poor timing", "already handled",
//   "low quality", "other", a snooze, opening or editing without approving. They teach nothing.
// - Every signal fades: its weight halves every 30 days, so changed behavior
//   wins over old behavior. Older than 180 days, it's ignored.
// - Contradicting evidence cancels: a topic the user also approves isn't
//   "avoided" unless the declines clearly dominate, and the other way round.
// - The user's own rules and preferences override any conclusion on the
//   same subject; a conclusion the user removed is never learned again.

import { type ExplicitPreferences, NO_EXPLICIT, ruleCovering, topicConflict, type WritingDimension } from "@/lib/personalization/explicit";

import { type Confidence, type InboxPreferences, type LearnedPreference, NO_PREFERENCES } from "./types";

export type InboxSignal =
  | {
      kind: "decision";
      itemType: string;
      decision: string;
      reason: string | null;
      topic: string | null;
      goal: string | null;
      originalLength: number | null;
      finalLength: number | null;
      /** Day 50: what the user changed before approving (pattern names) */
      patterns?: string[] | null;
      at?: Date;
    }
  | { kind: "revision"; instruction: string | null; outcome: "accepted" | "rejected" | "pending" | null; at?: Date };

/** Thresholds, in weighted evidence (see WEIGHT): how much a preference needs */
export const LEARNING = {
  shorter: 3,
  lessPromotional: 2,
  closerToVoice: 4,
  avoidTopic: 2,
  favoredTopic: 3,
  favoredGoal: 3,
  style: 3,
  avoidSegment: 2,
  favoredSegment: 3,
  /** A manual edit that cut at least this share counts as "shortened" */
  shortenedRatio: 0.8,
  /** Evidence loses half its weight every this many days */
  halfLifeDays: 30,
  /** Older evidence is ignored */
  windowDays: 180,
} as const;

/** Explicit feedback counts more than what Scout infers from an action */
export const WEIGHT = { explicit: 1.5, inferred: 1 } as const;

/** Ranking nudges (points on a 0–100 score), by confidence. Bounded; the stored score never changes. */
export const POINTS = {
  favoredTopic: { emerging: 4, consistent: 8 },
  avoidedTopic: { emerging: -10, consistent: -20 },
  favoredSegment: { emerging: 3, consistent: 6 },
  avoidedSegment: { emerging: -6, consistent: -12 },
} as const;

const GOAL_WORDS: Record<string, string> = {
  grow_audience: "audience-growth",
  build_authority: "expertise",
  generate_leads: "lead-focused",
  start_conversations: "conversation-starting",
  educate: "educational",
  promote_product: "promotional",
};

/** Writing habits read from edits (services/memory/editPatterns), as labels and prompt lines */
const STYLE: Record<string, { dimension: WritingDimension; label: string; line: string }> = {
  removed_hashtags: { dimension: "hashtags", label: "No hashtags", line: "Don't use hashtags." },
  removed_emoji: { dimension: "emoji", label: "No emoji", line: "Don't use emoji." },
  removed_agreement_opener: { dimension: "openings", label: "Direct openings", line: "Open directly; no agreement phrases like \"Great point\"." },
  removed_question: { dimension: "questions", label: "Statements over questions", line: "Prefer direct statements to questions." },
  removed_hedging: { dimension: "hedging", label: "No hedging", line: "Be direct: no \"I think\", \"maybe\", \"probably\"." },
  removed_exclamation: { dimension: "exclamation", label: "No exclamation marks", line: "Don't use exclamation marks." },
  removed_intensifiers: { dimension: "tone", label: "Plain wording", line: "Avoid intensifiers like \"really\", \"very\", \"incredibly\"." },
};

export type LearningOptions = {
  now?: Date;
  /** Keys the user removed: never learned again */
  rejected?: ReadonlySet<string>;
  /** What the user said themselves: overrides conclusions on the same subject */
  explicit?: ExplicitPreferences;
};

const POSITIVE = new Set(["approved", "saved", "accepted"]);
const NEGATIVE = new Set(["declined", "dismissed"]);

export function learnPreferences(signals: InboxSignal[], { now = new Date(), rejected = new Set(), explicit = NO_EXPLICIT }: LearningOptions = {}): InboxPreferences {
  if (signals.length === 0) return NO_PREFERENCES;

  const fade = (at: Date | undefined) => {
    if (!at) return 1;
    const days = Math.max(0, (now.getTime() - at.getTime()) / 86_400_000);
    return days > LEARNING.windowDays ? 0 : 0.5 ** (days / LEARNING.halfLifeDays);
  };

  let shortened = 0;
  let lengthened = 0;
  let shortenedCount = 0;
  let promo = 0;
  let promoCount = 0;
  let tone = 0;
  let toneCount = 0;
  let editedApprovals = 0;
  const patterns = new Map<string, { weight: number; count: number }>();
  const topics = new Map<string, { label: string; plus: number; minus: number; plusCount: number; minusCount: number }>();
  const segments = new Map<string, { label: string; plus: number; minus: number; plusCount: number; minusCount: number }>();
  const goals = new Map<string, { weight: number; count: number }>();
  let approvedPosts = 0;

  const bump = (map: typeof topics, label: string, side: "plus" | "minus", weight: number) => {
    const key = label.trim().toLowerCase();
    const entry = map.get(key) ?? { label: label.trim(), plus: 0, minus: 0, plusCount: 0, minusCount: 0 };
    entry[side] += weight;
    entry[side === "plus" ? "plusCount" : "minusCount"]++;
    map.set(key, entry);
  };

  for (const signal of signals) {
    const w = fade(signal.at);
    if (w === 0) continue;
    if (signal.kind === "revision") {
      // An AI edit the user asked for and then kept: explicit
      if (signal.outcome !== "accepted") continue;
      if (signal.instruction === "shorter") {
        shortened += WEIGHT.explicit * w;
        shortenedCount++;
      }
      if (signal.instruction === "less_promo") {
        promo += WEIGHT.explicit * w;
        promoCount++;
      }
      continue;
    }
    const lead = signal.itemType === "lead";
    const topic = signal.topic?.trim() || null;

    if (POSITIVE.has(signal.decision)) {
      if (topic) bump(lead ? segments : topics, topic, "plus", WEIGHT.inferred * w);
      if (signal.originalLength && signal.finalLength) {
        if (signal.finalLength <= signal.originalLength * LEARNING.shortenedRatio) {
          shortened += WEIGHT.inferred * w;
          shortenedCount++;
        } else if (signal.finalLength >= signal.originalLength * 1.2) lengthened += WEIGHT.inferred * w;
      }
      if (signal.patterns?.length) {
        editedApprovals += w;
        for (const name of new Set(signal.patterns)) {
          if (!STYLE[name]) continue;
          const entry = patterns.get(name) ?? { weight: 0, count: 0 };
          patterns.set(name, { weight: entry.weight + WEIGHT.inferred * w, count: entry.count + 1 });
        }
      }
      if (signal.itemType === "post") {
        approvedPosts += w;
        if (signal.goal) {
          const entry = goals.get(signal.goal) ?? { weight: 0, count: 0 };
          goals.set(signal.goal, { weight: entry.weight + w, count: entry.count + 1 });
        }
      }
    }
    if (NEGATIVE.has(signal.decision)) {
      // Only a stated reason teaches anything; a bare decline may be about timing or wording
      if (signal.reason === "too_promotional") {
        promo += WEIGHT.explicit * w;
        promoCount++;
      }
      if (signal.reason === "wrong_tone") {
        tone += WEIGHT.explicit * w;
        toneCount++;
      }
      if ((signal.reason === "not_relevant" || signal.reason === "wrong_topic") && topic) bump(lead ? segments : topics, topic, "minus", WEIGHT.explicit * w);
    }
  }

  const confidence = (value: number, threshold: number): Confidence => (value >= threshold * 2 ? "consistent" : "emerging");
  const items: LearnedPreference[] = [];
  const add = (item: LearnedPreference) => {
    if (!rejected.has(item.key)) items.push(item);
  };
  const covered = (dimension: WritingDimension) => ruleCovering(dimension, explicit.rules) ?? undefined;

  if (shortened >= LEARNING.shorter && shortened > lengthened * 2) {
    add({
      key: "inbox:length:short",
      kind: "writing",
      label: "Shorter drafts",
      evidence: `You shortened ${shortenedCount} drafts before approving them or asked for shorter ones.`,
      confidence: confidence(shortened, LEARNING.shorter),
      overriddenBy: covered("length"),
    });
  }
  if (promo >= LEARNING.lessPromotional) {
    add({
      key: "inbox:promo:less",
      kind: "writing",
      label: "Less promotional drafts",
      evidence: `${promoCount} times you asked for less promotion or declined a draft as too promotional.`,
      confidence: confidence(promo, LEARNING.lessPromotional),
      overriddenBy: covered("promotion"),
    });
  }
  if (tone >= LEARNING.closerToVoice) {
    add({
      key: "inbox:tone:voice",
      kind: "writing",
      label: "Closer to your own voice",
      evidence: `You declined ${toneCount} drafts for their tone.`,
      confidence: confidence(tone, LEARNING.closerToVoice),
      overriddenBy: covered("tone"),
    });
  }
  for (const [name, entry] of patterns) {
    // Repeated, and in at least half of the edited approvals: not a one-off fix
    if (entry.weight < LEARNING.style || entry.weight < editedApprovals * 0.5) continue;
    const style = STYLE[name];
    add({
      key: `inbox:style:${name}`,
      kind: "writing",
      label: style.label,
      evidence: `You made this change in ${entry.count} drafts before approving them.`,
      confidence: confidence(entry.weight, LEARNING.style),
      overriddenBy: covered(style.dimension),
    });
  }

  for (const [key, t] of topics) {
    if (t.minus >= LEARNING.avoidTopic && t.minus > t.plus * 2) {
      add({
        key: `inbox:topic-:${key}`,
        kind: "topic",
        label: `Less of: ${t.label}`,
        evidence: `You marked "${t.label}" not relevant ${t.minusCount} ${t.minusCount === 1 ? "time" : "times"}${t.plusCount ? ` and approved it ${t.plusCount}` : ""}.`,
        confidence: confidence(t.minus, LEARNING.avoidTopic),
        overriddenBy: topicConflict(t.label, explicit.want) ?? undefined,
      });
    } else if (t.plus >= LEARNING.favoredTopic && t.plus > t.minus * 2) {
      add({
        key: `inbox:topic+:${key}`,
        kind: "topic",
        label: `More of: ${t.label}`,
        evidence: `You approved or saved ${t.plusCount} items about "${t.label}".`,
        confidence: confidence(t.plus, LEARNING.favoredTopic),
        overriddenBy: topicConflict(t.label, explicit.avoid) ?? undefined,
      });
    }
  }
  for (const [key, s] of segments) {
    if (s.minus >= LEARNING.avoidSegment && s.minus > s.plus * 2) {
      add({
        key: `inbox:segment-:${key}`,
        kind: "lead",
        label: `Fewer leads from: ${s.label}`,
        evidence: `You marked ${s.minusCount} leads from "${s.label}" not a fit.`,
        confidence: confidence(s.minus, LEARNING.avoidSegment),
      });
    } else if (s.plus >= LEARNING.favoredSegment && s.plus > s.minus * 2) {
      add({
        key: `inbox:segment+:${key}`,
        kind: "lead",
        label: `More leads from: ${s.label}`,
        evidence: `You saved ${s.plusCount} leads from "${s.label}".`,
        confidence: confidence(s.plus, LEARNING.favoredSegment),
      });
    }
  }

  const [goal, goalEntry] = [...goals.entries()].sort((a, b) => b[1].weight - a[1].weight)[0] ?? [null, null];
  // Promotion is never "learned" upward
  if (goal && goalEntry && goal !== "promote_product" && goalEntry.weight >= LEARNING.favoredGoal && goalEntry.weight / approvedPosts >= 0.6) {
    add({
      key: `inbox:goal:${goal}`,
      kind: "content",
      label: `More ${GOAL_WORDS[goal] ?? goal} posts`,
      evidence: `You approved ${goalEntry.count} ${GOAL_WORDS[goal] ?? goal} posts.`,
      confidence: confidence(goalEntry.weight, LEARNING.favoredGoal),
    });
  }

  // What's applied: everything not overridden by the user's own words
  const applied = items.filter((item) => !item.overriddenBy);
  const has = (key: string) => applied.some((item) => item.key === key);
  const topicPoints: Record<string, number> = {};
  const segmentPoints: Record<string, number> = {};
  const avoidTopics: string[] = [];
  const favoredTopics: string[] = [];
  for (const item of applied) {
    const [, kind, name] = /^inbox:(topic[+-]|segment[+-]):(.+)$/.exec(item.key) ?? [];
    if (!kind) continue;
    if (kind === "topic-") {
      topicPoints[name] = POINTS.avoidedTopic[item.confidence];
      avoidTopics.push(name);
    } else if (kind === "topic+") {
      topicPoints[name] = POINTS.favoredTopic[item.confidence];
      favoredTopics.push(name);
    } else if (kind === "segment-") segmentPoints[name] = POINTS.avoidedSegment[item.confidence];
    else segmentPoints[name] = POINTS.favoredSegment[item.confidence];
  }
  const style = applied.flatMap((item) => {
    const name = item.key.startsWith("inbox:style:") ? item.key.slice("inbox:style:".length) : null;
    return name && STYLE[name] ? [STYLE[name].line] : [];
  });

  return {
    shorter: has("inbox:length:short"),
    lessPromotional: has("inbox:promo:less"),
    closerToVoice: has("inbox:tone:voice"),
    avoidTopics: avoidTopics.slice(0, 5),
    favoredTopics: favoredTopics.slice(0, 5),
    topicPoints,
    segmentPoints,
    style,
    favoredGoal: applied.find((item) => item.key.startsWith("inbox:goal:"))?.key.slice("inbox:goal:".length) ?? null,
    evidence: applied.map((item) => item.evidence),
    items,
  };
}

/** At most this many learned lines go into a prompt */
export const MAX_GUIDANCE_LINES = 6;

/**
 * The learned preferences as prompt lines (empty when nothing is learned).
 * Bounded, and always ends with the precedence rule: the user's own words win.
 */
export function preferenceGuidance(prefs: InboxPreferences): string[] {
  const lines: string[] = [];
  if (prefs.shorter) lines.push("The user usually shortens drafts: keep it short and tight.");
  if (prefs.lessPromotional) lines.push("The user dislikes promotional drafts: no pitching, no product mentions unless asked.");
  if (prefs.closerToVoice) lines.push("The user declined drafts for their tone: stay very close to their own voice and wording.");
  lines.push(...prefs.style);
  if (prefs.avoidTopics.length) lines.push(`The user found these topics not relevant: ${prefs.avoidTopics.join(", ")}. Avoid them.`);
  if (lines.length === 0) return [];
  return [...lines.slice(0, MAX_GUIDANCE_LINES), "If any of this conflicts with the user's own rules or this request, follow the user."];
}
