import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { AppHeader } from "@/components/AppHeader";
import { BetaOverview } from "@/components/beta/BetaOverview";
import { TitleWithHint } from "@/components/InfoHint";
import { countAnalyticsEvents } from "@/db/queries/analytics";
import { countBetaRequests, getRecentBetaRequests } from "@/db/queries/betaRequests";
import { getBillingAlerts } from "@/db/queries/billing";
import { getRecentFeedback } from "@/db/queries/feedback";
import type { BetaRequest } from "@/db/schema";
import { isMissingSchemaError } from "@/db/schemaErrors";
import { FUNNEL } from "@/lib/analytics/events";
import { requireProfile } from "@/lib/auth/session";
import { PLANS } from "@/lib/billing/plans";
import { X_PRICING } from "@/lib/x/pricing";
import { getRunAnalytics, type RunAnalytics } from "@/services/analytics/runAnalytics";

// Internal: what each Scout run read, found and cost.

const usd = (value: number) => (value > 0 && value < 0.01 ? "<$0.01" : `$${value.toFixed(2)}`);
const dateFormat = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const value = (number: number | null) => (number === null ? "–" : number.toLocaleString("en"));

export default function RunAnalyticsPage() {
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
        <RunAnalyticsView />
      </Suspense>
    </div>
  );
}

