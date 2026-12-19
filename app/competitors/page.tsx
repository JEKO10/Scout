import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { AppHeader } from "@/components/AppHeader";
import { CompetitorIntelligenceView } from "@/components/competitors/CompetitorIntelligenceView";
import { requireProfile } from "@/lib/auth/session";
import { TOP_SORTS, type TopSort } from "@/lib/competitors/analysis";
import { competitorIntelligenceEnabled } from "@/lib/features";
import { loadCompetitorIntelligence } from "@/services/competitors/intelligence";

export const metadata: Metadata = { title: "Competitor Intelligence" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function CompetitorsPage({ searchParams }: PageProps<"/competitors">) {
  return (
    <div className="app-page">
      <AppHeader />
      <Suspense fallback={<main className="workspace shell"><div className="skeleton skeleton-feed" /></main>}>
        <Competitors searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Competitors({ searchParams }: { searchParams: PageProps<"/competitors">["searchParams"] }) {
  const { profile } = await requireProfile();
  if (!competitorIntelligenceEnabled()) notFound();
  if (!profile.onboardingCompleted) redirect("/onboarding");
  const params = await searchParams;
  const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");
  const sort: TopSort = (TOP_SORTS as readonly string[]).includes(one(params.sort)) ? (one(params.sort) as TopSort) : "engagement";

  const now = new Date();
  // Day 61: hooks and formats come with it, from the same rows (one read)
  const data = await loadCompetitorIntelligence(profile, now);
  // Only one of this user's own accounts can filter (anything else is ignored)
  const peerParam = one(params.peer);
  const focus = UUID.test(peerParam) ? data.competitors.find((c) => c.competitor.id === peerParam)?.competitor : undefined;

  return <CompetitorIntelligenceView data={data} patterns={data.content} sort={sort} focus={focus} now={now} />;
}
