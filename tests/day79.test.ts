// Day 79 leftovers sweep: what earlier reports left open and code can fix. A
// brief never rests on a deleted trend, nothing advertises Lead Scout while it
// is off, /pricing doesn't sell to someone who can't get in, three recent
// approvals are enough to learn from, questions state no facts, and an undo
// and an approval for publishing at the same moment can't both win. OpenAI
// and X are mocked. How the pages look isn't covered here.
import "./setup/env";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { inArray } from "drizzle-orm";

import db from "@/db";
import { getDraft, updateDraft } from "@/db/queries/content";
import { getDecision, lastAcceptedText } from "@/db/queries/inbox";
import { getActivePublicationForDraft, insertPublication } from "@/db/queries/publications";
import * as s from "@/db/schema";
import { researchBrief, visibleBrief } from "@/lib/autopilot/tasks";
import { buildTeam, type TeamEvidence, type TeamStep } from "@/lib/autopilot/team";
import { goalDetail, templateFlow } from "@/lib/autopilot/types";
import { opensWith } from "@/lib/content/hooks";
import { type BackupStore, keepOffered, readBackup, writeBackup } from "@/lib/drafts/localBackup";
import { type InboxSignal, learnPreferences } from "@/lib/inbox/learning";
import { unscoredReason } from "@/lib/opportunities/feedEmpty";
import { checkQuality, statedIn } from "@/lib/quality/checks";
import { loadAutopilot } from "@/services/autopilot/autopilot";
import { enterScout, mayEnter } from "@/services/beta/access";
import { grantAccess } from "@/services/beta/grants";
import { saveDraftEdits } from "@/services/content/studio";
import { actOnItem, undoDecisions } from "@/services/inbox/inbox";
import { refreshLearning } from "@/services/learning/refreshLearning";
import { learnedForSettings } from "@/services/personalization/settings";
import { approveForPublishing } from "@/services/x/publishing";

import { cleanup, getProfile, newProfile, rememberXUsage, trackProfile } from "./helpers/db";
import { customerDiscoveryUser, draft, opportunity } from "./helpers/fixtures";
import { installMocks } from "./helpers/mocks";

const REGISTRATION = "NEXT_PUBLIC_REGISTRATION_OPEN";
const saved = { [REGISTRATION]: process.env[REGISTRATION], LEAD_SCOUT_ENABLED: process.env.LEAD_SCOUT_ENABLED };
const people: string[] = [];

before(async () => {
  installMocks();
  await rememberXUsage();
});
beforeEach(() => {
  process.env.INBOX_SPEED_ENABLED = "true";
});
afterEach(() => {
  delete process.env.INBOX_SPEED_ENABLED;
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});
after(async () => {
  if (people.length) await db.delete(s.betaGrantsTable).where(inArray(s.betaGrantsTable.userId, people));
  await cleanup();
});

const source = (path: string) => readFileSync(join(__dirname, "..", path), "utf8");
const NOW = new Date("2026-12-26T12:00:00Z");
/** The draft as Home's approval leaves it */
const READY = { status: "ready", archived: false } as const;

// ---- Autopilot ------------------------------------------------------------------------

const trend = (id: string, label: string) => ({ id, label, opportunityScore: 70, growthPct: 40 });
const research = (trends: ReturnType<typeof trend>[], topics = ["SaaS pricing", "onboarding"]) =>
  researchBrief({
    objective: "Build authority",
    topics,
    audience: ["SaaS founders"],
    brainBasis: "onboarding",
    strategy: null,
    trends,
    conversationTopics: [{ topic: "onboarding", count: 3 }],
    competitor: [],
    leads: { total: 0, high: 0 },
  }).brief;

