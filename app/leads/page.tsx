import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { AppHeader } from "@/components/AppHeader";
import { EmptyState } from "@/components/EmptyState";
import { TitleWithHint } from "@/components/InfoHint";
import { InfoHint } from "@/components/InfoHint";
import { IcpForm } from "@/components/leads/IcpForm";
import { LeadCard } from "@/components/leads/LeadCard";
import { getDiscoveryTopics } from "@/db/queries/discovery";
import { authorHistory, getLeadCounts, getLeads } from "@/db/queries/leads";
import { getRecentScoutRuns } from "@/db/queries/scoutRuns";
import { requireProfile } from "@/lib/auth/session";
import { effectiveLimits } from "@/lib/billing/plans";
import { leadScoutEnabled } from "@/lib/features";
import { formatRelative } from "@/lib/format";
import { authorRelation, CUSTOMER_FIT_LABEL, LEAD_TIMING_LABEL, leadReading, matchedExclusion, UNKNOWN_NOTE } from "@/lib/leads/intent";
import { LEAD_INTENTS, type LeadIntent } from "@/lib/leads/types";

export const metadata: Metadata = { title: "Lead Scout" };

const SCORE_FILTERS = ["", "50", "70"];
const RECENT_FILTERS = [
  { value: "", label: "Best first" },
  { value: "1", label: "Last 24 hours" },
  { value: "7", label: "Last 7 days" },
];

