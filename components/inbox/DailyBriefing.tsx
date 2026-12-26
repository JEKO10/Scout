import Link from "next/link";
import type { ReactNode } from "react";

import { PriorityList } from "@/components/inbox/PriorityList";
import { WritePostButton } from "@/components/inbox/WritePostButton";
import { RunScoutButton } from "@/components/watchlist/RunScoutButton";
import { ACTION_LABEL, cardAnchor, GONE_NOTE, STATUS_LABEL } from "@/lib/briefing/briefing";
import type { Insight } from "@/lib/fusion/fusion";
import type { DailyBriefing as Briefing, MissionLaneView } from "@/services/briefing/dailyBriefing";

/**
 * Day 49: the top of Home. A greeting, one counted sentence and today's
 * progress. Day 57: the plan is a Daily Mission, one row per lane (Engage,
 * Create, Convert, Improve). Every priority points at its card in the inbox
 * below, where the decision is made: the mission never acts. An empty lane
 * says honestly why it's empty and offers the existing next step. Day 68:
 * `guide` is the first-run checklist; it takes over the setup steps it covers,
 * and with `guideScans` (its current step is the scan) the lane's Run Scout.
 */
export function DailyBriefing({
  briefing,
  greeting,
  dateLabel,
  guide,
  guideScans = false,
}: {
  briefing: Briefing;
  greeting: string;
  dateLabel: string;
  guide?: ReactNode;
  guideScans?: boolean;
}) {
  const { state, lanes, progress } = briefing;
  const allReviewed = progress.total > 0 && progress.reviewed === progress.total;
  const lead = lanes.findIndex((l) => l.lane === briefing.leadLane && l.priority?.status === "pending");
  const setupSteps = guide ? briefing.steps.filter((step) => !step.firstRun) : briefing.steps;
  const headline =
    state === "setup"
      ? guide
        ? "Let's get to your first reply."
        : "Let's build your first growth plan."
      : state === "caught_up"
        ? guide
          ? "Let's get to your first reply."
          : "You're caught up."
        : allReviewed
          ? "You've reviewed today's priorities."
          : "Here's today's mission.";
  const lede =
    state === "setup"
      ? "A few steps and Scout starts finding conversations and preparing work for you."
      : state === "caught_up"
        ? guide
          ? "Your next step is below. Nothing is posted without your approval."
          : "Scout has no pending recommendations right now. Nothing is posted without your approval."
        : briefing.summary;

  return (
    <section className="brief" aria-labelledby="brief-title">
      <div className="brief-head">
        <div className="brief-intro">
          <p className="brief-eyebrow">Daily mission · {dateLabel}</p>
          <h1 id="brief-title" className="brief-title">
            {greeting}. <span className="brief-title-sub">{headline}</span>
          </h1>
          {lede && <p className="brief-lede">{lede}</p>}
          {state === "plan" && (
            <p className="brief-goal">
              {briefing.goal ? (
                <>
                  <span>Your goal:</span> {briefing.goal.label}
                </>
              ) : (
                <>
                  No growth goal set, so priorities follow Home&apos;s order. <Link href="/autopilot">Choose a goal</Link>
                </>
              )}
            </p>
          )}
          {briefing.scan && <p className="brief-scan">{briefing.scan}</p>}
        </div>
        {state === "plan" && progress.total > 0 && <Progress reviewed={progress.reviewed} total={progress.total} />}
      </div>

      {state === "plan" && (
        // Phones: the first priority still waiting leads; the others open on request
        <PriorityList hidden={lead >= 0 ? lanes.length - 1 : 0}>
          {lanes.map((lane, index) => (
            <Lane key={lane.priority?.key ?? lane.lane} lane={lane} lead={index === lead} guideScans={guideScans} />
          ))}
        </PriorityList>
      )}

      {guide}

      {state === "setup" && guide && setupSteps.length > 0 && <p className="brief-also">Also worth setting up:</p>}
      {state === "setup" && setupSteps.length > 0 && (
        <ol className="brief-list" aria-label="Set up Scout">
          {setupSteps.map((step, index) => (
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

function Lane({ lane, lead, guideScans }: { lane: MissionLaneView; lead: boolean; guideScans: boolean }) {
  const { priority, empty, insight } = lane;
  if (!priority) {
    const action = empty?.action?.kind === "scan" && guideScans ? undefined : empty?.action;
    return (
      <li className="brief-item" data-lane={lane.lane} data-status="empty">
        <span className="brief-lane">{lane.label}</span>
        <div className="brief-body">
          <p className="brief-item-title">{empty?.text}</p>
          {insight && <Chips insight={insight} />}
          {empty?.detail && <p className="brief-context">{empty.detail}</p>}
          {insight && <Evidence insight={insight} />}
        </div>
        {action && (
          <div className="brief-side">
            {action.kind === "scan" ? (
              <RunScoutButton disabled={false} />
            ) : action.kind === "prepare" ? (
              <WritePostButton quiet />
            ) : (
              <Link className="secondary-button brief-cta" href={action.href}>
                {action.cta}
              </Link>
            )}
          </div>
        )}
      </li>
    );
  }
  const pending = priority.status === "pending";
  return (
    <li className="brief-item" data-lane={lane.lane} data-status={priority.status} data-type={priority.type} data-lead={lead || undefined}>
      <span className="brief-lane">{lane.label}</span>
      <div className="brief-body">
        <p className="brief-item-title">{priority.title}</p>
        {insight && <Chips insight={insight} />}
        {priority.status === "gone" && <p className="brief-context">{GONE_NOTE}</p>}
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
        {insight && <Evidence insight={insight} />}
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

/** Day 63: short labels, each backed by a stored fact */
function Chips({ insight }: { insight: Insight }) {
  if (insight.chips.length === 0) return null;
  return (
    <ul className="brief-chips" aria-label="What supports it">
      {insight.chips.map((chip) => (
        <li key={chip}>{chip}</li>
      ))}
    </ul>
  );
}

/** Day 63: facts from the rest of Scout, how it serves the goal, and what isn't known */
function Evidence({ insight }: { insight: Insight }) {
  return (
    <>
      {insight.facts.length > 0 && <p className="brief-source">{insight.facts.join(" ")}</p>}
      {insight.goalFit && (
        <p className="brief-source">
          <span>For your goal:</span> {insight.goalFit}
        </p>
      )}
      {insight.unknown && (
        <p className="brief-source">
          <span>Not known:</span> {insight.unknown}
        </p>
      )}
    </>
  );
}
