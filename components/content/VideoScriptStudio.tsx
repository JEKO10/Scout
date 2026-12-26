"use client";

import { unstable_rethrow } from "next/navigation";
import { useState, useTransition } from "react";

import { videoScriptAction } from "@/actions/content";
import { LiveRegion } from "@/components/ui/LiveRegion";
import { MAX_SOURCE_CHARS, pickedDraft } from "@/lib/content/repurpose";
import { CONTENT_GOALS, type ContentGoal, GOAL_LABEL } from "@/lib/content/types";
import {
  clock,
  MIN_ABOUT_CHARS,
  spokenText,
  storyboardText,
  VIDEO_SECONDS,
  VIDEO_SETUP_LABEL,
  VIDEO_SETUPS,
  type VideoScript,
  type VideoSeconds,
  type VideoSetup,
} from "@/lib/content/video";

/**
 * P3: a topic, a text or a draft becomes a short video's script and
 * storyboard. One click, one AI call; the result is shown and copied, never
 * saved.
 */
export function VideoScriptStudio({ defaultGoal, drafts }: { defaultGoal: ContentGoal; drafts: { id: string; title: string }[] }) {
  const [picked, setPicked] = useState("");
  /** A draft's id, or "" for typed text. The list changes under the form: new drafts push old ones out */
  const draftId = pickedDraft(picked, drafts);
  const [text, setText] = useState("");
  const [seconds, setSeconds] = useState<VideoSeconds>(60);
  const [setup, setSetup] = useState<VideoSetup>("camera");
  const [goal, setGoal] = useState<ContentGoal>(defaultGoal);
  /** Saved nowhere else, so only a newer script replaces it */
  const [script, setScript] = useState<VideoScript | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState<"plan" | "words" | null>(null);
  const [pending, startTransition] = useTransition();

  const length = text.trim().length;
  const ready = draftId !== "" || (length >= MIN_ABOUT_CHARS && length <= MAX_SOURCE_CHARS);

  function run() {
    setMessage(null);
    startTransition(async () => {
      try {
        const answer = await videoScriptAction({ seconds, setup, goal, ...(draftId ? { draftId } : { text }) });
        if (!answer.ok) setMessage(answer.message);
        else {
          setScript(answer.script);
          setCopied(null);
        }
      } catch (error) {
        // A redirect (signed out) goes on; a lost connection must not take the script on screen with it
        unstable_rethrow(error);
        setMessage("Something went wrong. Try again in a moment.");
      }
    });
  }

  async function copy(what: "plan" | "words", value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(what);
      setMessage(null);
    } catch {
      setMessage("Couldn't copy. Select the text and copy it by hand.");
    }
  }

  return (
    <section className="crm-panel studio-create studio-repurpose" aria-labelledby="video-title" aria-busy={pending}>
      <h2 id="video-title">Script a short video</h2>
      <p className="memory-note">
        What to say, what to show and what to write on screen, scene by scene. Scout writes the plan; you record it. Use a topic or your own writing
        only. It is sent to OpenAI to write this, and Scout keeps neither your text nor the script.
      </p>
      <div className="studio-options">
        <label>
          From
          <select value={draftId} onChange={(e) => setPicked(e.target.value)} disabled={pending}>
            <option value="">A topic or text I write</option>
            {drafts.length > 0 && (
              <optgroup label="Your drafts">
                {drafts.map((draft) => (
                  <option key={draft.id} value={draft.id}>
                    {draft.title}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        <label>
          What people see
          <select value={setup} onChange={(e) => setSetup(e.target.value as VideoSetup)} disabled={pending}>
            {VIDEO_SETUPS.map((option) => (
              <option key={option} value={option}>
                {VIDEO_SETUP_LABEL[option]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Length
          <select value={seconds} onChange={(e) => setSeconds(Number(e.target.value) as VideoSeconds)} disabled={pending}>
            {VIDEO_SECONDS.map((option) => (
              <option key={option} value={option}>
                Up to {option} seconds
              </option>
            ))}
          </select>
        </label>
        <label>
          Goal
          <select value={goal} onChange={(e) => setGoal(e.target.value as ContentGoal)} disabled={pending}>
            {CONTENT_GOALS.map((option) => (
              <option key={option} value={option}>
                {GOAL_LABEL[option]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!draftId && (
        <label className="studio-topic">
          What it&apos;s about
          {/* No maxLength: a paste cut short without a word would lose its ending */}
          <textarea className="crm-note-input" rows={4} value={text} onChange={(e) => setText(e.target.value)} disabled={pending} aria-describedby="video-count" />
          <span id="video-count" className="studio-count" data-over={length > MAX_SOURCE_CHARS || undefined}>
            {length.toLocaleString("en-US")} / {MAX_SOURCE_CHARS.toLocaleString("en-US")}
            {length > MAX_SOURCE_CHARS ? ". Too long: paste one part at a time." : length < MIN_ABOUT_CHARS ? `. At least ${MIN_ABOUT_CHARS} characters.` : ""}
          </span>
        </label>
      )}
      <div className="calibration-actions">
        <button type="button" className="primary-button" disabled={pending || !ready} onClick={run}>
          {pending ? "Writing…" : "Write the script"}
        </button>
      </div>
      <LiveRegion>
        {message ? (
          <p className="form-message" data-status="error">
            {message}
          </p>
        ) : !pending && script ? (
          <span className="sr-only">The script is ready below.</span>
        ) : null}
      </LiveRegion>

      {script && (
        <div className="studio-ideas" role="group" aria-label="Video script">
          <h3>{script.title}</h3>
          <p className="memory-note">
            About {script.seconds} seconds at an ordinary speaking pace. Scout doesn&apos;t save scripts: fill in anything in [brackets] and copy it before
            you leave this page.
          </p>
          {script.notes.map((note) => (
            <p key={note} className="memory-note">
              Check first: {note}
            </p>
          ))}
          <div className="topic-actions">
            <button type="button" onClick={() => copy("plan", storyboardText(script))}>
              {copied === "plan" ? "Copied ✓" : "Copy everything"}
            </button>
            <button type="button" onClick={() => copy("words", spokenText(script))}>
              {copied === "words" ? "Copied ✓" : "Copy only the words"}
            </button>
          </div>
          {script.scenes.map((scene, i) => (
            <article key={i} className="topic-card">
              <p className="memory-note">
                Scene {i + 1} · {clock(scene.start)}–{clock(scene.start + scene.seconds)}
              </p>
              {scene.say && <p className="studio-caption">{scene.say}</p>}
              {scene.show && (
                <p>
                  <strong>Show:</strong> {scene.show}
                </p>
              )}
              {scene.onScreen && (
                <p>
                  <strong>Text on screen:</strong> {scene.onScreen}
                </p>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
