// Day 68 onboarding to first value: the first-run checklist from stored
// state, the sample mission (labeled, invented, never stored), honest empty
// states, and the time to the first useful recommendation. Synthetic data
// only; X and OpenAI are mocked, and none of this may call them.
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { and, eq } from "drizzle-orm";

import db from "@/db";
import { getTesterRows } from "@/db/queries/betaOverview";
import * as s from "@/db/schema";
import { CLIENT_EVENTS } from "@/lib/analytics/events";
import { durationText, firstUsefulText, timeToUseful } from "@/lib/beta/overview";
import { cardAnchor } from "@/lib/briefing/briefing";
import { firstRunGuideEnabled } from "@/lib/features";
import { type FirstRunFacts, firstRunSteps, replyTarget } from "@/lib/onboarding/firstRun";
import { SAMPLE_MISSION, SAMPLE_MISSION_LABEL, SAMPLE_MISSION_NOTE } from "@/lib/onboarding/sampleMission";
import { feedEmptyCopy, type FeedEmptyInput, unscoredReason } from "@/lib/opportunities/feedEmpty";
import { loadDailyBriefing } from "@/services/briefing/dailyBriefing";
import { actOnItem, loadInbox } from "@/services/inbox/inbox";
import { loadFirstRun, showSampleMission } from "@/services/onboarding/firstRun";

import { cleanup, getProfile, newProfile, rememberXUsage } from "./helpers/db";
import { opportunity, watchSomeone } from "./helpers/fixtures";
import { ai, installMocks, x } from "./helpers/mocks";

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  process.env.FIRST_RUN_GUIDE_ENABLED = "true";
  ai.calls.length = 0;
  x.calls.length = 0;
});
afterEach(() => {
  delete process.env.FIRST_RUN_GUIDE_ENABLED;
});

const facts = (over: Partial<FirstRunFacts> = {}): FirstRunFacts => ({ hasBrain: true, activeAccounts: 3, scanned: false, lastScan: null, notScored: null, approvedReply: false, ...over });
const states = (f: FirstRunFacts) => firstRunSteps(f, null)?.map((step) => step.state);

/** What Home loads, for a profile */
async function home(profileId: string) {
  const profile = await getProfile(profileId);
  const inbox = await loadInbox(profile);
  return { profile, inbox, firstRun: await loadFirstRun(profile, inbox.items) };
}
const usefulEvents = (profileId: string) =>
  db.select().from(s.analyticsEventsTable).where(and(eq(s.analyticsEventsTable.profileId, profileId), eq(s.analyticsEventsTable.name, "first_useful_recommendation")));
const reply = (opportunityId: string) =>
  db.insert(s.repliesTable).values({ opportunityId, variant: "natural", originalContent: "Start where they talk.", content: "Start where they talk." });

test("the guide is off unless the flag is exactly \"true\", and then nothing of it loads", async () => {
  const p = await newProfile();
  for (const value of [undefined, "", "false", "1", "TRUE"]) {
    if (value === undefined) delete process.env.FIRST_RUN_GUIDE_ENABLED;
    else process.env.FIRST_RUN_GUIDE_ENABLED = value;
    assert.equal(firstRunGuideEnabled(), false, String(value));
    assert.equal((await home(p.id)).firstRun, null);
    assert.equal(await showSampleMission(p.id), false);
  }
});

test("one current step at a time, in order, and only it has an action", () => {
  assert.deepEqual(states(facts({ hasBrain: false, activeAccounts: 0 })), ["current", "later", "later", "later"]);
  assert.deepEqual(states(facts({ activeAccounts: 0 })), ["done", "current", "later", "later"]);
  assert.deepEqual(states(facts()), ["done", "done", "current", "later"]);
  assert.deepEqual(states(facts({ scanned: true, lastScan: "completed" })), ["done", "done", "done", "current"]);
  assert.deepEqual(states(facts({ scanned: true, activeAccounts: 0 })), ["done", "current", "done", "later"], "an emptied watchlist is worth fixing first");
  assert.equal(states(facts({ approvedReply: true, activeAccounts: 0 })), undefined, "after the first reply it never comes back");
  for (const f of [facts({ hasBrain: false }), facts(), facts({ scanned: true })]) {
    const steps = firstRunSteps(f, null)!;
    assert.deepEqual(steps.map((step) => step.action !== null), steps.map((step) => step.state === "current"));
  }
});

