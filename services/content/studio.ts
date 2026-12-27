import "server-only";

import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";

import {
  deleteDraft,
  getDiscoveryTopicNames,
  getDraft,
  getRecentLeadProblems,
  getTrendsForContent,
  insertDraft,
  lastContentAiCallAt,
  updateDraft,
} from "@/db/queries/content";
import { insertRevision } from "@/db/queries/inbox";
import { getRecentPostsForProfile } from "@/db/queries/posts";
import { getTrend } from "@/db/queries/trends";
import type { ContentDraft, Profile, Trend } from "@/db/schema";
import type { AiOperation } from "@/db/schema";
import { type AutoCallLimits, costCeilingUsd } from "@/lib/ai/ceiling";
import { AI_MODELS, getOpenAI } from "@/lib/ai/client";
import { outputOrNull } from "@/lib/ai/limits";
import { withUntrustedRule } from "@/lib/ai/untrusted";
import { AiLimitError } from "@/lib/billing/limitError";
import { opensWith } from "@/lib/content/hooks";
import { isPatternKey, patternBrief, type PatternKey } from "@/lib/content/patterns";
import {
  CONTENT_FORMATS,
  CONTENT_GOALS,
  CONTENT_LENGTHS,
  CONTENT_TONES,
  type ContentFormat,
  type ContentGoal,
  type ContentReview,
  DRAFT_STATUSES,
  GOAL_LABEL,
  type IdeaSuggestion,
  MAX_POST_CHARS,
  MAX_THREAD_POSTS,
  SECTION_ACTIONS,
} from "@/lib/content/types";
import { competitorIntelligenceEnabled, hookGeneratorEnabled, styleLearningEnabled } from "@/lib/features";
import { safeErrorMessage } from "@/lib/logging/safeError";
import { currentStatus, isPromotable } from "@/lib/trends/lifecycle";
import { acquireLease, assertStillHeld, BUSY_MESSAGE, type GenerationLease, LEASE_SECONDS } from "@/services/ai/lease";
import { recordAiUsage } from "@/services/ai/usage";
import { track } from "@/services/analytics/track";
import { getUsageBudget } from "@/services/billing/budget";
import { writingGuidance } from "@/services/personalization/personalization";
import { hasTextBeyondLinks } from "@/services/scout-brain/prompt";
import { resolveScoutBrain } from "@/services/scout-brain/resolveBrain";
import { pickRelevantPosts } from "@/services/scout-brain/retrieval";

/** An estimate per call (docs/cost-model.md), to keep Content Studio inside the writing budget */
export const CONTENT_USD = 0.025;
/** One AI request at a time: the next waits this long after the previous */
export const MIN_SECONDS_BETWEEN_CALLS = 4;
const MAX_OUTPUT_TOKENS = 1800;

export type StudioResult<T = object> = ({ ok: true } & T) | { ok: false; message: string };

// ---- Shared prompt rules ------------------------------------------------------

export const RULES = `You write X content for one specific person, described by their Scout profile. It must sound like them, not like an AI or a marketer.
Never invent: personal experiences, customer stories or testimonials, revenue or other numbers, product features or capabilities, case studies or research. When a post needs a specific example or number only the user knows, write an editable placeholder in square brackets, e.g. [your example: the first tool you tried].
No clickbait, no exaggerated claims, no hashtags unless they'd naturally use one, at most one emoji and only if their voice uses emoji.
No AI or marketing phrasing: "game-changer", "delve", "unlock", "landscape", "In today's world", "Here's the thing", "Let's dive in". Open with the point itself, not a warm-up, and be specific to their field.
voiceExamples (when given) are their real posts: match their rhythm, length and wording habits; never copy them.
Vary sentence structure. Every single post must be at most 280 characters.`;

export const GOAL_GUIDE: Record<ContentGoal, string> = {
  grow_audience: "Useful or interesting enough that the right people would follow them for more. No follower promises.",
  build_authority: "Show real understanding of their field: a clear point of view, specific and correct.",
  generate_leads: "Speak to a problem their ideal customers have; helpful first. Mention what they offer only if it fits, once, plainly.",
  start_conversations: "Invite replies: a genuine question or a take people will want to add to.",
  educate: "Teach one thing clearly and practically.",
  promote_product: "Present what they offer honestly, only with facts from their profile; lead with the problem it solves.",
};

