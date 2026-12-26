"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { createDraftAction, generateHooksAction, generateIdeasAction, planDraftAction } from "@/actions/content";
import { LiveRegion } from "@/components/ui/LiveRegion";
import { HOOK_STYLE_LABEL, type HookSuggestion } from "@/lib/content/hooks";
import {
  CONTENT_GOALS,
  CONTENT_LENGTHS,
  CONTENT_TONES,
  type ContentFormat,
  type ContentGoal,
  type ContentLength,
  type ContentTone,
  GOAL_LABEL,
  type IdeaSuggestion,
} from "@/lib/content/types";

const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The primary action: pick a goal, get ideas (or bring a topic), write it.
 * Every AI call is an explicit click; nothing generates in the background.
 */
export function CreateContent({
  defaultGoal,
  trend,
  plan = null,
  initialTopic = "",
  fromCompetitors = false,
  pattern = null,
  hooksEnabled = false,
}: {
  defaultGoal: ContentGoal;
  /** caution: why it's a weak basis now (cooling, too little data); emptied: its posts were removed, only the name is left */
  trend: { id: string; label: string; caution: string | null; emptied: boolean } | null;
  /** Started from a calendar day: the new draft goes on that day (09:00) */
  plan?: { date: string; timeZone: string } | null;
  /** Day 51: a topic carried over from Competitor Intelligence (the topic only, never a competitor's post) */
  initialTopic?: string;
  fromCompetitors?: boolean;
  /** Day 60: a hook or format the user picked from their content patterns (a principle, never anyone's wording) */
  pattern?: { key: string; label: string; approach: string } | null;
  /** Day 78: the Hook Generator is on */
  hooksEnabled?: boolean;
}) {
  const router = useRouter();
  const [goal, setGoal] = useState<ContentGoal>(defaultGoal);
  const [topic, setTopic] = useState(initialTopic);
  const [format, setFormat] = useState<ContentFormat>("post");
  const [tone, setTone] = useState<ContentTone>("conversational");
  const [length, setLength] = useState<ContentLength>("medium");
  const [ideas, setIdeas] = useState<IdeaSuggestion[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  /** Day 79: the written draft's page, when Scout didn't keep the picked opening word for word */
  const [reworded, setReworded] = useState<string | null>(null);
  /** Day 85: what was just added below the form, for screen readers */
  const [arrived, setArrived] = useState<"Ideas" | "Openings" | null>(null);
  const [pending, startTransition] = useTransition();
  const [working, setWorking] = useState<"ideas" | "hooks" | "write" | null>(null);
  /** With the topic, goal and trend they were written for: the fields can change before one is picked */
  const [openings, setOpenings] = useState<{ hooks: HookSuggestion[]; goal: ContentGoal; topic: string; trendId: string | undefined } | null>(null);
  const shownOpenings = openings && openings.trendId === trend?.id ? openings : null;

  function findOpenings() {
    setMessage(null);
    setWorking("hooks");
    const basis = { goal, topic: topic.trim(), trendId: trend?.id };
    startTransition(async () => {
      const result = await generateHooksAction({ ...basis, topic: basis.topic || undefined });
      setWorking(null);
      if (result.ok && "hooks" in result) {
        setOpenings({ hooks: result.hooks, ...basis });
        setArrived("Openings");
      } else setMessage(result.ok ? "Something went wrong." : result.message);
    });
  }

  function write(idea?: IdeaSuggestion, basis: { goal: ContentGoal; topic: string } = { goal, topic: topic.trim() }) {
    // A chosen opening is the structure: no other one on top of it
    const structure = idea?.keepHook ? null : pattern;
    setMessage(null);
    setReworded(null);
    setWorking("write");
    startTransition(async () => {
      const result = await createDraftAction({
        goal: basis.goal,
        format: idea?.format ?? format,
        tone,
        length,
        topic: basis.topic || undefined,
        idea,
        trendId: trend?.id,
        pattern: structure?.key,
      });
      if (result.ok && "draftId" in result && plan) {
        // The draft exists either way; a failed plan just leaves it unplanned
        await planDraftAction(result.draftId, { date: plan.date, time: "09:00", timeZone: plan.timeZone, goal: basis.goal });
      }
      setWorking(null);
      if (result.ok && "draftId" in result) {
        // Day 60.1: a chosen structure stays with the draft's page, so Regenerate keeps it
        const next = new URLSearchParams();
        if (plan) next.set("from", "calendar");
        if (structure) next.set("pattern", structure.key);
        const href = `/studio/${result.draftId}${next.size ? `?${next}` : ""}`;
        if (result.openingChanged) setReworded(href);
        else router.push(href);
      }
      else setMessage(result.ok ? "Something went wrong." : result.message);
    });
  }

  return (
    <section className="crm-panel studio-create" aria-labelledby="create-title" aria-busy={pending}>
      <h2 id="create-title">Create content</h2>
      {plan && (
        <p className="memory-note">
          For your calendar: the draft is planned for <strong>{plan.date}</strong> at 09:00 ({plan.timeZone}). You can change the time
          after.
        </p>
      )}
      {fromCompetitors && (
        <p className="memory-note">
          From Competitor Intelligence{initialTopic ? <> : <strong>{initialTopic}</strong></> : null}. Scout writes your own post from your Scout Brain;
          it never copies or imitates another account&apos;s posts. Nothing is written until you click.
        </p>
      )}
      {pattern && (
        <p className="memory-note">
          Structure: <strong>{pattern.label}</strong>. {pattern.approach} Scout applies the principle in your own voice; it never copies another
          account&apos;s wording.
        </p>
      )}
      {trend && (
        <p className="memory-note">
          From the trend <strong>{trend.label}</strong>: ideas and drafts use only what Scout observed about it.
          {trend.caution && <> {trend.caution}{!trend.emptied && " You can still write about it."}</>}
        </p>
      )}
      <div className="studio-options">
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
        <label>
          Format
          <select value={format} onChange={(e) => setFormat(e.target.value as ContentFormat)} disabled={pending}>
            <option value="post">Post</option>
            <option value="thread">Thread</option>
          </select>
        </label>
        <label>
          Tone
          <select value={tone} onChange={(e) => setTone(e.target.value as ContentTone)} disabled={pending}>
            {CONTENT_TONES.map((option) => (
              <option key={option} value={option}>
                {cap(option)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Length
          <select value={length} onChange={(e) => setLength(e.target.value as ContentLength)} disabled={pending}>
            {CONTENT_LENGTHS.map((option) => (
              <option key={option} value={option}>
                {cap(option)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="studio-topic">
        Topic (optional with ideas)
        <input
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
          maxLength={300}
          placeholder="What do you want to talk about?"
          disabled={pending}
        />
      </label>
      <div className="calibration-actions">
        <button
          type="button"
          className="secondary-button"
          disabled={pending}
          onClick={() => {
            setMessage(null);
            setWorking("ideas");
            startTransition(async () => {
              const result = await generateIdeasAction({ goal, topic: topic.trim() || undefined, trendId: trend?.id, pattern: pattern?.key });
              setWorking(null);
              if (result.ok && "ideas" in result) {
                setIdeas(result.ideas);
                setArrived("Ideas");
              } else setMessage(result.ok ? "Something went wrong." : result.message);
            });
          }}
        >
          {working === "ideas" ? "Thinking…" : "Generate ideas"}
        </button>
        {hooksEnabled && (
          <button type="button" className="secondary-button" disabled={pending || trend?.emptied || (!topic.trim() && !trend)} onClick={findOpenings}>
            {working === "hooks" ? "Finding openings…" : "Suggest openings"}
          </button>
        )}
        <button type="button" className="primary-button" disabled={pending || (!topic.trim() && !trend)} onClick={() => write()}>
          {working === "write" ? "Writing…" : "Write it"}
        </button>
      </div>
      <LiveRegion>
        {message && (
          <p className="form-message" data-status="error">
            {message}
          </p>
        )}
        {reworded && (
          <p className="form-message">
            Your draft is saved, but Scout changed the opening you picked. <Link href={reworded}>Open the draft</Link> to check it.
          </p>
        )}
        {!pending && !message && !reworded && arrived && <span className="sr-only">{arrived} are ready below.</span>}
      </LiveRegion>

      {shownOpenings && (
        <div className="studio-ideas studio-openings" role="group" aria-label="Suggested openings">
          <p className="memory-note">
            Openings for <strong>{shownOpenings.topic || trend?.label}</strong>, goal: {GOAL_LABEL[shownOpenings.goal]}. Pick one and Scout writes the rest. Fill in anything in [brackets]
            yourself.
          </p>
          {shownOpenings.hooks.map((item) => (
            <article key={item.style} className="topic-card">
              <p className="memory-note">{HOOK_STYLE_LABEL[item.style]}</p>
              <h3>{item.hook}</h3>
              <p>{item.angle}</p>
              {item.notes.map((note) => (
                <p key={note} className="memory-note">
                  Check first: {note}
                </p>
              ))}
              <div className="topic-actions">
                <button
                  type="button"
                  disabled={pending}
                  onClick={() =>
                    write(
                      { hook: item.hook, description: item.angle, format: item.format, audience: "", why: `Opening: ${HOOK_STYLE_LABEL[item.style]}`, keepHook: true },
                      shownOpenings,
                    )
                  }
                >
                  Write a {item.format} with this →
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {ideas.length > 0 && (
        <div className="studio-ideas">
          {ideas.map((idea) => (
            <article key={idea.hook} className="topic-card">
              <h3>{idea.hook}</h3>
              <p>{idea.description}</p>
              <p>
                {idea.format === "thread" ? "Thread" : "Post"} · for {idea.audience}
              </p>
              <p className="memory-note">{idea.why}</p>
              <div className="topic-actions">
                <button type="button" disabled={pending} onClick={() => write(idea)}>
                  Write this →
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
