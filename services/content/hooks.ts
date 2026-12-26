import "server-only";

import { z } from "zod";

import { getRecentPostsForProfile } from "@/db/queries/posts";
import { recentDraftTexts } from "@/db/queries/quality";
import { getTrend } from "@/db/queries/trends";
import type { Profile } from "@/db/schema";
import { HOOK_STYLE_GUIDE, HOOK_STYLES, type HookSuggestion, MAX_HOOK_CHARS, screenHooks } from "@/lib/content/hooks";
import { CONTENT_FORMATS, CONTENT_GOALS, GOAL_LABEL } from "@/lib/content/types";
import { hookGeneratorEnabled } from "@/lib/features";
import { statedIn } from "@/lib/quality/checks";
import { track } from "@/services/analytics/track";
import { callAi, GOAL_GUIDE, guard, leased, RULES, type StudioResult, trendContext, userContext, voiceExamples } from "@/services/content/studio";
import { writingGuidance } from "@/services/personalization/personalization";
import { aboutUser } from "@/services/quality/gate";

// Day 78 Hook Generator and Trend-to-Content: openings for a topic the user
// typed or a trend Scout already found, each with the angle the post would
// take. One paid call per click, from the writing budget (recorded as content
// ideas). A trend comes in as the Trends page stores it: no X call, no other
// people's posts and nothing from the daily history (TREND_HISTORY_ENABLED).

const RECENT_DAYS = 30;
const OWN_POSTS = 100;

export const hooksInputSchema = z
  .object({
    goal: z.enum(CONTENT_GOALS),
    topic: z.string().trim().max(300).optional(),
    trendId: z.uuid().optional(),
  })
  .refine((input) => input.topic || input.trendId);

const hooksSchema = z.object({
  hooks: z.array(
    z.object({
      style: z.enum(HOOK_STYLES),
      hook: z.string().describe(`The opening line, at most ${MAX_HOOK_CHARS} characters`),
      angle: z.string().describe("What the post would then say, in one or two sentences"),
      format: z.enum(CONTENT_FORMATS),
    }),
  ),
});

const INSTRUCTIONS = `${RULES}
Suggest opening lines (hooks) for one post by this person, at most one per style:
${HOOK_STYLES.map((style) => `- ${style}: ${HOOK_STYLE_GUIDE[style]}`).join("\n")}
Each hook makes its own point clear. Never hold the point back to get a click, and promise only what the angle delivers.
If a trend is given, every hook is about that trend and uses only what it says: a sample Scout collected, not all of X. Never say something is growing unless its status is "rising" or "emerging".
angle: what the post would say after the opening, from what this person knows. format: "post", or "thread" when the angle needs several steps.`;

export function generateHooks(profile: Profile, raw: z.input<typeof hooksInputSchema>, now = new Date()): Promise<StudioResult<{ hooks: HookSuggestion[] }>> {
  if (!hookGeneratorEnabled()) return Promise.resolve({ ok: false, message: "Opening lines aren't available right now." });
  const input = hooksInputSchema.safeParse(raw);
  if (!input.success) return Promise.resolve({ ok: false, message: "Write a topic or pick a trend first." });
  return leased(profile, "hooks", () => generateHooksLeased(profile, input.data, now));
}

async function generateHooksLeased(profile: Profile, input: z.infer<typeof hooksInputSchema>, now: Date): Promise<StudioResult<{ hooks: HookSuggestion[] }>> {
  const blocked = await guard(profile);
  if (blocked) return { ok: false, message: blocked };
  const trend = input.trendId ? await getTrend(profile.id, input.trendId) : undefined;
  if (input.trendId && !trend) return { ok: false, message: "Trend not found." };
  // A saved trend whose posts were removed from X: only its name is left
  if (trend?.postCount === 0) return { ok: false, message: "The posts behind this trend are no longer available. Scout can write about it again after a scan finds new ones." };

  const about = [input.topic, trend?.label].filter(Boolean).join(" ");
  const [examples, guidance, posts, drafts] = await Promise.all([
    voiceExamples(profile, about),
    writingGuidance(profile),
    getRecentPostsForProfile(profile.id, OWN_POSTS),
    recentDraftTexts(profile.id, null, new Date(now.getTime() - RECENT_DAYS * 86_400_000)),
  ]);
  const result = await callAi(
    profile,
    "content_ideas",
    hooksSchema,
    "content_hooks",
    `${INSTRUCTIONS}${guidance.length ? `\nLearned from this user's own choices:\n${guidance.map((line) => `- ${line}`).join("\n")}` : ""}`,
    {
      user: userContext(profile),
      goal: { label: GOAL_LABEL[input.goal], guide: GOAL_GUIDE[input.goal] },
      topic: input.topic || null,
      trend: trend ? trendContext(trend) : null,
      voiceExamples: examples,
    },
  );
  if (!result) return { ok: false, message: "Couldn't come up with openings this time. Try again." };

  const ownWriting = posts.map((post) => post.content).join("\n");
  const hooks = screenHooks(result.hooks, {
    recent: drafts.flatMap((draft) => draft.posts.map((text) => ({ text, label: draft.title }))),
    facts: [...aboutUser(profile), ownWriting, statedIn(input.topic ?? "")].join("\n"),
    source: trend ? [trend.label, trend.summary ?? ""].join("\n") : "",
    ownWriting,
  });
  await track("content_hooks_generated", { profileId: profile.id, props: { goal: input.goal, source: trend ? "trend" : "topic" } });
  if (hooks.length === 0) return { ok: false, message: "None of the openings were good enough to show. Try again, or make the topic more specific." };
  return { ok: true, hooks };
}
