// Day 69 Content Quality Gate: the checks a program can make on a draft
// without an AI call. Pure: no I/O, nothing stored. Only length blocks an
// approval (X wouldn't take the post); everything else is a note for the user,
// because a rule can't know whether a claim is true or a phrase is theirs.
// Phrases and first-person claims are read in English; length, repetition,
// duplicates and numbers work in any language written with spaces.

import { X_REPLY_LIMIT, xWeightedLength } from "@/lib/replies/xIntent";

export type QualityCode = "too_long" | "ai_phrase" | "repetition" | "duplicate" | "unsupported_claim";
export type QualityIssue = { code: QualityCode; severity: "block" | "warn"; message: string };

export type QualityContext = {
  /** The user's other recent drafts and replies; label: a draft's title, null for a reply */
  recent: { text: string; label: string | null }[];
  /** What Scout knows about the user: the only thing a claim about themselves ("I", "we", "our") can rest on */
  facts: string;
  /** Other people's words the draft works from (the post it answers, a trend): can support a number, never the user's own story */
  source: string;
  /** Posts the user wrote themselves: a phrase they really use isn't flagged */
  ownWriting: string;
};

export const QUALITY_RULES = {
  /** Share of words in common from which two texts are "nearly the same" */
  duplicateSimilarity: 0.7,
  /** Shorter texts only count as duplicates when identical */
  minDuplicateWords: 5,
  /** Identical texts count from this many letters ("Thanks!" twice is fine) */
  minIdenticalChars: 8,
  /** A run of this many words said twice is repetition */
  repeatedRun: 5,
  /** A repeated sentence counts from this many words */
  minSentenceWords: 4,
  /** A first-person claim is supported when this share of its words is in the facts */
  claimSupport: 0.75,
  maxClaims: 3,
  maxPhrases: 4,
} as const;

// ---- Text ------------------------------------------------------------------------

/** Lowercase, straight apostrophes, single spaces */
function plain(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/\s+/g, " ").trim();
}

const withoutLinks = (text: string) => text.replace(/https?:\/\/\S+/gi, " ");

