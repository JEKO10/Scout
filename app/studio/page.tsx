import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { AppHeader } from "@/components/AppHeader";
import { CreateContent } from "@/components/content/CreateContent";
import { RepurposeContent } from "@/components/content/RepurposeContent";
import { VideoScriptStudio } from "@/components/content/VideoScriptStudio";
import { EmptyState } from "@/components/EmptyState";
import { TitleWithHint } from "@/components/InfoHint";
import { InfoHint } from "@/components/InfoHint";
import { getDrafts, getTrendsForContent } from "@/db/queries/content";
import { getTrend } from "@/db/queries/trends";
import type { Profile } from "@/db/schema";
import { requireProfile } from "@/lib/auth/session";
import { handoffTopic } from "@/lib/competitors/handoff";
import { isValidTimeZone } from "@/lib/content/calendar";
import { CONTENT_REPLY_GENERATIONS_HINT } from "@/lib/content/hints";
import { trendCaution } from "@/lib/content/hooks";
import { evidenceText, FIT_LABEL, isPatternKey, patternBrief, SAMPLE_NOTE, STRENGTH_LABEL } from "@/lib/content/patterns";
import { type ContentGoal, DRAFT_STATUSES,type DraftStatus } from "@/lib/content/types";
import { competitorIntelligenceEnabled, contentRepurposingEnabled, hookGeneratorEnabled, videoScriptEnabled } from "@/lib/features";
import { formatRelative } from "@/lib/format";
import { LIFECYCLE_LABEL } from "@/lib/trends/lifecycle";
import { loadContentPatterns } from "@/services/content/patterns";
import { explicitPreferences } from "@/services/personalization/personalization";
import { userTopics } from "@/services/strategy/peers";

export const metadata: Metadata = { title: "Content Studio" };

/** P2, P3: how many recent drafts can be picked for reuse or a video */
const REUSABLE_DRAFTS = 20;

/** A sensible default goal from what the user told Scout in onboarding */
function defaultGoal(profile: Profile): ContentGoal {
  const goal = (profile.primaryGoal ?? "").toLowerCase();
  if (goal.includes("customer") || goal.includes("lead")) return "generate_leads";
  if (goal.includes("authority") || goal.includes("known")) return "build_authority";
  if (goal.includes("network") || goal.includes("conversation")) return "start_conversations";
  if (goal.includes("product") || goal.includes("traffic")) return "promote_product";
  return "grow_audience";
}

