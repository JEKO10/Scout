"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { runTaskAction } from "@/actions/agentTasks";
import type { TaskOption } from "@/services/autopilot/tasks";

// Day 54: one specialist task, previewed, then run once on the user's
// explicit confirmation. Opening the preview runs nothing; the request id
// is minted per preview, so a double click or a retried request is the
// same run on the server. There's no cancel: a task runs within the
// request and can't be stopped halfway.

function Preview({
  option,
  again,
  initialSource,
  resolve,
  onClose,
}: {
  option: TaskOption;
  again: boolean;
  initialSource?: string;
  resolve?: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [requestId] = useState(() => crypto.randomUUID());
  const [source, setSource] = useState(initialSource ?? option.sources[0]?.key ?? "");
  const [format, setFormat] = useState<"post" | "thread">("post");
  const [understood, setUnderstood] = useState(!option.paid);
  const [checked, setChecked] = useState(!resolve);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const sources = initialSource ? option.sources.filter((s) => s.key === initialSource) : option.sources;
  const id = `task-${option.type}-${requestId.slice(0, 8)}`;

  return (
    <div className="task-preview" role="group" aria-labelledby={`${id}-title`}>
      <p id={`${id}-title`} className="task-preview-title">
        {again ? `${option.label} again` : option.label}
      </p>
      <p>{option.purpose}</p>
      <dl className="task-facts">
        <dt>Uses</dt>
        <dd>
          {sources.length > 1 ? (
            <select aria-label="Source" value={source} onChange={(event) => setSource(event.target.value)}>
              {sources.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          ) : (
            (sources[0]?.label ?? "Nothing available")
          )}
        </dd>
        {option.type === "prepare_content" && (
          <>
            <dt>Format</dt>
            <dd>
              <select aria-label="Format" value={format} onChange={(event) => setFormat(event.target.value as "post" | "thread")}>
                <option value="post">Single post</option>
                <option value="thread">Thread</option>
              </select>
            </dd>
          </>
        )}
        <dt>You get</dt>
        <dd>{option.result}</dd>
        <dt>Cost</dt>
        <dd>{option.cost}</dd>
      </dl>
      <p className="ap-muted team-small">It runs once. Nothing is posted, sent or approved, and Scout doesn&apos;t start another task after it.</p>
      {resolve && (
        <label className="task-confirm">
          <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} /> I checked Content Studio and the draft from the last run
          isn&apos;t there. Write a new one.
        </label>
      )}
      {option.paid && (
        <label className="task-confirm">
          <input type="checkbox" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} /> I understand this uses my AI writing budget.
        </label>
      )}
      <div className="task-buttons">
        <button
          type="button"
          className="primary-button"
          disabled={pending || !understood || !checked || !source}
          aria-busy={pending}
          onClick={() =>
            startTransition(async () => {
              setMessage(null);
              const result = await runTaskAction({
                type: option.type,
                source,
                planId: option.planId,
                requestId,
                confirm: true,
                again,
                ...(option.type === "prepare_content" ? { format } : {}),
                ...(option.paid ? { acceptCost: understood } : {}),
                ...(resolve ? { resolve } : {}),
              });
              if (!result.ok) {
                setMessage(result.message);
                return;
              }
              router.push(`/autopilot?task=${result.taskId}#task-result`);
              onClose();
            })
          }
        >
          {pending ? (option.paid ? "Writing… (this can take a minute)" : "Preparing…") : option.button}
        </button>
        {!pending && (
          <button type="button" className="text-button" onClick={onClose}>
            Not now
          </button>
        )}
      </div>
      {message && (
        <p className="form-message" data-status="error" role="status">
          {message}
        </p>
      )}
    </div>
  );
}

export function TaskLauncher({ option, label, again = false, source, resolve }: { option: TaskOption; label?: string; again?: boolean; source?: string; resolve?: string }) {
  const [open, setOpen] = useState(false);
  if (option.unavailable) return <p className="ap-muted team-small">{option.label}: {option.unavailable}</p>;
  if (source && !option.sources.some((s) => s.key === source)) return null;
  return open ? (
    <Preview option={option} again={again} initialSource={source} resolve={resolve} onClose={() => setOpen(false)} />
  ) : (
    <button type="button" className="secondary-button" onClick={() => setOpen(true)}>
      {label ?? `${option.label}…`}
    </button>
  );
}
