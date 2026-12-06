import Link from "next/link";

import { TaskLauncher } from "@/components/autopilot/TaskLauncher";
import { ROLE_LABEL } from "@/lib/autopilot/team";
import type { AutopilotTasks, TaskView } from "@/services/autopilot/tasks";

// Day 54: a task's result and the recent runs. Server-rendered from stored
// records; showing them runs nothing and costs nothing.

const fmt = (date: Date) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(date);

function Body({ task }: { task: TaskView }) {
  if (task.status === "running") {
    return <p className="ap-note">Scout is still working on this. Refresh in a minute to see the result; it won&apos;t run a second time.</p>;
  }
  if (task.type === "prepare_content" && task.status === "succeeded") {
    if (task.draftGone) return <p>You deleted the draft this task created.</p>;
    return (
      <div className="task-stage-row">
        <p>Your draft is in Content Studio. It isn&apos;t approved or posted: you edit it and decide.</p>
        {task.draftHref && (
          <Link href={task.draftHref} className="primary-button">
            Open draft
          </Link>
        )}
      </div>
    );
  }
  if (task.briefHidden) return <p>This brief is hidden: the possible customer it was about is no longer available.</p>;
  if (!task.brief) return null;
  return (
    <div className="task-brief">
      {task.status === "insufficient" && <p className="ap-note">Not enough evidence for a brief yet. This isn&apos;t a finding; here is what&apos;s missing.</p>}
      {task.brief.sections.map((s) => (
        <section key={s.title}>
          <h4>{s.title}</h4>
          <ul>
            {s.items.map((item) => (
              <li key={item.text}>{item.text}</li>
            ))}
          </ul>
        </section>
      ))}
      {task.brief.nextAction && (
        <p className="task-next">
          <strong>Suggested next step (your call):</strong> {task.brief.nextAction}
        </p>
      )}
    </div>
  );
}

export function TaskResults({ tasks }: { tasks: AutopilotTasks }) {
  const task = tasks.selected;
  const option = task ? tasks.options[task.role] : undefined;
  return (
    <>
      {task && (
        <section id="task-result" className="dash-card task-result" aria-labelledby="task-result-title">
          <div className="ap-plan-head">
            <div>
              <p className="ap-eyebrow">
                {ROLE_LABEL[task.role]} · {fmt(task.createdAt)} UTC
              </p>
              <h2 id="task-result-title">{task.brief?.title && !task.briefHidden ? task.brief.title : task.label}</h2>
            </div>
            <span className="ap-status" data-status={task.status === "succeeded" ? "completed" : task.status}>
              {task.statusLabel}
            </span>
          </div>
          <Body task={task} />
          {task.error && <p className="form-message" data-status="error">{task.error}</p>}
          {option && option.type === task.type && (task.canRetry || task.status === "succeeded") && (
            <div className="task-stage-row">
              <TaskLauncher
                option={option}
                source={task.sourceKey}
                again={task.status === "succeeded"}
                resolve={task.uncertain ? task.id : undefined}
                label={task.status === "succeeded" ? "Run again…" : task.uncertain ? "Checked Content Studio? Write a new one…" : "Try again…"}
              />
            </div>
          )}
          <p className="ap-muted ap-small">
            A task&apos;s result isn&apos;t an outcome: a draft isn&apos;t a post, a brief isn&apos;t research beyond what Scout stored, and a lead brief isn&apos;t a customer.
          </p>
        </section>
      )}
      {tasks.history.length > 0 && (
        <details className="dash-card ap-history">
          <summary>Recent tasks ({tasks.history.length})</summary>
          <ul>
            {tasks.history.map((h) => (
              <li key={h.id}>
                <Link href={`/autopilot?task=${h.id}#task-result`}>{h.brief?.title && !h.briefHidden ? h.brief.title : h.label}</Link>
                <span className="ap-muted">
                  {h.statusLabel} · {ROLE_LABEL[h.role]} · {fmt(h.createdAt)} UTC
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
