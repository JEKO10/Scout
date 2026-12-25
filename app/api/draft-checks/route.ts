import { NextResponse } from "next/server";

import { requireProfile } from "@/lib/auth/session";
import { contentQualityGateEnabled } from "@/lib/features";
import { safeErrorMessage } from "@/lib/logging/safeError";
import { checkDraft, draftCheckSchema } from "@/services/quality/gate";
import { withinUserLimit } from "@/services/security/userLimits";

// Day 69: the quality checks of the text on screen, for the signed-in user's
// own draft. Reads only: nothing is stored, no AI, no X. A route and not a
// server action, because actions run one at a time and a check would hold up
// a save or an approval. The text is never logged.

const NO_STORE = { "Cache-Control": "no-store" };
/** Room for a full thread at the stored limit (15 × 4,000 characters) */
const MAX_BODY = 100_000;
/** The same in UTF-8, where a character is up to 3 bytes per UTF-16 unit */
const MAX_BODY_BYTES = MAX_BODY * 3;

const empty = (status: number) => new NextResponse(null, { status, headers: NO_STORE });

export async function POST(request: Request) {
  if (!contentQualityGateEnabled()) return empty(404);
  const { profile } = await requireProfile();
  // The page shows no checks then, as when it's offline
  if (!(await withinUserLimit("draft_checks", profile.id))) return empty(429);
  // Before reading it; the length check below covers a request that doesn't say
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return empty(413);
  const body = await request.text();
  if (body.length > MAX_BODY) return empty(413);
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return empty(400);
  }
  const input = draftCheckSchema.safeParse(json);
  if (!input.success) return empty(400);
  try {
    const issues = await checkDraft(profile, input.data);
    // Not found and not the user's look the same
    return issues ? NextResponse.json({ issues }, { headers: NO_STORE }) : empty(404);
  } catch (error) {
    console.error("Draft checks failed", safeErrorMessage(error));
    return empty(500);
  }
}
