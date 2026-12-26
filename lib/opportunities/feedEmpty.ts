// Day 68: why the opportunity feed is empty and what to do about it, from
// stored state only. Pure: no I/O.

/** Why the newest scan's posts weren't scored, or null when they were (or there were none) */
export function unscoredReason(scoring: { scored: number; unscored: number; skippedReason?: string } | null | undefined): string | null {
  // Day 79: with nothing left to score, a skipped scoring isn't why the feed is empty
  if (!scoring || scoring.scored > 0 || scoring.unscored === 0) return null;
  return scoring.skippedReason ?? "Scoring didn't finish. The next scan tries these posts again.";
}

export type FeedEmptyInput = {
  filter: "all" | "new" | "saved" | "high" | "replied";
  hasWatchlist: boolean;
  /** The newest scan, or null when there was none; notScored from unscoredReason */
  lastScan: { status: "pending" | "running" | "completed" | "failed"; analyzed: number; notScored?: string | null } | null;
  /** The score a post needs with this filter */
  threshold: number;
};

export type EmptyCopy = { title: string; description: string; action?: { href: string; label: string } };

export function feedEmptyCopy({ filter, hasWatchlist, lastScan, threshold }: FeedEmptyInput): EmptyCopy {
  // The user's own lists: empty because of what they did, not because of a scan
  if (filter === "saved") {
    return {
      title: "Nothing saved",
      description: "Save an opportunity to come back to it later.",
      action: { href: "/opportunities", label: "See new opportunities" },
    };
  }
  if (filter === "replied") {
    return {
      title: "No replies marked as posted",
      description: "Open a reply on X from an opportunity, then mark it as posted in Activity. It shows up here.",
      action: { href: "/activity", label: "Open Activity" },
    };
  }
  if (!hasWatchlist) {
    return {
      title: "Scout isn't watching anyone yet",
      description: "Add the accounts whose conversations you want to join, then run Scout.",
      action: { href: "/watchlist", label: "Build your watchlist" },
    };
  }
  if (!lastScan) {
    return {
      title: "No scans yet",
      description: "Use Run Scout above to scan your watchlist for conversations worth joining. It usually takes under a minute.",
    };
  }
  if (lastScan.status === "pending" || lastScan.status === "running") {
    return { title: "Scout is scanning", description: "Matches appear here when the scan finishes. Refresh this page in a moment." };
  }
  if (lastScan.status === "failed") {
    return {
      title: "The last scan didn't finish",
      description: "Use Run Scout above to try again.",
      action: { href: "/watchlist", label: "See recent scans" },
    };
  }
  if (lastScan.notScored) {
    return {
      title: "The last scan's posts aren't scored yet",
      description: lastScan.notScored,
      action: { href: "/watchlist", label: "See recent scans" },
    };
  }
  // Honest by design: Scout never pads the feed with weak matches
  return {
    title: "No strong opportunities right now.",
    description:
      lastScan.analyzed > 0
        ? `Scout analyzed ${lastScan.analyzed} ${lastScan.analyzed === 1 ? "post" : "posts"} in the last scan. Nothing that scored ${threshold}+ is waiting here. For more matches, choose "More" in settings.`
        : "The last scan found no new posts to analyze. Run Scout again later, or add accounts that post more often.",
    action: { href: "/watchlist", label: "Review your watchlist" },
  };
}
