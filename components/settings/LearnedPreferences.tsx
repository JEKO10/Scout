"use client";

import { useState, useTransition } from "react";

import { correctLearnedAction, forgetLearnedAction, resetLearningAction, setPersonalizationAction } from "@/actions/personalization";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import type { LearnedPreference } from "@/lib/inbox/types";

export type LearnedPreferencesData = {
  enabled: boolean;
  items: (LearnedPreference & { source: "home" | "replies" })[];
};

const GROUPS: { kind: LearnedPreference["kind"]; title: string }[] = [
  { kind: "writing", title: "Writing" },
  { kind: "content", title: "Posts" },
  { kind: "topic", title: "Topics" },
  { kind: "lead", title: "Leads" },
];

const CONFIDENCE_LABEL: Record<LearnedPreference["confidence"], string> = {
  emerging: "Emerging pattern",
  consistent: "Consistent pattern",
};

/** Settings: what Scout learned from the user's behavior, and their controls over it */
export function LearnedPreferences({ data }: { data: LearnedPreferencesData }) {
  const [enabled, setEnabled] = useState(data.enabled);
  const [correcting, setCorrecting] = useState<string | null>(null);
  const [ruleText, setRuleText] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  const [message, setMessage] = useState<{ status: "success" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  function run(call: () => Promise<{ ok: boolean; message?: string }>, success?: string) {
    setMessage(null);
    startTransition(async () => {
      const result = await call();
      if (!result.ok) return setMessage({ status: "error", text: result.message ?? "Something went wrong. Try again." });
      setCorrecting(null);
      setRuleText("");
      if (result.message ?? success) setMessage({ status: "success", text: (result.message ?? success)! });
    });
  }

  return (
    <section className="profile-form">
      <div className="form-intro">
        <p className="eyebrow">Personalization</p>
        <h2>What Scout has learned</h2>
        <p>
          Patterns from what you approve, edit, save and decline. Scout only uses them to order your Home and shape drafts you ask for. Your own
          rules and preferences always win, and your Scout Brain, goals and business details are never changed by this.
        </p>
      </div>
      <div>
        <fieldset className="sensitivity-options" disabled={pending}>
          <legend className="sr-only">Personalization</legend>
          <label className="sensitivity-option">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => {
                const next = event.target.checked;
                setEnabled(next);
                startTransition(async () => {
                  const result = await setPersonalizationAction(next);
                  if (!result.ok) setEnabled(!next);
                });
              }}
            />
            <span>
              <strong>Learn from my decisions and edits</strong>
              <small>
                {enabled
                  ? "On. Scout uses the patterns below to order your Home and shape new drafts."
                  : "Off. Scout doesn't use or update anything below and doesn't reorder your Home. What you do while it's off is never learned from, also after you turn it back on. Turning it on brings back what Scout learned before. Your own rules always apply."}
              </small>
            </span>
          </label>
        </fieldset>

        {data.items.length === 0 ? (
          <p className="memory-note">Nothing yet. Scout needs to see the same choice a few times before it treats it as a pattern.</p>
        ) : (
          <div className="learned-grid" data-paused={!enabled || undefined}>
            {GROUPS.map(({ kind, title }) => {
              const items = data.items.filter((item) => item.kind === kind);
              if (!items.length) return null;
              return (
                <div className="learned-group" key={kind}>
                  <h3>{title}</h3>
                  <ul>
                    {items.map((item) => (
                      <li key={item.key} data-strength={item.confidence === "consistent" ? "strong" : "mild"}>
                        <div>
                          <strong>{item.label}</strong>
                          <span>
                            {CONFIDENCE_LABEL[item.confidence]}. {item.evidence}
                          </span>
                          {item.overriddenBy && <span>Not used: your rule “{item.overriddenBy}” takes priority.</span>}
                          {correcting === item.key && (item.kind === "writing" || item.kind === "content") && (
                            <form
                              className="learned-correct"
                              onSubmit={(event) => {
                                event.preventDefault();
                                run(() => correctLearnedAction(item.key, { type: "rule", text: ruleText }));
                              }}
                            >
                              <label className="sr-only" htmlFor={`correct-${item.key}`}>
                                How it should be
                              </label>
                              <input
                                id={`correct-${item.key}`}
                                value={ruleText}
                                maxLength={300}
                                placeholder="How it should be, e.g. “Keep replies under 200 characters”"
                                onChange={(event) => setRuleText(event.target.value)}
                              />
                              <button type="submit" className="secondary-button" disabled={pending || ruleText.trim().length < 2}>
                                Save as my rule
                              </button>
                              <button type="button" className="learned-wrong" onClick={() => setCorrecting(null)}>
                                Cancel
                              </button>
                            </form>
                          )}
                        </div>
                        <div className="learned-actions">
                          {(item.kind === "writing" || item.kind === "content") && correcting !== item.key && (
                            <button type="button" className="learned-wrong" disabled={pending} onClick={() => setCorrecting(item.key)}>
                              Correct
                            </button>
                          )}
                          {item.kind === "topic" && (
                            <button
                              type="button"
                              className="learned-wrong"
                              disabled={pending}
                              onClick={() => run(() => correctLearnedAction(item.key, { type: "flip" }))}
                            >
                              {item.label.startsWith("Less of: ") ? "I want this" : "I'd rather avoid this"}
                            </button>
                          )}
                          <button
                            type="button"
                            className="learned-wrong"
                            disabled={pending}
                            onClick={() => run(() => forgetLearnedAction(item.key), "Removed. Scout won't learn that again.")}
                          >
                            Remove
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        )}

        <p className="memory-note learned-help">
          <strong>Remove</strong> drops one pattern; Scout won&apos;t learn it again. <strong>Correct</strong> replaces it with your own rule
          or topic preference. <strong>Reset</strong> forgets every pattern and starts learning again from now (removed ones stay removed).
          Turning learning <strong>off</strong> pauses it without forgetting.
        </p>
        {data.items.length > 0 && (
          <button type="button" className="secondary-button learned-reset" onClick={() => setConfirmReset(true)} disabled={pending}>
            Reset what Scout learned
          </button>
        )}
        <div aria-live="polite">
          {message && (
            <p className="form-message" data-status={message.status}>
              {message.text}
            </p>
          )}
        </div>
      </div>
      <ConfirmDialog
        open={confirmReset}
        title="Reset what Scout learned?"
        confirmLabel="Reset"
        pending={pending}
        onCancel={() => setConfirmReset(false)}
        onConfirm={() => {
          setConfirmReset(false);
          run(resetLearningAction, "Done. Scout starts learning again from now.");
        }}
      >
        <p>
          Scout forgets the patterns it learned from your decisions and edits, and starts again from now. Your Scout Brain, goals, business
          details, your own rules and preferences, and all your content stay as they are. Anything you removed stays removed.
        </p>
      </ConfirmDialog>
    </section>
  );
}
