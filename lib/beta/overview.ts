/**
 * Day 66: the private beta in numbers, from what Scout already stores. Pure:
 * db/queries/betaOverview.ts reads the rows. Never any text a tester wrote,
 * no email and no handle; a tester is the first characters of their profile ID.
 */
const DAY = 86_400_000;

export type TesterRow = {
  profileId: string;
  acceptedAt: Date;
  accessEnded: boolean;
  onboarded: boolean;
  hasBrain: boolean;
  watched: number;
  scansCompleted: number;
  scansFailed: number;
  scansEmpty: number;
  lastScanFailed: boolean;
  recommendations: number;
  recommendationsUsed: number;
  recommendationsDismissed: number;
  drafts: number;
  approved: number;
  declined: number;
  usedText: boolean;
  spentMicros: number;
  refused: number;
  /** UTC days (YYYY-MM-DD) with a signed-in visit */
  activeDays: string[];
};

export type Retention = { day: number; returned: number; eligible: number };

const utcDay = (at: Date) => at.toISOString().slice(0, 10);

/**
 * Of the testers whose day N is over, how many came back on it (day 0 is the
 * UTC day they accepted). Someone who joined yesterday isn't counted yet, so
 * a new tester never looks like a lost one.
 */
export function retention(testers: Pick<TesterRow, "acceptedAt" | "activeDays">[], now: Date, days = [1, 3, 7]): Retention[] {
  return days.map((day) => {
    const target = (t: Pick<TesterRow, "acceptedAt">) => utcDay(new Date(t.acceptedAt.getTime() + day * DAY));
    const eligible = testers.filter((t) => target(t) < utcDay(now));
    return { day, returned: eligible.filter((t) => t.activeDays.includes(target(t))).length, eligible: eligible.length };
  });
}

/** Where testers stand, each step counted on its own */
export function activation(testers: TesterRow[]) {
  const n = (is: (t: TesterRow) => boolean) => testers.filter(is).length;
  return [
    { label: "Accepted the invitation", count: testers.length },
    { label: "Finished onboarding", count: n((t) => t.onboarded) },
    { label: "Scout Brain created", count: n((t) => t.hasBrain) },
    { label: "First successful scan", count: n((t) => t.scansCompleted > 0) },
    { label: "First recommendation", count: n((t) => t.recommendations > 0) },
    { label: "First prepared draft", count: n((t) => t.drafts > 0) },
    { label: "First approved or copied text", count: n((t) => t.usedText) },
  ];
}

/** The first thing in a tester's way, or null when nothing is */
export function blockerOf(t: TesterRow): string | null {
  if (t.accessEnded) return "Access ended";
  if (!t.onboarded) return "Onboarding not finished";
  if (!t.hasBrain) return "No Scout Brain";
  if (t.watched === 0) return "Watchlist is empty";
  if (t.lastScanFailed) return "Last scan failed";
  if (t.scansCompleted === 0) return "Never scanned";
  if (t.refused > 0) return "Reached the monthly allowance";
  if (t.recommendations === 0) return "No recommendations found";
  if (!t.usedText) return "Nothing approved or copied yet";
  return null;
}

export function commonBlockers(testers: TesterRow[]): { blocker: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const t of testers) {
    const blocker = blockerOf(t);
    if (blocker) counts.set(blocker, (counts.get(blocker) ?? 0) + 1);
  }
  return [...counts].map(([blocker, count]) => ({ blocker, count })).sort((a, b) => b.count - a.count);
}

export function totals(testers: TesterRow[]) {
  const sum = (pick: (t: TesterRow) => number) => testers.reduce((n, t) => n + pick(t), 0);
  return {
    scansCompleted: sum((t) => t.scansCompleted),
    scansFailed: sum((t) => t.scansFailed),
    scansEmpty: sum((t) => t.scansEmpty),
    recommendations: sum((t) => t.recommendations),
    used: sum((t) => t.recommendationsUsed),
    dismissed: sum((t) => t.recommendationsDismissed),
    approved: sum((t) => t.approved),
    declined: sum((t) => t.declined),
    spentUsd: sum((t) => t.spentMicros) / 1_000_000,
    refused: testers.filter((t) => t.refused > 0).length,
  };
}

/** "3 of 4", with a percentage only once there are enough people for one to mean something */
export function ofText(part: number, whole: number): string {
  if (whole === 0) return "–";
  return whole >= 10 ? `${part} of ${whole} (${Math.round((part / whole) * 100)}%)` : `${part} of ${whole}`;
}
