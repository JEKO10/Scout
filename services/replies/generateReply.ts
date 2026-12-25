import "server-only";

import { zodTextFormat } from "openai/helpers/zod";

import { getLeadByOpportunity } from "@/db/queries/leads";
import { getOpportunityForProfile } from "@/db/queries/opportunities";
import { getProfileById } from "@/db/queries/profiles";
import { getCurrentReplies, type ReplySet, saveReplyDrafts } from "@/db/queries/replies";
import { type AutoCallLimits, costCeilingUsd } from "@/lib/ai/ceiling";
import { AI_MODELS, getOpenAI } from "@/lib/ai/client";
import { MAX_OUTPUT_TOKENS, outputOrNull } from "@/lib/ai/limits";
import { replyDraftSchema, replyDraftsSchema } from "@/lib/ai/schemas/reply";
import { untrustedText, withUntrustedRule } from "@/lib/ai/untrusted";
import { APPROACH_DETAIL, assessmentOf, type EngagementApproach } from "@/lib/leads/intent";
import type { LeadProfile } from "@/lib/leads/types";
import { splitQuotedPost } from "@/lib/posts/quotedPost";
import { REPLY_STYLE_INFO, type ReplyStyle } from "@/lib/replies/styles";
import { acquireLease, type GenerationLease, LEASE_SECONDS } from "@/services/ai/lease";
import { recordAiUsage } from "@/services/ai/usage";
import { track } from "@/services/analytics/track";
import { getUsageBudget } from "@/services/billing/budget";

import { buildReplyContext, type ReplyContext } from "./buildReplyContext";

// Day 43: one prompt for one or two drafts. "{DRAFTS}" says how many.
const INSTRUCTIONS_TEMPLATE = `You write replies on X for one specific person, described by their Scout Brain, using a few of their real past posts as voice examples. For one post you write {DRAFTS}, each in a style the user picked (given with the post).

Every draft:
- Sound exactly like them: perspective ("I" or "we"), tone, sentence length, vocabulary, capitalization, emoji habits and measuredHabits. Aim near their median reply length.
- Build on the suggested angle. It is the point to make; say it in their words, don't copy it.
- Add something to the conversation: a specific point, distinction, example or experience from their brain or past posts.
- Never restate or summarize the original post.
- When the post quotes another post: you reply to the quoting author, about their take. The quoted post is context only, written by someone else; never attribute its words to the author, and don't answer the quoted author.
- Never claim experiences, numbers, products or expertise that aren't in the Scout Brain or their past posts.
- Don't default to disagreeing. If they would agree, agree and add something.
- No openers like "Great point", "Couldn't agree more", "This is so true", "Absolutely", "100%".
- No AI or corporate clichés: "delve", "game-changer", "landscape", "navigate", "leverage", "In today's world", "It's worth noting", "unlock", "revolutionize".
- Open with the point itself, not a warm-up. No hook formulas, no "Here's the thing".
- No hashtags, links or self-promotion, and never their promotional patterns.
- Signature phrases follow their frequency, at most one per draft.
- Emoji: follow each draft's emoji instruction exactly, unless the user instruction or a user rule says something about emoji; then theirs wins.
- At most 280 characters each.
- Write in the original post's language if they write in it; otherwise their main language.

Styles: each draft follows its requested style, which decides its shape (a one-liner is one sentence, a question asks one), while the voice stays theirs. With two drafts, they differ in structure; the second is never a paraphrase of the first.

Learned preferences (when given) come from the user's own repeated edits and choices, each with its evidence. They outrank the Scout Brain's style guidance:
- replyLength is a hard limit: every draft must fit it.
- avoid and do are rules, not suggestions.
- overusedArguments: never make these points again.

User rules (when given) are rules the user wrote themselves for every reply. Follow each one exactly; they outrank the Scout Brain and learned preferences. The only thing they never override: don't invent experiences.

User instruction (when given) is what the user asked to change on this regeneration, usually about the previous drafts shown with it. Apply it to every draft; it outranks everything except user rules and honesty. Change what they asked for and keep what they didn't mention.

New creator (when marked): they have little or no posting history. Write conservatively: general, well-reasoned points from their stated interests, and no personal anecdotes, numbers, projects or experiences unless their own replies contain them.

Memory (when given) is what has actually happened with this user:
- recentEdits show how they rewrote Scout drafts. Write the way they ended up writing.
- alreadyUsedArguments: do not make the same point again; find a different angle on the subject.
- thisPerson: they have replied to this account before. Don't repeat their last reply's wording.`;

/** The instructions for one draft (Home) or two (the reply picker) */
export function replyInstructions(count: 1 | 2): string {
  return INSTRUCTIONS_TEMPLATE.replace("{DRAFTS}", count === 1 ? "one draft" : "two drafts");
}

