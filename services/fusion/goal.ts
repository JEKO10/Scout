import "server-only";

import { getOpenPlan } from "@/db/queries/autopilot";
import { getActiveStrategy } from "@/db/queries/strategy";
import type { AutopilotPlan } from "@/db/schema";
import { isMissingSchemaError } from "@/db/schemaErrors";
import { type GrowthGoal, resolveGoal } from "@/lib/fusion/fusion";

type Strategy = Awaited<ReturnType<typeof getActiveStrategy>>;

/** The open Autopilot plan; none when its table isn't there yet */
export async function openPlanOrNull(profileId: string): Promise<AutopilotPlan | null> {
  try {
    return (await getOpenPlan(profileId)) ?? null;
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    return null;
  }
}

/**
 * Day 63: the goal the user set (see resolveGoal), one reading for the Daily
 * Mission and prepared posts. What the caller already read isn't read again;
 * the growth plan is only read when no started Autopilot plan decides.
 */
export async function loadGrowthGoal(
  profileId: string,
  known: { plan?: AutopilotPlan | null; strategy?: () => Promise<Strategy> } = {},
): Promise<GrowthGoal | null> {
  const plan = known.plan === undefined ? await openPlanOrNull(profileId) : known.plan;
  const fromPlan = resolveGoal(plan, null);
  if (fromPlan) return fromPlan;
  return resolveGoal(null, (await (known.strategy ?? (() => getActiveStrategy(profileId)))())?.objective);
}
