"use client";

import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { useState, useTransition } from "react";

import { repurposeAction } from "@/actions/content";
import { LiveRegion } from "@/components/ui/LiveRegion";
import {
  CAPTION_LIMIT,
  captionLength,
  MAX_SOURCE_CHARS,
  MIN_SOURCE_CHARS,
  pickedDraft,
  REPURPOSE_LABEL,
  REPURPOSE_TARGETS,
  type RepurposeResult,
  type RepurposeTarget,
} from "@/lib/content/repurpose";
import { CONTENT_GOALS, type ContentGoal, GOAL_LABEL } from "@/lib/content/types";

/**
 * P2: something the user already wrote becomes X drafts or an Instagram
 * caption. One click, one AI call; the pasted text isn't saved.
 */
export function RepurposeContent({ defaultGoal, drafts }: { defaultGoal: ContentGoal; drafts: { id: string; title: string }[] }) {
  const [picked, setPicked] = useState("");
  /** A draft's id, or "" for pasted text. The list changes under the form: new drafts push old ones out */
  const draftId = pickedDraft(picked, drafts);
  const [text, setText] = useState("");
  const [target, setTarget] = useState<RepurposeTarget>("posts");
  const [goal, setGoal] = useState<ContentGoal>(defaultGoal);
  const [made, setMade] = useState<Extract<RepurposeResult, { drafts: unknown }>["drafts"] | null>(null);
  /** Saved nowhere else, so only a newer caption replaces it */
  const [caption, setCaption] = useState<{ text: string; notes: string[] } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, startTransition] = useTransition();

  const length = text.trim().length;
  const ready = draftId !== "" || (length >= MIN_SOURCE_CHARS && length <= MAX_SOURCE_CHARS);

  function run() {
    setMessage(null);
    setMade(null);
    startTransition(async () => {
      try {
        const answer = await repurposeAction({ target, goal, ...(draftId ? { draftId } : { text }) });
        if (!answer.ok) setMessage(answer.message);
        else if (answer.target === "caption") {
          setCaption(answer.caption);
          setCopied(false);
        } else setMade(answer.drafts);
      } catch (error) {
        // A redirect (signed out) goes on; a lost connection must not take the pasted text or the caption with it
        unstable_rethrow(error);
        setMessage("Something went wrong. Check your drafts before you try again.");
      }
    });
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setMessage(null);
    } catch {
      setMessage("Couldn't copy. Select the text and copy it by hand.");
    }
  }

  return (
    <section className="crm-panel studio-create studio-repurpose" aria-labelledby="repurpose-title" aria-busy={pending}>
      <h2 id="repurpose-title">Reuse something you wrote</h2>
      <p className="memory-note">
        An article, a newsletter, notes from a talk or an earlier draft. Use your own writing only. Your text is sent to OpenAI to write this. Scout
        doesn&apos;t keep what you paste, only the drafts made from it. The AI is told not to add facts, but check each result.
      </p>
      <div className="studio-options">
        <label>
          From
          <select value={draftId} onChange={(e) => setPicked(e.target.value)} disabled={pending}>
            <option value="">Text I paste</option>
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
          Turn it into
          <select value={target} onChange={(e) => setTarget(e.target.value as RepurposeTarget)} disabled={pending}>
            {REPURPOSE_TARGETS.map((option) => (
              <option key={option} value={option}>
                {REPURPOSE_LABEL[option]}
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
          Your text
          {/* No maxLength: a paste cut short without a word would lose its ending */}
          <textarea className="crm-note-input" rows={7} value={text} onChange={(e) => setText(e.target.value)} disabled={pending} aria-describedby="repurpose-count" />
          <span id="repurpose-count" className="studio-count" data-over={length > MAX_SOURCE_CHARS || undefined}>
            {length.toLocaleString("en-US")} / {MAX_SOURCE_CHARS.toLocaleString("en-US")}
            {length > MAX_SOURCE_CHARS ? ". Too long: paste one part at a time." : length < MIN_SOURCE_CHARS ? `. At least ${MIN_SOURCE_CHARS} characters.` : ""}
          </span>
        </label>
      )}
      <div className="calibration-actions">
        <button type="button" className="primary-button" disabled={pending || !ready} onClick={run}>
          {pending ? "Writing…" : "Rework it"}
        </button>
      </div>
      <LiveRegion>
        {message ? (
          <p className="form-message" data-status="error">
            {message}
          </p>
        ) : !pending && (made || caption) ? (
          <span className="sr-only">{made ? "Saved to your drafts. They are listed below." : "The caption is ready below."}</span>
        ) : null}
      </LiveRegion>

      {caption && (
        <div className="studio-ideas" role="group" aria-label="Instagram caption">
          <article className="topic-card">
            <p className="studio-caption">{caption.text}</p>
            <p className="memory-note">
              {captionLength(caption.text).toLocaleString("en-US")} / {CAPTION_LIMIT.toLocaleString("en-US")} characters. Scout doesn&apos;t save captions or
              connect to Instagram: fill in anything in [brackets], copy it and post it yourself.
            </p>
            <Notes notes={caption.notes} />
            <div className="topic-actions">
              <button type="button" onClick={() => copy(caption.text)}>
                {copied ? "Copied ✓" : "Copy"}
              </button>
            </div>
          </article>
        </div>
      )}
      {made && (
        <div className="studio-ideas" role="group" aria-label="New drafts">
          <p className="memory-note">
            Saved to your drafts. Read each one and fill in anything in [brackets] before you post it.
          </p>
          {made.map((draft) => (
            <article key={draft.id} className="topic-card">
              <h3>{draft.title}</h3>
              <p>{draft.preview}</p>
              <Notes notes={draft.notes} />
              <Link href={`/studio/${draft.id}`} className="text-link">
                Open draft →
              </Link>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function Notes({ notes }: { notes: string[] }) {
  return notes.map((note) => (
    <p key={note} className="memory-note">
      Check first: {note}
    </p>
  ));
}
