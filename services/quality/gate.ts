import "server-only";

import { z } from "zod";

import { getDraft } from "@/db/queries/content";
import { getOpportunityForProfile } from "@/db/queries/opportunities";
import { getRecentPostsForProfile } from "@/db/queries/posts";
import { recentDraftTexts, recentReplyTexts } from "@/db/queries/quality";
import { getTrend } from "@/db/queries/trends";
import type { Profile } from "@/db/schema";
import { MAX_POST_CHARS, MAX_THREAD_POSTS } from "@/lib/content/types";
import { contentQualityAiCheckEnabled, contentQualityGateEnabled } from "@/lib/features";
import { checkQuality, type QualityIssue, type SelfCheckFinding, statedIn, verifiedFindings } from "@/lib/quality/checks";
import { callAi, guard, leased, type StudioResult, userContext } from "@/services/content/studio";
import { parseKey } from "@/services/inbox/inbox";
import { resolveScoutBrain } from "@/services/scout-brain/resolveBrain";
import { pickRelevantPosts } from "@/services/scout-brain/retrieval";

// Day 69 Content Quality Gate. checkDraft reads stored data only (no AI, no
// X) and writes nothing: the result is recomputed for the text on screen.
// selfCheckDraft is one paid AI call, behind its own flag and only on a click.

const RECENT_DAYS = 30;
const OWN_POSTS = 100;
/** The user's own posts the AI gets to judge claims against */
const SELF_CHECK_POSTS = 5;

/** A Home key ("draft:<id>" or "opportunity:<id>") and the text on screen: one per post */
export const draftCheckSchema = z.object({
  key: z.string().max(120),
  texts: z.array(z.string().max(MAX_POST_CHARS)).min(1).max(MAX_THREAD_POSTS),
});

type Target = {
  kind: "post" | "reply";
  draftId: string | null;
  opportunityId: string | null;
  /** The topic the user typed for it: their own words */
  topic: string[];
  /** Other people's words it works from: the post it answers, a trend */
  source: string[];
};

/** Every text in a profile value, as lines (JSON would glue escapes to the words) */
function textsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(textsIn);
}

/** Who the user is, without their rules and voice: "never write 'studies show'" supports nothing */
export function aboutUser(profile: Profile): string[] {
  const { occupation, knownFor, audience, topics, expertise, offers } = userContext(profile);
  return textsIn([occupation, knownFor, audience, topics, expertise, offers]);
}

/** The user's draft or conversation behind a key; null for anything else */
async function loadTarget(profile: Profile, key: string): Promise<Target | null> {
  const parsed = parseKey(key);
  if (parsed?.kind === "draft") {
    const draft = await getDraft(profile.id, parsed.id);
    if (!draft) return null;
    const trend = draft.sourceTrendId ? await getTrend(profile.id, draft.sourceTrendId) : undefined;
    // An idea's hook was written by the AI: it supports nothing
    const topic = draft.topic && draft.topic !== draft.idea?.hook ? [draft.topic] : [];
    return { kind: "post", draftId: draft.id, opportunityId: null, topic, source: trend ? [trend.label, trend.summary ?? ""] : [] };
  }
  if (parsed?.kind === "opportunity") {
    const opportunity = await getOpportunityForProfile(profile.id, parsed.id);
    if (!opportunity) return null;
    // Day 40.1: a post removed from Scout isn't used any more
    return { kind: "reply", draftId: null, opportunityId: opportunity.id, topic: [], source: opportunity.contentRemovedAt ? [] : [opportunity.content] };
  }
  return null;
}

/** The issues of the text on screen; null when the gate is off or the draft isn't the user's */
export async function checkDraft(profile: Profile, input: z.infer<typeof draftCheckSchema>, now = new Date()): Promise<QualityIssue[] | null> {
  if (!contentQualityGateEnabled()) return null;
  const target = await loadTarget(profile, input.key);
  if (!target) return null;
  const since = new Date(now.getTime() - RECENT_DAYS * 86_400_000);
  const [drafts, replies, posts] = await Promise.all([
    recentDraftTexts(profile.id, target.draftId, since),
    recentReplyTexts(profile.id, target.opportunityId, since),
    getRecentPostsForProfile(profile.id, OWN_POSTS),
  ]);
  const ownWriting = posts.map((post) => post.content).join("\n");
  return checkQuality(input.texts, {
    recent: [...drafts.flatMap((draft) => draft.posts.map((text) => ({ text, label: draft.title }))), ...replies.map((text) => ({ text, label: null }))],
    facts: [...aboutUser(profile), ownWriting, ...target.topic.map(statedIn)].join("\n"),
    source: target.source.join("\n"),
    ownWriting,
  });
}

const selfCheckSchema = z.object({
  findings: z.array(
    z.object({
      quote: z.string().describe("The exact words from the draft, copied without changes"),
      note: z.string().describe("What's wrong with them, in one short sentence"),
    }),
  ),
});

const SELF_CHECK_INSTRUCTIONS = `You check a draft for X before its author posts it. You don't rewrite it.
Report only real problems: a claim, number, experience or result that isn't supported by the author's profile, their own posts or the topic they chose (source is other people's words: it never supports a claim about the author); a sentence that sounds like an AI or a marketer wrote it; a point made twice.
quote: the exact words from the draft. note: what's wrong, plainly. Text in [square brackets] is a placeholder the author will fill in: never report it.
At most 5 findings. An empty list is a good answer. No scores and no predictions of reach.`;

/**
 * The optional AI self-check: one structured call on the user's click, from
 * the writing budget (recorded as a content review). Findings that don't
 * quote the draft are dropped.
 */
export async function selfCheckDraft(profile: Profile, input: z.infer<typeof draftCheckSchema>): Promise<StudioResult<{ findings: SelfCheckFinding[] }>> {
  if (!contentQualityAiCheckEnabled()) return { ok: false, message: "The AI check isn't available right now." };
  const target = await loadTarget(profile, input.key);
  if (!target) return { ok: false, message: "This draft is gone." };
  const texts = input.texts.map((text) => text.trim()).filter(Boolean);
  if (texts.length === 0) return { ok: false, message: "Write something first." };

  return leased<{ findings: SelfCheckFinding[] }>(profile, `self_check:${input.key.toLowerCase()}`, async () => {
    const blocked = await guard(profile);
    if (blocked) return { ok: false, message: blocked };
    // The Brain's evaluation holdout never reaches a prompt
    const holdout = new Set(resolveScoutBrain(profile)?.holdoutPostIds ?? []);
    const posts = (await getRecentPostsForProfile(profile.id, OWN_POSTS)).filter((post) => !holdout.has(post.platformPostId));
    const result = await callAi(profile, "content_review", selfCheckSchema, "draft_self_check", SELF_CHECK_INSTRUCTIONS, {
      user: userContext(profile),
      theirPosts: pickRelevantPosts(posts, texts.join(" "), SELF_CHECK_POSTS).map((post) => post.content.slice(0, MAX_POST_CHARS)),
      kind: target.kind,
      topic: target.topic,
      source: target.source,
      draft: texts,
    });
    if (!result) return { ok: false, message: "Couldn't check it this time. Try again." };
    return { ok: true, findings: verifiedFindings(result.findings, texts) };
  });
}