const LENGTH_GUIDE = {
  post: { short: "under 140 characters", medium: "140–220 characters", long: "220–280 characters" },
  thread: { short: "3–4 posts", medium: "5–7 posts", long: "8–10 posts" },
} as const;

// ---- Guards --------------------------------------------------------------------

/**
 * Day 47.1: one paid Studio generation per draft (or per new draft / idea
 * list) at a time, across tabs and instances. Limits refused before the
 * call (monthly cap, spending safety, a lease lost) come back as messages.
 */
export async function leased<T extends object>(
  profile: Profile,
  target: string,
  fn: (lease: GenerationLease) => Promise<StudioResult<T>>,
): Promise<StudioResult<T>> {
  const lease = await acquireLease(profile.id, "content_studio", target, LEASE_SECONDS.content);
  if (!lease) return { ok: false, message: BUSY_MESSAGE };
  try {
    return await fn(lease);
  } catch (error) {
    if (error instanceof AiLimitError) return { ok: false, message: error.message };
    throw error;
  } finally {
    await lease.release();
  }
}

/** Budget and request pacing, checked on the server before any AI call */
export async function guard(profile: Profile): Promise<string | null> {
  const last = await lastContentAiCallAt(profile.id);
  if (last && Date.now() - last.getTime() < MIN_SECONDS_BETWEEN_CALLS * 1000) {
    return "One request at a time. Try again in a few seconds.";
  }
  if ((await getUsageBudget(profile)).remaining.replyUsd < CONTENT_USD) {
    return "Your monthly writing budget (shared with reply drafts) is used up. It resets next month.";
  }
  return null;
}

export async function callAi<T extends z.ZodType>(
  profile: Profile,
  operation: AiOperation,
  schema: T,
  name: string,
  instructions: string,
  input: unknown,
  auto?: AutoCallLimits,
): Promise<z.infer<T> | null> {
  const body = JSON.stringify(input);
  const guarded = withUntrustedRule(instructions);
  // Day 38 automatic preparation: the call's worst case is reserved first (the gate throws to stop it)
  if (auto) await auto.gate(costCeilingUsd(AI_MODELS.reply, [guarded, body], auto.maxOutputTokens));
  const response = await getOpenAI(profile.id).responses.parse({
    model: AI_MODELS.reply,
    instructions: guarded,
    input: body,
    max_output_tokens: auto?.maxOutputTokens ?? MAX_OUTPUT_TOKENS,
    ...(auto ? { reasoning: { effort: "low" as const } } : {}),
    text: { format: zodTextFormat(schema, name) },
  // An automatic call is made once: a hidden SDK retry could spend past its reservation
  }, auto ? { maxRetries: 0 } : undefined);
  await recordAiUsage({ profileId: profile.id, operation }, response);
  const parsed = schema.safeParse(outputOrNull(response, operation));
  return parsed.success ? parsed.data : null;
}

// ---- Context -------------------------------------------------------------------

/** Who the user is: Scout Brain first, onboarding answers as fallback */
export function userContext(profile: Profile) {
  const brain = resolveScoutBrain(profile);
  return {
    occupation: profile.occupation,
    knownFor: brain?.goals.knownFor.map((item) => item.label) ?? profile.knownFor,
    audience: brain?.goals.targetAudience.map((item) => item.label) ?? profile.targetAudience,
    topics: brain?.interests.topics.map((item) => item.label).slice(0, 10) ?? profile.topics,
    expertise: brain?.interests.expertise?.map((item) => item.area).slice(0, 6) ?? [],
    offers: profile.leadProfile ? { product: profile.leadProfile.product, problemsItSolves: profile.leadProfile.problems } : null,
    voice: brain
      ? {
          summary: brain.voice.summary,
          tone: brain.voice.tone.map((item) => item.label),
          avoid: brain.voice.avoid.map((item) => item.label),
          emoji: brain.voice.emojiUsage,
          capitalization: brain.voice.capitalization,
        }
      : profile.voiceDescription,
    rules: profile.replyRules,
  };
}

/** A trend as stored: what Scout observed and, if written, its AI insight. Nothing added. */
export function trendContext(trend: Trend) {
  return {
    title: trend.label,
    // Day 59.1: the status as of now, never a stored "rising" the lifecycle no longer supports
    status: currentStatus(trend, new Date()),
    relevanceToUser: trend.relevance,
    observed: trend.summary,
    oftenMentioned: trend.terms,
    insight: trend.insight
      ? {
          summary: trend.insight.summary,
          discussion: trend.insight.discussion,
          recurringQuestions: trend.insight.recurringQuestions,
          whyItMatters: trend.insight.whyItMatters,
          angles: trend.insight.angles,
        }
      : null,
  };
}

