// Day 78 Hook Generator: the ways to open a post Scout offers, and what a
// suggested opening must pass before the user sees it. Pure: no I/O, no AI.
//
// The styles are ordinary ways to open, the same list for everyone. Nothing
// here comes from other accounts' posts: what Scout observes about those stays
// behind COMPETITOR_INTELLIGENCE_ENABLED (lib/content/patterns.ts).

import type { Trend } from "@/db/schema";
import { checkQuality, nearlySame, type QualityContext } from "@/lib/quality/checks";
import { LIFECYCLE_LABEL, PROMOTABLE, trendLifecycle } from "@/lib/trends/lifecycle";

import { classifyHook, CLICKBAIT_RISK, type HookType } from "./patterns";
import { type ContentFormat, countXChars } from "./types";

/** No "number", "announcement" or "curiosity": they need a fact Scout can't supply, or withhold the point */
export const HOOK_STYLES = ["question", "problem", "how_to", "opinion", "contrarian", "personal_story"] as const satisfies readonly HookType[];
export type HookStyle = (typeof HOOK_STYLES)[number];

export const HOOK_STYLE_LABEL: Record<HookStyle, string> = {
  question: "Question",
  problem: "Problem first",
  how_to: "Something to learn",
  opinion: "Clear opinion",
  contrarian: "Against the usual advice",
  personal_story: "From your experience",
};

/** What each style asks of the AI */
export const HOOK_STYLE_GUIDE: Record<HookStyle, string> = {
  question: "a genuine question their audience would want to answer",
  problem: "names a specific problem their audience has",
  how_to: "says plainly what the reader will learn",
  opinion: "states a view this person could defend",
  contrarian: "disagrees with common advice, only if their expertise or the context supports it; otherwise leave this style out",
  personal_story: "starts from their own experience, with a [placeholder] for every detail their profile doesn't state",
};

/** An opening line, not the whole post */
export const MAX_HOOK_CHARS = 140;

export type RawHook = { style: HookStyle; hook: string; angle: string; format: ContentFormat };
/** `notes`: what the user should check before using it */
export type HookSuggestion = RawHook & { notes: string[] };

/** The opening itself: one line, without the quotes a model likes to put around it */
function cleanHook(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  // Only a pair around the whole line: quotes inside it are the hook's own
  return (/^["“]([^"“”]*)["”]$/.exec(line)?.[1] ?? line).trim();
}

function isClickbait(hook: string): boolean {
  const reading = classifyHook(hook);
  return reading.status === "classified" && [reading.hook, ...reading.alternatives].some((type) => CLICKBAIT_RISK.has(type));
}

/**
 * The openings worth showing, at most one per style. Dropped: empty or too
 * long, clickbait, AI phrasing, nearly the same as an earlier one. A claim
 * Scout can't support or a likeness to a recent draft stays, with a note:
 * only the user knows whether it's true or meant.
 */
export function screenHooks(raw: RawHook[], context: QualityContext): HookSuggestion[] {
  const kept: HookSuggestion[] = [];
  for (const item of raw) {
    const hook = cleanHook(item.hook);
    if (!hook || countXChars(hook) > MAX_HOOK_CHARS || isClickbait(hook)) continue;
    if (kept.some((other) => other.style === item.style || nearlySame(other.hook, hook))) continue;
    const issues = checkQuality([hook], context);
    if (issues.some((issue) => issue.code === "ai_phrase")) continue;
    const angle = item.angle.trim().slice(0, 400);
    // The draft is told to take this angle: an invented number in it would end up in the post
    const claims = checkQuality([angle], context).filter((issue) => issue.code === "unsupported_claim");
    kept.push({ style: item.style, hook, angle, format: item.format, notes: [...new Set([...issues, ...claims].map((issue) => issue.message))] });
  }
  return kept;
}

/** Day 79: whether a written post starts with the opening the user picked; case, spacing and the shape of quotes don't matter */
export function opensWith(post: string, hook: string): boolean {
  const same = (text: string) => text.normalize("NFKC").replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim().toLowerCase();
  return same(post).startsWith(same(hook));
}

/** Why a trend is a weak basis for content now; null when it's a good one. The user may still choose it. */
export function trendCaution(trend: Trend, now: Date): string | null {
  const read = trendLifecycle(trend, now);
  return PROMOTABLE.has(read.lifecycle) ? null : `${LIFECYCLE_LABEL[read.lifecycle]}: ${read.reason}`;
}
