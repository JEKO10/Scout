// Day 84: what beta testers are told (docs/beta) stays true to the code. No
// database: only files and the plan limits are read.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { PLANS } from "@/lib/billing/plans";
import { monthlyCapacity } from "@/lib/billing/pricing";
import { SCOUT_TEST_LIMITS } from "@/lib/scout/testLimits";

const doc = (name: string) => readFileSync(join("docs", "beta", name), "utf8");
const starter = PLANS.starter;

/** The words on Scout's screens: every component, page and wording module */
const screens = ["app", "components", "lib"]
  .flatMap((dir) => readdirSync(dir, { recursive: true, encoding: "utf8" }).map((file) => join(dir, file)))
  .filter((file) => /\.tsx?$/.test(file))
  .map((file) => readFileSync(file, "utf8"))
  .join("\n");

test("every screen label the guide puts in bold is on a screen", () => {
  const labels = [...doc("guide.md").matchAll(/\*\*(.+?)\*\*/g)].map(([, label]) => label.replace(/\.$/, ""));
  assert.ok(labels.length > 20, "the guide names its labels in bold");
  // As text between tags, or as a quoted string: a word in a comment isn't a label
  const shown = (label: string) => {
    const text = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(["'>}]|^)\\s*${text}\\.?\\s*(["'<{]|$)`, "m").test(screens);
  };
  assert.deepEqual(labels.filter((label) => !shown(label)), []);
});

test("the limits testers read are the Starter plan's", () => {
  const { limits, autoScan } = starter;
  const guide = doc("guide.md");
  const known = doc("known-limitations.md");
  assert.ok(guide.includes(`scans up to ${limits.maxActiveWatchlist} at a time`));
  assert.ok(guide.includes(`You have ${limits.maxBrainBuildsPerMonth} builds a month`));
  assert.ok(guide.includes(`You can have ${limits.maxDiscoveryTopics} active`));
  assert.ok(guide.includes(`every ${autoScan.intervalsMinutes.map((m) => m / 60).join(" or ")} hours`));
  assert.ok(known.includes(`${limits.maxActiveWatchlist} active accounts and ${limits.maxDiscoveryTopics} active topics`));
  const { scoredPosts, replies } = monthlyCapacity(limits);
  assert.ok(known.includes(`Roughly ${Math.floor(scoredPosts / 10) * 10} posts scored and ${replies} rounds`));
  // "Scans read posts, not replies" and "Automatic scans run one at a time" hold while SCOUT_TEST_MODE is on (only the scheduler reads the second)
  assert.equal(SCOUT_TEST_LIMITS.fetchReplies, false);
  assert.equal(SCOUT_TEST_LIMITS.maxConcurrentScans, 1);
});

test("what is off is named only in the limitations", () => {
  const off = /lead scout|\bCRM\b|competitor|instagram|suggest openings|rework it|write the script|publish now|founding/i;
  for (const name of ["invitation.md", "guide.md", "check-ins.md", "feedback-form.md"]) assert.doesNotMatch(doc(name), off, name);
  const known = doc("known-limitations.md");
  for (const what of ["Posting to X", "Lead Scout", "CRM", "Comparing yourself", "trend history", "Buying a plan", "Instagram"]) {
    assert.ok(known.includes(what), what);
  }
});

test("the feedback form has five to seven questions, and check-ins cover days 1, 3 and 7", () => {
  const questions = [...doc("feedback-form.md").matchAll(/^> \d+\. /gm)].length;
  assert.ok(questions >= 5 && questions <= 7, String(questions));
  for (const day of [1, 3, 7]) assert.match(doc("check-ins.md"), new RegExp(`^## Day ${day}$`, "m"));
});

test("everything in brackets is explained to the owner, and no address or link is filled in", () => {
  const readme = doc("README.md");
  for (const name of readdirSync(join("docs", "beta"))) {
    const text = doc(name);
    for (const [mark] of text.matchAll(/\[[A-Z][A-Z ]+\]/g)) assert.ok(readme.includes(mark), `${name}: ${mark}`);
    assert.doesNotMatch(text, /https?:\/\/|[\w.]+@[\w-]+\.\w/, name);
  }
});
