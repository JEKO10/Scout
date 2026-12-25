"use client";

import { useEffect, useRef, useState, useTransition } from "react";

import { selfCheckDraftAction } from "@/actions/quality";
import type { QualityIssue, SelfCheckFinding } from "@/lib/quality/checks";

import { useDraftCheckSwitches } from "./DraftChecksSwitch";

const PAUSE_MS = 700;

type Props = {
  /** The Home key of the draft: "draft:<id>" or "opportunity:<id>" */
  itemKey: string;
  /** The text on screen, one per post */
  texts: string[];
  /** The editor already shows the length and what's over it */
  lengthShown?: boolean;
};

/**
 * Day 69: what the Content Quality Gate found in the text on screen. Asked
 * once the draft is visible and typing pauses; shown only for the exact text
 * it was found in. A failed check says nothing: it never gets in the way.
 */
export function DraftChecks(props: Props) {
  const { gate, ai } = useDraftCheckSwitches();
  return gate ? <Checks {...props} ai={ai} /> : null;
}

function Checks({ itemKey, texts, lengthShown = false, ai }: Props & { ai: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [result, setResult] = useState<{ body: string; issues: QualityIssue[] } | null>(null);
  const [second, setSecond] = useState<{ body: string; findings: SelfCheckFinding[]; error: string | null } | null>(null);
  const [asking, startAsking] = useTransition();
  // The request itself, so an answer can be matched to the text it is about
  const body = JSON.stringify({ key: itemKey, texts });
  const written = texts.some((text) => text.trim());

  // A long feed doesn't check every draft at once
  useEffect(() => {
    const element = box.current;
    if (!element || visible) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible || !written) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        // "manual": signed out meanwhile is a redirect, not an answer
        const response = await fetch("/api/draft-checks", { method: "POST", body, headers: { "Content-Type": "application/json" }, redirect: "manual", signal: controller.signal });
        if (!response.ok) return;
        const { issues } = (await response.json()) as { issues: QualityIssue[] };
        setResult({ body, issues });
      } catch {
        // Aborted by the next edit, or offline
      }
    }, PAUSE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [visible, written, body]);

  const issues = result?.body === body ? result.issues.filter((issue) => !(lengthShown && issue.code === "too_long")) : [];
  const answer = second?.body === body ? second : null;

  function ask() {
    startAsking(async () => {
      // Offline or a new deploy: a message here, never the page's error screen over the editor
      const checked = await selfCheckDraftAction(itemKey, texts).catch(() => ({ ok: false as const, message: "Couldn't check it this time. Try again." }));
      setSecond({ body, findings: checked.ok ? checked.findings : [], error: checked.ok ? null : checked.message });
    });
  }

  return (
    <div ref={box} className="draft-checks" aria-live="polite">
      {issues.length > 0 && (
        <>
          <p className="draft-checks-title">Before you post</p>
          <ul>
            {issues.map((issue) => (
              <li key={issue.message} data-severity={issue.severity}>
                {issue.message}
              </li>
            ))}
          </ul>
        </>
      )}
      {ai && written && (
        <button type="button" className="text-link" disabled={asking} onClick={ask} title="Uses your monthly writing budget">
          {asking ? "Checking…" : "Check with AI"}
        </button>
      )}
      {answer?.error && <p>{answer.error}</p>}
      {answer && !answer.error && answer.findings.length === 0 && <p>The AI check found nothing to change.</p>}
      {answer && answer.findings.length > 0 && (
        <ul>
          {answer.findings.map((finding) => (
            <li key={`${finding.quote}${finding.note}`}>
              “{finding.quote}”: {finding.note}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
