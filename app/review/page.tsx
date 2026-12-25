import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { AppHeader } from "@/components/AppHeader";
import { TitleWithHint } from "@/components/InfoHint";
import { requireProfile } from "@/lib/auth/session";
import { weeklyReviewEnabled } from "@/lib/features";
import { activityRows, ENGAGEMENT_NOTE, engagementRows, focusTitle, type ReviewRow } from "@/lib/review/week";
import { trackDaily } from "@/services/analytics/track";
import { buildWeeklyReview } from "@/services/review/weeklyReview";

export const metadata: Metadata = { title: "Weekly review" };

/** Day 73: one week in numbers and what to do next. Stored data only: no AI and no X calls. */
export default function ReviewPage({ searchParams }: PageProps<"/review">) {
  return (
    <div className="app-page">
      <AppHeader />
      <Suspense
        fallback={
          <main className="workspace shell" aria-busy="true">
            <div className="skeleton skeleton-feed" />
          </main>
        }
      >
        <Review searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

function Numbers({ rows, label }: { rows: ReviewRow[]; label: string }) {
  return (
    <div className="metrics-strip" role="group" aria-label={label}>
      {rows.map((row) => (
        <div className="metric" key={row.label}>
          <strong>{row.value}</strong>
          <span>{row.label}</span>
          {row.note && <small>{row.note}</small>}
        </div>
      ))}
    </div>
  );
}

async function Review({ searchParams }: { searchParams: PageProps<"/review">["searchParams"] }) {
  const { profile } = await requireProfile();
  if (!weeklyReviewEnabled()) notFound();
  if (!profile.onboardingCompleted) redirect("/onboarding");
  const { week: requested } = await searchParams;
  const review = await buildWeeklyReview(profile, typeof requested === "string" ? requested : "");
  await trackDaily("weekly_review_viewed", profile.id);
  const { week, engagement, focus } = review;
  const onX = engagementRows(engagement);

  return (
    <main className="workspace shell enter-content">
      <section className="workspace-heading">
        <div>
          <TitleWithHint
            title="Weekly review"
            hint={
              <>
                Weeks run Monday to Sunday in the time zone from your notification settings (UTC if none is set). Opening or copying a reply
                isn&apos;t proof it was posted. A reply counts in the week you last opened or copied it.
              </>
            }
          />
          <p className="lede">
            {week.label}
            {week.which === "this" && " (so far)"}
          </p>
        </div>
      </section>

      <div className="discovery-filters cal-toolbar">
        <span className="crm-view-toggle" role="group" aria-label="Week">
          <Link href="/review?week=last" aria-current={week.which === "last" ? "page" : undefined}>
            Last week
          </Link>
          <Link href="/review?week=this" aria-current={week.which === "this" ? "page" : undefined}>
            This week
          </Link>
        </span>
      </div>

      <section className="crm-panel" aria-labelledby="focus-title">
        <h2 id="focus-title">{focusTitle(week.which)}</h2>
        <ol className="crm-notes">
          {focus.map((item) => (
            <li key={item.title}>
              <strong>{item.title}</strong>
              <p>{item.why}</p>
              <Link href={item.href} className="text-link">
                {item.action} <span aria-hidden="true">→</span>
              </Link>
            </li>
          ))}
        </ol>
      </section>

      <section className="crm-panel" aria-labelledby="activity-title">
        <h2 id="activity-title">What you did</h2>
        <Numbers rows={activityRows(review)} label="Your activity" />
      </section>

      <section className="crm-panel" aria-labelledby="engagement-title">
        <h2 id="engagement-title">How your posts did</h2>
        {onX.length > 0 && <Numbers rows={onX} label="Your posts on X" />}
        <p className="memory-note">{ENGAGEMENT_NOTE[engagement.status]}</p>
      </section>
    </main>
  );
}