/** Day 65: the chosen structure, as the AI gets it; none while comparing accounts is off, whatever the request says */
const structureFor = (pattern: string | undefined) => (pattern && competitorIntelligenceEnabled() ? patternBrief(pattern as PatternKey) : null);

/** Day 78: the opening the user picked from the Hook Generator */
const KEEP_HOOK_RULE =
  "The user chose idea.hook as the opening: start the first post with it, word for word, [placeholders] included, then deliver on it. If the length is too short for both, go over it, never over 280 characters a post. idea.description is the angle to take.";

/** Day 60: a structure the user chose comes from other accounts' patterns: the principle only */
const STRUCTURE_RULE =
  "structure: a way to open or build the post that the user chose. Apply it as a principle in their own voice and on their own topic. It comes from patterns in other accounts' posts: never imitate any account's wording, and skip it if it would need a claim the user can't support.";

// ---- Ideas ---------------------------------------------------------------------

const ideasSchema = z.object({
  ideas: z.array(
    z.object({
      hook: z.string(),
      description: z.string(),
      format: z.enum(CONTENT_FORMATS),
      audience: z.string(),
      why: z.string().describe("Why it fits this user's goal and expertise"),
    }),
  ),
});

export const ideasInputSchema = z.object({
  goal: z.enum(CONTENT_GOALS),
  topic: z.string().trim().max(200).optional(),
  trendId: z.uuid().optional(),
  /** Day 60: a hook or format the user picked from their content patterns */
  pattern: z.string().refine(isPatternKey).optional(),
});

/**
 * Five ideas from what Scout already knows: the Brain, what the user offers,
 * their Discovery topics, saved/top trends and recurring lead problems. No X
 * calls; the trend data is the cached one.
 */
export function generateIdeas(profile: Profile, raw: z.input<typeof ideasInputSchema>): Promise<StudioResult<{ ideas: IdeaSuggestion[] }>> {
  return leased(profile, "ideas", () => generateIdeasLeased(profile, raw));
}

async function generateIdeasLeased(profile: Profile, raw: z.input<typeof ideasInputSchema>): Promise<StudioResult<{ ideas: IdeaSuggestion[] }>> {
  const input = ideasInputSchema.safeParse(raw);
  if (!input.success) return { ok: false, message: "Pick a goal first." };
  const blocked = await guard(profile);
  if (blocked) return { ok: false, message: blocked };

  const trend = input.data.trendId ? await getTrend(profile.id, input.data.trendId) : undefined;
  if (input.data.trendId && !trend) return { ok: false, message: "Trend not found." };
  const [trends, discoveryTopics, leadProblems] = await Promise.all([
    // A trend the user picked stands; otherwise only ones Scout may put forward (not cooling, not insufficient)
    trend ? Promise.resolve([trend]) : getTrendsForContent(profile.id, 10).then((rows) => rows.filter(isPromotable).slice(0, 4)),
    getDiscoveryTopicNames(profile.id),
    getRecentLeadProblems(profile.id),
  ]);

  const structure = structureFor(input.data.pattern);
  const result = await callAi(
    profile,
    "content_ideas",
    ideasSchema,
    "content_ideas",
    `${RULES}
Suggest 5 distinct content ideas for X for this person and goal. Use their topics, expertise and the context given (trends, discovery topics, recurring customer problems). If a trend is given, every idea is about that trend and uses only what it says.
Recurring customer problems are summaries: use them as themes only, never as quotes, and never refer to specific people.
hook: a possible opening line. format: "post" or "thread".${structure ? `\n${STRUCTURE_RULE}` : ""}`,
    {
      user: userContext(profile),
      goal: { id: input.data.goal, label: GOAL_LABEL[input.data.goal], guide: GOAL_GUIDE[input.data.goal] },
      topic: input.data.topic ?? null,
      trends: trends.map(trendContext),
      discoveryTopics,
      recurringCustomerProblems: leadProblems,
      structure,
    },
  );
  if (!result) return { ok: false, message: "Couldn't come up with ideas this time. Try again." };
  await track("content_ideas_generated", { profileId: profile.id, props: { goal: input.data.goal } });
  return { ok: true, ideas: result.ideas.slice(0, 5).map((idea) => ({ ...idea, hook: idea.hook.slice(0, 280), description: idea.description.slice(0, 400) })) };
}

