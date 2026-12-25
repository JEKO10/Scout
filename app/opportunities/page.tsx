import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { AppHeader } from "@/components/AppHeader";
import { EmptyState } from "@/components/EmptyState";
import { OpportunityCard } from "@/components/opportunities/OpportunityCard";
import { toDrafts } from "@/components/opportunities/toDrafts";
import { RunScoutButton } from "@/components/watchlist/RunScoutButton";
import {
  countOpportunitiesByFilter,
  getOpportunities,
  getRadarContext,
  HIGH_SCORE,
  OPPORTUNITY_FILTERS,
  type OpportunityFilter,
} from "@/db/queries/opportunities";
import { getCurrentReplies, getLastReplyStyles } from "@/db/queries/replies";
import { getRecentScoutRuns } from "@/db/queries/scoutRuns";
import { getActiveWatchlist } from "@/db/queries/watchlist";
import { requireProfile } from "@/lib/auth/session";
import { formatRelative } from "@/lib/format";
import { feedEmptyCopy, unscoredReason } from "@/lib/opportunities/feedEmpty";
import { radarView } from "@/lib/opportunities/radar";
import { surfaceThreshold } from "@/lib/scout/sensitivity";

const filterLabels: Record<OpportunityFilter, string> = {
  all: "All",
  new: "New",
  saved: "Saved",
  high: `High ${HIGH_SCORE}+`,
  replied: "Replied",
};

export default function OpportunitiesPage(props: PageProps<"/opportunities">) {
  return (
    <div className="app-page">
      <AppHeader />
      <Suspense
        fallback={
          <main className="workspace shell" aria-busy="true">
            <div className="skeleton skeleton-title" />
          </main>
        }
      >
        <Opportunities searchParams={props.searchParams} />
      </Suspense>
    </div>
  );
}

async function Opportunities({
  searchParams,
}: {
  searchParams: PageProps<"/opportunities">["searchParams"];
}) {
  const { profile } = await requireProfile();
  if (!profile.onboardingCompleted) redirect("/onboarding");

  const requested = (await searchParams).filter;
  const filter: OpportunityFilter = OPPORTUNITY_FILTERS.includes(
    requested as OpportunityFilter,
  )
    ? (requested as OpportunityFilter)
    : "new";

  const now = new Date();
  const [opportunities, counts, runs, activeAccounts] = await Promise.all([
    getOpportunities(profile.id, filter, now),
    countOpportunitiesByFilter(profile.id, now),
    getRecentScoutRuns(profile.id, 1),
    getActiveWatchlist(profile.id),
  ]);
  const [replies, lastStyles, radar] = await Promise.all([
    getCurrentReplies(
      profile.id,
      opportunities.map((opportunity) => opportunity.id),
    ),
    getLastReplyStyles(profile.id),
    // Day 58: stored evidence for "why" (database reads only)
    getRadarContext(profile.id, opportunities),
  ]);
  const latestRun = runs[0];
  const analyzed = latestRun?.stats?.scoring?.scored ?? 0;

  return (
    <main className="workspace shell enter-content">
      <section className="workspace-heading">
        <div>
          <p className="eyebrow">Opportunity feed</p>
          <h1>Where your time is best spent.</h1>
          <p className="lede">
            {latestRun?.completedAt
              ? `Last scan ${formatRelative(latestRun.completedAt)} · ${analyzed} posts analyzed`
              : "Run Scout to scan your watchlist."}
          </p>
        </div>
        <RunScoutButton disabled={activeAccounts.length === 0} />
      </section>

      <nav className="feed-filters" aria-label="Filter opportunities">
        {OPPORTUNITY_FILTERS.map((option) => (
          <Link
            key={option}
            href={`/opportunities?filter=${option}`}
            className="feed-filter"
            aria-current={option === filter ? "page" : undefined}
          >
            {filterLabels[option]}
            <span>{counts[option]}</span>
          </Link>
        ))}
      </nav>

      {opportunities.length > 0 ? (
        <div className="opportunity-feed">
          {opportunities.map((opportunity) => (
            <OpportunityCard
              key={opportunity.id}
              opportunity={opportunity}
              replies={toDrafts(replies.get(opportunity.id))}
              defaultStyles={lastStyles ?? undefined}
              radar={radarView(opportunity, { now, engagement: radar.engagement.get(opportunity.id), lead: radar.leads.has(opportunity.id) })}
            />
          ))}
        </div>
      ) : (
        <EmptyState
          {...feedEmptyCopy({
            filter,
            hasWatchlist: activeAccounts.length > 0,
            lastScan: latestRun ? { status: latestRun.status, analyzed, notScored: unscoredReason(latestRun.stats?.scoring) } : null,
            threshold: filter === "high" ? HIGH_SCORE : surfaceThreshold(profile.opportunitySensitivity),
          })}
        />
      )}
    </main>
  );
}
