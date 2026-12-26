import "server-only";

import { z } from "zod";

import { getDraft, insertDrafts } from "@/db/queries/content";
import { getRecentPostsForProfile } from "@/db/queries/posts";
import { recentDraftTexts } from "@/db/queries/quality";
import type { ContentDraft, Profile } from "@/db/schema";
import {
  CAPTION_LIMIT,
  cut,
  MAX_REPURPOSED_POSTS,
  MAX_SOURCE_CHARS,
  MIN_SOURCE_CHARS,
  REPURPOSE_TARGETS,
  type RepurposeResult,
  screenCaption,
  screenPieces,
} from "@/lib/content/repurpose";
import { CONTENT_GOALS, GOAL_LABEL } from "@/lib/content/types";
import { contentRepurposingEnabled } from "@/lib/features";
import { type QualityContext, statedIn } from "@/lib/quality/checks";
import { assertStillHeld, type GenerationLease } from "@/services/ai/lease";
import { track } from "@/services/analytics/track";
import { callAi, GOAL_GUIDE, guard, leased, RULES, type StudioResult, userContext, voiceExamples } from "@/services/content/studio";
import { writingGuidance } from "@/services/personalization/personalization";
import { aboutUser } from "@/services/quality/gate";

// P2 Content Repurposing: something the user already wrote (pasted, or one of
// their drafts) becomes X posts, an X thread or an Instagram caption. One paid
// call per click, from the writing budget (recorded as content generation).
// No X or Instagram call. Pasted text is never stored: a new draft keeps only
// its own posts and the point they make.

const RECENT_DAYS = 30;
const OWN_POSTS = 100;

export const repurposeInputSchema = z
  .object({
    target: z.enum(REPURPOSE_TARGETS),
    goal: z.enum(CONTENT_GOALS),
    text: z.string().trim().min(MIN_SOURCE_CHARS).max(MAX_SOURCE_CHARS).optional(),
    draftId: z.uuid().optional(),
  })
  // Exactly one source
  .refine((input) => (input.text === undefined) !== (input.draftId === undefined));
type RepurposeInput = z.infer<typeof repurposeInputSchema>;

const piecesSchema = z.object({
  pieces: z.array(
    z.object({
      title: z.string().describe("A short internal name for the draft"),
      point: z.string().describe("The point this piece makes and the facts from source it rests on, in one or two sentences"),
      posts: z.array(z.string()),
    }),
  ),
});
const captionSchema = z.object({ caption: z.string() });

const SOURCE_RULE = `source is something this person wrote themselves. Rework it: keep its meaning, facts and opinions, and add none of your own. Never state anything source doesn't say, and never make a claim stronger than it is there. Leave out what doesn't fit rather than squeezing it in.
Each result must make sense to someone who never saw source: never mention "the article", "this post" or that it was reworked.`;

const TARGET_GUIDE: Record<RepurposeInput["target"], string> = {
  posts: `Write up to ${MAX_REPURPOSED_POSTS} separate X posts from source, each about a different point and complete on its own. Fewer is right when source holds fewer points worth a post. Each piece has exactly one entry in posts.`,
  thread:
    "Write one X thread from source: a single piece whose posts are the thread, at most 8 posts. Only as many as source has points for: two are fine, and never pad. A first post that makes people want to read on, one point per post in a logical order, and a clear ending. Don't number posts unless it helps.",
  caption: `Write one Instagram caption from source. It's not an X post, so the 280-character limit doesn't apply: at most 1,200 characters (Instagram allows ${CAPTION_LIMIT}). The first line has to work alone, because the rest is folded. Short paragraphs with an empty line between them. No links: they can't be clicked in a caption. Don't describe a photo or video: you don't know what it will show.`,
};

export function repurpose(profile: Profile, raw: z.input<typeof repurposeInputSchema>, now = new Date()): Promise<StudioResult<RepurposeResult>> {
  if (!contentRepurposingEnabled()) return Promise.resolve({ ok: false, message: "Reusing your writing isn't available right now." });
  const input = repurposeInputSchema.safeParse(raw);
  if (!input.success) {
    return Promise.resolve({
      ok: false,
      message: `Paste ${MIN_SOURCE_CHARS} to ${MAX_SOURCE_CHARS.toLocaleString("en-US")} characters of your own writing, or pick one of your drafts.`,
    });
  }
  return leased<RepurposeResult>(profile, "repurpose", (lease) => repurposeLeased(profile, input.data, now, lease));
}

