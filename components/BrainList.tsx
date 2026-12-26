"use client";

import { useOptimistic, useRef, useState, useTransition } from "react";

import { type BrainEdit, editBrainAction } from "@/actions/brain";
import { LiveRegion } from "@/components/ui/LiveRegion";
import type { BrainItem } from "@/services/scout-brain/resolveBrain";

const evidenceLabels = {
  observed: "Seen in your posts",
  stated: "From your onboarding answers",
  inferred: "AI guess. Remove it if it's wrong",
} as const;

export function BrainList({
  brain,
  list,
  items,
  addLabel,
  emptyLabel = "Nothing here yet.",
}: {
  brain: BrainEdit["brain"];
  list: string;
  items: BrainItem[];
  addLabel: string;
  emptyLabel?: string;
}) {
  const [optimisticItems, applyOptimistic] = useOptimistic(
    items,
    (current, edit: Pick<BrainEdit, "op" | "value">) =>
      edit.op === "remove"
        ? current.filter((item) => item.label !== edit.value)
        : [...current, { label: edit.value, source: "user" as const }],
  );
  const [pending, startTransition] = useTransition();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  /** Day 85: after Enter or Escape, focus goes back to "+ Add"; not after a click elsewhere */
  const [returnFocus, setReturnFocus] = useState(false);

  function closeAdding() {
    setReturnFocus(true);
    setAdding(false);
  }

  function edit(op: BrainEdit["op"], value: string) {
    setError(null);
    startTransition(async () => {
      applyOptimistic({ op, value });
      const result = await editBrainAction({ brain, list, op, value });
      if (result.status === "error") setError(result.message ?? "Couldn't save.");
    });
  }

  return (
    <div className="brain-list" aria-busy={pending}>
      <ul>
        {optimisticItems.map((item) => (
          <li
            key={item.label}
            className="brain-chip"
            data-source={item.source}
            data-evidence={item.evidence}
            title={[item.evidence && evidenceLabels[item.evidence], item.detail]
              .filter(Boolean)
              .join(" · ")}
          >
            <span>{item.label}</span>
            <button
              type="button"
              onClick={() => {
                (addButton.current ?? field.current)?.focus();
                edit("remove", item.label);
              }}
              aria-label={`Remove ${item.label}`}
            >
              ×
            </button>
          </li>
        ))}

        {optimisticItems.length === 0 && !adding && (
          <li className="brain-empty">{emptyLabel}</li>
        )}

        <li>
          {adding ? (
            <form
              className="brain-add-form"
              onSubmit={(event) => {
                event.preventDefault();
                const value = draft.trim();
                if (value) edit("add", value);
                setDraft("");
                closeAdding();
              }}
            >
              <input
                ref={field}
                autoFocus
                value={draft}
                maxLength={80}
                placeholder={addLabel}
                aria-label={addLabel}
                onChange={(event) => setDraft(event.target.value)}
                onBlur={() => !draft.trim() && setAdding(false)}
                onKeyDown={(event) => event.key === "Escape" && closeAdding()}
              />
            </form>
          ) : (
            <button
              ref={addButton}
              type="button"
              className="brain-add"
              // The visible word first, then what it adds: a page has eight of these
              aria-label={`+ ${addLabel}`}
              autoFocus={returnFocus}
              onClick={() => {
                setReturnFocus(false);
                setAdding(true);
              }}
            >
              + Add
            </button>
          )}
        </li>
      </ul>
      <LiveRegion>
        {error && (
          <p className="form-message" data-status="error">
            {error}
          </p>
        )}
      </LiveRegion>
    </div>
  );
}
