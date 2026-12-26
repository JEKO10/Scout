import "server-only";

import { z } from "zod";

import { getDraft } from "@/db/queries/content";
import { getRecentPostsForProfile } from "@/db/queries/posts";
import type { Profile } from "@/db/schema";
import { MAX_SOURCE_CHARS } from "@/lib/content/repurpose";
import { CONTENT_GOALS, GOAL_LABEL } from "@/lib/content/types";
import { MIN_ABOUT_CHARS, screenScript, VIDEO_SECONDS, VIDEO_SETUPS, type VideoScript, type VideoSetup, WORDS_PER_SECOND } from "@/lib/content/video";
import { videoScriptEnabled } from "@/lib/features";
import { type QualityContext, statedIn } from "@/lib/quality/checks";
import { track } from "@/services/analytics/track";
import { callAi, GOAL_GUIDE, guard, leased, RULES, type StudioResult, userContext, voiceExamples } from "@/services/content/studio";
import { writingGuidance } from "@/services/personalization/personalization";
import { aboutUser } from "@/services/quality/gate";

// P3 Video Script and Storyboard: a topic, the user's own text or one of their
// drafts becomes a short video's script, scene by scene. One paid call per
// click, from the writing budget (recorded as content generation). Words only:
// no image, voice or video is made, no X call, and nothing is stored.

const OWN_POSTS = 100;

export const videoInputSchema = z
  .object({
    seconds: z.union(VIDEO_SECONDS.map((value) => z.literal(value))),
    setup: z.enum(VIDEO_SETUPS),
    goal: z.enum(CONTENT_GOALS),
    text: z.string().trim().min(MIN_ABOUT_CHARS).max(MAX_SOURCE_CHARS).optional(),
    draftId: z.uuid().optional(),
  })
  // Exactly one source
  .refine((input) => (input.text === undefined) !== (input.draftId === undefined));
type VideoInput = z.infer<typeof videoInputSchema>;

const scriptSchema = z.object({
  title: z.string().describe("A short working title"),
  scenes: z.array(
    z.object({
      say: z.string().describe("The exact words spoken; empty if nobody speaks"),
      show: z.string().describe("What the viewer sees, in one short sentence"),
      onScreen: z.string().describe("Text on screen, at most 6 words; empty if none"),
    }),
  ),
});

const SETUP_GUIDE: Record<VideoSetup, string> = {
  camera: "The person talks to their phone's camera. show says how the shot changes: closer, another place, an object in hand.",
  screen: "The viewer sees the person's screen while they talk. show says what is on it and what they click.",
  voiceover: "The person's voice runs over other shots. show describes shots one person can film with a phone in an ordinary day.",
};

const instructionsFor = (input: VideoInput) => `${RULES}
Write the script and storyboard of one short vertical video. It's not an X post, so the 280-character limit doesn't apply.
source is what the video is about: a topic, or something this person wrote. Keep its facts and opinions, and never make a claim stronger than it is there. If source is only a topic, make one clear point about it from what this person knows, and use placeholders for anything only they could tell.
Length: at most ${input.seconds} seconds, so at most ${Math.round(input.seconds * WORDS_PER_SECOND)} spoken words in total. Shorter is right when the point needs less: never pad.
Use 3 to 8 scenes. The first scene says the point or the question at once, with no greeting and no introduction. The last one ends the thought; ask for a follow or a click only if the goal needs it.
say: the way this person talks, in short sentences that are easy to say aloud. No emoji, no stage directions.
show: ${SETUP_GUIDE[input.setup]} Only what they can film themselves: no other people's footage, no stock clips, no famous people. Never describe results, numbers or product screens you don't know exist. Words the viewer should read belong in onScreen, never in show.
Don't give times: they're worked out from the words.`;

export function writeVideoScript(profile: Profile, raw: z.input<typeof videoInputSchema>): Promise<StudioResult<{ script: VideoScript }>> {
  if (!videoScriptEnabled()) return Promise.resolve({ ok: false, message: "Video scripts aren't available right now." });
  const input = videoInputSchema.safeParse(raw);
  if (!input.success) {
    return Promise.resolve({
      ok: false,
      message: `Write what the video is about (${MIN_ABOUT_CHARS} to ${MAX_SOURCE_CHARS.toLocaleString("en-US")} characters), or pick one of your drafts.`,
    });
  }
  return leased<{ script: VideoScript }>(profile, "video_script", () => writeLeased(profile, input.data));
}

async function writeLeased(profile: Profile, input: VideoInput): Promise<StudioResult<{ script: VideoScript }>> {
  const draft = input.draftId ? await getDraft(profile.id, input.draftId) : undefined;
  if (input.draftId && !draft) return { ok: false, message: "Draft not found." };
  const source = input.text ?? draft!.posts.join("\n\n");
  // A stored thread can be far longer than what may be pasted: the same bound on what one call costs
  if (source.length > MAX_SOURCE_CHARS) {
    return { ok: false, message: `This draft is too long for one video (over ${MAX_SOURCE_CHARS.toLocaleString("en-US")} characters). Paste one part of it instead.` };
  }
  const blocked = await guard(profile);
  if (blocked) return { ok: false, message: blocked };

  const [examples, guidance, posts] = await Promise.all([voiceExamples(profile, source), writingGuidance(profile), getRecentPostsForProfile(profile.id, OWN_POSTS)]);
  const result = await callAi(
    profile,
    "content_generation",
    scriptSchema,
    "content_video_script",
    `${instructionsFor(input)}${guidance.length ? `\nLearned from this user's own choices:\n${guidance.map((line) => `- ${line}`).join("\n")}` : ""}`,
    {
      user: userContext(profile),
      goal: { label: GOAL_LABEL[input.goal], guide: GOAL_GUIDE[input.goal] },
      source,
      voiceExamples: examples,
    },
  );

  // Only text the user typed speaks for them: a draft may be Scout's own words, so its claims are still noted
  const own = posts.map((post) => post.content);
  // No recent drafts to compare with: a video about something already posted is the point
  const context: QualityContext = {
    recent: [],
    facts: [...aboutUser(profile), ...own, statedIn(input.text ?? "")].join("\n"),
    source: "",
    ownWriting: [...own, input.text ?? ""].join("\n"),
  };
  const script = result ? screenScript(result, input.seconds, context) : null;
  if (!script) return { ok: false, message: "Couldn't write it this time. Try again." };
  await track("content_video_scripted", { profileId: profile.id, props: { seconds: input.seconds, setup: input.setup, source: draft ? "draft" : "text" } });
  return { ok: true, script };
}