async function repurposeLeased(profile: Profile, input: RepurposeInput, now: Date, lease: GenerationLease): Promise<StudioResult<RepurposeResult>> {
  const draft = input.draftId ? await getDraft(profile.id, input.draftId) : undefined;
  if (input.draftId && !draft) return { ok: false, message: "Draft not found." };
  const source = input.text ?? draft!.posts.join("\n\n");
  // A stored thread can be far longer than what may be pasted: the same bound on what one call costs
  if (source.length > MAX_SOURCE_CHARS) {
    return { ok: false, message: `This draft is too long to rework at once (over ${MAX_SOURCE_CHARS.toLocaleString("en-US")} characters). Paste one part of it instead.` };
  }
  const blocked = await guard(profile);
  if (blocked) return { ok: false, message: blocked };

  const [examples, guidance, posts, drafts] = await Promise.all([
    voiceExamples(profile, source),
    writingGuidance(profile),
    getRecentPostsForProfile(profile.id, OWN_POSTS),
    recentDraftTexts(profile.id, draft?.id ?? null, new Date(now.getTime() - RECENT_DAYS * 86_400_000)),
  ]);
  const instructions = `${RULES}
${SOURCE_RULE}
${TARGET_GUIDE[input.target]}${guidance.length ? `\nLearned from this user's own choices:\n${guidance.map((line) => `- ${line}`).join("\n")}` : ""}`;
  const body = {
    user: userContext(profile),
    goal: { label: GOAL_LABEL[input.goal], guide: GOAL_GUIDE[input.goal] },
    source,
    voiceExamples: examples,
  };
  // Only text the user pasted speaks for them: a draft may be Scout's own words, so its claims are still noted
  const own = posts.map((post) => post.content);
  const context: QualityContext = {
    recent: drafts.flatMap((other) => other.posts.map((text) => ({ text, label: other.title }))),
    facts: [...aboutUser(profile), ...own, statedIn(input.text ?? "")].join("\n"),
    source: "",
    ownWriting: [...own, input.text ?? ""].join("\n"),
  };
  const props = { target: input.target, source: draft ? "draft" : "text" };

  if (input.target === "caption") {
    const result = await callAi(profile, "content_generation", captionSchema, "content_caption", instructions, body);
    const caption = result ? screenCaption(result.caption, context) : null;
    if (!caption) return { ok: false, message: "Couldn't write it this time. Try again." };
    await track("content_repurposed", { profileId: profile.id, props });
    return { ok: true, target: "caption", caption };
  }

  const target = input.target;
  const result = await callAi(profile, "content_generation", piecesSchema, "content_repurpose", instructions, body);
  const pieces = result ? screenPieces(result.pieces, target, context) : [];
  if (pieces.length === 0) return { ok: false, message: "Couldn't write it this time. Try again." };
  await assertStillHeld(lease);
  const saved = await insertDrafts(profile.id, pieces.map((piece) => toDraft(piece, target, input.goal, draft)));
  await track("content_repurposed", { profileId: profile.id, props });
  return { ok: true, target, drafts: saved.map((row, i) => ({ id: row.id, title: row.title, preview: row.posts[0], notes: pieces[i].notes })) };
}

/** Regenerate later works from the idea (the piece's point), since the source isn't kept */
function toDraft(piece: { title: string; point: string; posts: string[] }, target: "posts" | "thread", goal: RepurposeInput["goal"], source: ContentDraft | undefined) {
  const format = target === "thread" ? ("thread" as const) : ("post" as const);
  // The draft's page shows it as "Idea": the point, not the first post again. Topic and hook stay equal:
  // the quality gate then knows the AI wrote it and lets it support nothing
  const hook = cut(piece.point || piece.title, 280);
  return {
    title: piece.title,
    goal,
    format,
    tone: source?.tone ?? ("conversational" as const),
    length: "medium" as const,
    posts: piece.posts,
    topic: hook,
    idea: { hook, description: piece.point, format, audience: "", why: source ? "Reworked from one of your drafts" : "Reworked from your own text" },
    // A draft written about a trend stays about it
    sourceTrendId: source?.sourceTrendId ?? null,
  };
}
