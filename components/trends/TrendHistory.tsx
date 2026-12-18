import { formatRelative } from "@/lib/format";
import { HISTORY_NOTE, HISTORY_STATE_LABEL, type HistoryDay, type TrendHistory as History } from "@/lib/trends/history";

const dayLabel = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });
const fmt = (day: string) => dayLabel.format(new Date(`${day}T12:00:00Z`));

const WIDTH = 300;
const HEIGHT = 64;

function describe(day: HistoryDay): string {
  const posts = day.posts === null ? "" : `: ${day.posts} ${day.posts === 1 ? "post" : "posts"}`;
  const notes = [day.partial && "some scans failed or stopped early", day.provisional && "today, still changing"].filter(Boolean).join("; ");
  return `${fmt(day.day)} · ${HISTORY_STATE_LABEL[day.state]}${posts}${notes ? ` (${notes})` : ""}`;
}

/**
 * Day 62.5: the trend's last 30 days. Bars only where a count is known; a
 * day without a scan is drawn as a gap (a dashed tick), never as zero.
 */
export function TrendHistory({ history }: { history: History | null }) {
  if (history === null) return null;
  const shown = history.days.filter((day) => day.state !== "before_start");
  if (shown.length === 0) {
    return <p className="memory-note">History starts with your first scan: Scout records each trend once a day from then on.</p>;
  }
  const max = Math.max(1, ...shown.map((day) => day.posts ?? 0));
  const slot = WIDTH / history.days.length;
  const month = history.views.find((view) => view.days === 30)!;
  const fortnight = history.views.find((view) => view.days === 14)!;

  return (
    <figure className="trend-history" aria-label="Daily history of this trend">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT + 2}`} role="img" aria-label={shown.map(describe).join("; ")} preserveAspectRatio="none">
        {history.days.map((day, i) => {
          const x = i * slot + slot * 0.15;
          const w = slot * 0.7;
          if (day.state === "before_start") return null;
          if (day.posts !== null) {
            const h = day.posts === 0 ? 1.5 : Math.max(3, (day.posts / max) * HEIGHT);
            return (
              <rect key={day.day} x={x} y={HEIGHT - h} width={w} height={h} rx={1} data-state={day.state} data-partial={day.partial || undefined} data-provisional={day.provisional || undefined}>
                <title>{describe(day)}</title>
              </rect>
            );
          }
          return (
            <line key={day.day} x1={x + w / 2} x2={x + w / 2} y1={HEIGHT - 10} y2={HEIGHT} data-state={day.state}>
              <title>{describe(day)}</title>
            </line>
          );
        })}
        <line x1={0} x2={WIDTH} y1={HEIGHT + 0.5} y2={HEIGHT + 0.5} className="trend-history-axis" />
      </svg>
      <figcaption>
        <span>
          {fmt(shown[0].day)}–{fmt(shown.at(-1)!.day)}: {month.scannedDays} of {month.collectedDays} days scanned
          {month.gapDays > 0 && `, ${month.gapDays} without a usable scan (dashed)`}
          {month.peak && ` · busiest ${fmt(month.peak.day)} (${month.peak.posts})`}
        </span>
        <span>
          {history.latestAt ? `Last recorded ${formatRelative(history.latestAt)}` : "Not recorded yet: the next scan records it"}
          {!fortnight.available && ` · Scout has collected for ${fortnight.collectedDays} ${fortnight.collectedDays === 1 ? "day" : "days"} so far`}
        </span>
      </figcaption>
      <p className="memory-note">
        {history.note}
        {history.methodChanged && " Scout's detection changed within this range, so days before and after aren't directly comparable."} {HISTORY_NOTE}
      </p>
    </figure>
  );
}
