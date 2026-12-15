import Link from "next/link";

import type { TrendAction, TrendEvidence as Evidence } from "@/lib/trends/lifecycle";

/** Day 59: what Scout stored vs what Scout concludes, kept apart (as on opportunity cards) */
export function TrendEvidence({ evidence }: { evidence: Evidence }) {
  return (
    <section className="opportunity-evidence" aria-label="Evidence">
      <p>
        <span>Facts:</span> {evidence.observed.join(" · ")}
      </p>
      <p>
        <span>Scout&apos;s read:</span> {evidence.assessed.join(" · ")}
      </p>
    </section>
  );
}

/** Day 59: one next step; it opens an existing flow, it never acts for the user */
export function TrendNextStep({ action }: { action: TrendAction }) {
  return (
    <div className="trend-next" data-kind={action.kind}>
      <p className="trend-action">
        <strong>{action.title}:</strong> {action.text}
      </p>
      {action.href && action.cta && (
        <Link href={action.href} className={action.kind === "monitor" ? "text-link" : "secondary-button"}>
          {action.cta}
        </Link>
      )}
      {action.budgetNote && <p className="memory-note">{action.budgetNote}</p>}
      {action.video && (
        <p className="memory-note">
          <strong>Video idea:</strong> {action.video}
        </p>
      )}
    </div>
  );
}
