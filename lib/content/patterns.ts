// Day 60 Hook & Format Analyzer: how observed posts open and are built, and
// which of those patterns go with stronger engagement. Pure and
// deterministic: no database, X or AI, and every time-dependent result takes
// `now` from the caller.
//
// Four separate questions, never blended into one score:
//   1. Frequency: how often a pattern appears.
//   2. Performance: how those posts did against the same author's usual post.
//   3. Evidence strength: whether the sample is big and varied enough to say so.
//   4. Personal fit: whether the pattern suits this user's voice and rules.
// Findings are associations in the accounts the user tracks, never causes,
// never "all of X", and never a prediction of engagement.
//
// Platform-independent on purpose: hooks, structure and evidence take text,
// an author, a time and one engagement number. What is X-specific is only
// where the rows come from (services/content/patterns.ts) and the Day 51
// format markers reused below.

import { classifyFormats, type ContentFormat as PostFormat, FORMAT_LABEL } from "@/lib/competitors/formats";
import { lengthBucket, median } from "@/lib/growth/analyze";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

// ---- Hooks ---------------------------------------------------------------------------

export const HOOK_TYPES = [
  "problem",
  "contrarian",
  "question",
  "list",
  "how_to",
  "number",
  "personal_story",
  "announcement",
  "opinion",
  "curiosity",
] as const;
export type HookType = (typeof HOOK_TYPES)[number];

export const HOOK_LABEL: Record<HookType, string> = {
  problem: "Problem-first",
  contrarian: "Contrarian statement",
  question: "Direct question",
  list: "List introduction",
  how_to: "Educational promise",
  number: "Number or statistic",
  personal_story: "Personal experience",
  announcement: "Announcement",
  opinion: "Strong opinion",
  curiosity: "Curiosity gap",
};

/** One line on how each hook is recognized, shown next to it */
export const HOOK_RULE: Record<HookType, string> = {
  problem: "The opening names a problem, mistake or struggle (\"most founders struggle with…\", \"stop wasting…\").",
  contrarian: "The opening goes against common advice (\"unpopular opinion\", \"X is overrated\", \"you don't need…\").",
  question: "The opening is a real question: it starts with a question word and ends with a question mark.",
  list: "The opening announces a numbered list (\"5 lessons…\", \"3 mistakes…\").",
  how_to: "The opening promises to teach (\"how to…\", \"here's how…\", \"a quick guide…\").",
  number: "The opening leads with a figure (\"$40k\", \"73%\", \"10 years\").",
  personal_story: "The opening tells something that happened to the author (\"I quit…\", \"last year I…\").",
  announcement: "The opening announces a launch (\"introducing\", \"just shipped\", \"now live\").",
  opinion: "The opening states a firm view (\"I think…\", \"the truth is…\", \"X is underrated\").",
  curiosity: "The opening withholds the point (\"nobody talks about…\", \"the secret to…\").",
};

/** Withholds the point to get the click: never recommended on engagement alone */
export const CLICKBAIT_RISK: ReadonlySet<HookType> = new Set(["curiosity"]);

