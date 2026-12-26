"use client";

import { useState, useTransition } from "react";

import { buildPlanAction, planActionAction, refreshPlanAction, stepActionAction } from "@/actions/autopilot";
import {
  AUTOPILOT_GOALS,
  type AutopilotGoal,
  type AutopilotTemplate,
  CUSTOM_GOAL_MAX,
  GOAL_LABEL,
  GOAL_TEMPLATE,
  goalDetail,
  TEMPLATE_LABEL,
  templateFlow,
} from "@/lib/autopilot/types";

// Day 52 Autopilot: the page's only client code. Each control calls one
// server action; the server re-checks everything (ownership, state, input).

function Message({ text, ok }: { text: string | null; ok?: boolean }) {
  if (!text) return null;
  return (
    <p className="form-message" data-status={ok ? "success" : "error"} role="status">
      {text}
    </p>
  );
}

/** Choose a goal and build a draft plan from stored data (no AI, no X) */
export function GoalPicker({
  rebuild,
  initialGoal,
  initialCustomGoal = "",
  initialTemplate,
  leadsOn,
}: {
  rebuild: boolean;
  /** Lead Scout is on: possible customers are part of a plan */
  leadsOn: boolean;
  initialGoal?: AutopilotGoal;
  initialCustomGoal?: string;
  initialTemplate?: AutopilotTemplate;
}) {
  const [goal, setGoal] = useState<AutopilotGoal>(initialGoal ?? "find_customers");
  const [customGoal, setCustomGoal] = useState(initialCustomGoal);
  const [template, setTemplate] = useState<AutopilotTemplate>(initialTemplate ?? "audience_growth");
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const flow = templateFlow(goal === "custom" ? template : GOAL_TEMPLATE[goal], leadsOn);

  return (
    <form
      className="ap-goals"
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => {
          setMessage(null);
          const result = await buildPlanAction(goal === "custom" ? { goal, customGoal, template } : { goal });
          if (!result.ok) setMessage(result.message);
        });
      }}
    >
      <fieldset>
        <legend>Choose your objective</legend>
        <div className="ap-goal-grid">
          {AUTOPILOT_GOALS.map((key) => (
            <label key={key} className="ap-goal" data-selected={goal === key || undefined}>
              <input type="radio" name="goal" value={key} checked={goal === key} onChange={() => setGoal(key)} />
              <span className="ap-goal-name">{GOAL_LABEL[key]}</span>
              <span className="ap-goal-detail">{goalDetail(key, leadsOn)}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {goal === "custom" && (
        <div className="ap-custom">
          <label htmlFor="ap-custom-goal">Your goal</label>
          <input
            id="ap-custom-goal"
            type="text"
            value={customGoal}
            maxLength={CUSTOM_GOAL_MAX}
            placeholder="Build an audience around AI automation"
            onChange={(event) => setCustomGoal(event.target.value)}
            aria-describedby="ap-custom-hint"
          />
          <small id="ap-custom-hint">
            Shown on your plan; topics from your Scout Brain that it names go first. It doesn&apos;t change your Scout Brain or onboarding goal.
          </small>
          <label htmlFor="ap-template">Plan it as</label>
          <select id="ap-template" value={template} onChange={(event) => setTemplate(event.target.value as AutopilotTemplate)}>
            {(Object.keys(TEMPLATE_LABEL) as AutopilotTemplate[]).map((key) => (
              <option key={key} value={key}>
                {TEMPLATE_LABEL[key]}
              </option>
            ))}
          </select>
        </div>
      )}

      <p className="ap-flow" aria-label="Workflow">
        {flow.map((part, i) => (
          <span key={part}>
            {i > 0 && <span aria-hidden="true"> → </span>}
            {part}
          </span>
        ))}
      </p>
      <div className="ap-build">
        <button type="submit" className="primary-button" disabled={pending} aria-busy={pending}>
          {pending ? "Building…" : rebuild ? "Rebuild my plan" : "Build My Plan"}
        </button>
        <small>From what Scout already found. Free: no AI, no X search, nothing posted.</small>
      </div>
      <Message text={message} />
    </form>
  );
}

type Variant = "primary" | "secondary" | "text";
const CLASS: Record<Variant, string> = { primary: "primary-button", secondary: "secondary-button", text: "text-button" };

/** One plan or step change. Nothing it does reaches X or AI. */
export function AutopilotButton({
  planId,
  stepId,
  action,
  label,
  pendingLabel,
  variant = "secondary",
  confirm,
}: {
  planId: string;
  stepId?: string;
  /** Plan: activate…archive; step: skip…undone; "refresh" */
  action: string;
  label: string;
  pendingLabel?: string;
  variant?: Variant;
  confirm?: string;
}) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  return (
    <span className="ap-control">
      <button
        type="button"
        className={CLASS[variant]}
        disabled={pending}
        aria-busy={pending}
        onClick={() => {
          if (confirm && !window.confirm(confirm)) return;
          startTransition(async () => {
            setMessage(null);
            if (action === "refresh") {
              const result = await refreshPlanAction(planId);
              setMessage(
                result.ok
                  ? { ok: true, text: result.added || result.removed ? `Updated: ${result.added} added, ${result.removed} removed.` : "Already up to date." }
                  : { ok: false, text: result.message },
              );
              return;
            }
            const result = stepId ? await stepActionAction(planId, stepId, action) : await planActionAction(planId, action);
            if (!result.ok) setMessage({ ok: false, text: result.message });
          });
        }}
      >
        {pending ? (pendingLabel ?? "Saving…") : label}
      </button>
      {message && (
        <small className="ap-control-message" data-status={message.ok ? "success" : "error"} role="status">
          {message.text}
        </small>
      )}
    </span>
  );
}
