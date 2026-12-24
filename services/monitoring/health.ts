import "server-only";

import { getLastTick } from "@/db/queries/monitoring";
import { SCHEDULER_LATE_MINUTES } from "@/lib/monitoring/alerts";

export type Health = { ok: boolean; database: "ok" | "unavailable"; scheduler: "ok" | "late" | "unknown" };

export async function readHealth(now = new Date()): Promise<Health> {
  try {
    const last = await getLastTick();
    const ok = last !== null && now.getTime() - last.getTime() <= SCHEDULER_LATE_MINUTES * 60_000;
    return { ok, database: "ok", scheduler: ok ? "ok" : "late" };
  } catch {
    return { ok: false, database: "unavailable", scheduler: "unknown" };
  }
}

let memo: { at: number; health: Promise<Health> } | undefined;

/** The public endpoint's answer: at most one database read per instance every 30 seconds, however often it's called */
export function cachedHealth(): Promise<Health> {
  if (!memo || Date.now() - memo.at > 30_000) memo = { at: Date.now(), health: readHealth() };
  return memo.health;
}