// Announcements reuse the Day 51 launch words (classifyHook below)
const RULES: Record<Exclude<HookType, "announcement">, RegExp> = {
  problem:
    /\b(struggl\w*|tired of|stop (wasting|doing|making|chasing)|wast(e|es|ing) (your )?(time|money|hours)|(the )?(biggest|real|hardest|#1|number one|most common) (problem|mistake|challenge|reason)|most (people|founders|teams|companies|businesses|startups|creators|developers|marketers|small businesses)\b.{0,50}\b(fail|struggle|don'?t|can'?t|never|wrong|waste)|(is|are) (broken|killing|hurting|costing)|pain points?|the problem (is|with))/i,
  contrarian:
    /\b(unpopular opinion|hot take|controversial (opinion|take)|contrary to popular|everyone (says|thinks|tells you)|(is|are) (overrated|a myth|dead)\b|myth:|you don'?t need (a|an|to|more)\b|stop (believing|listening to)|(conventional|common) wisdom)/i,
  question:
    /^(what|why|how|who|when|where|which|is|are|am|was|were|do|does|did|can|could|should|would|will|have|has|anyone|any|ever|isn'?t|aren'?t|don'?t|doesn'?t|quick question)\b[^?]*\?$/i,
  list: /^(\d{1,2}|three|four|five|six|seven|eight|nine|ten)\s+(\w+\s+){0,2}(ways|tips|lessons|steps|things|mistakes|rules|tools|reasons|ideas|habits|questions|books|signs|principles|frameworks|truths|takeaways|prompts|apps)\b/i,
  how_to:
    /^(how to\b|here'?s how\b|here'?s what (i|we|you)\b|how (i|we)\b|a (quick |simple |short )?(guide|playbook|breakdown)\b|everything you need to know\b|the (simple|easy|fastest|best) way to\b|learn (how|to)\b|step[- ]by[- ]step\b)/i,
  number: /^(\$|€|£)?\d[\d,.]*\s?(%|k\b|m\b|x\b|\+|years?\b|months?\b|days?\b|hours?\b|users\b|customers\b|people\b|followers\b)|\b\d+(\.\d+)?%|(\$|€|£)\d/i,
  personal_story:
    /^(i (learned|realized|remember|quit|started|built|failed|spent|made|lost|got|was|used to|tried|launched|hired|fired|sold|wrote|grew|moved|left|joined)\b|i'?ve (been|spent|built|learned|made|seen|tried)\b|when i\b|my first\b|last (year|week|month|night)\b|(\d+|two|three|four|five|ten) years ago\b|years ago\b|yesterday,? i\b|today,? i\b)/i,
  opinion:
    /^(i (think|believe|bet)\b|i'?m convinced\b|honestly,?\s|the truth is\b|here'?s the (thing|truth)\b|(this|that|it) is (the|a) (best|worst|only|biggest)\b|(always|never) \w+|.{3,60}\b(is|are) (underrated|the future|a scam|a trap|everything|non-negotiable)\b)/i,
  curiosity:
    /^(here'?s (a|the|what) (secret|thing nobody|truth nobody)|you won'?t believe|the secret (to|of)\b|(no ?one|nobody) (talks|tells you|is talking) about|what (no ?one|nobody) tells you|this (one )?(thing|trick|habit) (changed|will change)|i wish i (knew|had known)|the (one|only) thing)/i,
};

/** When an opening matches several hooks, the first here names it; the rest are kept */
const PRIORITY: HookType[] = ["announcement", "list", "how_to", "question", "contrarian", "curiosity", "problem", "personal_story", "number", "opinion"];

const LEADING_MENTIONS = /^(?:@\w{1,15}[\s,]+)+/;
const TRUNCATED = /(…|\.\.\.)\s*$/;

export type Opening = { line: string; sentence: string; truncated: boolean };

/**
 * The opening of a post: the first sentence of its first non-empty line,
 * after leading @mentions. Null without text. Later sentences never count.
 */
export function openingOf(text: string | null): Opening | null {
  if (text === null) return null;
  const trimmed = text.trim().replace(LEADING_MENTIONS, "");
  const line = trimmed.split("\n").map((l) => l.trim()).find((l) => l.length > 0);
  if (!line) return null;
  const sentence = (line.match(/^.+?[.!?](?=\s|$)/u)?.[0] ?? line).slice(0, 220).trim();
  // X shortens some text with an ellipsis: the opening may be cut too
  return { line: line.slice(0, 220), sentence, truncated: TRUNCATED.test(trimmed) && sentence === line };
}

/** Words almost every English post has; the rules below are English phrases */
const ENGLISH_WORDS = new Set(
  (
    "the a an to of and or but if so is are was were be been in on for with at by from about into than as my your our their his her its " +
    "you i we they he she it me us them this that these those what why how who when where which not no never always still just only more most " +
    "all every can can't don't doesn't isn't won't will would should could have has had do does did get make need want know think people here there"
  ).split(" "),
);
/** Very common words of other languages Scout's users write in: when they outnumber the English ones, the rules stay out */
const OTHER_WORDS = new Set(
  (
    "que los las el la por con para una del es de lo como pero " + // Spanish
    "der die das und ist ich nicht ihr wir sie über mit auf für ein eine " + // German
    "les des est une pour avec pas je vous nous sur dans " + // French
    "je sa se na za od da ili kako zašto što šta ima nije koji " + // Serbian, Croatian, Bosnian (Latin)
    "che di non per sono il gli " + // Italian
    "não você uma com os em" // Portuguese
  ).split(" "),
);

/**
 * Whether the hook rules can be trusted on this text: Latin letters, at
 * least one common English word (or too short to tell), and not more common
 * words of another language. A heuristic: other languages are left
 * unclassified rather than matched by accident ("Was denkt ihr?").
 */
export function looksEnglish(text: string): boolean {
  const words = text.toLowerCase().replace(/https?:\/\/\S+|@\w+|#\w+/g, " ").match(/[\p{L}']+/gu) ?? [];
  const letters = words.join("");
  if (!letters) return true;
  const latin = letters.match(/[a-z']/g)?.length ?? 0;
  if (latin / letters.length < 0.9) return false;
  const english = words.filter((w) => ENGLISH_WORDS.has(w)).length;
  const other = words.filter((w) => OTHER_WORDS.has(w)).length;
  if (other > 0 && other >= english) return false;
  return words.length < 3 || english > 0;
}

export type HookReading =
  | { status: "unavailable" }
  | { status: "unsupported_language" }
  | { status: "unclear"; truncated: boolean }
  | { status: "classified"; hook: HookType; alternatives: HookType[]; truncated: boolean };

/**
 * The hook of a post, by rules on its opening only. Unavailable without text
 * (never guessed); unclear when no rule matches (most posts are plain
 * statements, and that's fine). A question mark alone doesn't make a question.
 * English only: other languages are never classified.
 */
export function classifyHook(text: string | null): HookReading {
  const opening = openingOf(text);
  if (!opening) return { status: "unavailable" };
  if (!looksEnglish(text!)) return { status: "unsupported_language" };
  const { sentence, line, truncated } = opening;
  const matches = PRIORITY.filter((hook) => {
    if (hook === "announcement") return classifyFormats(sentence).includes("announcement");
    // A cut-off opening can't be shown to end with a question mark
    if (hook === "question") return !truncated && RULES.question.test(sentence);
    // "3 lessons from…:" often ends the first line rather than the first sentence
    if (hook === "list") return RULES.list.test(sentence) || RULES.list.test(line);
    return RULES[hook].test(sentence);
  });
  if (matches.length === 0) return { status: "unclear", truncated };
  return { status: "classified", hook: matches[0], alternatives: matches.slice(1), truncated };
}

// ---- Structure -------------------------------------------------------------------------

/** Media as a source reports it. No current X read records media, so callers pass null (unknown) */
export type MediaObservation = { kind: "image" | "video" | "gif"; durationMs?: number | null };

export type MediaReading =
  | { status: "not_recorded" }
  | { status: "none" }
  | { status: "observed"; kinds: MediaObservation["kind"][]; count: number; durationMs: number | null; audiovisual: "unavailable" };

export const AUDIOVISUAL_NOTE =
  "Scout reads the post's text and, when recorded, the media type. It doesn't watch videos: their spoken or visual hook, pacing, captions and editing aren't analyzed.";

export function mediaReading(media: MediaObservation[] | null | undefined): MediaReading {
  if (media === null || media === undefined) return { status: "not_recorded" };
  if (media.length === 0) return { status: "none" };
  const video = media.find((m) => m.kind === "video");
  return {
    status: "observed",
    kinds: [...new Set(media.map((m) => m.kind))],
    count: media.length,
    // Only a duration the source reported; never estimated
    durationMs: video?.durationMs ?? null,
    audiovisual: "unavailable",
  };
}

const LIST_LINE = /^\s*(\d{1,2}[.)]|[-•*▪→✅]|\d️⃣)\s+\S/u;
const CTA =
  /\b(follow (me|for|along)|subscribe|sign up|join (my|our|the)\b|link in (bio|comments|reply|the replies)|check (it )?out|dm me|reply with|comment (below|["“])|retweet|repost (this|if)|bookmark (this|for)|grab (it|your)|download|register|book a (call|demo)|try it( free)?|get (it|started|access))/i;
const THREAD_MARKER = /🧵|\b(a )?thread\b\s*(:|👇|⬇)/iu;
const LINK = /https?:\/\/\S+/i;

export type ContentStructure = {
  characters: number;
  length: "short" | "standard" | "long";
  lines: number;
  paragraphs: number;
  /** Two or more list lines */
  list: boolean;
  asksQuestion: boolean;
  callToAction: boolean;
  link: boolean;
  /** Day 51 format markers (lib/competitors/formats) */
  formats: PostFormat[];
  /** The author's own thread marker (🧵, "a thread:"): self-declared only. Numbering alone isn't one */
  selfDeclaredThread: boolean;
  /** X's conversation metadata isn't stored, so a thread is never verified */
  threadMetadata: "not_recorded";
  media: MediaReading;
};

export function structureOf(text: string, media?: MediaObservation[] | null): ContentStructure {
  const trimmed = text.trim();
  const lines = trimmed.split("\n").filter((l) => l.trim().length > 0);
  return {
    characters: [...trimmed].length,
    length: lengthBucket(trimmed),
    lines: lines.length,
    paragraphs: trimmed ? trimmed.split(/\n\s*\n/).filter((p) => p.trim()).length : 0,
    list: lines.filter((l) => LIST_LINE.test(l)).length >= 2,
    asksQuestion: /\?(\s|$)/.test(trimmed),
    callToAction: CTA.test(trimmed),
    link: LINK.test(trimmed),
    formats: trimmed ? classifyFormats(trimmed) : [],
    selfDeclaredThread: THREAD_MARKER.test(trimmed),
    threadMetadata: "not_recorded",
    media: mediaReading(media),
  };
}

// ---- Patterns and evidence --------------------------------------------------------------

/** Formats with performance analysis. "thread" is left out: X's thread metadata isn't stored */
export const PATTERN_FORMATS = ["question", "how_to", "story", "announcement", "link"] as const satisfies readonly PostFormat[];
type PatternFormat = (typeof PATTERN_FORMATS)[number];

export type PatternKey = `hook:${HookType}` | `format:${PatternFormat}`;

export const PATTERN_KEYS: readonly PatternKey[] = [...HOOK_TYPES.map((h) => `hook:${h}` as const), ...PATTERN_FORMATS.map((f) => `format:${f}` as const)];

/** Untrusted input (a URL, a form) naming a pattern */
export function isPatternKey(value: unknown): value is PatternKey {
  return typeof value === "string" && (PATTERN_KEYS as readonly string[]).includes(value);
}

export function patternLabel(key: PatternKey): string {
  const [dimension, value] = key.split(":") as ["hook" | "format", string];
  return dimension === "hook" ? HOOK_LABEL[value as HookType] : FORMAT_LABEL[value as PostFormat];
}

export type PatternPost = {
  authorId: string;
  handle: string;
  postedAt: Date;
  /** Null once the text is gone (cache expired, removed on X): hook unknown, never guessed */
  text: string | null;
  /** Formats stored when the post was read (Day 51), used once the text is gone; null: unknown */
  storedFormats: PostFormat[] | null;
  /** One engagement number, the same definition for every post compared; null: not known */
  engagement: number | null;
  /**
   * The earliest moment those numbers could have been read (when Scout first
   * fetched the post, or the user's own metrics reading); null: unknown. A
   * reading taken soon after publishing isn't compared with settled ones.
   */
  metricsAt: Date | null;
  /**
   * Day 62.5: true when `metricsAt` is the recorded moment X returned these
   * numbers; false or absent when it is only a bound (cached before Day
   * 62.5, or a CSV export whose read time isn't known). Day 62.5.1:
   * approximate readings are counted but never compared: their age at
   * reading, and so their band, isn't known.
   */
  metricsExact?: boolean;
};

/** Whose posts: tracked accounts' public posts and the user's own are never mixed */
export type PatternScope = "tracked_accounts" | "own_posts";
export type PatternStrength = "insufficient" | "limited" | "supported";
export type PatternPerformance = "above" | "similar" | "below";

export const STRENGTH_LABEL: Record<PatternStrength, string> = {
  insufficient: "Insufficient evidence",
  limited: "Limited evidence",
  supported: "Supported pattern",
};

/** Sample rules, documented on the page */
export const PATTERNS = {
  /** Only posts this recent are compared */
  windowDays: 60,
  /** Engagement read sooner than this after publishing may still be growing: counted, not compared */
  matureHours: 48,
  /** An author needs this many other mature posts with engagement (without the pattern) for a baseline */
  baselinePosts: 5,
  /** Fewer comparable posts or accounts: insufficient */
  minPosts: 5,
  minAuthors: 2,
  /** A supported pattern (tracked accounts) */
  supportedPosts: 15,
  supportedAuthors: 4,
  /** A supported pattern (the user's own posts: one author by definition) */
  supportedOwnPosts: 12,
  /** Share of mature posts whose engagement is known and was read after it settled */
  minCoverage: 0.8,
  /** Share of accounts that must point the same way */
  minAgreement: 2 / 3,
  /** One author with more than this share of comparable posts dominates */
  dominantShare: 0.5,
  /** Above / below the author's usual post */
  liftAbove: 1.2,
  /** A post this many times its author's usual engagement is an outlier */
  outlierMultiple: 5,
} as const;

/**
 * What one group of posts (a hook, a format, a topic) shows against the same
 * authors' other posts. Day 61: the one comparison every competitive
 * performance claim uses (hooks, Day 51 formats, topics).
 */
export type GroupEvidence = {
  /** Frequency */
  posts: number;
  authors: number;
  /** Of posts whose classification on this dimension is known */
  share: number;
  /** Posts with a settled reading, compared with the same author's posts read in the same age band */
  comparablePosts: number;
  comparableAuthors: number;
  /** Typical engagement relative to the same author's other posts (median of per-author medians) */
  relative: number | null;
  performance: PatternPerformance | null;
  strength: PatternStrength;
  strengthReason: string;
  /** Mature posts in the group whose engagement is known and was read after it settled */
  metricCoverage: number;
  /** Mature posts left out because their engagement was read early or at an unknown time */
  unsettled: number;
  /** Day 62.5.1: mature posts with engagement left out because their read time is only approximate */
  approximateReadings: number;
  dominantAuthor: string | null;
  outlier: { handle: string; multiple: number } | null;
  newestPostAt: Date | null;
  /** Accounts whose own comparison points above / below (handles), only with enough evidence overall */
  authorsAbove: string[];
  authorsBelow: string[];
};

export type PatternEvidence = GroupEvidence & {
  key: PatternKey;
  dimension: "hook" | "format";
  label: string;
  scope: PatternScope;
};

function patternKeys(post: PatternPost): { keys: PatternKey[]; hookKnown: boolean; formatKnown: boolean } {
  const keys: PatternKey[] = [];
  const hook = classifyHook(post.text);
  if (hook.status === "classified") keys.push(`hook:${hook.hook}`);
  const formats = post.text !== null ? classifyFormats(post.text) : post.storedFormats;
  for (const format of formats ?? []) if ((PATTERN_FORMATS as readonly string[]).includes(format)) keys.push(`format:${format as PatternFormat}`);
  return { keys, hookKnown: hook.status === "classified" || hook.status === "unclear", formatKnown: formats !== null };
}

const round2 = (value: number) => Math.round(value * 100) / 100;

function direction(relative: number): PatternPerformance {
  if (relative >= PATTERNS.liftAbove) return "above";
  if (relative <= 1 / PATTERNS.liftAbove) return "below";
  return "similar";
}

/**
 * Day 61: how long after publishing a post's numbers were read. Engagement
 * read 2 days and 2 months after posting isn't the same measurement, so a
 * post is only compared with posts read in the same band. The bands are
 * documented ranges, not identical periods.
 */
export const OBSERVATION_BANDS = [
  { id: "first_week", label: "2–7 days after posting", fromHours: PATTERNS.matureHours, toHours: 7 * 24 },
  { id: "first_month", label: "7–30 days after posting", fromHours: 7 * 24, toHours: 30 * 24 },
  { id: "later", label: "over 30 days after posting", fromHours: 30 * 24, toHours: Infinity },
] as const;
export type ObservationBand = (typeof OBSERVATION_BANDS)[number]["id"] | "early" | "unknown";

/** Database clocks keep microseconds, JavaScript milliseconds: a reading this little "ahead" of now is now */
const CLOCK_TOLERANCE_MS = 60_000;

/** The band of a reading; "early" (still growing) and "unknown" (no read time, or an impossible one) are never compared */
export function observationBand(post: Pick<PatternPost, "postedAt" | "metricsAt">, now: Date): ObservationBand {
  if (post.metricsAt === null || post.metricsAt.getTime() > now.getTime() + CLOCK_TOLERANCE_MS || post.metricsAt.getTime() < post.postedAt.getTime()) return "unknown";
  const hours = (Math.min(post.metricsAt.getTime(), now.getTime()) - post.postedAt.getTime()) / HOUR_MS;
  return OBSERVATION_BANDS.find((b) => hours >= b.fromHours && hours < b.toHours)?.id ?? "early";
}

/**
 * The shared comparison. For every group key: frequency, and performance
 * against the same author's other posts read in the same observation band.
 * One viral post can't carry a group (medians, per author), one prolific
 * author can't either (one vote per author, dominance check), missing
 * engagement stays missing (never zero), and a zero or missing baseline
 * compares nothing.
 */
export function compareGroups<K extends string, P extends PatternPost = PatternPost>(
  all: P[],
  classify: (post: P) => { keys: K[]; known: (key: K) => boolean },
  { scope, now, only }: { scope: PatternScope; now: Date; /** Groups from these posts only (e.g. about one trend); baselines still from all of an author's posts */ only?: (post: P) => boolean },
): Map<K, GroupEvidence> {
  const since = now.getTime() - PATTERNS.windowDays * DAY_MS;
  const posts = all.filter((p) => p.postedAt.getTime() <= now.getTime() && p.postedAt.getTime() >= since);
  const isMature = (p: P) => p.postedAt.getTime() <= now.getTime() - PATTERNS.matureHours * HOUR_MS;
  const bandOf = new Map(posts.map((p) => [p, observationBand(p, now)]));
  // Comparable only when the numbers were read once the post had settled: today's age alone doesn't say when they were read.
  // Day 62.5.1: and only at a recorded time; an approximate one could put the post in the wrong band
  const approximate = (p: P) => p.engagement !== null && p.metricsAt !== null && p.metricsExact !== true;
  const settled = (p: P) => p.engagement !== null && p.metricsExact === true && !["early", "unknown"].includes(bandOf.get(p)!);

  const everything = posts.map((post) => ({ post, ...classify(post) }));
  const read = everything.filter((r) => !only || only(r.post));
  const keys = [...new Set(read.flatMap((r) => r.keys))];

  /** Each author's usual post without this group, per observation band */
  const usual = (key: K) => {
    const values = new Map<string, number[]>();
    for (const r of everything) {
      if (r.keys.includes(key) || !settled(r.post)) continue;
      const slot = `${r.post.authorId}|${bandOf.get(r.post)}`;
      values.set(slot, [...(values.get(slot) ?? []), r.post.engagement!]);
    }
    const baseline = new Map<string, number>();
    for (const [slot, list] of values) {
      const typical = list.length >= PATTERNS.baselinePosts ? median(list) : null;
      if (typical !== null && typical > 0) baseline.set(slot, typical);
    }
    return baseline;
  };

  const result = new Map<K, GroupEvidence>();
  for (const key of keys) {
    const known = read.filter((r) => r.known(key));
    const group = read.filter((r) => r.keys.includes(key)).map((r) => r.post);
    const mature = group.filter(isMature);
    const baseline = usual(key);
    const slotOf = (p: P) => `${p.authorId}|${bandOf.get(p)}`;
    const comparable = mature.filter((p) => settled(p) && baseline.has(slotOf(p)));
    const ratios = comparable.map((p) => ({ post: p, ratio: p.engagement! / baseline.get(slotOf(p))! }));

    const perAuthor = new Map<string, number[]>();
    for (const { post, ratio } of ratios) perAuthor.set(post.authorId, [...(perAuthor.get(post.authorId) ?? []), ratio]);
    const authorValues = [...perAuthor.entries()].map(([author, values]) => ({ author, value: median(values)! }));
    const relative = authorValues.length ? median(authorValues.map((a) => a.value)) : null;

    const counts = [...perAuthor.entries()].map(([author, values]) => ({ author, n: values.length }));
    const top = counts.sort((a, b) => b.n - a.n)[0];
    const dominant = top && comparable.length > 0 && counts.length > 1 && top.n / comparable.length > PATTERNS.dominantShare ? top.author : null;
    const handleOf = (authorId: string) => group.find((p) => p.authorId === authorId)?.handle ?? authorId;

    const peak = [...ratios].sort((a, b) => b.ratio - a.ratio)[0];
    const outlier = peak && peak.ratio >= PATTERNS.outlierMultiple ? { handle: peak.post.handle, multiple: Math.round(peak.ratio * 10) / 10 } : null;
    const metricCoverage = mature.length ? mature.filter(settled).length / mature.length : 0;
    const approximateReadings = mature.filter(approximate).length;
    const unsettled = mature.filter((p) => p.engagement !== null && !settled(p) && !approximate(p)).length;

    const { strength, reason } = strengthOf({
      scope,
      posts: comparable.length,
      authors: perAuthor.size,
      coverage: metricCoverage,
      dominant: dominant !== null,
      agreement: relative === null ? 0 : authorValues.filter((a) => direction(a.value) === direction(relative)).length / authorValues.length,
    });
    const claims = strength !== "insufficient";
    const times = group.map((p) => p.postedAt.getTime());
    result.set(key, {
      posts: group.length,
      authors: new Set(group.map((p) => p.authorId)).size,
      share: known.length ? group.length / known.length : 0,
      comparablePosts: comparable.length,
      comparableAuthors: perAuthor.size,
      relative: relative === null ? null : round2(relative),
      // No claim about performance without enough comparable posts
      performance: !claims || relative === null ? null : direction(relative),
      strength,
      strengthReason: reason,
      metricCoverage: round2(metricCoverage),
      unsettled,
      approximateReadings,
      dominantAuthor: dominant ? handleOf(dominant) : null,
      outlier,
      newestPostAt: times.length ? new Date(Math.max(...times)) : null,
      authorsAbove: claims ? authorValues.filter((a) => direction(a.value) === "above").map((a) => handleOf(a.author)) : [],
      authorsBelow: claims ? authorValues.filter((a) => direction(a.value) === "below").map((a) => handleOf(a.author)) : [],
    });
  }
  return result;
}

/** Hooks and formats: frequency, performance and evidence strength for every one seen */
export function analyzePatterns(
  all: PatternPost[],
  { scope, now, only }: { scope: PatternScope; now: Date; /** Patterns from these posts only (e.g. about one trend); each author's usual post still from all of theirs */ only?: (post: PatternPost) => boolean },
): PatternEvidence[] {
  const groups = compareGroups<PatternKey>(
    all,
    (post) => {
      const { keys, hookKnown, formatKnown } = patternKeys(post);
      return { keys, known: (key) => (key.startsWith("hook:") ? hookKnown : formatKnown) };
    },
    { scope, now, only },
  );
  return [...groups.entries()]
    .map(([key, evidence]): PatternEvidence => ({ key, dimension: key.startsWith("hook:") ? "hook" : "format", label: patternLabel(key), scope, ...evidence }))
    .sort((a, b) => STRENGTH_RANK[b.strength] - STRENGTH_RANK[a.strength] || b.posts - a.posts || a.key.localeCompare(b.key));
}

const STRENGTH_RANK: Record<PatternStrength, number> = { insufficient: 0, limited: 1, supported: 2 };

function strengthOf(s: { scope: PatternScope; posts: number; authors: number; coverage: number; dominant: boolean; agreement: number }): { strength: PatternStrength; reason: string } {
  const accounts = (n: number) => `${n} ${n === 1 ? "account" : "accounts"}`;
  if (s.scope === "own_posts") {
    if (s.posts < PATTERNS.minPosts) return { strength: "insufficient", reason: `Needs ${PATTERNS.minPosts}+ of your posts with engagement to compare; has ${s.posts}.` };
    if (s.posts >= PATTERNS.supportedOwnPosts && s.coverage >= PATTERNS.minCoverage) return { strength: "supported", reason: `${s.posts} of your posts compared with your usual post.` };
    return { strength: "limited", reason: `${s.posts} of your posts compared with your usual post; ${PATTERNS.supportedOwnPosts}+ would make it a supported pattern.` };
  }
  if (s.posts < PATTERNS.minPosts || s.authors < PATTERNS.minAuthors) {
    return { strength: "insufficient", reason: `Needs ${PATTERNS.minPosts}+ comparable posts from ${PATTERNS.minAuthors}+ accounts; has ${s.posts} from ${accounts(s.authors)}.` };
  }
  const missing: string[] = [];
  if (s.posts < PATTERNS.supportedPosts) missing.push(`${PATTERNS.supportedPosts}+ comparable posts (has ${s.posts})`);
  if (s.authors < PATTERNS.supportedAuthors) missing.push(`${PATTERNS.supportedAuthors}+ accounts (has ${s.authors})`);
  if (s.dominant) missing.push("no single account behind most of it");
  if (s.coverage < PATTERNS.minCoverage) missing.push("settled engagement readings for most posts");
  if (s.agreement < PATTERNS.minAgreement) missing.push("accounts pointing the same way");
  if (missing.length === 0) return { strength: "supported", reason: `${s.posts} comparable posts from ${accounts(s.authors)}, most pointing the same way.` };
  return { strength: "limited", reason: `${s.posts} comparable posts from ${accounts(s.authors)}. A supported pattern needs ${missing.join(", ")}.` };
}

/** What the evidence says, in words; never more than the numbers allow */
export function evidenceText(e: GroupEvidence & { scope: PatternScope }): string {
  const seen = e.scope === "own_posts" ? `Observed in ${e.posts} of your own posts.` : `Observed in ${e.posts} posts from ${e.authors} ${e.authors === 1 ? "account" : "accounts"} you track.`;
  const unsettled = e.unsettled
    ? ` ${e.unsettled} ${e.unsettled === 1 ? "post was" : "posts were"} left out of the comparison: engagement read within ${PATTERNS.matureHours} hours of posting, or at an unknown time.`
    : "";
  const approximate = e.approximateReadings
    ? ` ${e.approximateReadings} more ${e.approximateReadings === 1 ? "was" : "were"} left out: Scout doesn't know exactly when their numbers were read, so their age at reading is unknown.`
    : "";
  if (e.performance === null || e.relative === null) return `${seen} Too few comparable posts to say how it performs.${unsettled}${approximate}`;
  const usual = e.scope === "own_posts" ? "your usual post" : "the same account's usual post";
  const how =
    e.performance === "above"
      ? `Typically ${e.relative}× the engagement of ${usual}`
      : e.performance === "below"
        ? `Typically below ${usual} (${e.relative}×)`
        : `About the same as ${usual}`;
  const early = e.strength === "limited" ? " An early signal." : "";
  const outlier = e.outlier ? ` One post by @${e.outlier.handle} did ${e.outlier.multiple}× its usual; medians keep it from carrying the pattern.` : "";
  return `${seen} ${how} (${e.comparablePosts} comparable posts, each against posts read at a similar age).${early}${outlier}${unsettled}${approximate}`;
}

export const SAMPLE_NOTE = "From the accounts you track, not all of X: an association, not a cause or a prediction.";

/**
 * Day 61: shown wherever a comparison feeds a recommendation. Day 62.5:
 * readings now carry their read time; older ones only a bound (when the post
 * was first cached), and those aren't compared (62.5.1). Most posts are
 * still read too soon.
 */
export const COMPARABILITY_NOTE =
  "Scout records when it reads each post's numbers; posts read before it started recording that (and CSV imports) only have an approximate read time, so they're counted but not compared. Scout reads most posts once, soon after posting, without paying to re-read them later, so few posts are read 7+ days after posting and many patterns stay unproven.";

/**
 * Day 62.5: of the posts with engagement numbers, how many have a recorded
 * read time, only an earliest possible one, or none. Shown next to the
 * comparability note so the label matches the data behind it.
 */
export function readingCoverage(posts: Pick<PatternPost, "engagement" | "metricsAt" | "metricsExact">[]): { exact: number; approximate: number; unknown: number } {
  const withNumbers = posts.filter((p) => p.engagement !== null);
  const exact = withNumbers.filter((p) => p.metricsAt !== null && p.metricsExact === true).length;
  const approximate = withNumbers.filter((p) => p.metricsAt !== null && p.metricsExact !== true).length;
  return { exact, approximate, unknown: withNumbers.length - exact - approximate };
}

export function readingCoverageText({ exact, approximate, unknown }: ReturnType<typeof readingCoverage>): string | null {
  const total = exact + approximate + unknown;
  if (total === 0) return null;
  const parts = [`${exact} with a recorded read time`];
  if (approximate) parts.push(`${approximate} with only an approximate read time (not compared)`);
  if (unknown) parts.push(`${unknown} with an unknown read time (not compared)`);
  return `Of ${total} posts with engagement numbers: ${parts.join(", ")}.`;
}

// ---- Personal fit ----------------------------------------------------------------------

export type VoiceSignals = {
  tone: string[];
  directness: "low" | "medium" | "high";
  formatting: string[];
  postStyle: string;
  perspective: "personal" | "institutional" | "mixed";
  avoid: string[];
};

export type FitContext = {
  /** From the Scout Brain; null before it exists */
  voice: VoiceSignals | null;
  /** The user's own standing rules (explicit preferences always win) */
  rules: string[];
  /** Patterns in the user's own posts */
  own: PatternEvidence[];
};

export type PatternFitLevel = "good" | "possible" | "poor" | "unknown";
export type PatternFit = { level: PatternFitLevel; reasons: string[] };

export const FIT_LABEL: Record<PatternFitLevel, string> = { good: "Suits you", possible: "Could suit you", poor: "Not your style", unknown: "Fit unknown" };

const NEGATIVE = /\b(no|never|don'?t|do not|avoid|stop|without|less)\b/i;
const SUBJECT: Partial<Record<PatternKey, RegExp>> = {
  "hook:question": /\bquestions?\b/i,
  "format:question": /\bquestions?\b/i,
  "hook:curiosity": /clickbait|curiosity|bait|hype|teas/i,
  "hook:contrarian": /hot takes?|contrarian|controvers|provocat/i,
  "hook:opinion": /hot takes?|strong opinions?|absolut/i,
  "hook:list": /\blists?\b|numbered|listicle/i,
  "format:how_to": /\blists?\b|numbered|listicle|how-?to/i,
  "hook:how_to": /how-?to|guides?\b/i,
  "hook:personal_story": /personal|stor(y|ies)|about (me|myself)/i,
  "format:story": /personal|stor(y|ies)|about (me|myself)/i,
  "hook:announcement": /promo|announce|self-promot|selling|pitch/i,
  "format:announcement": /promo|announce|self-promot|selling|pitch/i,
  "hook:number": /\bnumbers\b|stats|statistics/i,
  "hook:problem": /negativ|fear/i,
  "format:link": /\blinks?\b/i,
};

const POSITIVE: Partial<Record<PatternKey, (v: VoiceSignals) => string | null>> = {
  "hook:list": (v) => (/list|numbered|bullet|steps/i.test([...v.formatting, v.postStyle].join(" ")) ? "You already write in lists." : null),
  "format:how_to": (v) => (/list|numbered|bullet|steps|how-?to|tips/i.test([...v.formatting, v.postStyle].join(" ")) ? "You already write practical, step-by-step posts." : null),
  "hook:how_to": (v) => (/educat|teach|explain|practical|how-?to|tips/i.test([...v.tone, v.postStyle].join(" ")) ? "Teaching fits how you write." : null),
  "hook:question": (v) => (/question/i.test([...v.formatting, v.postStyle].join(" ")) ? "You often open with questions." : null),
  "format:question": (v) => (/question/i.test([...v.formatting, v.postStyle].join(" ")) ? "You often ask your audience questions." : null),
  "hook:personal_story": (v) => (v.perspective !== "institutional" && /stor|experience|personal|anecdot/i.test([...v.tone, v.postStyle].join(" ")) ? "You write from your own experience." : null),
  "format:story": (v) => (v.perspective !== "institutional" && /stor|experience|personal|anecdot/i.test([...v.tone, v.postStyle].join(" ")) ? "You write from your own experience." : null),
  "hook:contrarian": (v) => (v.directness === "high" || /contrarian|opinionated|bold|provocative|blunt/i.test(v.tone.join(" ")) ? "You write with strong, direct views." : null),
  "hook:opinion": (v) => (v.directness === "high" || /opinionated|bold|blunt|direct|confident/i.test(v.tone.join(" ")) ? "You state your views directly." : null),
  "hook:problem": (v) => (v.directness !== "low" && /practical|helpful|educat|direct|pragmatic|no-nonsense/i.test([...v.tone, v.postStyle].join(" ")) ? "Naming a concrete problem fits your practical tone." : null),
  "hook:number": (v) => (/data|analytic|precise|technical|numbers|metrics/i.test([...v.tone, v.postStyle].join(" ")) ? "You often work with numbers." : null),
};

const CAUTION: Partial<Record<PatternKey, (v: VoiceSignals) => string | null>> = {
  "hook:contrarian": (v) => (v.directness === "low" || /measured|cautious|diplomatic|gentle|nuanced/i.test(v.tone.join(" ")) ? "Your tone is measured: a contrarian opening may not sound like you." : null),
  "hook:personal_story": (v) => (v.perspective === "institutional" ? "You write for an organization, so a personal story may not fit." : null),
  "format:story": (v) => (v.perspective === "institutional" ? "You write for an organization, so a personal story may not fit." : null),
};

/**
 * Whether a pattern suits this user: their own rules first (they always
 * win), then their Scout Brain voice, then how it did in their own posts.
 * Popularity elsewhere never makes a pattern suitable on its own.
 */
export function patternFit(key: PatternKey, ctx: FitContext): PatternFit {
  const subject = SUBJECT[key];
  const rule = subject ? ctx.rules.find((r) => NEGATIVE.test(r) && subject.test(r)) : undefined;
  if (rule) return { level: "poor", reasons: [`You told Scout: "${rule}".`] };
  const avoided = subject ? ctx.voice?.avoid.find((a) => subject.test(a)) : undefined;
  if (avoided) return { level: "poor", reasons: [`Your Scout Brain notes you avoid this: "${avoided}".`] };

  const hook = key.startsWith("hook:") ? (key.slice(5) as HookType) : null;
  if (hook && CLICKBAIT_RISK.has(hook)) {
    if (ctx.voice?.directness === "high") return { level: "poor", reasons: ["It withholds the point; you write directly."] };
    return { level: "possible", reasons: ["It withholds the point to get the click, so Scout doesn't recommend it on engagement alone."] };
  }

  const reasons: string[] = [];
  let level: PatternFitLevel = ctx.voice ? "possible" : "unknown";
  const positive = ctx.voice ? POSITIVE[key]?.(ctx.voice) : null;
  const caution = ctx.voice ? CAUTION[key]?.(ctx.voice) : null;
  if (positive && !caution) {
    level = "good";
    reasons.push(positive);
  }
  if (caution) reasons.push(caution);

  const own = ctx.own.find((e) => e.key === key && e.strength !== "insufficient");
  if (own?.performance === "above") {
    level = "good";
    reasons.push(`Your own posts like this did better than your usual post (${own.comparablePosts} posts).`);
  } else if (own?.performance === "below") {
    if (level === "good") level = "possible";
    reasons.push(`Your own posts like this did worse than your usual post (${own.comparablePosts} posts).`);
  }
  if (reasons.length === 0) reasons.push(ctx.voice ? "Nothing in your voice or posts speaks for or against it." : "Build your Scout Brain so Scout can tell whether it suits you.");
  return { level, reasons };
}

// ---- Guidance --------------------------------------------------------------------------

const APPROACH: Partial<Record<PatternKey, string>> = {
  "hook:problem": "Open with a concrete problem your audience has, then show how to solve it.",
  "hook:contrarian": "Open with a view you actually hold that goes against common advice, and back it up.",
  "hook:question": "Open with a real question your audience is asking, then answer it from your experience.",
  "hook:list": "Announce a short numbered list in the first line, then deliver each point briefly.",
  "hook:how_to": "Promise one practical outcome in the first line, then teach it step by step.",
  "hook:number": "Lead with a real figure from your own work, then explain what it means.",
  "hook:personal_story": "Open with something that happened to you, then the lesson.",
  "hook:announcement": "Say what's new in the first line, then who it's for.",
  "hook:opinion": "State your view in the first line, then your reasons.",
  "format:question": "Ask your audience one clear question and join the replies.",
  "format:how_to": "Write practical tips or steps your audience can use today.",
  "format:story": "Tell a short story from your own experience with one clear lesson.",
  "format:announcement": "Share news about your own work plainly, with who it helps.",
  "format:link": "Share a useful link with your own one-line take on it.",
};

export type PatternGuidance = {
  key: PatternKey;
  label: string;
  evidence: PatternEvidence;
  fit: PatternFit;
  /** A principle to adapt, never anyone's wording */
  approach: string;
};

/**
 * Patterns worth trying: enough evidence, above the authors' usual post,
 * and not against the user's style. Clickbait never qualifies, however it
 * performs. Best evidence and best fit first.
 */
export function patternGuidance(observed: PatternEvidence[], ctx: FitContext, limit = 3): PatternGuidance[] {
  const FIT_RANK: Record<PatternFitLevel, number> = { good: 2, possible: 1, unknown: 1, poor: 0 };
  return observed
    .filter((e) => e.strength !== "insufficient" && e.performance === "above" && APPROACH[e.key])
    .filter((e) => !(e.dimension === "hook" && CLICKBAIT_RISK.has(e.key.slice(5) as HookType)))
    .map((e) => ({ key: e.key, label: e.label, evidence: e, fit: patternFit(e.key, ctx), approach: APPROACH[e.key]! }))
    .filter((g) => g.fit.level !== "poor")
    .sort(
      (a, b) =>
        STRENGTH_RANK[b.evidence.strength] - STRENGTH_RANK[a.evidence.strength] ||
        FIT_RANK[b.fit.level] - FIT_RANK[a.fit.level] ||
        (b.evidence.relative ?? 0) - (a.evidence.relative ?? 0) ||
        a.key.localeCompare(b.key),
    )
    .slice(0, limit);
}

/** A structure the user chose, for a writing prompt: a principle only, no one's wording */
export function patternBrief(key: PatternKey): { name: string; principle: string } | null {
  const principle = APPROACH[key];
  return principle ? { name: patternLabel(key), principle } : null;
}

/** One short line for Daily Mission and prompts: the approach and how strong its evidence is */
export function guidanceLine(g: PatternGuidance): string {
  return `${g.label}: ${g.approach} (${STRENGTH_LABEL[g.evidence.strength].toLowerCase()} in the accounts you track)`;
}

// ---- Trends ----------------------------------------------------------------------------

/** A tracked account's post is about a trend when it names the trend or two of its terms */
export function aboutTrend(text: string | null, trend: { label: string; terms: string[] }): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  if (trend.label.trim().length >= 3 && lower.includes(trend.label.trim().toLowerCase())) return true;
  return trend.terms.filter((t) => t.trim().length >= 3 && lower.includes(t.trim().toLowerCase())).length >= 2;
}

export type TrendApproach = {
  /** "trend": from tracked posts about this trend; "niche": from tracked posts in general */
  basis: "trend" | "niche";
  guidance: PatternGuidance;
  note: string;
};

/**
 * A suggested way to write about a trend, only for a trend Scout would put
 * forward (Day 59 lifecycle) and only from real evidence: trend-specific
 * when tracked posts about it support a pattern, otherwise clearly labeled
 * as general to the user's tracked accounts.
 */
export function trendApproach(input: {
  trend: { label: string; terms: string[] };
  promotable: boolean;
  posts: PatternPost[];
  niche: PatternGuidance[];
  ctx: FitContext;
  now: Date;
}): TrendApproach | null {
  if (!input.promotable) return null;
  const only = (p: PatternPost) => aboutTrend(p.text, input.trend);
  const specific = patternGuidance(analyzePatterns(input.posts, { scope: "tracked_accounts", now: input.now, only }), input.ctx, 1)[0];
  if (specific) return { basis: "trend", guidance: specific, note: `From posts about "${input.trend.label}" by accounts you track.` };
  const general = input.niche[0];
  if (general) return { basis: "niche", guidance: general, note: "From the accounts you track in general, not posts about this trend specifically." };
  return null;
}
