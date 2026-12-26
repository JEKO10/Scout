import Link from "next/link";

import { AutopilotButton, GoalPicker } from "@/components/autopilot/AutopilotControls";
import { ScoutTeam } from "@/components/autopilot/ScoutTeam";
import { TaskResults } from "@/components/autopilot/TaskResults";
import { TitleWithHint } from "@/components/InfoHint";
import { stepGuidance } from "@/lib/autopilot/team";
import { STEP_STATUS_LABEL } from "@/lib/autopilot/types";
import { leadScoutEnabled } from "@/lib/features";
import type { AutopilotData, PlanView, StepView } from "@/services/autopilot/autopilot";

// Day 52 Autopilot page body: renders stored state. Every link opens an
// existing Scout workflow; the buttons only change the plan itself.

const fmtDate = (date: Date) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(date);

function StepLink({ step, primary = false }: { step: StepView; primary?: boolean }) {
  if (!step.href) return null;
  const className = primary ? "primary-button" : "secondary-button";
  return step.external ? (
    <a href={step.href} className={className}>
      {step.actionLabel}
    </a>
  ) : (
    <Link href={step.href} className={className}>
      {step.actionLabel}
    </Link>
  );
}

function StepControls({ plan, step }: { plan: PlanView; step: StepView }) {
  return (
    <>
      {step.canMarkDone && <AutopilotButton planId={plan.id} stepId={step.id} action="done" label="Mark done" />}
      {step.canUndoDone && <AutopilotButton planId={plan.id} stepId={step.id} action="undone" label="Undo" variant="text" />}
      {step.canSkip && <AutopilotButton planId={plan.id} stepId={step.id} action="skip" label="Skip" variant="text" />}
      {step.canUnskip && <AutopilotButton planId={plan.id} stepId={step.id} action="unskip" label="Unskip" variant="text" />}
    </>
  );
}

function Progress({ plan }: { plan: PlanView }) {
  const { completed, total, skipped, unavailable } = plan.progress;
  const extra = [skipped ? `${skipped} skipped` : null, unavailable ? `${unavailable} unavailable` : null].filter(Boolean).join(" · ");
  return (
    <div className="ap-progress">
      <p>
        <strong>
          {completed} of {total} {total === 1 ? "step" : "steps"} completed
        </strong>
        {extra && <span className="ap-muted"> · {extra}</span>}
      </p>
      <progress max={Math.max(total, 1)} value={completed} aria-label={`${completed} of ${total} steps completed`} />
    </div>
  );
}

type Guidance = ReturnType<typeof stepGuidance>;