// ---- Drafts --------------------------------------------------------------------

const draftSchema = z.object({ title: z.string(), posts: z.array(z.string()) });

export const writeInputSchema = z.object({
  goal: z.enum(CONTENT_GOALS),
  format: z.enum(CONTENT_FORMATS),
  tone: z.enum(CONTENT_TONES),
  length: z.enum(CONTENT_LENGTHS),
  topic: z.string().trim().max(300).optional(),
  idea: z
    .object({ hook: z.string().max(280), description: z.string().max(400), format: z.enum(CONTENT_FORMATS), audience: z.string().max(200), why: z.string().max(400), keepHook: z.boolean().optional() })
    .optional(),
  trendId: z.uuid().optional(),
  pattern: z.string().refine(isPatternKey).optional(),
});

function cleanPosts(posts: string[], format: ContentFormat): string[] {
  const cleaned = posts.map((post) => post.trim().slice(0, MAX_POST_CHARS)).filter(Boolean);
  return format === "post" ? cleaned.slice(0, 1) : cleaned.slice(0, MAX_THREAD_POSTS);
}

async function writePosts(profile: Profile, input: z.infer<typeof writeInputSchema>, trend: Trend | undefined, guidance: string[] = [], auto?: AutoCallLimits) {
  const { keepHook: picked, ...idea } = input.idea ?? {};
  const keepHook = Boolean(picked) && hookGeneratorEnabled();
  // A picked opening is the structure: never a second one on top of it
  const structure = keepHook ? null : structureFor(input.pattern);
  return callAi(
    profile,
    "content_generation",
    draftSchema,
    "content_draft",
    `${RULES}
Write ${input.format === "post" ? "one X post" : "an X thread"} for this person.
${input.format === "thread" ? "A thread: a first post that makes people want to read on, a logical progression with one point per post, and a clear ending. Don't number posts unless it helps." : ""}
Length: ${LENGTH_GUIDE[input.format][input.length]}. Tone: ${input.tone}, but still in their own voice.
title: a short internal name for the draft.${structure ? `\n${STRUCTURE_RULE}` : ""}${keepHook ?`\n${KEEP_HOOK_RULE}` : ""}${guidance.length ? `\nLearned from this user's own choices:\n${guidance.map((line) => `- ${line}`).join("\n")}` : ""}`,
    {
      user: userContext(profile),
      goal: { label: GOAL_LABEL[input.goal], guide: GOAL_GUIDE[input.goal] },
      topic: input.topic ?? null,
      // Scout names the structure it used in a prepared post's reason: gone with the structure itself
      idea: input.idea ? { ...idea, why: competitorIntelligenceEnabled() ? input.idea.why : input.idea.why.replace(/\s*Structure: [^.]*\.\s*$/, "") } : null,
      trend: trend ? trendContext(trend) : null,
      structure,
      voiceExamples: await voiceExamples(profile, [input.topic, input.idea?.hook, trend?.label].filter(Boolean).join(" ")),
    },
    auto,
  );
}

const VOICE_EXAMPLES = 3;

/**
 * Day 43: a few of the user's own published posts closest to the topic, as
 * voice examples (stored posts only: no X call; removed ones and the Brain's
 * evaluation holdout are never used). Original posts first, replies if
 * that's all they have.
 */
export async function voiceExamples(profile: Profile, about: string): Promise<string[]> {
  const holdout = new Set(resolveScoutBrain(profile)?.holdoutPostIds ?? []);
  const pool = (await getRecentPostsForProfile(profile.id, 100)).filter(
    (post) => !holdout.has(post.platformPostId) && hasTextBeyondLinks(post.content),
  );
  const originals = pool.filter((post) => post.kind !== "reply");
  return pickRelevantPosts(originals.length ? originals : pool, about, VOICE_EXAMPLES).map((post) => post.content.slice(0, MAX_POST_CHARS));
}

/**
 * Writes a new draft (post or thread) and saves it. Never published.
 * Day 38: the Home inbox prepares posts through here too ("scout" origin),
 * with what Scout learned from the user's Inbox decisions as guidance.
 */
