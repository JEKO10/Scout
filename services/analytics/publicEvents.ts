import "server-only";

import { hitRateLimit } from "@/db/queries/betaRequests";
import type { ClientEvent } from "@/lib/analytics/events";
import { clientIpFrom, keyedHash } from "@/services/beta/requestAccess";

import { track } from "./track";

/** A visitor makes a handful; beyond this it's a script */
export const PUBLIC_EVENT_LIMITS = { perNetworkPerHour: 60, globalPerHour: 3_000 };

/**
 * Records an anonymous page event unless this network or the whole site sent
 * too many this hour. Counters hold a keyed hash, never an address (as for
 * beta requests). Without counters nothing is recorded: analytics may lose
 * an event, but nobody can fill the table. Returns false when refused.
 */
export async function recordPublicEvent(name: ClientEvent, headers: Headers, now = new Date()): Promise<boolean> {
  const network = keyedHash("ip", clientIpFrom(headers) ?? "unknown");
  if (!network) return false;
  const hour = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000);
  try {
    if ((await hitRateLimit(`events:ip:${network}`, hour)) > PUBLIC_EVENT_LIMITS.perNetworkPerHour) return false;
    if ((await hitRateLimit("events:all", hour)) > PUBLIC_EVENT_LIMITS.globalPerHour) return false;
  } catch (error) {
    console.error("analytics: couldn't count a public event", error instanceof Error ? error.name : "error");
    return false;
  }
  await track(name);
  return true;
}