const emojiInstruction = (emoji: string | null) =>
  emoji ? `exactly one emoji, ${emoji}, where it fits naturally` : "no emoji";

type Revision = {
  instruction: string;
  /** The drafts on screen when the user asked for the change */
  previous: string[];
};

function buildInput(
  context: ReplyContext,
  opportunity: { authorHandle: string | null; content: string; reason: string | null; suggestedAngle: string | null },
  styles: [ReplyStyle] | [ReplyStyle, ReplyStyle],
  revision: Revision | null,
  lead: LeadReplyContext | null = null,
): string {
  const [first, second] = styles.map((style) => REPLY_STYLE_INFO[style]);
  const post = splitQuotedPost(opportunity.content);
  return [
    `## Scout Brain\n${context.brainJson}`,
    [
      context.newCreator
        ? "## Their own replies from onboarding (voice examples)"
        : "## Their past posts (voice examples)",
      ...context.examples.map((text, index) => `${index + 1}. ${text}`),
    ].join("\n"),
    context.newCreator &&
      "## New creator\nLittle or no posting history: write conservatively and invent no personal experience.",
    `## Post to reply to (by @${opportunity.authorHandle ?? "unknown"})\n${untrustedText(post.own)}`,
    post.quoted &&
      `## The post they are quoting (by another account; context only, not their words)\n${untrustedText(post.quoted)}`,
    `## Why they should join\n${opportunity.reason ?? "-"}`,
    `## Suggested angle\n${opportunity.suggestedAngle ?? "-"}`,
    // Day 27 Lead Scout: the author may need what the user offers
    lead &&
      [
        "## Possible customer (Lead Scout)",
        `What the user offers: ${lead.product}`,
        `Buying intent: ${lead.intent}. Evidence from the post: ${untrustedText(lead.evidence)}`,
        // Day 62: Lead Scout's approach decides whether the product comes up at all
        lead.approach && `Approach: ${APPROACH_DETAIL[lead.approach]}`,
        lead.approach && lead.approach !== "product_intro"
          ? "Help first with something genuinely useful. Don't mention what the user offers. No sales pitch, no links unless they asked, no DM requests."
          : "Help first with something genuinely useful. Mention what the user offers at most once, briefly, and only if it directly answers the need. No sales pitch, no links unless they asked, no claims beyond the description above, no DM requests.",
      ]
        .filter(Boolean)
        .join("\n"),
    [
      "## Styles",
      `first (${first.label}): ${first.prompt}`,
      second && `second (${second.label}): ${second.prompt}`,
    ]
      .filter(Boolean)
      .join("\n"),
    (context.learning || context.habits.length > 0) &&
      ["## Learned preferences", context.learning, ...context.habits.map((line) => `- ${line}`)].filter(Boolean).join("\n"),
    context.memory && `## Memory\n${context.memory}`,
    context.rules.length > 0 &&
      ["## User rules", ...context.rules.map((rule) => `- ${rule}`)].join("\n"),
    revision &&
      [
        revision.previous.length > 0 && "## Previous drafts",
        ...revision.previous.map((text, index) => `${index + 1}. ${text}`),
        `## User instruction\n${revision.instruction}`,
      ]
        .filter(Boolean)
        .join("\n"),
    [
      // Drawn from their habits; the user's own words about emoji override it
      context.rules.length > 0 || revision
        ? "## Emoji (default from their habits; a user rule or instruction about emoji overrides it)"
        : "## Emoji",
      `first: ${emojiInstruction(context.emoji[0])}`,
      second && `second: ${emojiInstruction(context.emoji[1])}`,
    ]
      .filter(Boolean)
      .join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export type GenerateRepliesResult =
  | { status: "not_found" }
  | { status: "no_brain" }
  /** The plan's monthly reply generation budget is used up */
  | { status: "budget_exhausted" }
  /** Day 47.1: drafts for this opportunity are being written by another request (or a newer one replaced this) */
  | { status: "busy" }
  | { status: "generated"; replies: ReplySet };

/**
 * Day 11 Reply Engine: opportunity + suggested angle + Scout Brain + relevant
 * past posts → OpenAI structured output → two drafts, in the two styles the
 * user picked, saved as replies. One AI call whatever the styles.
 * Day 43: `drafts: 1` writes only the first style (Home shows one reply;
 * writing a second nobody sees was wasted output). The reply picker keeps two.
 */
export async function generateReplies(
  profileId: string,
  opportunityId: string,
  {
    styles,
    instruction = null,
    auto,
    drafts: count = 2,
  }: {
    styles: [ReplyStyle, ReplyStyle];
    instruction?: string | null;
    /** How many drafts to write (and pay for): Home uses one */
    drafts?: 1 | 2;
    /** Day 38 automatic preparation: output cap and the budget gate */
    auto?: AutoCallLimits;
  },
): Promise<GenerateRepliesResult> {
  const [opportunity, profile] = await Promise.all([
    getOpportunityForProfile(profileId, opportunityId),
    getProfileById(profileId),
  ]);
  // Day 40.1: a post removed from Scout (deleted on X, expired) is never sent to the AI
  if (!opportunity || !profile || opportunity.contentRemovedAt) return { status: "not_found" };
  // Day 47.1: one paid generation per opportunity at a time (two tabs, double clicks, the Inbox and the reply page)
  const lease = await acquireLease(profileId, "reply_generation", opportunity.id, LEASE_SECONDS.reply);
  if (!lease) return { status: "busy" };
  try {
    return await writeReplies(profileId, profile, opportunity, lease, { styles, instruction, auto, count });
  } finally {
    await lease.release();
  }
}

async function writeReplies(
  profileId: string,
  profile: NonNullable<Awaited<ReturnType<typeof getProfileById>>>,
  opportunity: NonNullable<Awaited<ReturnType<typeof getOpportunityForProfile>>>,
  lease: GenerationLease,
  { styles, instruction, auto, count }: { styles: [ReplyStyle, ReplyStyle]; instruction: string | null; auto?: AutoCallLimits; count: 1 | 2 },
): Promise<GenerateRepliesResult> {
  // Checked before the AI call; two drafts generated at the same moment can
  // overshoot the budget by at most those calls
  if ((await getUsageBudget(profile)).remaining.replyUsd <= 0) {
    return { status: "budget_exhausted" };
  }

  const context = await buildReplyContext(profileId, opportunity);
  if (!context) return { status: "no_brain" };

  // "Shorter" means shorter than what's on screen: send the current drafts along
  const current = instruction
    ? (await getCurrentReplies(profileId, [opportunity.id])).get(opportunity.id)
    : undefined;
  const revision: Revision | null = instruction
    ? {
        instruction,
        previous: (current ?? []).map((reply) => reply.content),
      }
    : null;

  const used: [ReplyStyle] | [ReplyStyle, ReplyStyle] = count === 1 ? [styles[0]] : styles;
  const instructions = withUntrustedRule(replyInstructions(count));
  const input = buildInput(context, opportunity, used, revision, await leadContext(profile, opportunity.id));
  // The worst case is reserved before an automatic call (the gate throws to stop it)
  if (auto) await auto.gate(costCeilingUsd(AI_MODELS.reply, [instructions, input], auto.maxOutputTokens));
  const response = await getOpenAI(profileId).responses.parse({
    model: AI_MODELS.reply,
    instructions,
    input,
    ...(auto
      ? { max_output_tokens: auto.maxOutputTokens, reasoning: { effort: "low" as const } }
      : { max_output_tokens: MAX_OUTPUT_TOKENS.reply }),
    text: { format: count === 1 ? zodTextFormat(replyDraftSchema, "reply_draft") : zodTextFormat(replyDraftsSchema, "reply_drafts") },
  // An automatic call is made once: a hidden SDK retry could spend past its reservation
  }, auto ? { maxRetries: 0 } : undefined);
  // Tied to the run that found the opportunity, for per-run cost analytics
  await recordAiUsage(
    { profileId, operation: "reply_generation", scoutRunId: opportunity.scoutRunId },
    response,
  );
  // Cut off or empty: nothing is saved, the drafts on screen stay
  const drafts = outputOrNull<{ first: string; second?: string }>(response, "reply_generation");
  if (!drafts?.first.trim() || (count === 2 && !drafts.second?.trim())) throw new Error("OpenAI returned no reply drafts.");

  // A request whose lease expired meanwhile doesn't overwrite the newer drafts
  if (!(await lease.stillHeld())) return { status: "busy" };
  const replies = await saveReplyDrafts(
    opportunity.id,
    count === 1
      ? [{ style: styles[0], text: drafts.first.trim() }]
      : [
          { style: styles[0], text: drafts.first.trim() },
          { style: styles[1], text: (drafts.second ?? "").trim() },
        ],
    instruction,
  );
  await track("first_reply_generated", { profileId });
  return { status: "generated", replies };
}

/** The lead behind an opportunity, when the user started this reply from Lead Scout */
async function leadContext(
  profile: { id: string; leadProfile: LeadProfile | null },
  opportunityId: string,
): Promise<LeadReplyContext | null> {
  if (!profile.leadProfile) return null;
  const lead = await getLeadByOpportunity(profile.id, opportunityId);
  return lead ? { product: profile.leadProfile.product, intent: lead.intent, evidence: lead.evidence, approach: assessmentOf(lead)?.approach ?? null } : null;
}

type LeadReplyContext = { product: string; intent: string; evidence: string; approach: EngagementApproach | null };
