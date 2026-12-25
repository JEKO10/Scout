import Link from "next/link";

import { RunScoutButton } from "@/components/watchlist/RunScoutButton";
import type { FirstRunAction, FirstRunStep } from "@/lib/onboarding/firstRun";

const STATE_LABEL: Record<FirstRunStep["state"], string> = { done: "Done", current: "Now", later: "Next" };

/** Day 68: the way to a first approved reply. Only the current step has a button. */
export function FirstRunChecklist({ steps }: { steps: FirstRunStep[] }) {
  const done = steps.filter((step) => step.state === "done").length;
  return (
    <section className="first-run" aria-labelledby="first-run-title">
      <h2 id="first-run-title" className="first-run-title">
        Getting started{" "}
        <span>
          {done} of {steps.length} done
        </span>
      </h2>
      <ol className="brief-list">
        {steps.map((step, index) => (
          <li
            key={step.id}
            className="brief-item"
            data-status={step.state === "current" ? "pending" : step.state}
            aria-current={step.state === "current" ? "step" : undefined}
          >
            <span className="brief-num" aria-hidden="true">
              {step.state === "done" ? "✓" : index + 1}
            </span>
            <div>
              <p className="brief-item-title">{step.title}</p>
              <p className="brief-context">{step.detail}</p>
            </div>
            <div className="brief-side">
              {step.action ? (
                <StepAction action={step.action} />
              ) : (
                <span className="brief-status" data-status={step.state}>
                  {STATE_LABEL[step.state]}
                </span>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function StepAction({ action }: { action: FirstRunAction }) {
  if (action.kind === "scan") return <RunScoutButton disabled={false} />;
  // A card further down this page: a plain anchor, as the briefing's own links
  if (action.href.startsWith("#")) {
    return (
      <a className="primary-button brief-cta" href={action.href}>
        {action.label}
      </a>
    );
  }
  return (
    <Link className="primary-button brief-cta" href={action.href}>
      {action.label}
    </Link>
  );
}
