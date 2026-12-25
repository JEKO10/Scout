// Day 70: an offline eval of style learning. A synthetic user makes decisions
// on synthetic drafts; the harness turns each into the same stored facts the
// Inbox writes, runs the real learning over them, and scores what was learned
// against what the user really does. No AI, no X, no database, no clock.
// It measures learning only: whether a model then follows the learned lines
// needs a real-model run, which is a separate, paid decision of the owner.

import { type InboxSignal, learnPreferences } from "@/lib/inbox/learning";
import { approvalFacts, declineTraits } from "@/lib/inbox/style";
import type { DeclineReason } from "@/lib/inbox/types";

export type StyleDecision =
  /** `aiEdit`: a version the user took from Scout's AI before their own changes */
  | { action: "approve"; draft: string; aiEdit?: string; final: string }
  | { action: "decline"; draft: string; reason: DeclineReason | null };

export type StyleCase = {
  name: string;
  /** Oldest first; one a day */
  decisions: StyleDecision[];
  /** Writing conclusions this user's behavior supports ("inbox:style:removed_emoji") */
  expected: string[];
  /** Later edits by the same user, not learned from */
  heldOut: { draft: string; final: string }[];
};

export type StyleResult = {
  name: string;
  learned: string[];
  missed: string[];
  /** Learned without being this user's habit */
  wrong: string[];
  /** Decisions needed until everything expected was learned; null: never */
  learnedAfter: number | null;
  /** Held-out style changes the learned lines would have told the writer to make */
  heldOut: { foreseen: number; changes: number; /** Learned lines against what the user left as it was */ against: number };
};

const DAY = 86_400_000;
const END = new Date("2026-12-01T12:00:00Z");
const PREFIX = "inbox:style:";

function toSignal(decision: StyleDecision, at: Date, style: boolean): InboxSignal {
  const base = { kind: "decision" as const, itemType: "post", topic: null, goal: null, at };
  if (decision.action === "decline") {
    return { ...base, decision: "declined", reason: decision.reason, originalLength: null, finalLength: null, traits: declineTraits(decision.draft) };
  }
  // Day 50 compares with the first draft, whoever changed it since
  const scoutText = (style ? decision.aiEdit : null) ?? decision.draft;
  return { ...base, decision: "approved", reason: null, originalLength: scoutText.length, finalLength: decision.final.length, ...approvalFacts(scoutText, decision.final) };
}

/** The writing conclusions after these decisions, the last one made at END */
function learnedKeys(decisions: StyleDecision[], style: boolean): string[] {
  const signals = decisions.map((decision, i) => toSignal(decision, new Date(END.getTime() - (decisions.length - 1 - i) * DAY), style));
  return learnPreferences(signals, { now: END, style })
    .items.filter((item) => item.kind === "writing")
    .map((item) => item.key);
}

/** `style: false` scores the Day 50 rules on the same decisions, as the baseline */
export function evaluateStyle(testCase: StyleCase, { style }: { style: boolean }): StyleResult {
  const { decisions, expected } = testCase;
  const learned = learnedKeys(decisions, style);
  let learnedAfter: number | null = null;
  for (let n = 1; expected.length > 0 && learnedAfter === null && n <= decisions.length; n++) {
    const soFar = learnedKeys(decisions.slice(0, n), style);
    if (expected.every((key) => soFar.includes(key))) learnedAfter = n;
  }
  const heldOut = { foreseen: 0, changes: 0, against: 0 };
  for (const { draft, final } of testCase.heldOut) {
    const { patterns, kept } = approvalFacts(draft, final);
    // Length has its own conclusions; here only what the text looks like
    const changes = patterns.filter((name) => name !== "shortened" && name !== "lengthened");
    heldOut.changes += changes.length;
    heldOut.foreseen += changes.filter((name) => learned.includes(PREFIX + name)).length;
    heldOut.against += kept.filter((name) => learned.includes(PREFIX + name)).length;
  }
  return {
    name: testCase.name,
    learned,
    missed: expected.filter((key) => !learned.includes(key)),
    wrong: learned.filter((key) => !expected.includes(key)),
    learnedAfter,
    heldOut,
  };
}

export type StyleScore = { /** Of what was learned, how much is right */ precision: number; /** Of the real habits, how many were learned */ recall: number; foreseen: number };

const share = (part: number, whole: number) => (whole === 0 ? 1 : part / whole);

export function scoreStyle(results: StyleResult[]): StyleScore {
  const sum = (value: (result: StyleResult) => number) => results.reduce((total, result) => total + value(result), 0);
  const learned = sum((r) => r.learned.length);
  const right = learned - sum((r) => r.wrong.length);
  return {
    precision: share(right, learned),
    recall: share(right, right + sum((r) => r.missed.length)),
    foreseen: share(sum((r) => r.heldOut.foreseen), sum((r) => r.heldOut.changes)),
  };
}

/** One line per user, for the test output */
export function formatStyleResult(result: StyleResult): string {
  const short = (keys: string[]) => keys.map((key) => key.replace(/^inbox:(style:)?/, "")).join(", ") || "nothing";
  return [
    `${result.name}: learned ${short(result.learned)}`,
    result.missed.length ? `missed ${short(result.missed)}` : null,
    result.wrong.length ? `WRONG ${short(result.wrong)}` : null,
    result.learnedAfter ? `after ${result.learnedAfter} decisions` : null,
    `held out ${result.heldOut.foreseen}/${result.heldOut.changes}`,
  ]
    .filter(Boolean)
    .join("; ");
}
