// P3 Video Script and Storyboard: how long a script takes to say, what a
// result must pass before it's shown, and its plain-text form. Pure: no I/O,
// no AI.

import { checkQuality, type QualityContext } from "@/lib/quality/checks";

export const VIDEO_SECONDS = [30, 60, 90] as const;
export type VideoSeconds = (typeof VIDEO_SECONDS)[number];

export const VIDEO_SETUPS = ["camera", "screen", "voiceover"] as const;
export type VideoSetup = (typeof VIDEO_SETUPS)[number];
export const VIDEO_SETUP_LABEL: Record<VideoSetup, string> = {
  camera: "Me talking to the camera",
  screen: "My screen, with my voice",
  voiceover: "Other shots, with my voice",
};

/** A topic is enough here, unlike reusing a text */
export const MIN_ABOUT_CHARS = 10;

/** An ordinary speaking pace, about 150 words a minute */
export const WORDS_PER_SECOND = 2.5;
/** Shorter than this a viewer can't take a shot in, also when nobody speaks */
export const MIN_SCENE_SECONDS = 2;
/** Up to this much over the chosen length is fine: the pace is only an estimate */
const LENGTH_SLACK = 1.2;

export type RawScene = { say: string; show: string; onScreen: string };
/** `start` and `seconds` are Scout's estimate from the words, never the AI's */
export type Scene = RawScene & { start: number; seconds: number };
/** `notes`: what the user should check before recording */
export type VideoScript = { title: string; scenes: Scene[]; seconds: number; notes: string[] };

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

/** Counted by a segmenter, so languages written without spaces are timed too */
export function spokenWords(text: string): number {
  return [...segmenter.segment(text)].filter((part) => part.isWordLike).length;
}

export function sceneSeconds(say: string): number {
  return Math.max(MIN_SCENE_SECONDS, Math.round(spokenWords(say) / WORDS_PER_SECOND));
}

/** 75 → "1:15" */
export function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * The script worth showing, timed; null when there's nothing to say in it.
 * What a rule notices stays with a note: the user paid for the text and only
 * they know whether it's true.
 */
export function screenScript(raw: { title: string; scenes: RawScene[] }, target: VideoSeconds, context: QualityContext): VideoScript | null {
  const scenes: Scene[] = [];
  let start = 0;
  for (const item of raw.scenes) {
    const scene = { say: item.say.trim(), show: item.show.trim(), onScreen: item.onScreen.trim() };
    if (!scene.say && !scene.show && !scene.onScreen) continue;
    const seconds = sceneSeconds(scene.say);
    scenes.push({ ...scene, start, seconds });
    start += seconds;
  }
  if (!scenes.some((scene) => scene.say)) return null;

  const notes: string[] = [];
  if (start > target * LENGTH_SLACK) notes.push(`This takes about ${start} seconds to say, and you asked for ${target}. Cut a scene or a few sentences.`);
  // X's 280 characters don't apply to speech, and the checks count "posts"
  for (const issue of checkQuality(scenes.map((scene) => scene.say), context)) {
    if (issue.code !== "too_long") notes.push(issue.message.replace(/^Posts (?=\d)/, "Scenes "));
  }
  // Text on screen usually repeats the speech: only its claims and phrases count
  for (const issue of checkQuality(scenes.map((scene) => scene.onScreen), context)) {
    if (issue.code === "unsupported_claim" || issue.code === "ai_phrase") notes.push(issue.message);
  }
  // The title and what to film are for the user, not the viewer: only an invented fact matters there
  const title = raw.title.trim() || "Untitled video";
  for (const issue of checkQuality([title, ...scenes.map((scene) => scene.show)], context)) {
    if (issue.code === "unsupported_claim") notes.push(issue.message);
  }
  return { title, scenes, seconds: start, notes: [...new Set(notes)] };
}

/** The whole plan as text, to paste into notes or send to an editor */
export function storyboardText(script: Pick<VideoScript, "title" | "scenes" | "seconds">): string {
  const scenes = script.scenes.map((scene, i) =>
    [
      `${i + 1}. ${clock(scene.start)}–${clock(scene.start + scene.seconds)}`,
      scene.say && `Say: ${scene.say}`,
      scene.show && `Show: ${scene.show}`,
      scene.onScreen && `Text on screen: ${scene.onScreen}`,
    ]
      .filter(Boolean)
      .join("\n"),
  );
  return [`${script.title}\nAbout ${script.seconds} seconds`, ...scenes].join("\n\n");
}

/** Only the words to say, for a teleprompter */
export function spokenText(script: Pick<VideoScript, "scenes">): string {
  return script.scenes
    .map((scene) => scene.say)
    .filter(Boolean)
    .join("\n\n");
}