export function createDraft(
  profile: Profile,
  raw: z.input<typeof writeInputSchema>,
  options: { origin?: "studio" | "scout"; guidance?: string[]; auto?: AutoCallLimits } = {},
): Promise<StudioResult<{ draftId: string; openingChanged?: boolean }>> {
  return leased(profile, "new_draft", (lease) => createDraftLeased(profile, raw, options, lease));
}

async function createDraftLeased(
  profile: Profile,
  raw: z.input<typeof writeInputSchema>,
  options: { origin?: "studio" | "scout"; guidance?: string[]; auto?: AutoCallLimits },
  lease: GenerationLease,
): Promise<StudioResult<{ draftId: string; openingChanged?: boolean }>> {
  const input = writeInputSchema.safeParse(raw);
  if (!input.success) return { ok: false, message: "Check the options." };
  if (!input.data.topic && !input.data.idea && !input.data.trendId) return { ok: false, message: "Pick an idea or write a topic first." };
  const blocked = await guard(profile);
  if (blocked) return { ok: false, message: blocked };
  const trend = input.data.trendId ? await getTrend(profile.id, input.data.trendId) : undefined;
  if (input.data.trendId && !trend) return { ok: false, message: "Trend not found." };

  // Day 50: what Scout learned applies to drafts the user asks for too (free: read from stored decisions)
  const result = await writePosts(profile, input.data, trend, options.guidance ?? (await writingGuidance(profile)), options.auto);
  const posts = result ? cleanPosts(result.posts, input.data.format) : [];
  if (!result || posts.length === 0) return { ok: false, message: "Couldn't write it this time. Try again." };
  await assertStillHeld(lease);
  const draft = await insertDraft(profile.id, {
    title: result.title.trim().slice(0, 120) || "Untitled draft",
    goal: input.data.goal,
    format: input.data.format,
    tone: input.data.tone,
    length: input.data.length,
    posts,
    topic: input.data.topic ?? input.data.idea?.hook ?? null,
    idea: input.data.idea ?? null,
    sourceTrendId: trend?.id ?? null,
    origin: options.origin ?? "studio",
  });
  await track("content_draft_created", { profileId: profile.id, props: { format: input.data.format, goal: input.data.goal } });
  // Day 79: the AI was asked to keep the picked opening word for word; when it didn't, the user is told
  const picked = input.data.idea?.keepHook && hookGeneratorEnabled() ? input.data.idea.hook : null;
  return { ok: true, draftId: draft.id, ...(picked && !opensWith(posts[0], picked) ? { openingChanged: true } : {}) };
}

/** Rewrites the whole draft with the same settings (the user asked for it explicitly) */
/**
 * Day 60.1: `pattern` is the structure the user chose for this draft (it
 * travels with the draft's page, validated here). Without one, regenerate
 * writes exactly as before: no structure is ever added on Scout's own.
 */
export function regenerateDraft(profile: Profile, draftId: string, { pattern }: { pattern?: unknown } = {}): Promise<StudioResult<{ posts: string[] }>> {
  if (pattern !== undefined && !isPatternKey(pattern)) return Promise.resolve({ ok: false, message: "Unknown structure." });
  return leased(profile, draftId, (lease) => regenerateDraftLeased(profile, draftId, pattern, lease));
}

async function regenerateDraftLeased(profile: Profile, draftId: string, pattern: PatternKey | undefined, lease: GenerationLease): Promise<StudioResult<{ posts: string[] }>> {
  const draft = await getDraft(profile.id, draftId);
  if (!draft) return { ok: false, message: "Draft not found." };
  const blocked = await guard(profile);
  if (blocked) return { ok: false, message: blocked };
  const trend = draft.sourceTrendId ? await getTrend(profile.id, draft.sourceTrendId) : undefined;
  const result = await writePosts(
    profile,
    { goal: draft.goal, format: draft.format, tone: draft.tone, length: draft.length, topic: draft.topic ?? undefined, idea: draft.idea ?? undefined, pattern },
    trend,
    await writingGuidance(profile),
  );
  const posts = result ? cleanPosts(result.posts, draft.format) : [];
  if (posts.length === 0) return { ok: false, message: "Couldn't rewrite it this time." };
  await assertStillHeld(lease);
  await updateDraft(profile.id, draftId, { posts, review: null });
  await keepAiVersion(profile.id, draft, posts[0]);
  return { ok: true, posts };
}

/**
 * Day 70: a post Scout prepared can be rewritten here by AI and approved on
 * Home: the AI's text is kept as a version there, so learning compares the
 * approved text with it and doesn't read the rewrite as the user's own edit.
 * Kind "original": it isn't an Inbox AI edit and doesn't count to their limit.
 */
