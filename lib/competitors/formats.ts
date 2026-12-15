// Day 51 Competitor Intelligence: content formats of a post, by simple
// deterministic rules on its text (no AI). Conservative: a post matches a
// format only on clear markers, and many posts match none ("other").
// X doesn't give Scout media for cached posts, so media isn't a format here.

export const CONTENT_FORMATS = ["question", "thread", "how_to", "story", "announcement", "link"] as const;
export type ContentFormat = (typeof CONTENT_FORMATS)[number];

export const FORMAT_LABEL: Record<ContentFormat, string> = {
  question: "Questions",
  thread: "Threads",
  how_to: "How-to and tips",
  story: "Personal stories",
  announcement: "Announcements",
  link: "Link shares",
};

/** One line on how each format is recognized, shown next to it */
export const FORMAT_RULE: Record<ContentFormat, string> = {
  question: "The opening line ends with a question mark.",
  thread: "Self-declared: the author marks it as a thread (🧵, \"1/\", \"a thread\"). Scout doesn't see X's thread metadata, so it isn't verified.",
  how_to: "Opens with how-to, tips, steps, lessons or a numbered list.",
  story: "First person about something that happened (\"I learned\", \"when I\", \"years ago\").",
  announcement: "Launch words (\"introducing\", \"just launched\", \"now live\", \"we shipped\").",
  link: "Contains a link.",
};

const THREAD = /🧵|(^|\s)1\s?\/\s?\d*(\s|$)|\b(a )?thread\b\s*(:|👇|⬇)/iu;
const HOW_TO = /^(how to|here'?s how|\d+\s+(ways|tips|lessons|steps|things|mistakes|rules)\b|(tips|lessons|steps)\s*(for|to|i)\b)|\n\s*(1[.)]|•|-)\s+\S[\s\S]*\n\s*(2[.)]|•|-)\s+\S/i;
const STORY = /\b(i (learned|realized|remember|quit|started|built|failed|spent|made|lost|got)|when i\b|years ago|last (year|week|month) i|my first\b)/i;
const ANNOUNCEMENT = /\b(introducing|announcing|just (launched|shipped|released)|we('| a)re live|now live|we (launched|shipped|released)|is (now )?available|launching today)\b/i;
const LINK = /https?:\/\/\S+/i;

/** The formats this post clearly shows (possibly none) */
export function classifyFormats(text: string): ContentFormat[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const first = trimmed.split("\n")[0].trim();
  const formats: ContentFormat[] = [];
  if (first.endsWith("?")) formats.push("question");
  if (THREAD.test(trimmed)) formats.push("thread");
  if (HOW_TO.test(trimmed)) formats.push("how_to");
  if (STORY.test(trimmed)) formats.push("story");
  if (ANNOUNCEMENT.test(trimmed)) formats.push("announcement");
  if (LINK.test(trimmed)) formats.push("link");
  return formats;
}

/** Stored formats, keeping only known ones (null stays unknown) */
export function knownFormats(stored: string[] | null): ContentFormat[] | null {
  if (stored === null) return null;
  return stored.filter((f): f is ContentFormat => (CONTENT_FORMATS as readonly string[]).includes(f));
}
