// Day 70: what one decision says about how the user writes. An edit shows what
// they changed, an approval also shows what they left alone, and a decline
// shows what the draft had. Only names from this file's closed list are ever
// stored, never a word of the draft, the final text or the post it answers.
// Pure: no I/O. What repeated decisions add up to is in ./learning.

import type { WritingDimension } from "@/lib/personalization/explicit";
import { AGREEMENT_OPENER, detectEditPatterns, EMOJI, HASHTAG, HEDGING, INTENSIFIERS } from "@/services/memory/editPatterns";

type Habit = {
  /** The user could make this change to a text like this */
  applies: (text: string) => boolean;
  /** The text after the change (`from`: before it) */
  done: (text: string, from: string) => boolean;
  /** The change takes something out: a declined draft "had" it */
  removes: boolean;
};

const EM_DASH = /—|\s–\s|\s--\s/;
const LONG_FORM = /\b(?:do|does|did|is|are|was|were|have|has|would|should|could) not\b|\bcannot\b|\b(?:it|that) is\b|\b(?:you|we|they) are\b|\bI am\b/i;
const CONTRACTION = /\b(?:\w+n['’]t|(?:it|that)['’]s|(?:you|we|they)['’]re|I['’]m)\b/i;
const LINE_BREAK = /\S\s*\n\s*\S/;
/** At least two sentences: only then is one block of text a choice */
const TWO_SENTENCES = /[.!?]\s+\S/;

const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** Lines of `from` with at least half of their words still in `text` */
function linesLeft(from: string, text: string): number {
  const left = new Set(wordsOf(text));
  return from.split(/\n+/).filter((line) => {
    const words = wordsOf(line);
    return words.length > 0 && words.filter((word) => left.has(word)).length >= words.length / 2;
  }).length;
}
const times = (pattern: RegExp, text: string) => text.match(new RegExp(pattern.source, "gi"))?.length ?? 0;
const without = (pattern: RegExp): Habit => ({ applies: (text) => pattern.test(text), done: (text) => !pattern.test(text), removes: true });

export const HABITS: Record<string, Habit> = {
  removed_agreement_opener: without(AGREEMENT_OPENER),
  removed_hedging: without(HEDGING),
  removed_intensifiers: without(INTENSIFIERS),
  removed_question: without(/\?/),
  removed_emoji: without(EMOJI),
  removed_hashtags: without(HASHTAG),
  removed_exclamation: without(/!/),
  removed_em_dash: without(EM_DASH),
  // Text from at least two lines is still there: cutting the others is shortening, not joining lines
  removed_line_breaks: { applies: (text) => LINE_BREAK.test(text), done: (text, from) => !LINE_BREAK.test(text) && linesLeft(from, text) >= 2, removes: true },
  // More of the other form than before: cutting the sentence isn't rewording it
  removed_long_forms: { applies: (text) => LONG_FORM.test(text), done: (text, from) => !LONG_FORM.test(text) && times(CONTRACTION, text) > times(CONTRACTION, from), removes: true },
  removed_contractions: { applies: (text) => CONTRACTION.test(text), done: (text, from) => !CONTRACTION.test(text) && times(LONG_FORM, text) > times(LONG_FORM, from), removes: true },
  removed_final_period: { applies: (text) => /[^.\s]\.\s*$/.test(text), done: (text) => /[\p{L}\p{N}]\s*$/u.test(text), removes: true },
  lowercased: { applies: (text) => /^\s*\p{Lu}/u.test(text), done: (text) => /^\s*\p{Ll}/u.test(text), removes: false },
  added_question: { applies: (text) => !text.includes("?"), done: (text) => text.includes("?"), removes: false },
  added_line_breaks: { applies: (text) => !LINE_BREAK.test(text) && TWO_SENTENCES.test(text), done: (text) => LINE_BREAK.test(text), removes: false },
};

/** Two habits that can't both be true: with evidence for each, neither is learned */
export const OPPOSITE: Record<string, string> = {
  removed_question: "added_question",
  added_question: "removed_question",
  removed_line_breaks: "added_line_breaks",
  added_line_breaks: "removed_line_breaks",
  removed_long_forms: "removed_contractions",
  removed_contractions: "removed_long_forms",
};

/** Learned only from Day 70 on (the rest are Day 50's): ignored while style learning is off */
export const NEW_STYLE: Record<string, { dimension: WritingDimension; label: string; line: string }> = {
  removed_em_dash: { dimension: "dashes", label: "No long dashes", line: "Don't use long dashes (—)." },
  removed_line_breaks: { dimension: "lineBreaks", label: "One block of text", line: "Write one block of text, no line breaks." },
  removed_long_forms: { dimension: "contractions", label: "Contractions", line: "Use contractions (\"don't\", \"it's\")." },
  removed_contractions: { dimension: "contractions", label: "No contractions", line: "Don't use contractions: write \"do not\", \"it is\"." },
  removed_final_period: { dimension: "periods", label: "No period at the end", line: "Don't put a period at the very end." },
  lowercased: { dimension: "capitalization", label: "Lowercase first letter", line: "Start with a lowercase letter." },
  added_question: { dimension: "questions", label: "Asks a question", line: "Include one short, real question." },
  added_line_breaks: { dimension: "lineBreaks", label: "Line breaks between thoughts", line: "Put a line break between thoughts." },
};

/**
 * An approval: what the user changed in Scout's text, and what they could
 * have changed but approved as it was (which speaks against a habit).
 */
export function approvalFacts(scoutText: string, final: string): { patterns: string[]; kept: string[] } {
  const patterns = new Set<string>(detectEditPatterns(scoutText, final));
  const kept: string[] = [];
  for (const [name, habit] of Object.entries(HABITS)) {
    if (!habit.applies(scoutText)) continue;
    if (habit.done(final, scoutText)) patterns.add(name);
    else if (habit.applies(final)) kept.push(name);
  }
  return { patterns: [...patterns], kept };
}

/** A decline: what the declined draft had. Counts only if the user then says its tone was wrong. */
export function declineTraits(text: string): string[] {
  return Object.entries(HABITS)
    .filter(([, habit]) => habit.removes && habit.applies(text))
    .map(([name]) => name);
}