async function RunAnalyticsView() {
  const { profile } = await requireProfile();
  // Day 66: in production, the owner's own page (Internal is set by hand, never by a plan or an invitation).
  // Day 76: in testing mode too, since the closed beta runs in it and testers aren't internal
  if (process.env.NODE_ENV === "production" && profile.plan !== "internal") notFound();
  if (!profile.onboardingCompleted) redirect("/onboarding");

  const { runs, budget, autoScout } = await getRunAnalytics(profile);
  const autoRuns = runs.filter((run) => run.trigger === "auto");
  const autoTotals = autoRuns.reduce(
    (sum, run) => ({
      postReads: sum.postReads + (run.postResources ?? 0),
      aiUsd: sum.aiUsd + run.scoringUsd + run.replyUsd,
      opportunities: sum.opportunities + run.opportunities,
    }),
    { postReads: 0, aiUsd: 0, opportunities: 0 },
  );
  const totals = runs.reduce(
    (sum, run) => ({
      totalUsd: sum.totalUsd + run.totalUsd,
      opportunities: sum.opportunities + run.opportunities,
    }),
    { totalUsd: 0, opportunities: 0 },
  );

  return (
    <main className="workspace shell enter-content">
      <section className="workspace-heading">
        <div>
          <TitleWithHint
            title="Run analytics"
            hint={
              <>
                What every scan read, found and cost. X cost is the real X usage the run caused, estimated at ${X_PRICING.postRead} per post and ${X_PRICING.userRead} per account lookup; a run that reused the shared cache costs nothing on X. Plan reads are what your plan is charged: posts delivered to you, whoever fetched them. AI cost comes from recorded token usage. Your X and OpenAI bills are the truth.
              </>
            }
          />
          <p className="lede">Last {runs.length} runs.</p>
        </div>
      </section>

      <section className="metrics-strip" aria-label="This month">
        <Metric
          value={`${budget.used.xPostReads.toLocaleString("en")} / ${budget.limits.monthlyXPostReads.toLocaleString("en")}`}
          label="X post reads this month"
        />
        <Metric
          value={`${usd(budget.used.scoringUsd)} / ${usd(budget.limits.monthlyScoringUsd)}`}
          label="AI scoring this month"
        />
        <Metric
          value={`${usd(budget.used.replyUsd)} / ${usd(budget.limits.monthlyReplyUsd)}`}
          label="Reply generation this month"
        />
        <Metric
          value={totals.opportunities ? usd(totals.totalUsd / totals.opportunities) : "–"}
          label="Avg. cost per opportunity"
        />
      </section>
      <p className="memory-note">
        Plan: {PLANS[budget.plan].label} · up to {budget.limits.maxActiveWatchlist} active accounts ·{" "}
        {budget.limits.maxCandidatesPerRun} candidates scored per run · scoring ≈{" "}
        {usd(budget.scoringUsdPerCandidate)} per candidate.
      </p>

      <section className="memory-section" aria-labelledby="auto-title">
        <p className="eyebrow">Last 7 days</p>
        <h2 id="auto-title">Automatic Scout</h2>
        <section className="metrics-strip" aria-label="Automatic Scout">
          <Metric value={String(autoScout.started)} label="Jobs started" />
          <Metric value={String(autoScout.completed)} label="Completed" />
          <Metric value={String(autoScout.failed)} label="Failed" />
          <Metric value={String(autoScout.skippedForBudget)} label="Skipped: budget" />
          <Metric value={String(autoScout.busyAccounts)} label="Accounts skipped: locked" />
          <Metric
            value={autoScout.avgDurationMs === null ? "–" : `${Math.round(autoScout.avgDurationMs / 1000)} s`}
            label="Avg. scan duration"
          />
        </section>
        <p className="memory-note">
          Automatic runs below: {autoTotals.postReads.toLocaleString("en")} X post reads ·{" "}
          {usd(autoTotals.aiUsd)} OpenAI · {autoTotals.opportunities} opportunities.
          {autoScout.jobs.some((row) => row.status === "skipped") &&
            ` Skips: ${autoScout.jobs
              .filter((row) => row.status === "skipped")
              .map((row) => `${row.skipReason} ${row.jobs}`)
              .join(", ")}.`}
        </p>
      </section>

      {runs.length ? (
        <div className="analytics-table-wrap">
          <table className="analytics-table">
            <thead>
              <tr>
                <th>Run</th>
                <th>Trigger</th>
                <th>Accounts</th>
                <th title="Timeline requests (and account lookups)">X requests</th>
                <th title="Post resources X returned and billed">Post reads</th>
                <th title="Of post reads: quoted posts read for context">Quoted</th>
                <th title="Shared cache: accounts refreshed from X / reused as fresh">Cache</th>
                <th title="Posts delivered to you from the shared cache: what your plan is charged">
                  Plan reads
                </th>
                <th>Candidates</th>
                <th>Opps</th>
                <th>X cost</th>
                <th>Scoring</th>
                <th title="Replies generated for this run's opportunities">Replies</th>
                <th>Total</th>
                <th>Per opp</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <RunRow key={run.id} run={run} />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="memory-note">No runs yet.</p>
      )}

      <ScoringSection runs={runs} />
      {profile.plan === "internal" && <BetaOverview />}
      {/* Billing alerts concern every account: internal accounts only */}
      {profile.plan === "internal" && <BillingAlerts />}
      {profile.plan === "internal" && <LaunchFunnel />}
      {profile.plan === "internal" && <RecentFeedback />}
      {profile.plan === "internal" && <BetaRequests />}
    </main>
  );
}

