import { z } from "zod";

import { CLIENT_EVENTS } from "@/lib/analytics/events";
import { recordPublicEvent } from "@/services/analytics/publicEvents";

// Public page events from the browser (landing and pricing views, CTA clicks).
// Only known event names are stored; nothing about the visitor is recorded,
// and they're never tied to an account, so no request can add events to a
// profile. The beta's own numbers never come from here (lib/beta/overview.ts).
const bodySchema = z.strictObject({ name: z.enum(CLIENT_EVENTS) });

/** Browsers send Origin on every POST, beacons included */
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host === (request.headers.get("host") ?? new URL(request.url).host);
  } catch {
    return false;
  }
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return new Response(null, { status: 403 });
  const text = await request.text();
  if (text.length > 200) return new Response(null, { status: 413 });
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400 });
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) return new Response(null, { status: 400 });
  return new Response(null, { status: (await recordPublicEvent(parsed.data.name, request.headers)) ? 204 : 429 });
}
