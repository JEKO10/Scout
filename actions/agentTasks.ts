"use server";

import { refresh } from "next/cache";

import { requireProfile } from "@/lib/auth/session";
import { safeErrorMessage } from "@/lib/logging/safeError";
import { runTask } from "@/services/autopilot/tasks";

// Day 54 Agent Execution: the only way a task runs. The profile comes from the
// session; type, source, plan and confirmation are validated by the service.
// One call runs at most one task, synchronously; it never starts another.

export async function runTaskAction(input: unknown): Promise<{ ok: true; taskId: string; already: boolean } | { ok: false; message: string }> {
  const { profile } = await requireProfile();
  try {
    const result = await runTask(profile, input);
    if (!result.ok) return result;
    refresh();
    return { ok: true, taskId: result.task.id, already: Boolean(result.already) };
  } catch (error) {
    console.error("Agent task action failed", safeErrorMessage(error));
    return { ok: false, message: "Something went wrong. Refresh to see whether the task ran before trying again." };
  }
}
