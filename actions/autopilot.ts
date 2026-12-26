"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { requireProfile } from "@/lib/auth/session";
import { PLAN_ACTIONS, STEP_ACTIONS } from "@/lib/autopilot/plan";
import { AUTOPILOT_GOALS, AUTOPILOT_TEMPLATES, CUSTOM_GOAL_MAX } from "@/lib/autopilot/types";
import { safeErrorMessage } from "@/lib/logging/safeError";
import { type AutopilotResult, buildPlan, planAction, refreshPlan, stepAction } from "@/services/autopilot/autopilot";

// Day 52 Autopilot. Every action re-reads the profile from the session; the
// service checks the plan belongs to it. None of them calls OpenAI or X.

const buildSchema = z.object({
  goal: z.enum(AUTOPILOT_GOALS),
  // Checked again (characters, length) by the service; the cap here bounds the payload
  customGoal: z.string().max(CUSTOM_GOAL_MAX * 2).optional(),
  template: z.enum(AUTOPILOT_TEMPLATES).optional(),
});

async function safely<T>(run: () => Promise<AutopilotResult<T>>): Promise<AutopilotResult<T>> {
  try {
    return await run();
  } catch (error) {
    console.error("Autopilot action failed", safeErrorMessage(error));
    return { ok: false, message: "Something went wrong. Try again." };
  }
}

export async function buildPlanAction(input: unknown) {
  const { profile } = await requireProfile();
  const parsed = buildSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, message: "Choose a goal first." };
  const result = await safely(() => buildPlan(profile, parsed.data));
  if (result.ok) refresh();
  return result;
}

export async function planActionAction(planId: string, action: string) {
  const { profile } = await requireProfile();
  const id = z.uuid().safeParse(planId);
  const parsedAction = z.enum(PLAN_ACTIONS).safeParse(action);
  if (!id.success || !parsedAction.success) return { ok: false as const, message: "Invalid request." };
  const result = await safely(() => planAction(profile, id.data, parsedAction.data));
  if (result.ok) refresh();
  return result;
}

export async function stepActionAction(planId: string, stepId: string, action: string) {
  const { profile } = await requireProfile();
  const id = z.uuid().safeParse(planId);
  const step = z.string().regex(/^s\d{1,3}$/).safeParse(stepId);
  const parsedAction = z.enum(STEP_ACTIONS).safeParse(action);
  if (!id.success || !step.success || !parsedAction.success) return { ok: false as const, message: "Invalid request." };
  const result = await safely(() => stepAction(profile, id.data, step.data, parsedAction.data));
  if (result.ok) refresh();
  return result;
}

export async function refreshPlanAction(planId: string) {
  const { profile } = await requireProfile();
  const id = z.uuid().safeParse(planId);
  if (!id.success) return { ok: false as const, message: "Invalid request." };
  const result = await safely(() => refreshPlan(profile, id.data));
  if (result.ok) refresh();
  return result;
}