test("a research brief: a deleted trend takes its angle and next step with it, and nothing else", () => {
  const brief = research([trend("t1", "SaaS pricing pages")]);
  const gone = (...ids: string[]) => ({ trends: new Set(ids), leadGone: false });
  assert.match(brief.nextAction!, /SaaS pricing/);
  assert.deepEqual(visibleBrief(brief, gone()), brief, "unchanged while the trend is there");
  const after = visibleBrief(brief, gone("t1"))!;
  assert.equal(after.nextAction, null);
  assert.doesNotMatch(JSON.stringify(after.sections), /your trends/);
  assert.match(JSON.stringify(after.sections), /onboarding: supported by your Brain and recent conversations/, "an angle with other support stays");

  // Two other sources are enough for an angle: it stays, without the trend
  const three = research([trend("t1", "onboarding")]);
  assert.match(three.nextAction!, /onboarding: it's supported by your Brain and your trends and recent conversations/);
  assert.match(visibleBrief(three, gone("t1"))!.nextAction!, /onboarding: it's supported by your Brain and recent conversations\./);
  assert.doesNotMatch(JSON.stringify(visibleBrief(three, gone("t1"))!.sections), /your trends/);

  const two = research([trend("t1", "SaaS pricing pages"), trend("t2", "SaaS pricing")]);
  assert.match(visibleBrief(two, gone("t1"))!.nextAction!, /SaaS pricing/, "another trend still says the same");
  assert.equal(visibleBrief(two, gone("t1", "t2"))!.nextAction, null);
});

const step = (kind: TeamStep["kind"], role: TeamStep["role"]): TeamStep => ({ id: kind, kind, role, title: kind, status: "pending", detail: null, via: null, href: "/x", actionLabel: "Open", external: false });
const evidence = (leadsOff?: boolean): TeamEvidence => ({
  now: NOW,
  topics: ["SaaS"],
  audience: ["founders"],
  brainBasis: "onboarding",
  hasStrategy: false,
  trends: [],
  draft: null,
  outcomes: { published: 0, crm: 0, experiments: 0 },
  latestSnapshotAt: null,
  leadsOff,
});

test("Lead Scout off: no role of the team mentions leads or the CRM; on, they do as before", () => {
  const steps = [step("conversation", "engagement"), step("post", "writing"), step("growth", "analytics")];
  for (const template of ["customer_discovery", "audience_growth", "authority_building", "content_improvement"] as const) {
    const off = JSON.stringify(buildTeam({ id: "p", status: "active", template, steps }, evidence(true)));
    assert.doesNotMatch(off, /\bleads?\b|\bCRM\b|possible customer/i, template);
  }
  const plan = { id: "p", status: "active" as const, template: "customer_discovery" as const, steps };
  // A step kept from before the switch isn't counted as a possible customer
  const old = { ...plan, steps: [{ ...step("lead", "engagement"), title: "Kept step", status: "unavailable" as const }, ...steps] };
  assert.doesNotMatch(JSON.stringify(buildTeam(old, evidence(true)).stages.map((x) => x.evidence)), /possible customer/);
  assert.match(JSON.stringify(buildTeam(old, evidence()).stages.map((x) => x.evidence)), /1 possible customer/);
  assert.match(JSON.stringify(buildTeam(plan, evidence())), /CRM/);
  assert.equal(buildTeam(plan, evidence()).stages.find((x) => x.role === "analytics")!.blockedBy, "engagement");
  assert.equal(buildTeam(plan, evidence(true)).stages.find((x) => x.role === "analytics")!.blockedBy, "writing");
});

test("Lead Scout off: no lead brief is offered, and the pages' texts depend on the flag", async () => {
  const { profile } = await customerDiscoveryUser({ activate: true });
  assert.ok((await loadAutopilot(profile)).tasks.options.engagement);
  process.env.LEAD_SCOUT_ENABLED = "false";
  assert.equal((await loadAutopilot(profile)).tasks.options.engagement, undefined);
  assert.match(source("app/automations/page.tsx"), /leadsOn \? "opportunities, leads, trends, your CRM/);
  assert.match(source("components/autopilot/AutopilotView.tsx"), /\{leadsOn && "possible customers, "\}conversations/);
  assert.doesNotMatch(goalDetail("find_customers", false) + templateFlow("customer_discovery", false).join(), /customers/);
  assert.match(goalDetail("find_customers", true), /Possible customers/);
  assert.equal(source("app/strategy/page.tsx").match(/conversations, trends\{leadScoutEnabled\(\) \? ", leads" : ""\}/g)?.length, 2);
});

// ---- Pricing ----------------------------------------------------------------------------

test("mayEnter says what enterScout then does, and changes nothing", async () => {
  delete process.env[REGISTRATION];
  const person = (over: { emailVerified?: boolean } = {}) => {
    const id = `test-${randomUUID()}`;
    people.push(id);
    return { id, email: `${id}@Example.test`, emailVerified: true, ...over };
  };
  const invite = async (user: { email: string }, days = 5, start = new Date()) => assert.ok((await grantAccess({ email: user.email, starter: true, days, grantedBy: "tests" }, start)).ok);

  const stranger = person();
  const invited = person();
  await invite(invited);
  const unverified = person({ emailVerified: false });
  await invite(unverified);
  const late = person();
  await invite(late, 5, new Date(Date.now() - 10 * 86_400_000));
  const newcomer = person();

  const check = async (user: ReturnType<typeof person>, expected: boolean, why: string) => {
    assert.equal(await mayEnter(user), expected, why);
    assert.equal(await mayEnter(user), expected, `${why}: asking claims nothing`);
    const entry = await enterScout(user);
    if (entry.ok) trackProfile(entry.profile.id);
    assert.equal(entry.ok, expected, why);
  };
  await check(stranger, false, "never invited");
  await check(invited, true, "invited");
  await check(unverified, false, "an unverified address learns nothing about its invitation");
  await check(late, false, "the invitation ran out");
  process.env[REGISTRATION] = "true";
  await check(newcomer, true, "registration is open");
});

test("/pricing: someone who can't get in is sent to check their access, not to a checkout", () => {
  const plans = source("components/pricing/PricingPlans.tsx");
  assert.ok(plans.indexOf("account?.neverAdmitted ?") > 0 && plans.indexOf("account?.neverAdmitted ?") < plans.indexOf("account && !account.mayBuy ?"));
  assert.match(source("app/pricing/page.tsx"), /mayBuy: lapsed\?\.mayBuy \?\? welcome/);
});

// ---- Home and drafts ----------------------------------------------------------------------

test("a skipped scoring with nothing left to score isn't why the feed is empty", () => {
  assert.equal(unscoredReason({ scored: 0, unscored: 0, skippedReason: "Budget used up." }), null);
  assert.equal(unscoredReason({ scored: 0, unscored: 2, skippedReason: "Budget used up." }), "Budget used up.");
});

test("Home offers one Run Scout: the empty lane's gives way to the checklist's", () => {
  assert.match(source("app/dashboard/page.tsx"), /guideScans=\{firstRun\?\.steps\.some\(\(step\) => step\.action\?\.kind === "scan"\)\}/);
  assert.match(source("components/inbox/DailyBriefing.tsx"), /empty\?\.action\?\.kind === "scan" && guideScans \? undefined : empty\?\.action/);
});

test("an unanswered backup is what's stored again once newer typing was undone; its age isn't refreshed", () => {
  const data = new Map<string, string>();
  const store = {
    get length() {
      return data.size;
    },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  } as BackupStore;
  const scope = "studio" as Parameters<typeof writeBackup>[1];
  const at = 1_000_000;
  writeBackup(store, scope, "d1", "saved", "offered", at);
  const first = [...data.values()];
  keepOffered(store, scope, "d1", "saved", "offered", at + 5000);
  assert.deepEqual([...data.values()], first, "untouched");
  writeBackup(store, scope, "d1", "saved", "typed, then undone", at + 6000);
  keepOffered(store, scope, "d1", "saved", "offered", at + 7000);
  assert.equal(readBackup(store, scope, "d1", "saved", at + 7000), "offered");
  // Review fix: once newer text was saved (another base), the old offer never comes back over it
  assert.equal(readBackup(store, scope, "d1", "newer, saved", at + 8000), null);
  assert.match(source("components/drafts/useLocalBackup.ts"), /else if \(foundWith\.get\(key\) === base\) keepOffered\(/);
});

test("repurposing: a lost connection shows a message instead of losing the page's work; a redirect goes on", () => {
  const code = source("components/content/RepurposeContent.tsx");
  assert.match(code, /catch \(error\) \{[^}]*unstable_rethrow\(error\);\s*setMessage\(/);
});

// ---- Learning and quality ---------------------------------------------------------------------

type Decision = Extract<InboxSignal, { kind: "decision" }>;
const approvals = (count: number, extra: Partial<Decision>): Decision[] =>
  Array.from({ length: count }, (_, i) => ({ kind: "decision", itemType: "post", decision: "approved", reason: null, topic: null, goal: null, originalLength: null, finalLength: null, at: new Date(NOW.getTime() - (i + 1) * 3_600_000), ...extra }));

test("learning: three recent approvals of a topic or goal count; two don't, and flag off stays as it was", () => {
  const keys = (count: number, style: boolean) => JSON.stringify(learnPreferences(approvals(count, { topic: "Pricing", goal: "educate" }), { now: NOW, style }));
  assert.match(keys(3, true), /inbox:topic\+:/);
  assert.match(keys(3, true), /inbox:goal:educate/);
  assert.doesNotMatch(keys(2, true), /inbox:(?:topic\+|goal):/);
  assert.doesNotMatch(keys(3, false), /inbox:(?:topic\+|goal):/);
});

test("quality: a question states nothing, and a reaction doesn't make someone's number the user's", () => {
  assert.equal(statedIn("Do 90% of startups fail? I closed 12 deals. Why?"), "I closed 12 deals.");
  assert.equal(statedIn("Pricing pages"), "Pricing pages");
  const claims = (text: string, facts: string) =>
    checkQuality([text], { facts, source: "Signups saw a 37% drop.", ownWriting: "", recent: [] }).filter((issue) => /isn't in your profile/.test(issue.message)).length;
  assert.equal(claims("The 37% drop surprised me.", ""), 0, "their number");
  assert.equal(claims("It cost us a 37% drop.", ""), 1, "the user's own claim");
  assert.equal(claims("Our 37% drop surprised me.", ""), 1, "still theirs to back up");
  assert.equal(claims("Up 90%.", statedIn("Do 90% of startups fail?")), 1);
});

// ---- Undo and publishing at once ----------------------------------------------------------------

test("an undo and an approval for publishing at the same moment: exactly one wins, whichever comes first", async () => {
  const { id } = await newProfile();
  const profile = await getProfile(id);
  for (let i = 0; i < 12; i++) {
    const post = await draft(profile.id);
    const key = `draft:${post.id}`;
    assert.ok((await actOnItem(profile, key, "approve")).ok);
    const text = (await getDraft(profile.id, post.id))!.posts[0];
    const publish = () => insertPublication({ profileId: profile.id, draftId: post.id, xUserId: null, text, hasUrl: false }, READY);
    const undo = () => undoDecisions(profile, [key], "approve");
    const [undone, publication] =
      i % 2 ? await Promise.all([undo(), publish()]) : await Promise.all([publish(), undo()]).then(([p, u]) => [u, p] as const);
    const wasUndone = undone[0].result.ok;
    assert.equal(wasUndone, publication === null, `round ${i}`);
    assert.equal(Boolean(await getActivePublicationForDraft(profile.id, post.id)), !wasUndone);
    assert.equal((await getDraft(profile.id, post.id))!.status, wasUndone ? "draft" : "ready");
  }
});

test("an approval for publishing needs the text and state it was made for, and the user's own draft", async () => {
  const profile = await getProfile((await newProfile()).id);
  const other = await getProfile((await newProfile()).id);
  const post = await draft(profile.id);
  const text = (await getDraft(profile.id, post.id))!.posts[0];
  const base = { profileId: profile.id, draftId: post.id, xUserId: null, text, hasUrl: false };
  const open = { status: "draft", archived: false } as const;
  assert.equal(await insertPublication(base, READY), null, "not approved any more");
  assert.equal(await insertPublication({ ...base, text: "Changed since" }, open), null);
  assert.equal(await insertPublication({ ...base, profileId: other.id }, open), null);
  await updateDraft(profile.id, post.id, { archivedAt: new Date() });
  assert.equal(await insertPublication(base, open), null, "declined meanwhile");
  await updateDraft(profile.id, post.id, { archivedAt: null, publishedConfirmedAt: new Date() });
  assert.equal(await insertPublication(base, open), null, "marked as posted meanwhile");
  await updateDraft(profile.id, post.id, { publishedConfirmedAt: null });
  const stored = await insertPublication(base, open);
  assert.deepEqual([stored?.status, stored?.text, stored?.draftId], ["approved", text, post.id]);
  assert.equal(await insertPublication(base, open), null, "one live approval per draft");
});

test("Home's approval for publishing, undone in another tab at the same moment, never says approved and never stays publishable", async () => {
  const before = process.env.X_PUBLISHING_ENABLED;
  process.env.X_PUBLISHING_ENABLED = "true";
  try {
    const profile = await getProfile((await newProfile({ maxPublishedPosts: 30 })).id);
    const waiting = await draft(profile.id);
    assert.equal((await approveForPublishing(profile, waiting.id, { onlyIfReady: true })).ok, false, "Home's approval no longer stands");
    assert.equal(await getActivePublicationForDraft(profile.id, waiting.id), undefined);
    assert.ok((await approveForPublishing(profile, waiting.id)).ok, "approved in Content, a draft may still be open");

    for (let i = 0; i < 8; i++) {
      const post = await draft(profile.id);
      const key = `draft:${post.id}`;
      let settled = false;
      const approving = actOnItem(profile, key, "approve").finally(() => {
        settled = true;
      });
      // The other tab keeps trying until its undo worked or the approval is through
      const undoing = (async () => {
        while (!settled) {
          const [{ result }] = await undoDecisions(profile, [key], "approve");
          if (result.ok && !result.already) return;
        }
      })();
      const [approved] = await Promise.all([approving, undoing]);
      const live = Boolean(await getActivePublicationForDraft(profile.id, post.id));
      assert.equal(approved.ok, live, `round ${i}: ${JSON.stringify(approved)}`);
      assert.equal(Boolean(await getDecision(profile.id, key)), live);
      assert.equal((await getDraft(profile.id, post.id))!.status, live ? "ready" : "draft");
    }
  } finally {
    if (before === undefined) delete process.env.X_PUBLISHING_ENABLED;
    else process.env.X_PUBLISHING_ENABLED = before;
  }
});

test("undo: reply learning rebuilt since the decision is rebuilt without it; older learning is left alone", async () => {
  const { id } = await newProfile();
  const profile = await getProfile(id);
  const learned = async () => (await getProfile(id)).learningProfile!;
  await refreshLearning(id, { force: true });
  const start = await learned();

  const first = `opportunity:${(await opportunity(id)).id}`;
  assert.ok((await actOnItem(profile, first, "dismiss")).ok);
  assert.ok((await undoDecisions(profile, [first], "dismiss"))[0].result.ok);
  assert.deepEqual(await learned(), start, "learned before the decision: nothing to take out");

  const second = `opportunity:${(await opportunity(id)).id}`;
  assert.ok((await actOnItem(profile, second, "dismiss")).ok);
  await refreshLearning(id, { force: true });
  assert.equal((await learned()).interactionsAtUpdate, start.interactionsAtUpdate + 1);
  assert.ok((await undoDecisions(profile, [second], "dismiss"))[0].result.ok);
  assert.equal((await learned()).interactionsAtUpdate, start.interactionsAtUpdate);
});

test("Lead Scout off: Settings shows nothing learned about leads, and the builder doesn't offer their task type", async () => {
  const profile = await getProfile((await newProfile()).id);
  await db.insert(s.inboxDecisionsTable).values(
    Array.from({ length: 5 }, () => ({ profileId: profile.id, itemKey: `lead:${randomUUID()}`, itemType: "lead" as const, decision: "saved" as const, meta: { topic: "Agencies" } })),
  );
  const leadItems = async () => (await learnedForSettings(profile)).filter((item) => item.kind === "lead").length;
  assert.equal(await leadItems(), 1);
  process.env.LEAD_SCOUT_ENABLED = "false";
  assert.equal(await leadItems(), 0);
  assert.match(source("components/automations/AutomationBuilder.tsx"), /leadTriggers \|\| option !== "leads" \|\| selected\.includes\(option\)/);
});

test("done on a reminder that isn't there is refused, and nothing is recorded", async () => {
  const profile = await getProfile((await newProfile()).id);
  for (const key of [`item:${randomUUID()}`, `task:${randomUUID()}:2026-12-26`]) {
    assert.deepEqual(await actOnItem(profile, key, "done"), { ok: false, message: "This reminder is gone." });
    assert.equal(await getDecision(profile.id, key), undefined);
  }
});

test("a Studio review's version taken as it is counts as Scout's writing, an edit of one's own doesn't", async () => {
  process.env.STYLE_LEARNING_ENABLED = "true";
  try {
    const profile = await getProfile((await newProfile()).id);
    const post = await draft(profile.id);
    await updateDraft(profile.id, post.id, { review: { assessment: "Fine.", improvements: [], revised: ["The review's version."] } });
    const since = new Date(0);
    const save = (text: string) => saveDraftEdits(profile, post.id, { title: "T", posts: [text], status: "draft" });
    assert.ok((await save("My own words.")).ok);
    assert.equal(await lastAcceptedText(profile.id, `draft:${post.id}`, since), null);
    assert.ok((await save("The review's version.")).ok);
    assert.equal(await lastAcceptedText(profile.id, `draft:${post.id}`, since), "The review's version.");
  } finally {
    delete process.env.STYLE_LEARNING_ENABLED;
  }
});

test("a picked opening the AI changed is noticed; case, spacing and quote shapes don't count", () => {
  assert.ok(opensWith("Nobody reads  your “pricing” page.\n\nHere's why.", 'nobody reads your "pricing" page.'));
  assert.ok(!opensWith("Few people read your pricing page.", "Nobody reads your pricing page."));
  const create = source("components/content/CreateContent.tsx");
  assert.match(create, /if \(result\.openingChanged\) setReworded\(href\);\s*else router\.push\(href\);/);
});

// ---- Logs -----------------------------------------------------------------------------------------

test("no server code logs a raw error or its message: a database error carries the user's texts", () => {
  const files = (dir: string): string[] =>
    readdirSync(join(__dirname, "..", dir)).flatMap((name) => {
      const path = `${dir}/${name}`;
      return statSync(join(__dirname, "..", path)).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
    });
  const raw = ["actions", "services", "lib", "app", "db/queries"].flatMap(files).filter((path) =>
    source(path)
      .split("\n")
      .some((line) => /console\.(?:error|warn)\(.*(?:, error\)|error instanceof Error \? error\.message)/.test(line)),
  );
  assert.deepEqual(raw, []);
  // This one keeps the message on the job as well as logging it
  assert.match(source("services/compliance/xCompliance.ts"), /const message = safeErrorMessage\(error\)/);
});
