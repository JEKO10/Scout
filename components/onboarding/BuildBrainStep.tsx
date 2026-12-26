"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useRef, useState, useTransition } from "react";

import { buildOnboardingBrainAction, type OnboardingMode } from "@/actions/onboarding";
import { LiveRegion } from "@/components/ui/LiveRegion";

export type BrainHighlights = {
  basis: "posts" | "onboarding";
  goal: string | null;
  topics: string[];
  audience: string[];
  tone: string[];
};

/**
 * Build the Scout Brain (one AI call), then show what Scout understood
 * before moving on. A Brain that already exists is shown, not rebuilt:
 * rebuilding is offered, and suggested only when the answers changed.
 */
export function BuildBrainStep({
  mode,
  sources,
  highlights,
  stale,
  nextHref,
  scratchHref,
}: {
  mode: OnboardingMode;
  /** What the brain will be built from, shown to the user */
  sources: string[];
  /** The saved Brain, if there is one */
  highlights: BrainHighlights | null;
  /** The answers or replies changed since the Brain was built */
  stale: boolean;
  nextHref: string;
  /** Where to go when the posts aren't enough to learn from */
  scratchHref: string;
}) {
  const router = useRouter();
  const [error, setError] = useState<{ message: string; tryScratch: boolean } | null>(null);
  const [built, setBuilt] = useState(false);
  const [pending, startTransition] = useTransition();
  const root = useRef<HTMLDivElement>(null);

  function build() {
    root.current?.focus();
    setError(null);
    startTransition(async () => {
      const result = await buildOnboardingBrainAction(mode);
      if (result.ok) {
        setBuilt(true);
        // Show the new Brain here (the server renders it), without the "changed" hint
        router.replace(`/onboarding?step=brain&mode=${mode}`);
        router.refresh();
      } else {
        setError({ message: result.message ?? "Something went wrong.", tryScratch: Boolean(result.tryScratch) });
      }
    });
  }

  const buildingLabel = (
    <>
      <span className="x-sync-spinner" aria-hidden="true" />
      Building… up to a minute
    </>
  );

  const errorMessage = error && (
    <p className="form-message" data-status="error" role="alert">
      {error.message}{" "}
      {error.tryScratch && (
        <Link href={scratchHref} className="text-link">
          Start from scratch instead
        </Link>
      )}
    </p>
  );

  // Day 85: around every state below, so building and "ready" are read out and focus has somewhere to stay
  const step = (content: ReactNode) => (
    <div ref={root} tabIndex={-1}>
      <LiveRegion>
        <span className="sr-only">
          {pending
            ? "Building your Scout Brain. This takes up to a minute."
            : built && !error
              ? highlights
                ? "Your Scout Brain is ready."
                : "Loading your Scout Brain."
              : null}
        </span>
      </LiveRegion>
      {content}
    </div>
  );

  if (built && !highlights) {
    return step(
      <div className="calibration" aria-busy="true">
        <p className="calibration-prompt">
          <span className="x-sync-spinner" aria-hidden="true" /> Your Scout Brain is ready. Loading it…
        </p>
      </div>,
    );
  }

  if (highlights && !(stale && !built)) {
    return step(
      <div className="calibration">
        <BrainSummary highlights={highlights} fresh={built} />
        <div className="calibration-actions">
          <Link href={nextHref} className="primary-button">
            Looks right, continue
          </Link>
          <button type="button" className="text-link calibration-skip" disabled={pending} onClick={build}>
            {pending ? buildingLabel : "Rebuild"}
          </button>
        </div>
        <p className="memory-note">You can edit any of this later in your Scout Brain.</p>
        {errorMessage}
      </div>,
    );
  }

  return step(
    <div className="calibration" aria-busy={pending}>
      {highlights && stale && (
        <p className="connect-result">You changed your answers. Rebuild so Scout uses them, or keep the current Brain.</p>
      )}
      <p className="calibration-prompt">Scout will learn from:</p>
      <ul className="brain-sources">
        {sources.map((source) => (
          <li key={source}>{source}</li>
        ))}
      </ul>
      <div className="calibration-actions">
        <button type="button" className="primary-button" disabled={pending} onClick={build}>
          {pending ? buildingLabel : highlights ? "Rebuild my Scout Brain" : "Build my Scout Brain"}
        </button>
        {highlights && !pending && (
          <Link href={nextHref} className="text-link calibration-skip">
            Keep the current one
          </Link>
        )}
      </div>
      {errorMessage}
    </div>,
  );
}

function BrainSummary({ highlights, fresh }: { highlights: BrainHighlights; fresh: boolean }) {
  const rows: { label: string; value: string[] }[] = [
    { label: "Your goal", value: highlights.goal ? [highlights.goal] : [] },
    { label: "Topics", value: highlights.topics },
    { label: "Audience", value: highlights.audience },
    { label: "Your voice", value: highlights.tone },
  ].filter((row) => row.value.length > 0);

  return (
    <section className="brain-summary" aria-labelledby="brain-summary-title">
      <p className="eyebrow" id="brain-summary-title">
        {fresh ? "Your Scout Brain is ready" : "What Scout understands"}
      </p>
      <dl>
        {rows.map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>
              {row.value.map((item) => (
                <span key={item} className="brain-chip">
                  {item}
                </span>
              ))}
            </dd>
          </div>
        ))}
      </dl>
      <p className="memory-note">
        {highlights.basis === "posts"
          ? "Learned from your X posts and your answers."
          : "Built from your answers. It gets sharper as you reply."}
      </p>
    </section>
  );
}
