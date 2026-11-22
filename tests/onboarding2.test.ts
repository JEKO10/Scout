// Day 42 onboarding 2.0: progress stages, no redundant Brain rebuilds,
// honest first-value copy, read-only X connect, and styles that exist.
// Pure and source checks only: no database, X or OpenAI.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  afterAnswersHref,
  answersChanged,
  brainHighlights,
  firstNextAction,
  ONBOARDING_STAGES,
  ONBOARDING_STEPS,
  stageOf,
} from "@/lib/onboarding/progress";
import { safeReturnPath } from "@/lib/x/publishing";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

test("progress: five stages, every step but welcome maps to one, in order", () => {
  assert.deepEqual([...ONBOARDING_STAGES], ["Connect X", "Your goals", "Scout Brain", "Accounts", "First results"]);
  for (const mode of ["posts", "scratch"] as const) {
    const stages = ONBOARDING_STEPS[mode].map(stageOf);
    assert.equal(stages[0], null, "welcome has no stage");
    const rest = stages.slice(1) as number[];
    rest.forEach((stage, i) => {
      assert.ok(stage >= 0 && stage < ONBOARDING_STAGES.length);
      if (i > 0) assert.ok(stage >= rest[i - 1], `${mode}: stages never go backwards`);
    });
    assert.equal(rest.at(-1), ONBOARDING_STAGES.length - 1);
  }
  assert.equal(stageOf("voice"), stageOf("brain"), "calibration counts as part of the Brain");
});

const answers = {
  occupation: "Founder",
  targetAudience: "Indie hackers",
  primaryGoal: "Grow my audience",
  knownFor: null,
  topics: "AI, SaaS",
  avoidTopics: null,
  voiceDescription: "Direct and practical",
  bio: null,
};

test("answers: unchanged answers keep the Brain (no second AI call), changed ones offer a rebuild", () => {
  assert.equal(answersChanged(answers, { ...answers }), false);
  assert.equal(answersChanged(answers, { ...answers, occupation: "  Founder " }), false, "whitespace only");
  assert.equal(answersChanged(answers, { ...answers, avoidTopics: "" }), false, "empty equals none");
  assert.equal(answersChanged(answers, { ...answers, topics: "AI, SaaS, Design" }), true);

  assert.equal(afterAnswersHref("posts", { changed: false, hasBrain: true }), "/onboarding?step=brain&mode=posts");
  assert.equal(afterAnswersHref("scratch", { changed: false, hasBrain: true }), "/onboarding?step=voice&mode=scratch");
  assert.equal(afterAnswersHref("posts", { changed: true, hasBrain: true }), "/onboarding?step=brain&mode=posts&changed=1");
  assert.equal(afterAnswersHref("posts", { changed: true, hasBrain: false }), "/onboarding?step=brain&mode=posts", "nothing to rebuild yet");

  const action = read("actions/onboarding.ts");
  assert.match(action, /afterAnswersHref\(/, "the answers action uses the shared rule");
});

test("Brain step: an existing Brain is shown, and rebuilt only on a click", () => {
  const step = read("components/onboarding/BuildBrainStep.tsx");
  assert.doesNotMatch(step, /useEffect/, "no automatic build on render");
  assert.equal(step.match(/buildOnboardingBrainAction\(/g)?.length, 1, "one call site, inside the click handler");
  assert.match(step, /onClick=\{build\}/);
});

test("Brain highlights: real items only, de-duplicated and capped, never padded", () => {
  const item = (label: string) => ({ label });
  const highlights = brainHighlights({
    basis: "onboarding",
    interests: { topics: ["AI", "ai", "SaaS", "Design", "Growth", "Product", "Startups", "Marketing"].map(item) },
    goals: { primaryGoal: "  ", targetAudience: [item("Founders"), item("Indie hackers, solo"), item("PMs"), item("VCs")] },
    voice: { tone: [] },
  });
  assert.equal(highlights.goal, null, "a blank goal isn't shown");
  assert.deepEqual(highlights.topics, ["AI", "SaaS", "Design", "Growth", "Product", "Startups"]);
  assert.deepEqual(highlights.audience, ["Founders", "Indie hackers, solo", "PMs"]);
  assert.deepEqual(highlights.tone, [], "no invented tone");
});

test("first value: the next action follows what the scan really did", () => {
  assert.equal(firstNextAction({ kind: "completed", opportunities: 2 }).title, "Reply to your best match");
  assert.equal(firstNextAction({ kind: "completed", opportunities: 0 }).title, "Let Scout keep watching");
  assert.equal(firstNextAction({ kind: "ready" }).title, "Run your first scan");
  assert.equal(firstNextAction({ kind: "running" }).title, "Wait for the scan");
  assert.equal(firstNextAction({ kind: "failed" }).title, "Go to Home");

  const page = read("app/onboarding/page.tsx");
  assert.match(page, /firstNextAction\(/);
  assert.match(page, /resolveScoutBrain\(profile\)/, "what Scout learned comes from the saved Brain");
});

test("connect X: read-only OAuth that returns to onboarding, never publishing", () => {
  const connect = read("components/onboarding/ConnectXStep.tsx");
  assert.match(connect, /\/api\/x\/oauth\/start\?return=%2Fonboarding"/);
  assert.doesNotMatch(connect, /publish=1/);
  assert.match(connect, /oauth\.available &&/, "the button only when X sign-in is configured");
  assert.match(read("app/onboarding/page.tsx"), /getXConnectionOverview\(profile\)/);

  assert.equal(safeReturnPath("/onboarding"), "/onboarding");
  assert.equal(safeReturnPath("/onboarding?step=scan"), null);
  assert.equal(safeReturnPath("/onboardingx"), null);
  assert.equal(safeReturnPath("//onboarding"), null);
  assert.equal(safeReturnPath("https://evil.example/onboarding"), null);
});

test("styles: every class onboarding uses has a rule (Day 42 found the form unstyled)", () => {
  const css = read("app/globals.css");
  const files = [
    "app/onboarding/page.tsx",
    ...readdirSync(join(process.cwd(), "components/onboarding")).map((f) => `components/onboarding/${f}`),
  ];
  // Utility classes come from Tailwind; text-link etc. are styled globally
  const tailwind = new Set(["sr-only"]);
  const missing: string[] = [];
  for (const file of files) {
    for (const [, value] of read(file).matchAll(/className="([^"]+)"/g)) {
      for (const cls of value.split(/\s+/)) {
        if (!tailwind.has(cls) && !new RegExp(`\\.${cls}(?![\\w-])`).test(css)) missing.push(`${file}: ${cls}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test("mobile: the progress bar collapses to 'Step x of y' and buttons are full-width", () => {
  const css = read("app/globals.css");
  const mobile = css.slice(css.indexOf("/* Onboarding 2.0"));
  assert.match(mobile, /\.onboarding-progress-count \{\s*display: block;/);
  assert.match(mobile, /\.onboarding-shell \.calibration-actions \.primary-button[\s\S]*?width: 100%;/);
  assert.match(read("app/onboarding/page.tsx"), /aria-current=\{index === stage \? "step" : undefined\}/);
});