async function BillingAlerts() {
  const alerts = await getBillingAlerts();
  return (
    <section className="memory-section" aria-labelledby="billing-alerts-title">
      <p className="eyebrow">Paddle webhooks</p>
      <h2 id="billing-alerts-title">Billing alerts</h2>
      {alerts.length === 0 ? (
        <p className="memory-note">Nothing needs attention: no unmatched payments, duplicates or refunds.</p>
      ) : (
        <ul className="memory-list">
          {alerts.map((alert) => (
            <li key={alert.eventId}>
              <strong>{alert.outcome}</strong> · {alert.eventType} · {alert.eventId} ·{" "}
              {alert.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC
            </li>
          ))}
        </ul>
      )}
      <p className="memory-note">Details are in the Vercel logs under [billing-alert] and in internal Slack channels.</p>
    </section>
  );
}

/** What the requests sent: "low (set)", "API default", or "Unknown" for runs before it was recorded. */
function reasoningLabel(efforts: string[] | null): string {
  if (efforts === null) return "Unknown";
  if (efforts.length === 0) return "–";
  return efforts.map((effort) => (effort === "default" ? "API default" : `${effort} (set)`)).join(", ");
}

/** Day 20: which scoring strategy each run used, its tokens, cost and speed. */
function ScoringSection({ runs }: { runs: RunAnalytics[] }) {
  const scoredRuns = runs.filter((run) => run.scoring);
  if (scoredRuns.length === 0) return null;
  // Average cost per candidate by strategy, compared with baseline
  const byStrategy = new Map<string, { usd: number; candidates: number; runs: number }>();
  for (const run of scoredRuns) {
    const s = run.scoring!;
    const handled = s.perCandidateUsd ? run.scoringUsd / s.perCandidateUsd : 0;
    const entry = byStrategy.get(s.strategy) ?? { usd: 0, candidates: 0, runs: 0 };
    byStrategy.set(s.strategy, {
      usd: entry.usd + run.scoringUsd,
      candidates: entry.candidates + handled,
      runs: entry.runs + 1,
    });
  }
  const perCandidate = (key: string) => {
    const entry = byStrategy.get(key);
    return entry && entry.candidates ? entry.usd / entry.candidates : null;
  };
  const baseline = perCandidate("baseline");
  const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

  return (
    <section className="memory-section" aria-labelledby="scoring-title">
      <p className="eyebrow">Day 20</p>
      <h2 id="scoring-title">Scoring</h2>
      <p className="memory-note">
        Strategy comes from SCOUT_SCORING_STRATEGY (default baseline).{" "}
        {[...byStrategy.keys()]
          .map((key) => {
            const value = perCandidate(key);
            const change = baseline && value !== null && key !== "baseline" ? ` (${Math.round((1 - value / baseline) * 100)}% vs baseline)` : "";
            return `${key}: ${value === null ? "–" : `$${value.toFixed(4)}`}/candidate over ${byStrategy.get(key)!.runs} runs${change}`;
          })
          .join(" · ")}
      </p>
      <div className="analytics-table-wrap">
        <table className="analytics-table">
          <thead>
            <tr>
              <th>Run</th>
              <th>Strategy</th>
              <th>Model</th>
              <th>Prompt</th>
              <th title="Reasoning effort the scoring requests sent: a set value, or the API default when none was sent">
                Reasoning
              </th>
              <th title="Model calls (failed)">Calls</th>
              <th title="Dropped by the pre-filter before any model call">Pre-filtered</th>
              <th title="Hybrid: judged again by the second stage">Escalated</th>
              <th title="Input tokens (cached)">Input</th>
              <th>Output</th>
              <th>Reasoning</th>
              <th>Per candidate</th>
              <th>Per opp</th>
              <th title="Average model call time">Latency</th>
            </tr>
          </thead>
          <tbody>
            {scoredRuns.map((run) => {
              const s = run.scoring!;
              return (
                <tr key={run.id}>
                  <td>{dateFormat.format(run.startedAt)}</td>
                  <td>{s.strategy}</td>
                  <td>{s.models.join(", ") || "–"}</td>
                  <td>{s.promptVersions.join(", ") || "–"}</td>
                  <td>{reasoningLabel(s.reasoningEfforts)}</td>
                  <td>
                    {value(s.calls)}
                    {s.failedCalls ? ` (${s.failedCalls})` : ""}
                  </td>
                  <td>{s.prefiltered}</td>
                  <td>{s.escalated}</td>
                  <td>
                    {tokens(s.tokens.input)}
                    {s.tokens.cachedInput ? ` (${tokens(s.tokens.cachedInput)})` : ""}
                  </td>
                  <td>{tokens(s.tokens.output)}</td>
                  <td>{tokens(s.tokens.reasoning)}</td>
                  <td>{s.perCandidateUsd === null ? "–" : `$${s.perCandidateUsd.toFixed(4)}`}</td>
                  <td>{s.perOpportunityUsd === null ? "–" : `$${s.perOpportunityUsd.toFixed(3)}`}</td>
                  <td>{s.avgLatencyMs === null ? "–" : `${(s.avgLatencyMs / 1000).toFixed(1)} s`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function RunRow({ run }: { run: RunAnalytics }) {
  return (
    <tr data-status={run.status}>
      <td>
        {dateFormat.format(run.startedAt)}
        {run.status !== "completed" && <span className="analytics-status"> · {run.status}</span>}
        {run.note && <small>{run.note}</small>}
      </td>
      <td>{run.trigger}</td>
      <td>{run.accounts}</td>
      <td>
        {value(run.xRequests)}
        {run.userLookups ? ` (+${run.userLookups})` : ""}
      </td>
      <td>{value(run.postResources)}</td>
      <td>{value(run.quotedReads)}</td>
      <td>{run.cache ? `${run.cache.fetched} / ${run.cache.reused}` : "–"}</td>
      <td>{value(run.planReads)}</td>
      <td>
        {value(run.candidates)}
        {run.scored !== null && run.candidates !== null && run.scored !== run.candidates
          ? ` (${run.scored} scored)`
          : ""}
      </td>
      <td>{run.opportunities}</td>
      <td>{usd(run.xUsd)}</td>
      <td>{usd(run.scoringUsd)}</td>
      <td>{usd(run.replyUsd)}</td>
      <td>
        <strong>{usd(run.totalUsd)}</strong>
      </td>
      <td>{run.costPerOpportunity === null ? "–" : usd(run.costPerOpportunity)}</td>
    </tr>
  );
}

function Metric({ value, label }: { value: string; label: string }) {
  return (
    <div className="metric">
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

/** Launch analytics (Day 24): first-party events, last 30 days, all users */
async function LaunchFunnel() {
  const rows = await countAnalyticsEvents(30);
  const byName = new Map(rows.map((row) => [row.name, row]));
  return (
    <section className="memory-section" aria-labelledby="funnel-title">
      <p className="eyebrow">Last 30 days</p>
      <h2 id="funnel-title">Launch funnel</h2>
      <div className="analytics-table-wrap">
        <table className="analytics-table">
          <thead>
            <tr>
              <th>Event</th>
              <th>Count</th>
              <th>Accounts</th>
            </tr>
          </thead>
          <tbody>
            {FUNNEL.map((name) => (
              <tr key={name}>
                <td>{name}</td>
                <td>{byName.get(name)?.events ?? 0}</td>
                <td>{byName.get(name)?.profiles ?? "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="memory-note">Public page events (views, clicks) are anonymous, so they have no accounts.</p>
    </section>
  );
}

/** Beta feedback (Day 25): newest first, from every user */
/** Day 48: private beta requests, internal accounts only (they hold emails) */
async function BetaRequests() {
  let items: BetaRequest[];
  let total: number;
  try {
    [items, total] = await Promise.all([getRecentBetaRequests(50), countBetaRequests()]);
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    return <p className="memory-note">Beta requests: migration beta_requests is pending.</p>;
  }
  return (
    <section className="memory-section" aria-labelledby="beta-requests-title">
      <p className="eyebrow">Beta</p>
      <h2 id="beta-requests-title">Beta requests ({total})</h2>
      {items.length === 0 ? (
        <p className="memory-note">No requests yet.</p>
      ) : (
        <ul className="memory-list">
          {items.map((item) => (
            <li key={item.id}>
              <strong>{item.email}</strong>
              {item.xHandle && <> · @{item.xHandle}</>} · {item.status} ·{" "}
              {item.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC
              {item.useCase && <p>{item.useCase}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

async function RecentFeedback() {
  const items = await getRecentFeedback(30);
  return (
    <section className="memory-section" aria-labelledby="feedback-title">
      <p className="eyebrow">Beta</p>
      <h2 id="feedback-title">Feedback</h2>
      {items.length === 0 ? (
        <p className="memory-note">No feedback yet.</p>
      ) : (
        <ul className="memory-list">
          {items.map((item) => (
            <li key={item.id}>
              <strong>{item.category}</strong> · {item.path ?? "–"} · profile {item.profileId.slice(0, 8)} ·{" "}
              {item.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC
              {item.message && <p>{item.message}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
