// P2 Content Repurposing: what the user's own writing can become, and what a
// result must pass before it's saved or shown. Pure: no I/O, no AI.

import { checkQuality, nearlySame, type QualityContext } from "@/lib/quality/checks";

import { MAX_POST_CHARS, MAX_THREAD_POSTS } from "./types";

export const REPURPOSE_TARGETS = ["posts", "thread", "caption"] as const;
export type RepurposeTarget = (typeof REPURPOSE_TARGETS)[number];
export const REPURPOSE_LABEL: Record<RepurposeTarget, string> = {
  posts: "Separate X posts (up to 3)",
  thread: "An X thread",
  caption: "An Instagram caption",
};

/** Pasted text: enough to hold a point, short enough for one affordable call */
export const MIN_SOURCE_CHARS = 100;
export const MAX_SOURCE_CHARS = 10_000;
export const MAX_REPURPOSED_POSTS = 3;
/** Instagram's own limit for a caption */
export const CAPTION_LIMIT = 2_200;

/** `point`: what the piece says, kept with its draft so a rewrite doesn't need the source */
export type RawPiece = { title: string; point: string; posts: string[] };
/** `notes`: what the user should check before using it */
export type Piece = RawPiece & { notes: string[] };

/** What the server returns: X pieces are saved as drafts, a caption is only shown */
export type RepurposeResult =
  | { target: "posts" | "thread"; drafts: { id: string; title: string; preview: string; notes: string[] }[] }
  | { target: "caption"; caption: { text: string; notes: string[] } };

/** Cut to a length without leaving half an emoji at the end: Postgres refuses one in JSON */
export function cut(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
}

/**
 * The draft the form works from: "" (pasted text) once the picked one is no
 * longer offered, so the form never shows one source and sends another.
 */
export function pickedDraft(draftId: string, offered: { id: string }[]): string {
  return offered.some((draft) => draft.id === draftId) ? draftId : "";
}

/**
 * The pieces worth saving: empty ones and near-copies of an earlier one are
 * dropped. Everything else a rule notices (a post over 280 characters, a
 * number that isn't in the source) stays with a note: the user paid for the
 * text and only they know whether it's true.
 */
export function screenPieces(raw: RawPiece[], target: "posts" | "thread", context: QualityContext): Piece[] {
  const kept: Piece[] = [];
  for (const item of raw) {
    const posts = item.posts.map((post) => cut(post.trim(), MAX_POST_CHARS)).filter(Boolean).slice(0, target === "thread" ? MAX_THREAD_POSTS : 1);
    if (posts.length === 0 || kept.some((other) => nearlySame(other.posts[0], posts[0]))) continue;
    kept.push({
      title: cut(item.title.trim(), 120) || "Untitled draft",
      point: cut(item.point.trim(), 400),
      posts,
      notes: checkQuality(posts, context).map((issue) => issue.message),
    });
    if (kept.length === (target === "thread" ? 1 : MAX_REPURPOSED_POSTS)) break;
  }
  return kept;
}

/** Characters as a person counts them: an emoji is one */
export const captionLength = (text: string) => [...text].length;

/** Null when there's nothing to show */
export function screenCaption(raw: string, context: QualityContext): { text: string; notes: string[] } | null {
  const text = cut(raw.trim(), MAX_POST_CHARS);
  if (!text) return null;
  // The 280 limit is X's, not Instagram's
  const notes = checkQuality([text], context).filter((issue) => issue.code !== "too_long").map((issue) => issue.message);
  const length = captionLength(text);
  if (length > CAPTION_LIMIT) notes.unshift(`It is ${length} characters; Instagram allows ${CAPTION_LIMIT}. Shorten it first.`);
  return { text, notes };
}
