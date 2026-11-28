// Day 50: what the user told Scout themselves. Explicit preferences always
// win over anything learned from behavior: a learned conclusion on a subject
// the user wrote a rule about is shown as overridden and never applied.
// Pure: no I/O.

import { matchPreference } from "@/lib/scout/replyPreferences";

export type ExplicitPreferences = {
  /** Standing rules the user wrote (replyRules): used for replies and posts */
  rules: string[];
  /** Topics the user said they want (reply preferences) */
  want: string[];
  /** Topics the user said to avoid (reply preferences, onboarding) */
  avoid: string[];
};

export const NO_EXPLICIT: ExplicitPreferences = { rules: [], want: [], avoid: [] };

/** Writing dimensions a learned preference can be about */
export type WritingDimension = "length" | "emoji" | "hashtags" | "questions" | "promotion" | "openings" | "tone" | "exclamation" | "hedging";

const DIMENSION_WORDS: Record<WritingDimension, RegExp> = {
  length: /\b(short|shorter|long|longer|length|concise|brief|detailed|detail|characters?|words?|sentences?|lines?)\b/i,
  emoji: /\bemojis?\b|emoticons?/i,
  hashtags: /hashtags?|#\w/i,
  questions: /\bquestions?\b/i,
  promotion: /\b(promot\w*|pitch\w*|sell\w*|sales|plug\w*|product mentions?)\b/i,
  openings: /\b(start|starts|starting|open|opening|openers?|begin\w*|first line|hook)\b/i,
  tone: /\b(tone|formal|casual|conversational|friendly|professional|voice)\b/i,
  exclamation: /exclamation|!/i,
  hedging: /\b(hedg\w*|i think|maybe|probably)\b/i,
};

/** The user's rule that covers this dimension, if any */
export function ruleCovering(dimension: WritingDimension, rules: string[]): string | null {
  return rules.find((rule) => DIMENSION_WORDS[dimension].test(rule)) ?? null;
}

/** An explicit "want" for a topic Scout learned to show less of (or "avoid" for one it learned to show more of) */
export function topicConflict(topic: string, explicitList: string[]): string | null {
  return matchPreference(topic, explicitList);
}

/** The writing subject of a learned reply conclusion (lib/scout/learning keys) */
export function replyLearningDimension(key: string): WritingDimension | null {
  if (key.startsWith("length:")) return "length";
  const style: Record<string, WritingDimension> = {
    "style:removed_agreement_opener": "openings",
    "style:removed_hedging": "hedging",
    "style:removed_intensifiers": "tone",
    "style:removed_emoji": "emoji",
    "style:removed_hashtags": "hashtags",
    "style:removed_exclamation": "exclamation",
    "style:removed_question": "questions",
    "style:lowercased": "openings",
  };
  return style[key] ?? null;
}
