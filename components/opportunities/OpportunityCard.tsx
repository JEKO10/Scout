"use client";

import { useEffect, useRef, useState, useTransition } from "react";

import { setOpportunityStatusAction } from "@/actions/opportunities";
import type { Opportunity } from "@/db/schema";
import { storedPostText } from "@/lib/compliance/retention";
import { formatRelative } from "@/lib/format";
import type { RadarView } from "@/lib/opportunities/radar";
import { DEFAULT_REPLY_STYLES, type ReplyStyle } from "@/lib/replies/styles";
import { opportunityTier } from "@/services/opportunities/score";

import { type DraftReply, ReplyDrafts } from "./ReplyDrafts";

type Status = Opportunity["status"];

const tierLabels = {
  exceptional: "Exceptional opportunity",
  high: "High opportunity",
  medium: "Medium opportunity",
  low: "Opportunity",
} as const;

export function OpportunityCard({
  opportunity,
  replies = [],
  defaultStyles = DEFAULT_REPLY_STYLES,
  sourceLabel,
  radar,
}: {
  opportunity: Pick<
    Opportunity,
    | "id"
    | "authorHandle"
    | "content"
    | "postUrl"
    | "platformPostId"
    | "postedAt"
    | "score"
    | "reason"
    | "suggestedAngle"
    | "status"
    | "scoreBreakdown"
  > & { discoveryTopicId?: string | null };
  replies?: DraftReply[];
  defaultStyles?: ReplyStyle[];
  /** Day 26: where it was found, e.g. the Smart Discovery topic's name */
  sourceLabel?: string;
  /** Day 58: the Radar's live score, timing and evidence (computed on the server) */
  radar?: RadarView;
}) {
  // Local, not refreshed from the server: a dismissed or replied card stays in
  // place (with Undo) until the user navigates, instead of vanishing mid-read
  const [status, setStatus] = useState<Status>(opportunity.status);
  const [pending, startTransition] = useTransition();
  // Day 58: the score the feed is ordered by (freshness as of now), when the server computed it
  const score = Math.round(radar?.score ?? opportunity.score ?? 0);
  const tier = opportunityTier(score);

  // Day 85: Skip and Undo replace the button just used; focus goes to the one that took its place
  const card = useRef<HTMLElement>(null);
  const swapped = useRef(false);
  useEffect(() => {
    if (pending || !swapped.current) return;
    swapped.current = false;
    // Only when it was lost: someone who moved on meanwhile stays where they are
    if (document.activeElement === document.body) card.current?.querySelector<HTMLElement>("[data-swap]")?.focus();
  }, [pending]);

  function change(next: "new" | "saved" | "dismissed") {
    const previous = status;
    swapped.current = previous === "dismissed" || next === "dismissed";
    setStatus(next);
    startTransition(async () => {
      const result = await setOpportunityStatusAction(opportunity.id, next);
      if (!result.ok) setStatus(previous);
    });
  }

  if (status === "dismissed") {
    return (
      <article ref={card} className="opportunity-card" data-dismissed>
        <p id={`dismissed-${opportunity.id}`}>
          Dismissed @{opportunity.authorHandle}&apos;s post. Scout won&apos;t show it again.
        </p>
        <button
          type="button"
          data-swap
          aria-describedby={`dismissed-${opportunity.id}`}
          className="text-link"
          disabled={pending}
          onClick={() => change("new")}
        >
          Undo
        </button>
      </article>
    );
  }

  return (
    <article ref={card} className="opportunity-card" data-tier={tier} aria-busy={pending} aria-label={`Post by @${opportunity.authorHandle}`}>
      <header>
        <p
          className="opportunity-score"
          title="0–100: how well this post fits your Scout Brain (topics, goals, expertise), how fresh it is and whether your reply would add value"
        >
          <strong>{score}</strong> · {tierLabels[tier]}
        </p>
        {radar && (
          <span className="opportunity-timing" data-timing={radar.timing} title="How long ago the post went up. Timing says nothing about how the post will do.">
            {radar.timingLabel}
          </span>
        )}
        {(sourceLabel || opportunity.discoveryTopicId) && (
          <span className="opportunity-source" title="Found by Smart Discovery">
            Discovery{sourceLabel ? ` · ${sourceLabel}` : ""}
          </span>
        )}
        {status === "saved" && <span className="opportunity-saved">Saved</span>}
        {status === "replied" && <span className="opportunity-saved">Replied</span>}
        {status === "reply_opened" && (
          <a href="/activity" className="opportunity-saved" title="Scout opened X's composer; it can't see whether you posted">
            Opened on X · unconfirmed
          </a>
        )}
      </header>

      {opportunity.scoreBreakdown?.learningNotes?.length ? (
        <p className="opportunity-learning">
          Learned: {opportunity.scoreBreakdown.learningNotes.join(" · ")}
        </p>
      ) : null}

      <p className="opportunity-author">
        {opportunity.postUrl ? (
          <a href={opportunity.postUrl} target="_blank" rel="noreferrer">
            @{opportunity.authorHandle}
          </a>
        ) : (
          <span>@{opportunity.authorHandle}</span>
        )}
        {opportunity.postedAt && (
          <time dateTime={opportunity.postedAt.toISOString()}>
            {" "}
            · {formatRelative(opportunity.postedAt)}
          </time>
        )}
      </p>

      <blockquote className="opportunity-post">{storedPostText(opportunity.content)}</blockquote>

      {opportunity.reason && (
        <section className="opportunity-section">
          <h3>Why you should join</h3>
          <p>{opportunity.reason}</p>
        </section>
      )}
      {radar && (radar.observed.length > 0 || radar.assessed.length > 0) && (
        <section className="opportunity-section opportunity-evidence" aria-label="Evidence">
          {radar.observed.length > 0 && (
            <p>
              <span>Facts:</span> {radar.observed.join(" · ")}
            </p>
          )}
          {radar.assessed.length > 0 && (
            <p>
              <span>Scout&apos;s read:</span> {radar.assessed.join(" · ")}
            </p>
          )}
        </section>
      )}
      {opportunity.suggestedAngle && (
        <section className="opportunity-section">
          <h3>Your angle</h3>
          <p>{opportunity.suggestedAngle}</p>
        </section>
      )}

      <ReplyDrafts
        opportunityId={opportunity.id}
        postId={opportunity.platformPostId}
        postUrl={opportunity.postUrl}
        initial={replies}
        defaultStyles={defaultStyles}
        onReplyOpened={() => setStatus((current) => (current === "replied" ? current : "reply_opened"))}
      />

      <footer>
        {status !== "replied" && status !== "reply_opened" && (
          <>
            <button
              type="button"
              className="secondary-button"
              disabled={pending}
              aria-pressed={status === "saved"}
              onClick={() => change(status === "saved" ? "new" : "saved")}
            >
              {status === "saved" ? "Unsave" : "Save"}
            </button>
            <button
              type="button"
              className="secondary-button"
              data-swap
              disabled={pending}
              onClick={() => change("dismissed")}
            >
              Skip
            </button>
          </>
        )}
        {opportunity.postUrl && (
          <a
            href={opportunity.postUrl}
            target="_blank"
            rel="noreferrer"
            className="text-link opportunity-open"
          >
            Open on X <span aria-hidden="true">↗</span>
          </a>
        )}
      </footer>
    </article>
  );
}
