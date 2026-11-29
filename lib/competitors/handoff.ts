// Day 51: the topic Competitor Intelligence hands to Content Studio through
// the URL (/studio?topic=…&from=competitors). Anyone can craft such a link, so
// the value is untrusted input: it only prefills the topic field, nothing is
// generated until the user clicks, and it's accepted only when it names one
// of the user's own topics. What's kept is the user's stored label, never the
// URL text, so a link can't place arbitrary words (or instructions) in the
// field. When the user does generate, the topic goes to the AI as a data
// field of the JSON input (Zod-capped at 200), never into the instructions.

export const HANDOFF_TOPIC_MAX = 120;

/** The user's own topic named by the URL value, or "" for anything else */
export function handoffTopic(raw: unknown, allowedTopics: readonly string[]): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw
    .normalize("NFC")
    // Control and invisible formatting characters (zero-width, bidi overrides)
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned.length > HANDOFF_TOPIC_MAX) return "";
  const wanted = cleaned.toLowerCase();
  return allowedTopics.find((topic) => topic.trim().toLowerCase() === wanted)?.trim() ?? "";
}
