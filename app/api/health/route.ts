import { connection } from "next/server";

import { cachedHealth } from "@/services/monitoring/health";

/**
 * For an external uptime check: the one failure Scout can't report itself is
 * the scheduler (or the database) being gone. 200 while both work, else 503.
 * Public, so it says nothing but ok or not.
 */
export async function GET() {
  await connection();
  const health = await cachedHealth();
  return Response.json(health, { status: health.ok ? 200 : 503, headers: { "cache-control": "no-store" } });
}