function wordsOf(text: string): string[] {
  return plain(withoutLinks(text)).match(/[\p{L}\p{M}\p{N}]+(?:'\p{L}+)?/gu) ?? [];
}

function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

/** Day 79: what a typed text states. A question states nothing: "Do 90% of startups fail?" can't vouch for "90%". */
export function statedIn(text: string): string {
  return sentencesOf(text)
    .filter((sentence) => !/[?？]["'”’)\]]*$/.test(sentence))
    .join("\n");
}

function similarity(a: string[], b: string[]): number {
  const left = new Set(a);
  const right = new Set(b);
  let shared = 0;
  for (const word of left) if (right.has(word)) shared++;
  return shared / (left.size + right.size - shared || 1);
}

export function nearlySame(a: string, b: string): boolean {
  const left = wordsOf(a);
  const right = wordsOf(b);
  // Before any word count: a Chinese or Japanese sentence is one "word" here
  const key = left.join(" ");
  if (key.length >= QUALITY_RULES.minIdenticalChars && key === right.join(" ")) return true;
  if (Math.min(left.length, right.length) < QUALITY_RULES.minDuplicateWords) return false;
  return similarity(left, right) >= QUALITY_RULES.duplicateSimilarity;
}

// ---- Length ----------------------------------------------------------------------

/** The one check that stops an approval; null when every post fits */
export function lengthIssue(texts: string[]): QualityIssue | null {
  const index = texts.findIndex((text) => xWeightedLength(text) > X_REPLY_LIMIT);
  if (index < 0) return null;
  const which = texts.length > 1 ? `Post ${index + 1}` : "It";
  return {
    code: "too_long",
    severity: "block",
    message: `${which} is ${xWeightedLength(texts[index])} characters; X allows ${X_REPLY_LIMIT}. Shorten it first.`,
  };
}

// ---- AI-isms ---------------------------------------------------------------------

/** Anywhere in the text. Includes everything the writing prompts forbid (checked by tests/day69.test.ts). */
const AI_PHRASES: RegExp[] = [
  /\bdelv(?:e|es|ed|ing)\b/,
  /\bgame[- ]?chang(?:er|ers|ing)\b/,
  /\bleverag(?:e|es|ed|ing)\b/,
  /\blandscapes?\b/,
  /\bnavigat(?:e|es|ed|ing)\b/,
  /\bunlock(?:s|ed|ing)?\b/,
  /\brevolutioni[sz](?:e|es|ed|ing)\b/,
  /\bsupercharg(?:e|es|ed|ing)\b/,
  /\bseamless(?:ly)?\b/,
  /\btapestry\b/,
  /\bever[- ](?:evolving|changing)\b/,
  /\btestament to\b/,
  /\bin today's (?:\w+[- ]){0,2}world\b/,
  /\bfast[- ]paced world\b/,
  /\bit's (?:worth noting|important to note)\b/,
  /\bhere's the (?:thing|kicker)\b/,
  /\blet's (?:dive|unpack)\b/,
  /\bdive deep(?:er)?\b/,
  /\bbuckle up\b/,
  /\bgreat point\b/,
  /\bcouldn't agree more\b/,
  /\bthis is so true\b/,
  /\bat the end of the day\b/,
  /\bin conclusion\b/,
];

/** Only as the first words: fine later in a sentence */
const AI_OPENERS: RegExp[] = [/^absolutely\b/, /^100%(?=\W*(?:$|\s))/, /^so true\b/, /^well said\b/, /^love this\b/];

function phraseIssue(texts: string[], ownWriting: string): QualityIssue | null {
  const own = plain(ownWriting);
  const found = new Set<string>();
  for (const text of texts) {
    const value = plain(withoutLinks(text));
    for (const pattern of [...AI_PHRASES, ...AI_OPENERS]) {
      const match = pattern.exec(value)?.[0];
      if (match && !own.includes(match)) found.add(match);
    }
  }
  if (found.size === 0) return null;
  const quoted = [...found].slice(0, QUALITY_RULES.maxPhrases).map((phrase) => `“${phrase}”`);
  return { code: "ai_phrase", severity: "warn", message: `Sounds like AI: ${quoted.join(", ")}. Say it your way.` };
}

// ---- Repetition and duplicates ------------------------------------------------------

function repeatedRun(words: string[]): string | null {
  const size = QUALITY_RULES.repeatedRun;
  const firstSeen = new Map<string, number>();
  for (let i = 0; i + size <= words.length; i++) {
    const run = words.slice(i, i + size).join(" ");
    const seen = firstSeen.get(run);
    if (seen === undefined) firstSeen.set(run, i);
    // Overlapping runs ("no no no no no no") aren't two mentions
    else if (i - seen >= size) return run;
  }
  return null;
}

function repetitionIssue(texts: string[]): QualityIssue | null {
  for (let i = 0; i < texts.length; i++) {
    for (let j = 0; j < i; j++) {
      if (nearlySame(texts[i], texts[j])) {
        return { code: "repetition", severity: "warn", message: `Posts ${j + 1} and ${i + 1} say nearly the same thing.` };
      }
    }
  }
  const seen = new Set<string>();
  for (const sentence of texts.flatMap(sentencesOf)) {
    const words = wordsOf(sentence);
    if (words.length < QUALITY_RULES.minSentenceWords) continue;
    const key = words.join(" ");
    if (seen.has(key)) return { code: "repetition", severity: "warn", message: `The same sentence appears twice: “${clip(sentence)}”` };
    seen.add(key);
  }
  const run = repeatedRun(texts.flatMap(wordsOf));
  return run ? { code: "repetition", severity: "warn", message: `“${run}” appears more than once.` } : null;
}

function duplicateIssue(texts: string[], recent: QualityContext["recent"]): QualityIssue | null {
  const match = recent.find((other) => texts.some((text) => nearlySame(text, other.text)));
  if (!match) return null;
  return {
    code: "duplicate",
    severity: "warn",
    message: match.label ? `Nearly the same as your draft “${clip(match.label)}”.` : "Nearly the same as another recent reply of yours.",
  };
}

// ---- Unsupported claims ----------------------------------------------------------------

const NUMBER = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;
const PEOPLE = "users|customers|clients|founders|subscribers|followers|signups|sign-ups|downloads|companies|teams|businesses|creators|developers|people";
const NUMBER_CLAIMS: RegExp[] = [
  new RegExp(String.raw`[$€£]\s?${NUMBER}\s?[kmb]?\b`, "g"),
  // "100%" as an opener is agreement (see AI_OPENERS), not a number
  new RegExp(String.raw`(?!^100%)(?<![\d.,])${NUMBER}\s?(?:%|percent\b)`, "g"),
  new RegExp(String.raw`(?<![\d.,])${NUMBER}x\b`, "g"),
  // "your first 10 customers" is advice, and "in 2025 founders…" is a year
  new RegExp(String.raw`(?<!first )(?<![\d.,$€£])(?<!\b(?:in|since|by|until|before|after|from) (?=(?:19|20)\d\d\s))${NUMBER}\s?[kmb]?\+?\s(?:\p{L}+\s)?(?:${PEOPLE})\b`, "gu"),
];

const ACTIONS =
  "built|launched|shipped|sold|grew|scaled|raised|founded|hired|helped|worked|spent|earned|made|lost|closed|tested|tried|interviewed|surveyed|analy[sz]ed|doubled|tripled|saved|generated|cut|reduced|increased|improved|signed|won|hit|reached";
/** "If I built…" is a thought, not a claim */
const FIRST_PERSON = new RegExp(String.raw`(?<!\bif )\b(?:i|we)(?:'ve| have)?\s(?:(?:just|recently|once|already|also|personally)\s)?(?:${ACTIONS})\b`);
/** The sentence is about the user: someone else's post can't vouch for it */
const ABOUT_THE_USER = /\b(?:i|we|my|our|ours|mine|me|us)\b/;
/** Day 79: "the 37% drop surprised me" is about their number: only the reaction is the user's */
const REACTION = /\b(?:surprise[sd]?|surprising|shock(?:s|ed)?|amaze[sd]?|str(?:ikes|uck)|bother(?:s|ed)?|worr(?:ies|ied)|intrigue[sd]?|fascinate[sd]?|stood out|stands out|sticks? with|stuck with)(?: to)? (?:me|us)\b/g;
/** "no guarantee", "isn't proven to", "never guaranteed": the opposite of a promise */
const NOT_NEGATED = String.raw`(?<!(?:\b(?:no|not|never|without)|n't)\s(?:\w+\s){0,2})`;

const AUTHORITY_CLAIMS: RegExp[] = [
  /\b(?:studies|study|research|surveys?|data|science|experts?) (?:shows?|proves?|says?|suggests?|agrees?|confirms?)\b/,
  /\baccording to (?:a|an|the|recent|new) (?:\p{L}+ )?(?:study|studies|research|survey|report|data)\b/u,
  /\b(?:my|our) (?:customers?|clients?|users?) (?:says?|said|tells?|told|loves?|loved)\b/,
  new RegExp(String.raw`${NOT_NEGATED}\bproven to\b`),
  new RegExp(String.raw`${NOT_NEGATED}\bguaranteed?\b`),
];

const UNIT: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9 };

/** A whole number with its currency and unit; digits inside a word or a link's slug aren't one */
const NUMBER_KEY = new RegExp(String.raw`(?:([$€£])\s?|(?<![\p{L}\p{N}$€£]|\d[.,]))(${NUMBER})(?:\s?(%|(?:percent|[kmbx])(?![\p{L}\p{N}])))?(?![\p{L}\p{N}])`, "gu");

/** "10k" = "10,000"; percentages, multipliers and money stay apart from plain numbers */
function numberKeys(text: string): string[] {
  return [...plain(withoutLinks(text)).matchAll(NUMBER_KEY)].map(([, currency, digits, suffix]) => {
    const value = Number(digits.replace(/,/g, "")) * (UNIT[suffix ?? ""] ?? 1);
    return `${currency ?? ""}${value}${suffix === "%" || suffix === "percent" ? "%" : suffix === "x" ? "x" : ""}`;
  });
}

const FILLER = new Set(["that", "this", "with", "from", "have", "your", "their", "they", "them", "what", "when", "then", "than", "just", "were", "been", "into", "about", "after", "before", "more", "most", "very", "once", "already", "also"]);
const stem = (word: string) => word.replace(/'s$/, "").replace(/(?:ing|ed|es|s)$/, "");

/**
 * Whether most of what the sentence says is something Scout knows about the
 * user, and none of it only comes from the other person's words (a borrowed
 * story can be close to the user's own).
 */
function supported(sentence: string, factWords: Set<string>, sourceWords: Set<string>): boolean {
  const action = new RegExp(`^(?:${ACTIONS})$`);
  const content = wordsOf(sentence).filter((word) => word.length >= 4 && !FILLER.has(word) && !action.test(word));
  const unknown = content.map(stem).filter((word) => !factWords.has(word));
  if (content.length === 0 || unknown.some((word) => sourceWords.has(word))) return false;
  return 1 - unknown.length / content.length >= QUALITY_RULES.claimSupport;
}

function claimIssues(texts: string[], facts: string, source: string): QualityIssue[] {
  const own = { text: plain(facts), numbers: new Set(numberKeys(facts)) };
  const anyone = { text: `${own.text} ${plain(source)}`, numbers: new Set([...own.numbers, ...numberKeys(source)]) };
  const factWords = new Set(wordsOf(facts).map(stem));
  const sourceWords = new Set(wordsOf(source).map(stem));
  const messages = new Set<string>();
  for (const text of texts) {
    // [placeholders] are the user's to fill in, not claims
    for (const sentence of sentencesOf(withoutLinks(text).replace(/\[[^\]]*\]/g, " "))) {
      const value = plain(sentence);
      const known = ABOUT_THE_USER.test(value.replace(REACTION, " ")) ? own : anyone;
      const numbers = NUMBER_CLAIMS.flatMap((pattern) => value.match(pattern) ?? []).filter((claim) => numberKeys(claim).some((key) => !known.numbers.has(key)));
      if (numbers.length > 0) messages.add(`“${numbers[0].trim()}” isn't in your profile or posts. Keep it only if it's true.`);
      else if (FIRST_PERSON.test(value) && !supported(sentence, factWords, sourceWords)) messages.add(`Check that this happened: “${clip(sentence)}”`);
      for (const pattern of AUTHORITY_CLAIMS) {
        const match = pattern.exec(value)?.[0];
        if (match && !known.text.includes(match)) messages.add(`“${match}” needs a source, or cut it.`);
      }
    }
  }
  return [...messages].slice(0, QUALITY_RULES.maxClaims).map((message) => ({ code: "unsupported_claim", severity: "warn", message }));
}

function clip(text: string, max = 80): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

// ---- The gate --------------------------------------------------------------------------

/** Every issue of one draft (a reply, a post, or a thread's posts), what blocks it first */
export function checkQuality(texts: string[], context: QualityContext): QualityIssue[] {
  const posts = texts.filter((text) => text.trim());
  if (posts.length === 0) return [];
  return [
    // On the full list: "Post 3" is the third box on screen, empty ones included
    lengthIssue(texts),
    duplicateIssue(posts, context.recent),
    repetitionIssue(texts),
    ...claimIssues(posts, context.facts, context.source),
    phraseIssue(posts, context.ownWriting),
  ].filter((issue): issue is QualityIssue => issue !== null);
}

// ---- The optional AI self-check -----------------------------------------------------------

export type SelfCheckFinding = { quote: string; note: string };

/** Keeps only findings that quote the draft word for word: anything else is the model's invention */
export function verifiedFindings(findings: SelfCheckFinding[], texts: string[], max = 5): SelfCheckFinding[] {
  const draft = plain(texts.join("\n"));
  return findings
    .map((finding) => ({ quote: finding.quote.trim(), note: finding.note.trim().slice(0, 200) }))
    .filter((finding) => finding.quote && finding.note && draft.includes(plain(finding.quote)))
    .slice(0, max)
    .map((finding) => ({ ...finding, quote: clip(finding.quote, 120) }));
}
