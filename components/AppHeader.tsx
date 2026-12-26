import { UserButton } from "@neondatabase/auth-ui";
import { Suspense } from "react";

import { requireProfile } from "@/lib/auth/session";
import { effectiveLimits } from "@/lib/billing/plans";
import { competitorIntelligenceEnabled, contentQualityAiCheckEnabled, contentQualityGateEnabled, leadScoutEnabled, weeklyReviewEnabled } from "@/lib/features";

import { AppNav, NavLinks } from "./AppNav";
import { LocalBackupOwner } from "./drafts/LocalBackupOwner";
import { FeedbackButton } from "./feedback/FeedbackButton";
import { Logo } from "./Logo";
import { NotificationBell } from "./notifications/NotificationBell";
import { DraftChecksSwitch } from "./quality/DraftChecksSwitch";
import { SidebarBackdrop, SidebarToggle } from "./SidebarToggle";

// Server Component: the left sidebar (navigation) and the top bar (actions).
// The bell reads the user's notifications on the server, streamed in its own
// Suspense boundary so the header never waits for it.
/** Day 47.1: internal-only tools (Brain eval) appear only for plans that include them */
async function PlanNav() {
  const { profile } = await requireProfile();
  return (
    <>
      <AppNav
        showInternal={effectiveLimits(profile.plan, profile.usageLimitOverrides).maxBrainEvalRunsPerMonth > 0}
        showCompetitors={competitorIntelligenceEnabled()}
        showLeads={leadScoutEnabled()}
        showReview={weeklyReviewEnabled()}
      />
      {/* Day 66b3: forgets another profile's unsaved drafts on this browser */}
      <LocalBackupOwner profileId={profile.id} />
      {/* Day 69: tells the draft editors on this page whether the quality checks are on */}
      <DraftChecksSwitch gate={contentQualityGateEnabled()} ai={contentQualityAiCheckEnabled()} />
    </>
  );
}

export function AppHeader() {
  return (
    <>
      <a href="#content" className="skip-link">
        Skip to content
      </a>
      <aside id="app-sidebar" className="app-sidebar">
        <Logo href="/dashboard" height={28} className="app-sidebar-brand" />
        <Suspense fallback={<NavLinks />}>
          <PlanNav />
        </Suspense>
      </aside>
      <SidebarBackdrop />

      <header className="app-header">
        <div className="app-header-inner">
          <SidebarToggle />
          <Logo href="/dashboard" height={24} className="app-header-brand" />
          <div className="app-header-actions">
            <FeedbackButton />
            <Suspense fallback={<span className="notification-bell-placeholder" aria-hidden="true" />}>
              <NotificationBell />
            </Suspense>
            <UserButton
              // Explicit: the default changed upstream; this keeps avatar + name + email
              size="default"
              align="end"
              additionalLinks={[
                { href: "/dashboard", label: "Dashboard" },
                { href: "/account/settings", label: "Scout settings" },
              ]}
            />
          </div>
        </div>
      </header>
      {/* Where "Skip to content" lands: right before the page's <main>, which streams in and out */}
      <div id="content" tabIndex={-1} />
    </>
  );
}