async function keepAiVersion(profileId: string, draft: ContentDraft, text: string) {
  if (!styleLearningEnabled() || draft.origin !== "scout" || draft.format !== "post") return;
  try {
    await insertRevision({ profileId, itemKey: `draft:${draft.id}`, kind: "original", text, outcome: "accepted" });
  } catch (error) {
    // The paid rewrite is already saved: never shown as failed over a learning detail
    console.error("Keeping an AI version for learning failed", draft.id, safeErrorMessage(error));
  }
}

const sectionSchema = z.object({ text: z.string() });
const SECTION_GUIDE: Record<(typeof SECTION_ACTIONS)[number], string> = {
  hook: "Rewrite this opening so it's clearer and makes the right people want to read on. Same point, no clickbait.",
  shorten: "Make it noticeably shorter, keeping the point.",
  expand: "Expand it with one more useful detail or step, within 280 characters. Use a [placeholder] for anything only the user knows.",
  clarity: "Make it clearer and easier to read. Same meaning.",
  alternative: "Write a different version of this post: same point, a different way in.",
  tone: "Rewrite it in the requested tone, still in their voice.",
};

/**
 * Rewrites ONE post of a draft (the rest stays as it is): better hook,
 * shorter, longer, clearer, an alternative, or another tone.
 */
export function rewritePost(profile: Profile, draftId: string, index: number, action: string, tone?: string): Promise<StudioResult<{ text: string }>> {
  return leased(profile, draftId, (lease) => rewritePostLeased(profile, draftId, index, action, tone, lease));
}

async function rewritePostLeased(
  profile: Profile,
  draftId: string,
  index: number,
  action: string,
  tone: string | undefined,
  lease: GenerationLease,
): Promise<StudioResult<{ text: string }>> {
  const parsedAction = z.enum(SECTION_ACTIONS).safeParse(action);
  const parsedTone = tone === undefined ? null : z.enum(CONTENT_TONES).safeParse(tone);
  if (!parsedAction.success || (parsedTone && !parsedTone.success)) return { ok: false, message: "Unknown edit." };
  const draft = await getDraft(profile.id, draftId);
  if (!draft) return { ok: false, message: "Draft not found." };
  if (!Number.isInteger(index) || index < 0 || index >= draft.posts.length) return { ok: false, message: "That post doesn't exist." };
  const blocked = await guard(profile);
  if (blocked) return { ok: false, message: blocked };

  const result = await callAi(
    profile,
    "content_generation",
    sectionSchema,
    "content_section",
    `${RULES}
${SECTION_GUIDE[parsedAction.data]}${parsedTone?.success ? ` Tone: ${parsedTone.data}.` : ""}
Rewrite only the post marked "rewrite"; the others are context. Return only its new text.`,
    {
      user: userContext(profile),
      goal: GOAL_LABEL[draft.goal],
      format: draft.format,
      posts: draft.posts.map((text, i) => ({ position: i + 1, text, rewrite: i === index })),
    },
  );
  const text = result?.text.trim().slice(0, MAX_POST_CHARS);
  if (!text) return { ok: false, message: "Couldn't rewrite it this time." };
  await assertStillHeld(lease);
  // The draft as it is now: another edit saved meanwhile isn't undone
  const latest = (await getDraft(profile.id, draftId)) ?? draft;
  if (index >= latest.posts.length) return { ok: false, message: "That post doesn't exist anymore." };
  const posts = [...latest.posts];
  posts[index] = text;
  await updateDraft(profile.id, draftId, { posts });
  await keepAiVersion(profile.id, draft, text);
  await track("content_draft_edited", { profileId: profile.id, props: { action: parsedAction.data } });
  return { ok: true, text };
}

// ---- Review --------------------------------------------------------------------

const reviewSchema = z.object({
  assessment: z.string().describe("2-3 sentences, qualitative. No scores, percentages or predictions."),
  improvements: z.array(z.string()).describe("Up to 3 specific, actionable improvements"),
  revised: z.array(z.string()).nullable().describe("An improved version (same number of posts), or null if it's already good"),
});

/** Scout Content Review, on request only: hook, readability, audience fit, specificity, promo tone, unsupported claims, purpose */
export function reviewDraft(profile: Profile, draftId: string): Promise<StudioResult<{ review: ContentReview }>> {
  return leased(profile, draftId, (lease) => reviewDraftLeased(profile, draftId, lease));
}