export default function StudioPage({ searchParams }: PageProps<"/studio">) {
  return (
    <div className="app-page">
      <AppHeader />
      <Suspense fallback={<main className="workspace shell"><div className="skeleton skeleton-feed" /></main>}>
        <Studio searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Studio({ searchParams }: { searchParams: PageProps<"/studio">["searchParams"] }) {
  const { profile } = await requireProfile();
  if (!profile.onboardingCompleted) redirect("/onboarding");
  const params = await searchParams;
  const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");

  const trendParam = one(params.trend);
  const trend = z.uuid().safeParse(trendParam).success ? await getTrend(profile.id, trendParam) : undefined;
  const planDate = /^\d{4}-\d{2}-\d{2}$/.test(one(params.plan)) ? one(params.plan) : null;
  const plan = planDate ? { date: planDate, timeZone: isValidTimeZone(one(params.tz)) ? one(params.tz) : "UTC" } : null;
  const q = one(params.q).trim().slice(0, 80);
  // Day 51: a topic handed over from Competitor Intelligence. Untrusted URL input:
  // kept only when it names one of the user's own topics, prefilled only, nothing generated
  const comparing = competitorIntelligenceEnabled();
  const fromCompetitors = comparing && one(params.from) === "competitors";
  const initialTopic = fromCompetitors ? handoffTopic(params.topic, [...userTopics(profile), ...explicitPreferences(profile).want]) : "";
  const status = (DRAFT_STATUSES as readonly string[]).includes(one(params.status)) ? (one(params.status) as DraftStatus) : undefined;

  // Day 60: a structure the user picked (untrusted URL input: a known pattern key or nothing)
  const patternParam = one(params.pattern);
  const brief = comparing && isPatternKey(patternParam) ? patternBrief(patternParam) : null;
  const pattern = brief ? { key: patternParam, label: brief.name, approach: brief.principle } : null;

  const repurposing = contentRepurposingEnabled();
  const video = videoScriptEnabled();
  const [drafts, trends, newest] = await Promise.all([
    getDrafts(profile.id, { q: q || undefined, status }),
    getTrendsForContent(profile.id),
    // P2, P3: the newest drafts whatever the list's filter
    repurposing || video ? getDrafts(profile.id, {}, REUSABLE_DRAFTS) : [],
  ]);
  const reusable = newest.map(({ id, title }) => ({ id, title }));
  const filtered = Boolean(q || status);
  const hooks = hookGeneratorEnabled();

  return (
    <main className="workspace shell enter-content">
      <section className="workspace-heading">
        <div>
          <TitleWithHint
            title="Content Studio"
            hint={
              <>
                Ideas and drafts from your Scout Brain, your trends and your customers&apos; recurring problems. You edit, you post. Scout never publishes anything.
              </>
            }
          />
          <p className="lede">Write posts that sound like you.</p>
        </div>
      </section>

      <div className="discovery-layout">
        <div>
          <CreateContent defaultGoal={defaultGoal(profile)} trend={trend ? { id: trend.id, label: trend.label, caution: hooks ? trendCaution(trend, new Date()) : null, emptied: trend.postCount === 0 } : null} plan={plan} initialTopic={initialTopic} fromCompetitors={fromCompetitors} pattern={pattern} hooksEnabled={hooks} />
          {repurposing && <RepurposeContent defaultGoal={defaultGoal(profile)} drafts={reusable} />}
          {video && <VideoScriptStudio defaultGoal={defaultGoal(profile)} drafts={reusable} />}
          <InfoHint text="About costs">{CONTENT_REPLY_GENERATIONS_HINT}</InfoHint>

          {/* Day 60.1: streamed separately, so the pattern read never holds up the editor and drafts */}
          {comparing && (
            <Suspense fallback={null}>
              <StructuresPanel profile={profile} />
            </Suspense>
          )}

          {trends.length > 0 && (
            <section className="crm-panel" aria-labelledby="inspiration-title">
              <h2 id="inspiration-title">Inspiration from your trends</h2>
              <ul className="crm-notes">
                {trends.map((item) => (
                  <li key={item.id}>
                    <p>
                      <strong>{item.label}</strong> · {LIFECYCLE_LABEL[item.lifecycle]} · relevance {item.relevance}
                      {item.saved && " · saved"}
                    </p>
                    <Link href={`/studio?trend=${item.id}`} className="text-link">
                      Create content from this trend →
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <section aria-labelledby="drafts-title">
          <div className="section-heading">
            <div>
              <p className="eyebrow">Most recent first</p>
              <h2 id="drafts-title">Your drafts</h2>
            </div>
          </div>
          <form className="discovery-filters" method="get">
            <label>
              Search
              <input name="q" defaultValue={q} className="crm-search" placeholder="Title or text" />
            </label>
            <label>
              Status
              <select name="status" defaultValue={status ?? ""}>
                <option value="">All</option>
                <option value="draft">Draft</option>
                <option value="ready">Ready</option>
              </select>
            </label>
            {trend && <input type="hidden" name="trend" value={trend.id} />}
            <button type="submit" className="secondary-button">
              Apply
            </button>
            {filtered && (
              <Link href="/studio" className="text-link">
                Clear
              </Link>
            )}
          </form>

          {drafts.length === 0 ? (
            <EmptyState
              title={filtered ? "No drafts match." : "No drafts yet."}
              description={filtered ? "Try another search." : "Create your first post or thread on the left. Drafts are saved here automatically."}
              action={{ href: "/trends", label: "Browse your trends" }}
            />
          ) : (
            <div className="trend-list">
              {drafts.map((draft) => (
                <article key={draft.id} className="trend-card">
                  <div className="trend-meta">
                    <span className="trend-status" data-status={draft.status === "ready" ? "rising" : "stable"}>
                      {draft.status === "ready" ? "Ready" : "Draft"}
                    </span>
                    <span>{draft.format === "thread" ? `Thread · ${draft.posts.length} posts` : "Post"}</span>
                    {draft.publishedConfirmedAt && <span>You marked it posted</span>}
                    {draft.plannedAt && !draft.publishedConfirmedAt && <span>Planned {formatRelative(draft.plannedAt)}</span>}
                    <span>Edited {formatRelative(draft.updatedAt)}</span>
                  </div>
                  <h2>
                    <Link href={`/studio/${draft.id}`}>{draft.title}</Link>
                  </h2>
                  <p>{draft.posts[0]?.slice(0, 180)}</p>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}

/** Day 60: hooks and formats worth trying, from the user's tracked accounts (database reads only) */
async function StructuresPanel({ profile }: { profile: Profile }) {
  const patterns = await loadContentPatterns(profile);
  return (
    <section className="crm-panel" aria-labelledby="structures-title">
      <h2 id="structures-title">Structures that fit you</h2>
      {patterns.guidance.length === 0 ? (
        <p className="memory-note">
          Not enough comparable posts yet to suggest a hook or format: Scout needs several posts from at least two accounts you track, each
          compared with that account&apos;s usual post. <Link href="/competitors" className="text-link">See what Scout has observed</Link>
        </p>
      ) : (
        <>
          <ul className="crm-notes">
            {patterns.guidance.map((item) => (
              <li key={item.key}>
                <p>
                  <strong>{item.label}</strong> · {STRENGTH_LABEL[item.evidence.strength]} · {FIT_LABEL[item.fit.level]}
                </p>
                <p className="memory-note">
                  {item.approach} {evidenceText(item.evidence)} {item.fit.reasons[0]}
                </p>
                <Link href={`/studio?pattern=${encodeURIComponent(item.key)}`} className="text-link">
                  Use this structure →
                </Link>
              </li>
            ))}
          </ul>
          <p className="memory-note">{SAMPLE_NOTE}</p>
        </>
      )}
    </section>
  );
}
