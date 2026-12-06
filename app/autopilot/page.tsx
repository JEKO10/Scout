import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { AppHeader } from "@/components/AppHeader";
import { AutopilotView } from "@/components/autopilot/AutopilotView";
import { isMissingSchemaError, missingSchemaMessage } from "@/db/schemaErrors";
import { requireProfile } from "@/lib/auth/session";
import { loadAutopilot } from "@/services/autopilot/autopilot";

export const metadata: Metadata = { title: "Autopilot" };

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
  const data = await loadAutopilot(profile, { viewId }).catch((error: unknown) => {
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