async function reviewDraftLeased(profile: Profile, draftId: string, lease: GenerationLease): Promise<StudioResult<{ review: ContentReview }>> {
  const draft = await getDraft(profile.id, draftId);
  if (!draft) return { ok: false, message: "Draft not found." };
  const blocked = await guard(profile);
  if (blocked) return { ok: false, message: blocked };

  const result = await callAi(
    profile,
    "content_review",
    reviewSchema,
    "content_review",
    `${RULES}
Review this draft for: a clear hook, readability, relevance to their audience, specificity, unnecessary promotional language, claims it can't support (flag them), and a clear purpose for the goal.
Be honest and brief. Never give scores, percentages, viral potential or reach predictions.`,
    { user: userContext(profile), goal: GOAL_LABEL[draft.goal], format: draft.format, posts: draft.posts },
  );
  if (!result) return { ok: false, message: "Couldn't review it this time." };
  const review: ContentReview = {
    assessment: result.assessment.trim().slice(0, 600),
    improvements: result.improvements.slice(0, 3).map((item) => item.trim().slice(0, 300)),
    revised: result.revised ? cleanPosts(result.revised, draft.format) : null,
  };
  await assertStillHeld(lease);
  await updateDraft(profile.id, draftId, { review });
  await track("content_reviewed", { profileId: profile.id });
  return { ok: true, review };
}

// ---- Manual edits and management (no AI) -------------------------------------

export const editSchema = z.object({
  title: z.string().trim().min(1, "Give the draft a name.").max(120),
  posts: z
    .array(z.string().max(MAX_POST_CHARS, "A post is too long to store."))
    .min(1, "A draft needs at least one post.")
    .max(MAX_THREAD_POSTS, `A thread can have up to ${MAX_THREAD_POSTS} posts.`),
  status: z.enum(DRAFT_STATUSES),
});

export async function saveDraftEdits(profile: Profile, draftId: string, raw: z.input<typeof editSchema>): Promise<StudioResult> {
  const parsed = editSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the draft." };
  const draft = await getDraft(profile.id, draftId);
  if (!draft) return { ok: false, message: "Draft not found." };
  const posts = parsed.data.posts.map((post) => post.trim()).filter(Boolean);
  if (posts.length === 0) return { ok: false, message: "A draft needs at least one post." };
  if (draft.format === "post" && posts.length > 1) return { ok: false, message: "A single post has one part. Switch to a thread for more." };
  await updateDraft(profile.id, draftId, { title: parsed.data.title, posts, status: parsed.data.status });
  // Day 79: the review's own version, taken as it is, is Scout's writing, not the user's edit
  if (posts[0] !== draft.posts[0] && posts[0] === draft.review?.revised?.[0]) await keepAiVersion(profile.id, draft, posts[0]);
  await track("content_draft_edited", { profileId: profile.id, props: { action: "manual" } });
  if (draft.status !== "ready" && parsed.data.status === "ready") await track("content_marked_ready", { profileId: profile.id });
  return { ok: true };
}

export async function duplicateDraft(profile: Profile, draftId: string): Promise<StudioResult<{ draftId: string }>> {
  const draft = await getDraft(profile.id, draftId);
  if (!draft) return { ok: false, message: "Draft not found." };
  const copy = await insertDraft(profile.id, {
    title: `${draft.title} (copy)`.slice(0, 120),
    goal: draft.goal,
    format: draft.format,
    tone: draft.tone,
    length: draft.length,
    posts: draft.posts,
    topic: draft.topic,
    idea: draft.idea,
    sourceTrendId: draft.sourceTrendId,
    status: "draft",
  });
  return { ok: true, draftId: copy.id };
}

export async function removeDraft(profile: Profile, draftId: string): Promise<StudioResult> {
  return (await deleteDraft(profile.id, draftId)) ? { ok: true } : { ok: false, message: "Draft not found." };
}

/** The user says they posted it on X; Scout can't see that itself */
export async function confirmPublished(profile: Profile, draftId: string): Promise<StudioResult> {
  const updated = await updateDraft(profile.id, draftId, { publishedConfirmedAt: new Date() });
  if (!updated) return { ok: false, message: "Draft not found." };
  await track("content_publish_confirmed", { profileId: profile.id });
  return { ok: true };
}

export type { ContentDraft };
