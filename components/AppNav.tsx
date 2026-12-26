"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

// 24×24 stroke icons (drawn in the style of the design's line icons)
const icons: Record<string, ReactNode> = {
  home: <path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />,
  target: (
    <>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="5" />
      <circle cx="12" cy="12" r="1" />
    </>
  ),
  chat: <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />,
  eye: (
    <>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  compass: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m15.5 8.5-2 5-5 2 2-5z" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20a6.5 6.5 0 0 1 13 0" />
      <path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14a6.5 6.5 0 0 1 3.5 6" />
    </>
  ),
  trend: <path d="m3 17 6-6 4 4 8-8M15 7h6v6" />,
  route: (
    <>
      <circle cx="6" cy="19" r="2" />
      <circle cx="18" cy="5" r="2" />
      <path d="M8 19h8.5a3.5 3.5 0 0 0 0-7h-9a3.5 3.5 0 0 1 0-7H16" />
    </>
  ),
  pen: <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16zM13.5 6.5l4 4" />,
  calendar: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M3 10h18M8 3v4M16 3v4" />
    </>
  ),
  chart: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  flag: <path d="M5 21V4M5 4h12l-2.5 4.5L17 13H5" />,
  bolt: <path d="M13 3 5 14h6l-1 7 8-11h-6z" />,
  brain: <path d="M12 5a3 3 0 0 0-5.6-1.5A3 3 0 0 0 4 8a3 3 0 0 0 0 6 3 3 0 0 0 3 4 3 3 0 0 0 5 1zM12 5a3 3 0 0 1 5.6-1.5A3 3 0 0 1 20 8a3 3 0 0 1 0 6 3 3 0 0 1-3 4 3 3 0 0 1-5 1zM12 5v14" />,
  check: <path d="M9 11l3 3 8-8M20 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />,
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </>
  ),
};

// Day 38: four places for everyday work; every other module stays one tap
// away under "Explore tools" (all routes unchanged)
const primary = [
  { href: "/dashboard", label: "Home", icon: "home" },
  // Day 66: what a new beta tester needs first
  { href: "/opportunities", label: "Opportunities", icon: "target" },
  { href: "/watchlist", label: "Watchlist", icon: "eye" },
  { href: "/studio", label: "Content Studio", icon: "pen" },
];

const explore = [
  // Day 52: approval-first growth plans
  { href: "/autopilot", label: "Autopilot", icon: "route" },
  { href: "/growth", label: "Growth", icon: "chart" },
  { href: "/review", label: "Weekly review", icon: "check", review: true },
  { href: "/activity", label: "Activity", icon: "chat" },
  { href: "/discovery", label: "Discovery", icon: "compass" },
  { href: "/leads", label: "Lead Scout", icon: "user", leads: true },
  { href: "/crm", label: "CRM", icon: "users", leads: true },
  { href: "/trends", label: "Trend Scout", icon: "trend" },
  { href: "/calendar", label: "Calendar", icon: "calendar" },
  { href: "/strategy", label: "Growth Strategy", icon: "flag" },
  { href: "/competitors", label: "Competitors", icon: "eye", competitors: true },
  { href: "/automations", label: "Automations", icon: "bolt" },
  { href: "/memory", label: "Memory", icon: "brain" },
  // Day 47.1: a development tool, shown only to plans that include it (Internal)
  { href: "/eval", label: "Brain eval", icon: "check", internalOnly: true },
];

/** Sidebar navigation with the current section highlighted. */
type Shown = {
  showInternal?: boolean;
  /** Day 65: only while the feature is on (the page itself refuses too) */
  showCompetitors?: boolean;
  /** Day 66b1: Lead Scout and CRM, the same way */
  showLeads?: boolean;
  /** Day 73: the weekly review, the same way */
  showReview?: boolean;
};

export function AppNav(shown: Shown) {
  return <NavLinks pathname={usePathname()} {...shown} />;
}

/**
 * The same links without the highlight: the Suspense fallback on dynamic
 * routes (e.g. /opportunities/[id]), where the pathname is only known at request time.
 */
export function NavLinks({ pathname, showInternal = false, showCompetitors = false, showLeads = false, showReview = false }: { pathname?: string } & Shown) {
  const tools = explore.filter(
    (item) =>
      (showInternal || !("internalOnly" in item)) &&
      (showCompetitors || !("competitors" in item)) &&
      (showLeads || !("leads" in item)) &&
      (showReview || !("review" in item)),
  );
  const link = (item: { href: string; label: string; icon: string }) => (
    <Link
      key={item.href}
      href={item.href}
      className="app-nav-link"
      data-active={pathname?.startsWith(item.href) || undefined}
      // Day 85: "page" on the page itself, "true" on one inside its section (a draft, an opportunity)
      aria-current={pathname === item.href ? "page" : pathname?.startsWith(item.href) || undefined}
      // Closes the mobile drawer (see SidebarToggle)
      onClick={() => document.body.removeAttribute("data-nav-open")}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {icons[item.icon]}
      </svg>
      {item.label}
    </Link>
  );

  return (
    <nav className="app-nav" aria-label="Primary navigation">
      <div className="app-nav-group">{primary.map(link)}</div>
      {/* Open while one of its pages is showing */}
      <details className="app-nav-group app-nav-explore" open={tools.some((item) => pathname?.startsWith(item.href)) || undefined}>
        <summary className="app-nav-label">Explore tools</summary>
        {tools.map(link)}
      </details>
      <div className="app-nav-group app-nav-bottom">
        {link({ href: "/account/settings", label: "Settings", icon: "settings" })}
      </div>
    </nav>
  );
}