test("the scan step says what happened to the last scan", () => {
  const detail = (over: Partial<FirstRunFacts>) => firstRunSteps(facts(over), null)!.find((step) => step.id === "scan")!.detail;
  assert.match(detail({}), /recent posts/);
  assert.match(detail({ lastScan: "running" }), /running/);
  assert.match(detail({ lastScan: "failed" }), /didn't finish/);
  assert.match(detail({ scanned: true, lastScan: "failed" }), /has scanned/, "a later failure doesn't undo the first scan");
});

test("the reply step points at a written reply, then a conversation, never one Scout advises against", () => {
  const conversation = { key: "opportunity:1", type: "conversation" as const };
  const written = { key: "opportunity:2", type: "reply" as const };
  assert.deepEqual(replyTarget([{ key: "draft:1", type: "post" }, conversation, written]), { kind: "reply", key: "opportunity:2" });
  assert.deepEqual(replyTarget([{ ...written, hold: "caution" }, conversation]), { kind: "conversation", key: "opportunity:1" });
  assert.equal(replyTarget([{ key: "draft:1", type: "post" }]), null);
  const action = (target: Parameters<typeof firstRunSteps>[1]) => firstRunSteps(facts({ scanned: true }), target)!.at(-1)!.action;
  assert.deepEqual(action({ kind: "reply", key: "opportunity:2" }), { kind: "link", href: `#${cardAnchor("opportunity:2")}`, label: "Review the reply" });
  assert.equal((action({ kind: "feed" }) as { href: string }).href, "/opportunities");
  assert.equal((action(null) as { href: string }).href, "/watchlist");
});

test("a new user, step by step, from stored state and without a paid call", async () => {
  const p = await newProfile();
  const current = async () => (await home(p.id)).firstRun?.steps.find((step) => step.state === "current")?.id;

  assert.equal(await current(), "watchlist");
  await watchSomeone(p.id);
  assert.equal(await current(), "scan");
  assert.equal(await showSampleMission(p.id), true);

  // A failed scan isn't a first scan: the sample stays
  await db.insert(s.scoutRunsTable).values({ profileId: p.id, status: "failed", createdAt: new Date(Date.now() - 60_000) });
  const failed = (await home(p.id)).firstRun!;
  assert.equal(failed.showSample, true);
  assert.match(failed.steps[2].detail, /didn't finish/);

  // Another account's progress is never this one's
  const other = await newProfile();
  await reply((await opportunity(other.id)).id);
  assert.equal(await current(), "scan");

  // The first completed scan ends the sample and points at the conversation it found
  const found = await opportunity(p.id);
  const scanned = (await home(p.id)).firstRun!;
  assert.equal(scanned.showSample, false);
  assert.equal(await showSampleMission(p.id), false);
  assert.deepEqual(scanned.steps[3].action, { kind: "link", href: `#${cardAnchor(`opportunity:${found.id}`)}`, label: "View the conversation" });

  await reply(found.id);
  assert.equal((scanned.steps[3].state), "current");
  const { profile, firstRun } = await home(p.id);
  assert.equal((firstRun!.steps[3].action as { label: string }).label, "Review the reply");
  assert.ok((await actOnItem(profile, `opportunity:${found.id}`, "approve")).ok);
  assert.equal((await home(p.id)).firstRun, null, "approved: the checklist is done");
  assert.deepEqual([ai.calls.length, x.calls.length], [0, 0]);
});

test("a match Home no longer shows is still in the feed; a reply opened on X counts as approved", async () => {
  const p = await newProfile();
  await watchSomeone(p.id);
  const old = await opportunity(p.id, { ageHours: 60 });
  const { inbox, firstRun } = await home(p.id);
  assert.equal(replyTarget(inbox.items), null, "older than Home shows");
  assert.equal((firstRun!.steps[3].action as { href: string }).href, "/opportunities");
  await db.insert(s.replyIntentsTable).values({ profileId: p.id, opportunityId: old.id, platformPostId: old.platformPostId, text: "Hi", source: "clipboard", previousStatus: "new" });
  assert.equal((await home(p.id)).firstRun, null);
});

test("a scan whose posts weren't scored says so in the checklist, from the newest run", async () => {
  const p = await newProfile();
  await watchSomeone(p.id);
  const stats = { scoring: { scored: 0, unscored: 5, surfaced: 0, skippedReason: "Budget used up." } } as typeof s.scoutRunsTable.$inferInsert.stats;
  await db.insert(s.scoutRunsTable).values({ profileId: p.id, status: "completed", stats, createdAt: new Date(Date.now() - 60_000) });
  const detail = async () => (await home(p.id)).firstRun!.steps[3].detail;
  assert.match(await detail(), /aren't scored yet\. Budget used up\./);
  await db.insert(s.scoutRunsTable).values({ profileId: p.id, status: "completed" });
  assert.match(await detail(), /No match is waiting/);
});

test("the checklist takes over exactly the setup steps it covers", async () => {
  const p = await newProfile();
  const { profile, inbox } = await home(p.id);
  const { steps } = await loadDailyBriefing(profile, inbox);
  assert.deepEqual(steps.map((step) => [step.kind === "link" ? step.href : "scan", Boolean(step.firstRun)]), [["/watchlist", true], ["/strategy", false]]);
  await watchSomeone(p.id);
  const next = await loadDailyBriefing(profile, inbox);
  assert.deepEqual(next.steps.map((step) => [step.kind, Boolean(step.firstRun)]), [["scan", true], ["link", false]]);
});

test("the sample is labeled, invented, and can't be acted on or stored", () => {
  assert.equal(SAMPLE_MISSION_LABEL, "Sample");
  assert.match(SAMPLE_MISSION_NOTE, /invented/i);
  assert.match(SAMPLE_MISSION_NOTE, /aren't real/);
  const text = JSON.stringify(SAMPLE_MISSION);
  assert.doesNotMatch(text, /@|https?:|\d/, "no handle, link or number that could pass for real");
  for (const item of SAMPLE_MISSION) if (item.post) assert.match(item.post.author, /^Example /);
  assert.ok(!SAMPLE_MISSION.some((item) => item.lane === "Convert"), "Lead Scout is off in the beta");
  const component = readFileSync("components/onboarding/SampleMission.tsx", "utf8");
  assert.doesNotMatch(component, /<button|<a |<Link|onClick|use client/);
  assert.match(component, /SAMPLE_MISSION_NOTE/);
  // Nothing but its own component reads it: it can't reach the database, the inbox or a prompt
  for (const file of ["services/inbox/inbox.ts", "services/briefing/dailyBriefing.ts", "services/onboarding/firstRun.ts"]) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /onboarding\/sampleMission/);
  }
});

test("an empty feed says why, and what to do", () => {
  const base: FeedEmptyInput = { filter: "new", hasWatchlist: true, lastScan: { status: "completed", analyzed: 12 }, threshold: 60 };
  const title = (over: Partial<FeedEmptyInput>) => feedEmptyCopy({ ...base, ...over }).title;
  assert.equal(title({ hasWatchlist: false }), "Scout isn't watching anyone yet");
  assert.equal(title({ lastScan: null }), "No scans yet");
  assert.equal(title({ lastScan: { status: "running", analyzed: 0 } }), "Scout is scanning");
  assert.equal(title({ lastScan: { status: "failed", analyzed: 0 } }), "The last scan didn't finish", "not \"found no new posts\"");
  assert.equal(title({}), "No strong opportunities right now.");
  assert.match(feedEmptyCopy(base).description, /12 posts.*60\+/);
  assert.match(feedEmptyCopy({ ...base, lastScan: { status: "completed", analyzed: 1 } }).description, /1 post in/);
  assert.match(feedEmptyCopy({ ...base, lastScan: { status: "completed", analyzed: 0 } }).description, /no new posts/);
  // Posts found but not scored: never "found no new posts"
  const skipped = feedEmptyCopy({ ...base, lastScan: { status: "completed", analyzed: 0, notScored: "Budget used up." } });
  assert.deepEqual([skipped.title, skipped.description], ["The last scan's posts aren't scored yet", "Budget used up."]);
  assert.equal(unscoredReason({ scored: 0, unscored: 4, skippedReason: "Budget used up." }), "Budget used up.");
  assert.match(unscoredReason({ scored: 0, unscored: 4 })!, /next scan/);
  for (const scoring of [null, undefined, { scored: 0, unscored: 0 }, { scored: 3, unscored: 4 }]) assert.equal(unscoredReason(scoring), null);
  // The user's own lists aren't about the watchlist or the scan
  for (const over of [{}, { hasWatchlist: false }, { lastScan: null }]) {
    assert.equal(title({ filter: "saved", ...over }), "Nothing saved");
    assert.equal(title({ filter: "replied", ...over }), "No replies marked as posted");
  }
});

test("the first useful recommendation is recorded once: saved or approved, never dismissed", async () => {
  const p = await newProfile();
  const profile = await getProfile(p.id);
  const [dismissed, saved, approved] = [await opportunity(p.id), await opportunity(p.id), await opportunity(p.id)];
  await reply(approved.id);
  assert.ok((await actOnItem(profile, `opportunity:${dismissed.id}`, "dismiss")).ok);
  assert.equal((await usefulEvents(p.id)).length, 0);
  assert.ok((await actOnItem(profile, `opportunity:${saved.id}`, "save")).ok);
  const [first] = await usefulEvents(p.id);
  assert.ok(first);
  assert.equal(first.props, null, "nothing about the conversation");
  assert.ok((await actOnItem(profile, `opportunity:${approved.id}`, "approve")).ok);
  assert.deepEqual((await usefulEvents(p.id)).map((e) => e.id), [first.id]);
  // The feed's Save and "Reply on X" record it too, and a browser can't send it
  for (const file of ["actions/opportunities.ts", "actions/replyIntents.ts"]) assert.match(readFileSync(file, "utf8"), /track\("first_useful_recommendation"/);
  assert.ok(!(CLIENT_EVENTS as readonly string[]).includes("first_useful_recommendation"));
});

test("time to first useful recommendation: from joining, for testers who got there", async () => {
  const joined = new Date("2026-12-10T10:00:00Z");
  const at = (minutes: number | null) => ({ acceptedAt: joined, firstUsefulAt: minutes === null ? null : new Date(joined.getTime() + minutes * 60_000) });
  assert.deepEqual(timeToUseful([]), { medianMs: null, reached: 0, total: 0 });
  assert.deepEqual(timeToUseful([at(null), at(30), at(10), at(500)]), { medianMs: 30 * 60_000, reached: 3, total: 4 });
  assert.equal(timeToUseful([at(10), at(20)]).medianMs, 15 * 60_000);
  assert.deepEqual([null, 20_000, 12 * 60_000, 59.8 * 60_000, 3.5 * 3_600_000, 24 * 3_600_000, 50 * 3_600_000].map(durationText), ["–", "under 1 min", "12 min", "1 h", "3.5 h", "1 day", "2.1 days"]);

  const tester = await newProfile();
  const accepted = new Date(Date.now() - 2 * 3_600_000);
  await db.update(s.betaGrantsTable).set({ plan: "starter", acceptedAt: accepted, expiresAt: new Date(Date.now() + 86_400_000) }).where(eq(s.betaGrantsTable.userId, tester.userId));
  const row = async () => (await getTesterRows()).find((r) => r.profileId === tester.id)!;
  assert.equal((await row()).firstUsefulAt, null);
  const useful = new Date(accepted.getTime() + 45 * 60_000);
  await db.insert(s.analyticsEventsTable).values({ name: "first_useful_recommendation", profileId: tester.id, once: true, createdAt: useful });
  assert.equal((await row()).firstUsefulAt?.getTime(), useful.getTime());
  assert.equal(firstUsefulText(await row()), "45 min");
  // Got there before the invitation: can't be timed, so neither reached nor waiting
  await db.update(s.analyticsEventsTable).set({ createdAt: new Date(accepted.getTime() - 1_000) }).where(eq(s.analyticsEventsTable.profileId, tester.id));
  const early = await row();
  assert.equal(firstUsefulText(early), "before joining");
  assert.deepEqual(timeToUseful([early, at(null)]), { medianMs: null, reached: 0, total: 1 });
  assert.equal(firstUsefulText(at(null)), "–");
});