export default function LeadsPage({ searchParams }: PageProps<"/leads">) {
  return (
    <div className="app-page">
      <AppHeader />
      <Suspense fallback={<main className="workspace shell"><div className="skeleton skeleton-feed" /></main>}>
        <Leads searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Leads({ searchParams }: { searchParams: PageProps<"/leads">["searchParams"] }) {
  const { profile } = await requireProfile();
  if (!leadScoutEnabled()) notFound();
  if (!profile.onboardingCompleted) redirect("/onboarding");
  const params = await searchParams;
  const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");

  const topics = await getDiscoveryTopics(profile.id);
  // Only known values and the user's own topics are accepted as filters
  const intent = (LEAD_INTENTS as readonly string[]).includes(one(params.intent)) ? (one(params.intent) as LeadIntent) : undefined;
  const minScore = SCORE_FILTERS.includes(one(params.score)) ? one(params.score) : "";
  const days = RECENT_FILTERS.some((f) => f.value === one(params.days)) ? one(params.days) : "";
  const topicId = topics.some((t) => t.id === one(params.topic)) ? one(params.topic) : "";
  const savedOnly = one(params.saved) === "1";

  const [leads, counts, [lastRun]] = await Promise.all([
    getLeads(profile.id, {
      intent,
      minScore: minScore ? Number(minScore) : undefined,
      sinceDays: days ? Number(days) : undefined,
      topicId: topicId || undefined,
      saved: savedOnly,
    }),
    getLeadCounts(profile.id),
    getRecentScoutRuns(profile.id, 1),
  ]);
  const now = new Date();
  const history = await authorHistory(profile.id, leads, now);
  const excluded = profile.leadProfile?.excluded ?? [];
  // Open opportunities first; within each group the chosen order (score or newest) stays
  const cards = leads
    .map((lead) => ({
      lead,
      reading: leadReading(lead, now, { history: history.get(lead.id), exclusion: matchedExclusion(lead.content, lead.authorHandle, excluded) }),
    }))
    .sort((a, b) => Number(b.reading.actionable) - Number(a.reading.actionable));
  // Why the last scan checked no posts (no budget left, no profile, a failure): said, not hidden
  const skipped = lastRun?.stats?.leads?.skippedReason ?? null;
  const topicNames = new Map(topics.map((t) => [t.id, t.name]));
  const filtered = Boolean(intent || minScore || days || topicId || savedOnly);
  const checksPerScan = effectiveLimits(profile.plan, profile.usageLimitOverrides).maxLeadChecksPerRun;

  return (
    <main className="workspace shell enter-content">
      <section className="workspace-heading">
        <div>
          <TitleWithHint
            title="Lead Scout"
            hint={
              <>
                Scout checks the most relevant posts from your scans (watchlist and Smart Discovery) for buying intent, and shows the evidence. You decide whether and how to engage.
              </>
            }
          />
          <p className="lede">People who may need what you offer.</p>
        </div>
      </section>

      <div className="discovery-layout">
        <section aria-labelledby="icp-title">
          <div className="section-heading">
            <div>
              <p className="eyebrow">Your ideal customer</p>
              <h2 id="icp-title">Customer profile</h2>
            </div>
          </div>
          <IcpForm initial={profile.leadProfile} />
          <InfoHint text="How posts are checked">
            Up to {checksPerScan} posts per scan are checked, the most relevant first, from the same AI budget as
            scoring. Each post is checked once.
          </InfoHint>
        </section>

        <section aria-labelledby="leads-title">
          <div className="section-heading">
            <div>
              <p className="eyebrow">
                {counts.total} found · {counts.high} high intent · {counts.saved} saved
              </p>
              <h2 id="leads-title">Leads</h2>
            </div>
          </div>

          <form className="discovery-filters" method="get">
            <label>
              Intent
              <select name="intent" defaultValue={intent ?? ""}>
                <option value="">Any intent</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </label>
            <label>
              Score
              <select name="score" defaultValue={minScore}>
                <option value="">Any score</option>
                <option value="50">50+</option>
                <option value="70">70+</option>
              </select>
            </label>
            <label>
              Order
              <select name="days" defaultValue={days}>
                {RECENT_FILTERS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            {topics.length > 0 && (
              <label>
                Topic
                <select name="topic" defaultValue={topicId}>
                  <option value="">All sources</option>
                  {topics.map((topic) => (
                    <option key={topic.id} value={topic.id}>
                      {topic.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Show
              <select name="saved" defaultValue={savedOnly ? "1" : ""}>
                <option value="">All leads</option>
                <option value="1">Saved</option>
              </select>
            </label>
            <button type="submit" className="secondary-button">
              Filter
            </button>
            {filtered && (
              <Link href="/leads" className="text-link">
                Clear
              </Link>
            )}
          </form>

          {skipped && (
            <p className="form-message" role="status">
              Last scan checked no posts for leads: {skipped.replace(/\.$/, "")}.
            </p>
          )}
          {cards.length ? (
            <div className="opportunity-feed">
              {cards.map(({ lead, reading }) => (
                <LeadCard
                  key={lead.id}
                  lead={{
                    id: lead.id,
                    authorHandle: lead.authorHandle,
                    postUrl: lead.postUrl,
                    content: lead.content,
                    postedLabel: formatRelative(lead.postedAt),
                    foundLabel: formatRelative(lead.createdAt),
                    intent: lead.intent,
                    score: lead.score,
                    breakdown: lead.scoreBreakdown,
                    evidence: lead.evidence,
                    reason: lead.reason,
                    suggestedAction: lead.suggestedAction,
                    saved: lead.saved,
                    topicName: lead.discoveryTopicId ? (topicNames.get(lead.discoveryTopicId) ?? null) : null,
                    signalLabel: reading.signalLabel,
                    fitLabel: CUSTOMER_FIT_LABEL[reading.fit],
                    timingLabel: LEAD_TIMING_LABEL[reading.timing],
                    actionable: reading.actionable,
                    facts: reading.facts,
                    read: reading.read,
                    approach: reading.approach,
                    relation: authorRelation(history.get(lead.id), lead.id),
                    unknownNote: UNKNOWN_NOTE,
                  }}
                />
              ))}
            </div>
          ) : (
            <EmptyState
              title={filtered ? "No leads match these filters." : "No leads yet."}
              description={
                filtered
                  ? "Try another intent, a lower score or all sources."
                  : profile.leadProfile
                    ? "Leads appear after your next scans, when someone's post shows a need for what you offer. Smart Discovery topics about your customers' problems help most."
                    : "Save your customer profile first. Scout then checks relevant posts from your scans for buying intent."
              }
              action={{ href: "/discovery", label: "Set up Smart Discovery" }}
            />
          )}
          <InfoHint text="About lead scores">
            Lead scores rank posts by customer fit, intent, problem fit, evidence and recency. They aren&apos;t a chance
            of buying. Open, recent requests are listed first. Scout never messages anyone for you.
          </InfoHint>
        </section>
      </div>
    </main>
  );
}