function Timeline({ plan, readOnly = false, guidance = new Map() }: { plan: PlanView; readOnly?: boolean; guidance?: Guidance }) {
  return (
    <ol className="ap-steps">
      {plan.steps.map((step, i) => (
        <li key={step.id} className="ap-step" data-status={step.status}>
          <span className="ap-step-number" aria-hidden="true">
            {step.status === "completed" ? "✓" : i + 1}
          </span>
          <div className="ap-step-body">
            <div className="ap-step-head">
              <h3>{step.title}</h3>
              <span className="ap-status" data-status={step.status}>
                {STEP_STATUS_LABEL[step.status]}
              </span>
            </div>
            {step.detail && <p className="ap-detail">{step.detail}</p>}
            {step.status !== "unavailable" && step.kind !== "competitor_topic" && <p className="ap-reason">{step.reason}</p>}
            {guidance.get(step.id)?.waitingOn && isOpenStatus(step.status) && (
              <p className="ap-waiting">Waits on {guidance.get(step.id)?.waitingOn}; not something to do yet.</p>
            )}
            {step.facts.length > 0 && step.status !== "unavailable" && (
              <ul className="ap-facts">
                {step.facts.map((fact) => (
                  <li key={fact}>{fact}</li>
                ))}
              </ul>
            )}
            {!readOnly && (
              <div className="ap-step-actions">
                {(step.status === "pending" || step.status === "ready" || step.status === "unavailable") && !guidance.get(step.id)?.waitingOn && <StepLink step={step} />}
                {step.homeHref && (
                  <Link href={step.homeHref} className="text-link">
                    In today&apos;s briefing on Home
                  </Link>
                )}
                <StepControls plan={plan} step={step} />
              </div>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

function PlanHeader({ plan }: { plan: PlanView }) {
  return (
    <div className="ap-plan-head">
      <div>
        <p className="ap-eyebrow">
          {plan.statusLabel} · {plan.templateLabel}
        </p>
        <h2 id="ap-plan-title">{plan.customGoal ?? plan.goalLabel}</h2>
        {plan.customGoal && <p className="ap-muted">Planned as {plan.templateLabel}</p>}
      </div>
      <div className="ap-plan-actions">
        {plan.status === "draft" && <AutopilotButton planId={plan.id} action="activate" label="Start this plan" variant="primary" pendingLabel="Starting…" />}
        {plan.status === "active" && <AutopilotButton planId={plan.id} action="pause" label="Pause" />}
        {plan.status === "paused" && <AutopilotButton planId={plan.id} action="resume" label="Resume" variant="primary" />}
        {plan.canComplete && <AutopilotButton planId={plan.id} action="complete" label="Finish plan" variant="primary" />}
        {plan.status !== "draft" && <AutopilotButton planId={plan.id} action="refresh" label="Refresh with today's data" pendingLabel="Refreshing…" variant="text" />}
        <AutopilotButton
          planId={plan.id}
          action="archive"
          label={plan.status === "draft" ? "Discard" : "Archive"}
          variant="text"
          confirm={plan.status === "draft" ? "Discard this plan?" : "Archive this plan? It moves to your past plans."}
        />
      </div>
    </div>
  );
}

const isOpenStatus = (status: StepView["status"]) => status === "pending" || status === "ready";

export function AutopilotView({ data }: { data: AutopilotData }) {
  const { plan, viewing } = data;
  const leadsOn = leadScoutEnabled();
  // Day 53: the Chief of Staff's pick is the recommended next action; the lists keep the plan's order
  const team = data.team && plan && data.team.planId === plan.id ? data.team : null;
  const guidance = stepGuidance(team);
  const recommendedId = team ? (team.chief.next?.stepId ?? null) : (plan?.next[0]?.id ?? null);
  const first = plan?.steps.find((s) => s.id === recommendedId);

  return (
    <main className="workspace shell enter-content ap-page">
      <section className="workspace-heading">
        <div>
          <TitleWithHint
            title="Your growth, organized."
            hint={
              <>
                Autopilot organizes what Scout already found ({leadsOn && "possible customers, "}conversations, drafts and your growth plan) into steps for one goal. Building or managing a plan uses no AI and reads nothing from X. It never posts, replies,
                messages, follows or schedules anything: each step opens the Scout page where you decide.
              </>
            }
          />
          <p className="lede">Tell Scout what you want to achieve. Scout will organize the next steps using the intelligence you already have.</p>
        </div>
      </section>

      <TaskResults tasks={data.tasks} />

      {plan && (
        <section className="dash-card ap-plan" aria-labelledby="ap-plan-title">
          <PlanHeader plan={plan} />
          {plan.status === "draft" && (
            <p className="ap-note">This is a preview. Nothing is tracked until you start it, and starting it doesn&apos;t post or send anything.</p>
          )}
          {plan.status === "paused" && <p className="ap-note">Paused. Your steps are kept; resume to work on them again.</p>}
          <Progress plan={plan} />

          {plan.status === "active" && plan.next.length > 0 && (
            <div className="ap-next" aria-labelledby="ap-next-title">
              <h3 id="ap-next-title">Next actions</h3>
              {first && (
                <p className="ap-muted">
                  In your plan&apos;s order. Why the recommended one: {first.reason}
                </p>
              )}
              <ul>
                {plan.next.map((step) => {
                  const g = guidance.get(step.id);
                  return (
                    <li key={step.id} data-recommended={step.id === recommendedId || undefined}>
                      <span>
                        {step.title}
                        {step.id === recommendedId && <span className="ap-badge">Recommended next action</span>}
                      </span>
                      {g?.waitingOn ? <span className="ap-muted ap-waiting-inline">Waits on {g.waitingOn}</span> : <StepLink step={step} primary={step.id === recommendedId} />}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {plan.status === "active" && plan.next.length === 0 && plan.canComplete && (
            <p className="ap-note">Every step is done or set aside. Finish the plan, or refresh it with today&apos;s data.</p>
          )}

          {team && <ScoutTeam team={team} options={data.tasks.options} />}

          <h3 className="ap-timeline-title">All steps</h3>
          <Timeline plan={plan} guidance={guidance} />
          <p className="ap-muted ap-small">
            Approving a draft or reply isn&apos;t posting it: a step says &quot;Published on X&quot; only when X confirmed the post. Steps you
            mark done yourself aren&apos;t checked by Scout, and finishing a plan means its steps are done or set aside, not that the goal was
            reached. Skipped steps don&apos;t count as done. Today&apos;s focus stays in your <Link href="/dashboard">Daily Briefing on Home</Link>.
          </p>
        </section>
      )}

      {(!plan || plan.status === "draft") && (
        <section className="dash-card" aria-labelledby="ap-goal-title">
          <h2 id="ap-goal-title">{plan ? "Change the goal" : "What do you want to achieve?"}</h2>
          {data.profileGoal && !plan && <p className="ap-muted">Your goal from onboarding: {data.profileGoal}. Autopilot doesn&apos;t change it.</p>}
          <GoalPicker leadsOn={leadsOn} rebuild={Boolean(plan)} initialGoal={plan?.goal} initialCustomGoal={plan?.customGoal ?? ""} initialTemplate={plan?.template} />
        </section>
      )}
      {plan && plan.status !== "draft" && (
        <p className="ap-muted ap-small">To work toward a different goal, finish or archive this plan first.</p>
      )}

      {viewing && (
        <section className="dash-card" aria-labelledby="ap-viewing-title">
          <div className="ap-plan-head">
            <div>
              <p className="ap-eyebrow">
                {viewing.statusLabel}
                {viewing.finishedAt ? ` · ${fmtDate(viewing.finishedAt)}` : ""}
              </p>
              <h2 id="ap-viewing-title">{viewing.customGoal ?? viewing.goalLabel}</h2>
            </div>
            <Link href="/autopilot" className="text-link">
              Close
            </Link>
          </div>
          <Progress plan={viewing} />
          <Timeline plan={viewing} readOnly />
        </section>
      )}

      {data.history.length > 0 && (
        <details className="dash-card ap-history">
          <summary>Past plans ({data.history.length})</summary>
          <ul>
            {data.history.map((h) => (
              <li key={h.id}>
                <Link href={`/autopilot?plan=${h.id}`}>{h.customGoal ?? h.goalLabel}</Link>
                <span className="ap-muted">
                  {h.statusLabel} · {fmtDate(h.at)} · {h.steps} {h.steps === 1 ? "step" : "steps"}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </main>
  );
}
