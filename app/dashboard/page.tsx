import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { AppHeader } from "@/components/AppHeader";
import { DailyBriefing } from "@/components/inbox/DailyBriefing";
import { InboxCard } from "@/components/inbox/InboxCard";
import { InboxQueue } from "@/components/inbox/InboxQueue";
import { WritePostButton } from "@/components/inbox/WritePostButton";
import { FirstRunChecklist } from "@/components/onboarding/FirstRunChecklist";
import { SampleMission } from "@/components/onboarding/SampleMission";
import { isMissingSchemaError } from "@/db/schemaErrors";
import { requireProfile } from "@/lib/auth/session";
import { cardAnchor } from "@/lib/briefing/briefing";
import { inboxSpeedEnabled, weeklyReviewEnabled } from "@/lib/features";
import { trackDaily } from "@/services/analytics/track";
import { planSummary } from "@/services/autopilot/autopilot";
import { loadDailyBriefing } from "@/services/briefing/dailyBriefing";
import { openPlanOrNull } from "@/services/fusion/goal";
import { loadInbox } from "@/services/inbox/inbox";
import { loadFirstRun } from "@/services/onboarding/firstRun";

export const metadata: Metadata = { title: "Home" };

/**
 * Home: an assistant's daily briefing. A greeting, what Scout prepared
 * (counted, never written by AI), today's priorities (Day 49), then one
 * card per piece of work. Stats and settings live in Overview.
 */
export default function HomePage({ searchParams }: PageProps<"/dashboard">) {
  return (
    <div className="app-page">
      <AppHeader />
      <Suspense
        fallback={
          <main className="workspace shell inbox-home" aria-busy="true">
            <div className="skeleton skeleton-title" />
            <div className="skeleton skeleton-feed" />
          </main>
        }
      >
        <Home searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

/** After "Enable X publishing": what X granted (the approved post waits below) */
const RETURN_MESSAGE: Record<string, { ok: boolean; text: string }> = {
  publishing_enabled: { ok: true, text: "X publishing enabled. Scout publishes only the posts you approve." },
  publish_not_granted: { ok: false, text: "X didn't allow publishing. Your post is still approved: try again, or copy it to X." },
  cancelled: { ok: false, text: "Nothing changed on X. Your post is still approved." },
};

async function Home({ searchParams }: { searchParams: PageProps<"/dashboard">["searchParams"] }) {
  const { user, profile } = await requireProfile();
  const params = await searchParams;
  const returned = typeof params.x === "string" ? RETURN_MESSAGE[params.x] : undefined;
  if (!profile.onboardingCompleted) redirect("/onboarding");
  const firstName = (profile.displayName ?? user.name ?? "").split(" ")[0];

  let inbox: Awaited<ReturnType<typeof loadInbox>>;
  let plan: Awaited<ReturnType<typeof openPlanOrNull>>;
  try {
    // Day 63: the open Autopilot plan gives the mission its goal (and the link below), read once
    [inbox, plan] = await Promise.all([loadInbox(profile), openPlanOrNull(profile.id)]);
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    console.error("Home inbox is unavailable: the database is missing migration 'approval_inbox'.");
    return (
      <main className="workspace shell inbox-home enter-content">
        <h1 className="inbox-title">Home needs a database update.</h1>
        <p className="inbox-lede">
          Your data is safe. <Link href="/dashboard/overview">Open the overview</Link>.
        </p>
      </main>
    );
  }
  await trackDaily("inbox_viewed", profile.id);
  const { items } = inbox;
  // Day 49: today's priorities, from the same items (no AI, no X); each points at its card below
  // Day 68: the first-run checklist, until the first reply is approved (null: off or done)
  const [briefing, firstRun] = await Promise.all([loadDailyBriefing(profile, inbox, undefined, plan), loadFirstRun(profile, items)]);
  // Day 52: a link to the user's Autopilot plan, if one is open
  const autopilot = planSummary(plan);
  // Day 57: the mission lane it fills, on the cards still waiting
  const priorityOf = new Map(briefing.lanes.flatMap((l) => (l.priority?.status === "pending" ? [[l.priority.key, l.label] as const] : [])));
  // The mission's empty Create lane already offers "Prepare a post"
  const missionPrepares = briefing.lanes.some((l) => l.empty?.action?.kind === "prepare");
  const speed = inboxSpeedEnabled();
  const dateLabel = new Intl.DateTimeFormat("en", { weekday: "long", month: "long", day: "numeric", timeZone: inbox.local.tz }).format(new Date());

  return (
    <main className="workspace shell inbox-home enter-content">
      <DailyBriefing
        briefing={briefing}
        greeting={`${inbox.greeting}${firstName ? `, ${firstName}` : ""}`}
        dateLabel={dateLabel}
        guide={firstRun && <FirstRunChecklist steps={firstRun.steps} />}
        guideScans={firstRun?.steps.some((step) => step.action?.kind === "scan")}
      />
      {firstRun?.showSample && <SampleMission />}

      {returned && (
        <p className="form-message" data-status={returned.ok ? "success" : "error"} role="status">
          {returned.text}
        </p>
      )}
      {/* Day 71: rendered without items too, so a just-approved card outlives the refresh that takes it off the list */}
      {speed && <InboxQueue slots={items.map((item) => ({ item, anchor: cardAnchor(item.key), priority: priorityOf.get(item.key) }))} />}
      {!speed && items.length > 0 && (
        <section className="inbox-list" aria-labelledby="inbox-list-title">
          <h2 id="inbox-list-title" className="inbox-list-title">
            Ready for your decision
          </h2>
          {items.map((item) => {
            const priority = priorityOf.get(item.key);
            return (
              // The briefing's links land here; an empty slot (a card that left) takes no space
              <div
                key={`${item.key}:${item.type}`}
                id={cardAnchor(item.key)}
                className="inbox-slot"
                data-priority={priority === undefined ? undefined : `Today's mission · ${priority}`}
              >
                <InboxCard item={item} />
              </div>
            );
          })}
        </section>
      )}

      <footer className="inbox-foot">
        {items.length > 0 && !missionPrepares && !items.some((i) => i.type === "post") && <WritePostButton quiet />}
        {autopilot && (
          <Link href="/autopilot" className="text-link">
            {autopilot.status === "active" ? "Your Autopilot plan" : autopilot.status === "paused" ? "Your paused Autopilot plan" : "Your Autopilot plan (not started)"}: {autopilot.goalLabel}{" "}
            <span aria-hidden="true">→</span>
          </Link>
        )}
        {weeklyReviewEnabled() && (
          <Link href="/review" className="text-link">
            Your weekly review <span aria-hidden="true">→</span>
          </Link>
        )}
        <Link href="/dashboard/overview" className="text-link">
          See everything <span aria-hidden="true">→</span>
        </Link>
      </footer>
    </main>
  );
}
