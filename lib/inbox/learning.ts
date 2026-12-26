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
//
// Day 70, only with the `style` option (the names are in ./style):
// - A draft approved with a trait the user could have changed speaks against
//   that habit, so a habit is judged by how often it had a chance to show.
// - A decline for "wrong tone" supports a habit the user's edits already
//   showed (a draft with hashtags, declined), but never starts one.
// - Opposite habits cancel out, and expanding drafts is learned like shortening.

import { type ExplicitPreferences, NO_EXPLICIT, ruleCovering, topicConflict, type WritingDimension } from "@/lib/personalization/explicit";

import { NEW_STYLE, OPPOSITE } from "./style";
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
      /** Day 70: what they could have changed and didn't; absent on older decisions */
      kept?: string[] | null;
      /** Day 70: what a declined draft had */
      traits?: string[] | null;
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
  /**
   * Day 70, for length and style (Day 79: also favored topics, segments and goals): evidence fades from the first minute, so
   * three edits never add up to 3. This lets three recent ones count; two of the
   * user's own edits can't. Two kept "Shorter" AI edits can, being explicit (WEIGHT).
   */
  threeRecent: 2.5,
  /** Day 70: declines can support a style habit only from this many edits on */
  styleMinEdits: 2,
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
export const WEIGHT = { explicit: 1.5, inferred: 1, /** Day 70: a trait of a draft declined for its tone; the tone may be about something else */ declinedTrait: 0.5 } as const;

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

export const NO_EMOJI_LINE = "Don't use emoji.";

/** Writing habits read from edits (services/memory/editPatterns), as labels and prompt lines */
const STYLE: Record<string, { dimension: WritingDimension; label: string; line: string }> = {
  removed_hashtags: { dimension: "hashtags", label: "No hashtags", line: "Don't use hashtags." },
  removed_emoji: { dimension: "emoji", label: "No emoji", line: NO_EMOJI_LINE },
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
  /** Day 70: learn style from every decision (STYLE_LEARNING_ENABLED); off, exactly the Day 50 rules */
  style?: boolean;
};

/** Weighted evidence for one style habit: changed, left as it was, and present in drafts declined for tone */
type StyleEvidence = { weight: number; count: number; kept: number; declined: number; declinedCount: number };

const STYLE_KEY = "inbox:style:";
const styleName = (item: LearnedPreference) => (item.key.startsWith(STYLE_KEY) ? item.key.slice(STYLE_KEY.length) : null);

const POSITIVE = new Set(["approved", "saved", "accepted"]);
const NEGATIVE = new Set(["declined", "dismissed"]);

