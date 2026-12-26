import Link from "next/link";

import { TaskLauncher } from "@/components/autopilot/TaskLauncher";
import { TaskStatusWatch } from "@/components/autopilot/TaskStatusWatch";
import { TASK_HISTORY_LIMIT } from "@/lib/autopilot/tasks";
import { ROLE_LABEL } from "@/lib/autopilot/team";
import type { AutopilotTasks, TaskView } from "@/services/autopilot/tasks";

// Day 54/55: a task's result and the task history. Server-rendered from
// stored records (sanitized by the service: what's gone isn't shown);
// showing them runs nothing and costs nothing. A running task is watched
// read-only by TaskStatusWatch until it ends.

const fmt = (date: Date) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(date);

/** The status chip's color: the plan's own status colors */
const chip = (task: TaskView) => (task.display === "succeeded" ? "completed" : task.display);

const titleOf = (task: TaskView) => (task.brief?.title && !task.briefHidden ? task.brief.title : task.label);

function Body({ task }: { task: TaskView }) {
  if (task.display === "running") return <TaskStatusWatch taskId={task.id} />;
  if (task.display === "uncertain") {
    return (
      <div className="task-stage-row">
        <Link href="/studio" className="secondary-button">
          Check Content Studio
        </Link>
      </div>
    );
  }
  if (task.type === "prepare_content" && task.display === "succeeded") {
    if (task.draftGone) return <p>You deleted the draft this task created.</p>;
    return task.draftHref ? (
      <div className="task-stage-row">
        <Link href={task.draftHref} className="primary-button">
          Open draft
        </Link>
      </div>
    ) : null;
  }
  if (!task.brief || task.display === "unavailable") return null;
  return (
    <div className="task-brief">
      {task.brief.sections.map((s) => (
        <section key={s.title}>
          <h3>{s.title}</h3>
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

function Retry({ task, tasks }: { task: TaskView; tasks: AutopilotTasks }) {
  const option = tasks.options[task.role];
  if (!option || option.type !== task.type || !task.sourceAvailable) return null;
  if (task.display === "succeeded") return <TaskLauncher option={option} source={task.sourceKey} again label="Run again…" />;
  if (!task.canRetry) return null;
  return (
    <TaskLauncher
      option={option}
      source={task.sourceKey}
      resolve={task.uncertain ? task.id : undefined}
      label={task.uncertain ? "Write a new draft…" : "Try again…"}
    />
  );
}

function Selected({ task, tasks }: { task: TaskView; tasks: AutopilotTasks }) {
  return (
    <section id="task-result" className="dash-card task-result" aria-labelledby="task-result-title">
      <div className="ap-plan-head">
        <div>
          <p className="ap-eyebrow">
            {ROLE_LABEL[task.role]} · {fmt(task.createdAt)} UTC
          </p>
          <h2 id="task-result-title">{titleOf(task)}</h2>
        </div>
        <span className="ap-status" data-status={chip(task)}>
          {task.statusLabel}
        </span>
      </div>
      <p className="task-status-note">{task.statusNote}</p>
      <dl className="task-facts task-meta">
        <dt>Source</dt>
        <dd>{task.sourceLabel}</dd>
        {task.plan && (
          <>
            <dt>Plan</dt>
            <dd>
              <Link href={task.plan.href} className="text-link">
                {task.plan.label}
              </Link>
            </dd>
          </>
        )}
        <dt>Cost</dt>
        <dd>{task.costNote}</dd>
      </dl>
      <Body task={task} />
      {/* The specific reason a run failed (or was closed); other states are explained by their note */}
      {task.error && (task.display === "failed" || (task.display === "uncertain" && !task.uncertain)) && (
        <p className="form-message" data-status="error">
          {task.error}
        </p>
      )}
      <div className="task-stage-row">
        <Retry task={task} tasks={tasks} />
        {task.module && task.display !== "uncertain" && !(task.type === "prepare_content" && task.display === "succeeded") && (
          <Link href={task.module.href} className="text-link">
            {task.module.label}
          </Link>
        )}
      </div>
      <p className="ap-muted ap-small">
        A task&apos;s result isn&apos;t an outcome: a draft isn&apos;t a post, and a brief isn&apos;t research beyond what Scout stored.
        {task.type === "lead_brief" && " A lead brief isn't a customer."}
      </p>
    </section>
  );
}

export function TaskResults({ tasks }: { tasks: AutopilotTasks }) {
  const task = tasks.selected;
  const more = tasks.historyMore ? `/autopilot?history=${tasks.historyMore}${task ? `&task=${task.id}` : ""}#task-history` : null;
  return (
    <>
      {task && <Selected task={task} tasks={tasks} />}
      {tasks.history.length > 0 && (
        <details id="task-history" className="dash-card ap-history task-history" open={tasks.history.length > TASK_HISTORY_LIMIT || undefined}>
          <summary>Task history ({tasks.history.length}{more ? "+" : ""})</summary>
          <ul>
            {tasks.history.map((h) => (
              <li key={h.id} data-current={h.id === task?.id || undefined}>
                <div className="task-history-head">
                  <Link href={`/autopilot?task=${h.id}#task-result`}>{titleOf(h)}</Link>
                  <span className="ap-status" data-status={chip(h)}>
                    {h.statusLabel}
                  </span>
                </div>
                <span className="ap-muted">
                  {ROLE_LABEL[h.role]} · {fmt(h.createdAt)} UTC · {h.paid ? "AI request" : "No AI ($0)"}
                </span>
                <span className="ap-muted task-history-source">
                  {h.sourceLabel}
                  {h.plan ? ` · Plan: ${h.plan.label}` : ""}
                </span>
              </li>
            ))}
          </ul>
          {more && (
            <Link href={more} className="text-link" scroll={false}>
              Show more tasks
            </Link>
          )}
        </details>
      )}
    </>
  );
}
