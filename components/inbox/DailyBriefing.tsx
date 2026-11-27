import Link from "next/link";

import { PriorityList } from "@/components/inbox/PriorityList";
import { RunScoutButton } from "@/components/watchlist/RunScoutButton";
import { ACTION_LABEL, cardAnchor, type PriorityView, STATUS_LABEL } from "@/lib/briefing/briefing";
import type { DailyBriefing as Briefing } from "@/services/briefing/dailyBriefing";

/**
 * Day 49: the top of Home. A greeting, one counted sentence, up to three
 * priorities and today's progress. Every priority points at its card in
 * the inbox below, where the decision is made: the briefing never acts.
 */
export function DailyBriefing({ briefing, greeting, dateLabel }: { briefing: Briefing; greeting: string; dateLabel: string }) {
  const { state, priorities, progress } = briefing;
  const allReviewed = progress.total > 0 && progress.reviewed === progress.total;
  const lead = priorities.findIndex((p) => p.status === "pending");
  const headline =
    state === "setup"
      ? "Let's build your first growth plan."
      : state === "caught_up"
        ? "You're caught up."
        : allReviewed
          ? "You've reviewed today's priorities."
          : "Here's your plan for today.";
  const lede =
    state === "setup"
      ? "A few steps and Scout starts finding conversations and preparing work for you."
      : state === "caught_up"
        ? "Scout has no pending recommendations right now. Nothing is posted without your approval."
        : briefing.summary;

  return (
    <section className="brief" aria-labelledby="brief-title">
      <div className="brief-head">
        <div className="brief-intro">
          <p className="brief-eyebrow">Daily briefing · {dateLabel}</p>
          <h1 id="brief-title" className="brief-title">
            {greeting}. <span className="brief-title-sub">{headline}</span>
          </h1>
          {lede && <p className="brief-lede">{lede}</p>}
          {briefing.scan && <p className="brief-scan">{briefing.scan}</p>}
        </div>
        {state === "plan" && progress.total > 0 && <Progress reviewed={progress.reviewed} total={progress.total} />}
      </div>

      {state === "plan" && (
        // Phones: the first priority still waiting leads; the others open on request
        <PriorityList hidden={lead >= 0 ? priorities.length - 1 : 0}>
          {priorities.map((priority, index) => (
            <Priority key={priority.key} priority={priority} index={index} lead={index === lead} />
          ))}
        </PriorityList>
      )}

      {state === "setup" && (
        <ol className="brief-list" aria-label="Set up Scout">
          {briefing.steps.map((step, index) => (
            <li key={step.label} className="brief-item" data-status="pending">
              <span className="brief-num" aria-hidden="true">
                {String(index + 1).padStart(2, "0")}
              </span>
              <div className="brief-body">
                <p className="brief-item-title">{step.label}</p>
                <p className="brief-context">{step.detail}</p>
              </div>
              <div className="brief-side">
                {step.kind === "scan" ? (
                  <RunScoutButton disabled={false} />
                ) : step.external ? (
                  <a className="primary-button brief-cta" href={step.href}>
                    {step.cta}
                  </a>
                ) : (
                  <Link className="primary-button brief-cta" href={step.href}>
                    {step.cta}
                  </Link>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}

      {state === "caught_up" && (
        <div className="brief-actions">
          {briefing.canScan && <RunScoutButton disabled={false} />}
          <Link className="secondary-button" href="/strategy">
            {briefing.hasStrategy ? "Review your growth plan" : "Create a growth plan"}
          </Link>
          <Link className="secondary-button" href="/studio">
            Open Content Studio
          </Link>
        </div>
      )}
    </section>
  );
}

function Progress({ reviewed, total }: { reviewed: number; total: number }) {
  return (
    <div className="brief-progress">
      <p className="brief-progress-label">Today&apos;s progress</p>
      <p className="brief-progress-count">
        <strong>
          {reviewed} of {total}
        </strong>{" "}
        {total === 1 ? "priority" : "priorities"} reviewed
      </p>
      <div className="brief-bar" role="progressbar" aria-label="Priorities reviewed today" aria-valuemin={0} aria-valuemax={total} aria-valuenow={reviewed}>
        {Array.from({ length: total }, (_, i) => (
          <span key={i} data-filled={i < reviewed || undefined} />
        ))}
      </div>
      <p className="brief-progress-note">
        Reviewed means approved, declined, saved, dismissed or done. Approving doesn&apos;t post anything; &ldquo;Published on X&rdquo; shows only when X confirmed it.
      </p>
    </div>
  );
}

function Priority({ priority, index, lead }: { priority: PriorityView; index: number; lead: boolean }) {
  const pending = priority.status === "pending";
  return (
    <li className="brief-item" data-status={priority.status} data-type={priority.type} data-lead={lead || undefined}>
      <span className="brief-num" aria-hidden="true">
        {String(index + 1).padStart(2, "0")}
      </span>
      <div className="brief-body">
        <p className="brief-item-title">{priority.title}</p>
        {priority.context && <p className="brief-context">{priority.context}</p>}
        {priority.why && (
          <p className="brief-why">
            <span>Why it matters:</span> {priority.why}
          </p>
        )}
        {pending && (
          <p className="brief-source">
            {[priority.selected, ...priority.source].filter(Boolean).join(" · ")}
          </p>
        )}
      </div>
      <div className="brief-side">
        <span className="brief-status" data-status={priority.status}>
          {STATUS_LABEL[priority.status]}
        </span>
        {pending && (
          <a className="primary-button brief-cta" href={`#${cardAnchor(priority.key)}`}>
            {ACTION_LABEL[priority.type]}
          </a>
        )}
      </div>
    </li>
  );
}