export function learnPreferences(signals: InboxSignal[], { now = new Date(), rejected = new Set(), explicit = NO_EXPLICIT, style: learnStyle = false }: LearningOptions = {}): InboxPreferences {
  if (signals.length === 0) return NO_PREFERENCES;
  const known = learnStyle ? { ...STYLE, ...NEW_STYLE } : STYLE;

  const fade = (at: Date | undefined) => {
    if (!at) return 1;
    const days = Math.max(0, (now.getTime() - at.getTime()) / 86_400_000);
    return days > LEARNING.windowDays ? 0 : 0.5 ** (days / LEARNING.halfLifeDays);
  };

  let shortened = 0;
  let lengthened = 0;
  let lengthenedCount = 0;
  let shortenedCount = 0;
  let promo = 0;
  let promoCount = 0;
  let tone = 0;
  let toneCount = 0;
  let editedApprovals = 0;
  const patterns = new Map<string, StyleEvidence>();
  const styleEvidence = (name: string): StyleEvidence => {
    const entry = patterns.get(name) ?? { weight: 0, count: 0, kept: 0, declined: 0, declinedCount: 0 };
    patterns.set(name, entry);
    return entry;
  };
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
        } else if (signal.finalLength >= signal.originalLength * 1.2) {
          lengthened += WEIGHT.inferred * w;
          lengthenedCount++;
        }
      }
      // Day 70 names don't exist for the Day 50 rules ("lowercased" was recorded then, without being learned)
      const changed = (signal.patterns ?? []).filter((name) => learnStyle || name === "lowercased" || !NEW_STYLE[name]);
      if (changed.length) {
        // With what was kept on record, a habit is judged by its own chances to show, not by all edits
        if (!learnStyle || !signal.kept) editedApprovals += w;
        for (const name of new Set(changed)) {
          if (!known[name]) continue;
          const entry = styleEvidence(name);
          entry.weight += WEIGHT.inferred * w;
          entry.count++;
        }
      }
      if (learnStyle) for (const name of new Set(signal.kept ?? [])) if (known[name]) styleEvidence(name).kept += WEIGHT.inferred * w;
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
        for (const name of learnStyle ? new Set(signal.traits ?? []) : []) {
          if (!known[name]) continue;
          const entry = styleEvidence(name);
          entry.declined += WEIGHT.declinedTrait * w;
          entry.declinedCount++;
        }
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

  const enoughLength = learnStyle ? LEARNING.threeRecent : LEARNING.shorter;
  const enoughStyle = learnStyle ? LEARNING.threeRecent : LEARNING.style;
  // Day 79: the same for a favored topic, segment or goal: three recent approvals are enough, as the threshold says
  const enoughTopic = learnStyle ? LEARNING.threeRecent : LEARNING.favoredTopic;
  const enoughSegment = learnStyle ? LEARNING.threeRecent : LEARNING.favoredSegment;
  const enoughGoal = learnStyle ? LEARNING.threeRecent : LEARNING.favoredGoal;
  if (shortened >= enoughLength && shortened > lengthened * 2) {
    add({
      key: "inbox:length:short",
      kind: "writing",
      label: "Shorter drafts",
      evidence: `You shortened ${shortenedCount} drafts before approving them or asked for shorter ones.`,
      confidence: confidence(shortened, enoughLength),
      overriddenBy: covered("length"),
    });
  }
  if (learnStyle && lengthened >= enoughLength && lengthened > shortened * 2) {
    add({
      key: "inbox:length:long",
      kind: "writing",
      label: "Fuller drafts",
      evidence: `You expanded ${lengthenedCount} drafts before approving them.`,
      confidence: confidence(lengthened, enoughLength),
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
  const support = (entry: StyleEvidence) => entry.weight + (entry.count >= LEARNING.styleMinEdits ? entry.declined : 0);
  // Repeated, in at least half of the edited approvals (not a one-off fix), and not usually left as it was
  const isHabit = (name: string) => {
    const entry = patterns.get(name);
    return Boolean(entry && support(entry) >= enoughStyle && support(entry) >= editedApprovals * 0.5 && support(entry) > entry.kept * 2);
  };
  const habits = [...patterns].filter(([name]) => isHabit(name) && !(learnStyle && OPPOSITE[name] && isHabit(OPPOSITE[name])));
  // Prompt lines are capped: the best supported habits come first
  if (learnStyle) habits.sort(([, a], [, b]) => support(b) - support(a));
  for (const [name, entry] of habits) {
    const style = known[name];
    const declined = entry.count >= LEARNING.styleMinEdits && entry.declinedCount > 0 ? ` You also declined ${entry.declinedCount} for their tone that didn't have this change.` : "";
    add({
      key: `inbox:style:${name}`,
      kind: "writing",
      label: style.label,
      evidence: `You made this change in ${entry.count} drafts before approving them.${declined}`,
      confidence: confidence(support(entry), enoughStyle),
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
    } else if (t.plus >= enoughTopic && t.plus > t.minus * 2) {
      add({
        key: `inbox:topic+:${key}`,
        kind: "topic",
        label: `More of: ${t.label}`,
        evidence: `You approved or saved ${t.plusCount} items about "${t.label}".`,
        confidence: confidence(t.plus, enoughTopic),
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
    } else if (s.plus >= enoughSegment && s.plus > s.minus * 2) {
      add({
        key: `inbox:segment+:${key}`,
        kind: "lead",
        label: `More leads from: ${s.label}`,
        evidence: `You saved ${s.plusCount} leads from "${s.label}".`,
        confidence: confidence(s.plus, enoughSegment),
      });
    }
  }

  const [goal, goalEntry] = [...goals.entries()].sort((a, b) => b[1].weight - a[1].weight)[0] ?? [null, null];
  // Promotion is never "learned" upward
  if (goal && goalEntry && goal !== "promote_product" && goalEntry.weight >= enoughGoal && goalEntry.weight / approvedPosts >= 0.6) {
    add({
      key: `inbox:goal:${goal}`,
      kind: "content",
      label: `More ${GOAL_WORDS[goal] ?? goal} posts`,
      evidence: `You approved ${goalEntry.count} ${GOAL_WORDS[goal] ?? goal} posts.`,
      confidence: confidence(goalEntry.weight, enoughGoal),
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
    const name = styleName(item);
    return name && known[name] ? [known[name].line] : [];
  });

  return {
    shorter: has("inbox:length:short"),
    longer: has("inbox:length:long"),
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

const SHORTER_LINE = "The user usually shortens drafts: keep it short and tight.";
const LONGER_LINE = "The user usually expands drafts: don't cut them too short, but never pad or invent.";
const LESS_PROMO_LINE = "The user dislikes promotional drafts: no pitching, no product mentions unless asked.";
const VOICE_LINE = "The user declined drafts for their tone: stay very close to their own voice and wording.";

/**
 * The learned preferences as prompt lines (empty when nothing is learned).
 * Bounded, and always ends with the precedence rule: the user's own words win.
 */
export function preferenceGuidance(prefs: InboxPreferences): string[] {
  const lines: string[] = [];
  if (prefs.shorter) lines.push(SHORTER_LINE);
  if (prefs.longer) lines.push(LONGER_LINE);
  if (prefs.lessPromotional) lines.push(LESS_PROMO_LINE);
  if (prefs.closerToVoice) lines.push(VOICE_LINE);
  const topics = prefs.avoidTopics.length ? [`The user found these topics not relevant: ${prefs.avoidTopics.join(", ")}. Avoid them.`] : [];
  // Day 70: with many style habits, the weakest ones make room, not the topics to avoid
  lines.push(...prefs.style.slice(0, MAX_GUIDANCE_LINES - lines.length - topics.length), ...topics);
  if (lines.length === 0) return [];
  return [...lines, "If any of this conflicts with the user's own rules or this request, follow the user."];
}

/**
 * Day 70: what Home decisions taught, for the Reply Engine. Writing only (the
 * topic of a reply is the post it answers), and only what reply learning
 * doesn't cover: `settled` are the reply conclusions already in the prompt and
 * those the user removed ("style:removed_emoji", "length:short"). What the
 * user shows in replies themselves counts more there than what they show in posts.
 */
export function replyHabits(prefs: InboxPreferences, settled: ReadonlySet<string>): string[] {
  const lengthSettled = settled.has("length:short") || settled.has("length:long");
  const lines: string[] = [];
  if (prefs.shorter && !lengthSettled) lines.push(SHORTER_LINE);
  if (prefs.longer && !lengthSettled) lines.push(LONGER_LINE);
  if (prefs.lessPromotional) lines.push(LESS_PROMO_LINE);
  if (prefs.closerToVoice) lines.push(VOICE_LINE);
  for (const item of prefs.items) {
    const name = styleName(item);
    if (!name || item.overriddenBy || settled.has(`style:${name}`) || settled.has(`style:${OPPOSITE[name]}`)) continue;
    const line = (STYLE[name] ?? NEW_STYLE[name])?.line;
    if (line) lines.push(line);
  }
  return lines.slice(0, MAX_GUIDANCE_LINES);
}
