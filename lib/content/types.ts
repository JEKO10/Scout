// Day 31 Content Studio: options, limits and X character counting. Pure.

import { xWeightedLength } from "@/lib/replies/xIntent";

export const CONTENT_GOALS = ["grow_audience", "build_authority", "generate_leads", "start_conversations", "educate", "promote_product"] as const;
export type ContentGoal = (typeof CONTENT_GOALS)[number];
export const GOAL_LABEL: Record<ContentGoal, string> = {
  grow_audience: "Grow audience",
  build_authority: "Build authority",
  generate_leads: "Generate leads",
  start_conversations: "Start conversations",
  educate: "Educate audience",
  promote_product: "Promote product",
};

export const CONTENT_FORMATS = ["post", "thread"] as const;
export type ContentFormat = (typeof CONTENT_FORMATS)[number];

export const CONTENT_TONES = ["professional", "conversational", "bold", "educational"] as const;
export type ContentTone = (typeof CONTENT_TONES)[number];

export const CONTENT_LENGTHS = ["short", "medium", "long"] as const;
export type ContentLength = (typeof CONTENT_LENGTHS)[number];

export const DRAFT_STATUSES = ["draft", "ready"] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

/** Edits that rewrite one post only, never the whole draft */
export const SECTION_ACTIONS = ["hook", "shorten", "expand", "clarity", "alternative", "tone"] as const;
export type SectionAction = (typeof SECTION_ACTIONS)[number];

export const X_POST_LIMIT = 280;
export const MAX_THREAD_POSTS = 15;
/** Stored text per post: generous for X Premium long posts, bounded for storage */
export const MAX_POST_CHARS = 4000;

/**
 * Characters as X counts them for the 280 limit: every link counts as 23,
 * and most emoji and CJK characters count as 2. Day 69: the reply editor's
 * count, so every counter and the quality checks agree.
 */
export function countXChars(text: string): number {
  return xWeightedLength(text);
}

export type IdeaSuggestion = {
  hook: string;
  description: string;
  format: ContentFormat;
  audience: string;
  why: string;
  /** Day 78: the user picked this hook as the opening: drafts start with it as written */
  keepHook?: boolean;
};

export type ContentReview = {
  assessment: string;
  improvements: string[];
  revised: string[] | null;
};

/** X's own composer, prefilled; the user still has to post */
export function xIntentUrl(text: string): string {
  return `https://x.com/intent/post?text=${encodeURIComponent(text)}`;
}
