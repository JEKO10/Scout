"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useState } from "react";

import { startTaskPoll } from "@/lib/autopilot/poll";
import { TASK_POLL_HIDDEN_MS, TASK_POLL_MAX_MS, TASK_POLL_MS } from "@/lib/autopilot/tasks";

// Day 55: while a task is running, checks its status every few seconds
// (read only) and, once it ends, re-renders the page's stored result. It
// never runs or retries anything: a failed check only means "look again".

type Phase = "watching" | "trouble" | "gave_up";

export function TaskStatusWatch({ taskId }: { taskId: string }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("watching");
  // Re-render the stored result once the task ends (not a dependency: the poll never restarts for it)
  const showResult = useEffectEvent(() => router.refresh());

  useEffect(() => {
    return startTaskPoll({
      check: async (signal) => {
        const response = await fetch(`/api/autopilot/tasks/${taskId}`, { cache: "no-store", signal, headers: { accept: "application/json" } });
        if (response.status === 404 || response.status === 401) return null;
        if (!response.ok) throw new Error(`status ${response.status}`);
        const body = (await response.json()) as { terminal?: unknown };
        return { terminal: body.terminal === true };
      },
      onTerminal: () => showResult(),
      onTrouble: (failing) => setPhase(failing ? "trouble" : "watching"),
      onGiveUp: () => setPhase("gave_up"),
      isHidden: () => document.visibilityState === "hidden",
      intervalMs: TASK_POLL_MS,
      hiddenIntervalMs: TASK_POLL_HIDDEN_MS,
      maxMs: TASK_POLL_MAX_MS,
    });
  }, [taskId]);

  return (
    <p className="ap-muted team-small" role="status" aria-live="polite">
      {phase === "watching" && "This page checks for the result every few seconds."}
      {phase === "trouble" && "Couldn't check the status just now; trying again. The task itself isn't run again."}
      {phase === "gave_up" && "Scout stopped checking. Refresh the page to see the latest status."}
    </p>
  );
}
