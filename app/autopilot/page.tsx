import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { AppHeader } from "@/components/AppHeader";
import { AutopilotView } from "@/components/autopilot/AutopilotView";
import { isMissingSchemaError, missingSchemaMessage } from "@/db/schemaErrors";
import { requireProfile } from "@/lib/auth/session";
import { historyLimit } from "@/lib/autopilot/tasks";
import { loadAutopilot } from "@/services/autopilot/autopilot";

export const metadata: Metadata = { title: "Autopilot" };

// Day 54: a task's Server Action runs at most this long (TASK_MAX_SECONDS in
// lib/autopilot/tasks.ts; a literal because Next reads it statically). A
// stale running task is only settled well after it, so recovery never
// overlaps a request that's still in flight.
export const maxDuration = 180;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function AutopilotPage({ searchParams }: PageProps<"/autopilot">) {
  return (
    <div className="app-page">
      <AppHeader />
      <Suspense fallback={<main className="workspace shell"><div className="skeleton skeleton-feed" /></main>}>
        <Autopilot searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Autopilot({ searchParams }: { searchParams: PageProps<"/autopilot">["searchParams"] }) {
  const { profile } = await requireProfile();
  if (!profile.onboardingCompleted) redirect("/onboarding");
  const params = await searchParams;
  // A past plan to open: only an id shape; the service only finds the user's own
  const viewId = typeof params.plan === "string" && UUID.test(params.plan) ? params.plan : undefined;
  // Day 54: a task result to open (only an id shape; the service finds only the user's own)
  const taskId = typeof params.task === "string" && UUID.test(params.task) ? params.task : undefined;
  // Day 55: how many recent tasks to show (bounded: 10 to 50)
  const data = await loadAutopilot(profile, { viewId, taskId, historyLimit: historyLimit(params.history) }).catch((error: unknown) => {
    if (!isMissingSchemaError(error)) throw error;
    console.error(missingSchemaMessage("Autopilot", "autopilot"));
    return null;
  });
  if (data) return <AutopilotView data={data} />;
  return (
    <main className="workspace shell enter-content">
      <h1>Autopilot needs a database update.</h1>
      <p className="lede">
        Your data is safe. <Link href="/dashboard">Back to Home</Link>.
      </p>
    </main>
  );
}
