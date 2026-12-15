import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { AppHeader } from "@/components/AppHeader";
import { EmptyState } from "@/components/EmptyState";
import { TitleWithHint } from "@/components/InfoHint";
import { InfoHint } from "@/components/InfoHint";
import { TrendBars } from "@/components/trends/TrendBars";
import { TrendEvidence, TrendNextStep } from "@/components/trends/TrendRead";
import { getDiscoveryTopics } from "@/db/queries/discovery";
import { requireProfile } from "@/lib/auth/session";
import { formatRelative } from "@/lib/format";
import { OBSERVATION_DAYS } from "@/lib/trends/detect";
import { CONFIDENCE_LABEL } from "@/lib/trends/labels";
import { hoursLabel, LIFECYCLE_LABEL, RELEVANCE_LABEL, TREND_LIFECYCLES, type TrendLifecycle } from "@/lib/trends/lifecycle";
import { loadTrendViews } from "@/services/trends/view";

export const metadata: Metadata = { title: "Trend Scout" };

const RELEVANCE = ["", "50", "70"];
const RECENT = [
  { value: "", label: "Last 7 days" },
  { value: "24", label: "Active in 24 h" },
  { value: "6", label: "Active in 6 h" },
];

export default function TrendsPage({ searchParams }: PageProps<"/trends">) {
  return (
    <div className="app-page">
      <AppHeader />
      <Suspense fallback={<main className="workspace shell"><div className="skeleton skeleton-feed" /></main>}>
        <Trends searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Trends({ searchParams }: { searchParams: PageProps<"/trends">["searchParams"] }) {
  const { profile } = await requireProfile();
  if (!profile.onboardingCompleted) redirect("/onboarding");
  const params = await searchParams;
  const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");

  const topics = await getDiscoveryTopics(profile.id);
  const topicId = topics.some((t) => t.id === one(params.topic)) ? one(params.topic) : "";
  const minRelevance = RELEVANCE.includes(one(params.relevance)) ? one(params.relevance) : "";
  // Day 59: the momentum filter is the lifecycle the badges show (read at the same `now`)
  const lifecycle = (TREND_LIFECYCLES as readonly string[]).includes(one(params.momentum)) ? (one(params.momentum) as TrendLifecycle) : undefined;
  const recent = RECENT.some((r) => r.value === one(params.recent)) ? one(params.recent) : "";
  const savedOnly = one(params.saved) === "1";
  const compare = one(params.view) === "compare";

  const now = new Date();
  const { views, writingBudgetLeft } = await loadTrendViews(
    profile,
    {
      topicId: topicId || undefined,
      minRelevance: minRelevance ? Number(minRelevance) : undefined,
      lifecycle,
      recentHours: recent ? Number(recent) : undefined,
      saved: savedOnly,
    },
    now,
  );
  const filtered = Boolean(topicId || minRelevance || lifecycle || recent || savedOnly);
  const updated = views.reduce<Date | null>((latest, { trend: t }) => (!latest || t.updatedAt > latest ? t.updatedAt : latest), null);
  const allStale = views.length > 0 && views.every((v) => v.read.lifecycle.stale);
  const allInsufficient = !allStale && views.length > 0 && views.every((v) => v.read.lifecycle.lifecycle === "insufficient");
  const query = (view: "list" | "compare") => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries({ topic: topicId, relevance: minRelevance, momentum: lifecycle ?? "", recent, saved: savedOnly ? "1" : "" })) {
      if (value) search.set(key, value);
    }
    if (view === "compare") search.set("view", "compare");
    const text = search.toString();
    return text ? `/trends?${text}` : "/trends";
  };

  return (
    <main className="workspace shell enter-content">
      <section className="workspace-heading">
        <div>
          <TitleWithHint
            title="Trend Scout"
            hint={
              <>
                Topics grouped from the posts your scans collected (watchlist and Smart Discovery), ranked by how worthwhile they are for you to join. A sample of your niche, not all of X.
              </>
            }
          />
          <p className="lede">What your corner of X is talking about.</p>
        </div>
      </section>

      <form className="discovery-filters" method="get">
        {topics.length > 0 && (
          <label>
            Discovery topic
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
          Relevance
          <select name="relevance" defaultValue={minRelevance}>
            <option value="">Any</option>
            <option value="50">50+</option>
            <option value="70">70+</option>
          </select>
        </label>
        <label>
          Momentum
          <select name="momentum" defaultValue={lifecycle ?? ""}>
            <option value="">Any</option>
            {TREND_LIFECYCLES.map((option) => (
              <option key={option} value={option}>
                {LIFECYCLE_LABEL[option]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Recency
          <select name="recent" defaultValue={recent}>
            {RECENT.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Show
          <select name="saved" defaultValue={savedOnly ? "1" : ""}>
            <option value="">All trends</option>
            <option value="1">Saved</option>
          </select>
        </label>
        {compare && <input type="hidden" name="view" value="compare" />}
        <button type="submit" className="secondary-button">
          Filter
        </button>
        {filtered && (
          <Link href={compare ? "/trends?view=compare" : "/trends"} className="text-link">
            Clear
          </Link>
        )}
        <span className="crm-view-toggle" role="group" aria-label="View">
          <Link href={query("list")} aria-current={compare ? undefined : "page"}>
            Trends
          </Link>
          <Link href={query("compare")} aria-current={compare ? "page" : undefined}>
            Compare
          </Link>
        </span>
      </form>
      <InfoHint text="How trends are updated">
        Updated after each scan{updated ? ` · last ${formatRelative(updated)}` : ""} · observation period: last {OBSERVATION_DAYS} days ·
        momentum compares equal 24-hour windows only when your scans covered both · Emerging and Rising need that comparison,
        Established needs posts on 3+ days from 3+ accounts, Cooling means no new post in 48 h of scans or fewer posts than the day
        before · opening this page costs nothing.
      </InfoHint>
      {allStale && (
        <p className="crm-next-banner" data-tone="info" role="status">
          Scout hasn&apos;t checked these trends in {hoursLabel(Math.min(...views.map((v) => v.read.lifecycle.checkedHoursAgo ?? 0)))}. Run Scout
          from Home to see where they stand now.
        </p>
      )}
      {allInsufficient && (
        <p className="crm-next-banner" data-tone="info" role="status">
          Not enough scan history yet to say which topics are growing. Scout keeps measuring with every scan; until then, it shows what
          it saw and suggests monitoring.
        </p>
      )}
      {!writingBudgetLeft && views.length > 0 && (
        <p className="crm-next-banner" data-tone="info" role="status">
          This month&apos;s writing budget is used up: Scout can&apos;t draft content from trends until it renews. Trends, evidence and
          conversations stay available.
        </p>
      )}

      {views.length === 0 ? (
        <EmptyState
          title={filtered ? "No trends match these filters." : "No trends yet."}
          description={
            filtered
              ? "Try another filter."
              : "Trends need at least 3 related posts from 2 different accounts in your recent scans. Run a few scans, or add Smart Discovery topics to see more of your niche."
          }
          action={{ href: "/discovery", label: "Smart Discovery" }}
        />
      ) : compare ? (
        <div className="analytics-table-wrap">
          <table className="analytics-table">
            <thead>
              <tr>
                <th>Trend</th>
                <th title="How worthwhile it is for you to take part, now">Opportunity</th>
                <th title="How closely it matches your Scout Brain">Relevance</th>
                <th title="Where it is in its life, from the posts Scout saw">Momentum</th>
                <th>Confidence</th>
                <th>Posts</th>
                <th>Next step</th>
              </tr>
            </thead>
            <tbody>
              {views.map(({ trend, read }) => (
                <tr key={trend.id}>
                  <td>
                    <Link href={`/trends/${trend.id}`}>{trend.label}</Link>
                  </td>
                  <td>{read.score}</td>
                  <td>{trend.relevance}</td>
                  <td>{LIFECYCLE_LABEL[read.lifecycle.lifecycle]}</td>
                  <td>{CONFIDENCE_LABEL[trend.confidence]}</td>
                  <td>
                    {trend.postCount} · {trend.authorCount} accounts
                  </td>
                  <td>{read.action.title}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <InfoHint text="How the list is ordered">Best first: the top row is the one worth your attention first. Scores aren&apos;t predictions of reach.</InfoHint>
        </div>
      ) : (
        <div className="trend-list">
          {views.map(({ trend, read }) => (
            <article key={trend.id} className="trend-card">
              <div className="trend-meta">
                <span className="trend-status" data-lifecycle={read.lifecycle.lifecycle}>
                  {LIFECYCLE_LABEL[read.lifecycle.lifecycle]}
                </span>
                <span title="How worthwhile it is for you to take part, now">Opportunity {read.score}/100</span>
                <span title="How closely it matches your Scout Brain, apart from momentum">
                  Personal relevance {RELEVANCE_LABEL[read.relevance]}
                  {read.relevance !== "unknown" && ` (${trend.relevance})`}
                </span>
                <span>{CONFIDENCE_LABEL[trend.confidence]}</span>
                {trend.saved && <span>Saved</span>}
              </div>
              <h2>
                <Link href={`/trends/${trend.id}`}>{trend.label}</Link>
              </h2>
              <p>
                {trend.insight ? (
                  <>
                    <span className="ai-tag">AI</span> {trend.insight.summary}
                  </>
                ) : (
                  trend.summary
                )}
              </p>
              <TrendBars counts={trend.dailyCounts} />
              <TrendEvidence evidence={read.evidence} />
              <TrendNextStep action={read.action} />
              <div className="trend-meta">
                <span>
                  {read.lifecycle.hoursSinceLast === null ? "Latest post time unknown" : `Latest post ${hoursLabel(read.lifecycle.hoursSinceLast)} ago`}
                </span>
                <span>Checked {formatRelative(trend.updatedAt)}</span>
              </div>
            </article>
          ))}
        </div>
      )}
    </main>
  );
}
