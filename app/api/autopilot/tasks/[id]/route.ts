import { NextResponse } from "next/server";

import { getProfileReadOnly } from "@/lib/auth/session";
import { taskStatus } from "@/services/autopilot/tasks";

// Day 55 live task status: read only. The signed-in user's own task, its
// status as the page shows it, nothing else (no result, no source, no
// error text). It never starts, retries, settles or changes a task, and
// never calls OpenAI or X.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const profile = await getProfileReadOnly();
  if (!profile) return NextResponse.json({ error: "Sign in again." }, { status: 401, headers: NO_STORE });
  const { id } = await params;
  // Not found, not the user's and malformed all look the same
  const status = UUID.test(id) ? await taskStatus(profile, id) : null;
  if (!status) return NextResponse.json({ error: "Not found." }, { status: 404, headers: NO_STORE });
  return NextResponse.json(status, { headers: NO_STORE });
}
