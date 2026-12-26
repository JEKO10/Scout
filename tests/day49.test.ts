// Day 49 Daily Briefing: today's priorities picked from the Home inbox
// (ranking, caps, no invented items), status and progress from stored
// decisions, one baseline per user and local day (concurrency, midnight,
// time zones), stale sources, setup states, isolation, and $0 per view:
// no OpenAI or X call, whatever the budget. OpenAI and X are mocked.
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";

import { and, eq } from "drizzle-orm";

import db from "@/db";
import * as s from "@/db/schema";
import {
  briefingProgress,
  briefingSummary,
  cardAnchor,
  describePriority,
  isActionable,
  priorityStatus,
  REVIEWED,
  scanLine,
  selectPriorities,
} from "@/lib/briefing/briefing";
import { zonedTimeToUtc } from "@/lib/content/calendar";
import type { InboxItem } from "@/lib/inbox/types";
import { loadDailyBriefing } from "@/services/briefing/dailyBriefing";
import { actOnItem, loadInbox } from "@/services/inbox/inbox";

import { cleanup, getProfile, newProfile, rememberXUsage, setOverrides } from "./helpers/db";
import { ai, installMocks, nextId, x, xOAuth } from "./helpers/mocks";

const HOUR = 3_600_000;

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  ai.calls.length = 0;
  x.calls.length = 0;
  xOAuth.userTokenCalls.length = 0;
});

// ---- Fixtures -------------------------------------------------------------------------

async function opportunity(profileId: string, { score = 85, ageHours = 1, author = "founder", content = "How do you find your first SaaS customers?" } = {}) {
  const at = new Date(Date.now() - ageHours * HOUR);
  const [run] = await db.insert(s.scoutRunsTable).values({ profileId, status: "completed" }).returning();
  const [row] = await db
    .insert(s.opportunitiesTable)
    .values({ scoutRunId: run.id, profileId, platform: "x", platformPostId: nextId(), postUrl: "https://x.com/a/status/1", authorHandle: author, content, score, topic: "SaaS onboarding", reason: "You've built onboarding flows.", createdAt: at, postedAt: at })
    .returning();
  return row;
}

async function replyFor(opportunityId: string, text = "Start where they already talk.") {
  const [row] = await db.insert(s.repliesTable).values({ opportunityId, variant: "natural", originalContent: text, content: text }).returning();
  return row;
}

async function scoutDraft(profileId: string, text = "Most founders look for customers in the wrong place.") {
  const [row] = await db
    .insert(s.contentDraftsTable)
    .values({ profileId, title: "Prepared", goal: "build_authority", format: "post", tone: "conversational", length: "medium", posts: [text], topic: "first customers", origin: "scout" })
    .returning();
  return row;
}

async function lead(profileId: string) {
  const [row] = await db
    .insert(s.leadsTable)
    .values({
      profileId,
      platform: "x",
      platformPostId: nextId(),
      authorHandle: "buyer",
      postUrl: "https://x.com/buyer/status/1",
      content: "Looking for a tool to find customers on X",
      postedAt: new Date(),
      intent: "high",
      score: 90,
      scoreBreakdown: {} as never,
      evidence: "Looking for a tool",
      reason: "They ask for a tool like yours.",
      suggestedAction: "Help first.",
    })
    .returning();
  return row;
}

async function watchSomeone(profileId: string) {
  const id = nextId();
  await db.insert(s.watchlistAccountsTable).values({ profileId, platform: "x", platformUserId: id, handle: `acct${id.slice(-6)}`, isActive: true });
}

async function setTimeZone(profileId: string, timezone: string) {
  await db.insert(s.notificationSettingsTable).values({ profileId, timezone }).onConflictDoUpdate({ target: s.notificationSettingsTable.profileId, set: { timezone } });
}

async function briefingFor(profileId: string, now = new Date()) {
  const profile = await getProfile(profileId);
  const inbox = await loadInbox(profile, now);
  return { inbox, briefing: await loadDailyBriefing(profile, inbox, now) };
}

const rows = (profileId: string) => db.select().from(s.dailyBriefingsTable).where(eq(s.dailyBriefingsTable.profileId, profileId));

const aiUsageRows = async (profileId: string) => (await db.select().from(s.aiUsageTable).where(eq(s.aiUsageTable.profileId, profileId))).length;

/** No paid or external call of any kind happened */
function assertNoPaidCalls() {
  assert.deepEqual(ai.calls, [], "no OpenAI call");
  assert.deepEqual(x.calls, [], "no X API call");
  assert.deepEqual(xOAuth.userTokenCalls, [], "no X user-token call");
}

const item = (key: string, type: InboxItem["type"], rank: number, extra: Partial<InboxItem> = {}): InboxItem => ({
  key,
  type,
  rank,
  score: 0,
  at: new Date().toISOString(),
  label: type,
  text: `text ${key}`,
  why: `why ${key}`,
  ...extra,
});

// ---- Pure: ranking ---------------------------------------------------------------------

test("priorities follow the inbox order, one per mission lane (Day 57)", () => {
  const items = [item("opportunity:a", "reply", 1), item("opportunity:b", "reply", 3), item("opportunity:c", "conversation", 5), item("draft:d", "post", 4), item("task:e", "reminder", 6)];
  assert.deepEqual(
    selectPriorities(items).map((e) => e.key),
    ["opportunity:a", "draft:d", "task:e"],
    "the best conversation, the post and the plan step; no lead, so Convert stays empty",
  );
  // Only conversations: one Engage priority, nothing invented for the other lanes
  const only = [item("opportunity:a", "reply", 1), item("opportunity:b", "conversation", 5), item("opportunity:c", "conversation", 5)];
  assert.deepEqual(selectPriorities(only).map((e) => e.key), ["opportunity:a"]);
});

test("limited data: one item gives one priority, none gives none", () => {
  assert.equal(selectPriorities([item("draft:a", "post", 4)]).length, 1);
  assert.deepEqual(selectPriorities([]), []);
});

test("a scheduled, publishing or unconfirmed post isn't a priority; an approved or failed one is", () => {
  const pub = (status: NonNullable<InboxItem["publication"]>["status"]) =>
    item(`publication:${status}`, "publish", 3, { publication: { status } as NonNullable<InboxItem["publication"]> });
  assert.equal(isActionable(pub("approved")), true);
  assert.equal(isActionable(pub("failed")), true);
  for (const status of ["scheduled", "publishing", "unknown", "published", "cancelled"] as const) assert.equal(isActionable(pub(status)), false, status);
});

test("a day's priorities never reshuffle or shrink: kept entries stay, free slots fill", () => {
  const kept = [{ key: "draft:old", type: "post" as const }];
  const items = [item("opportunity:new", "reply", 1), item("draft:old", "post", 4)];
  assert.deepEqual(selectPriorities(items, kept).map((e) => e.key), ["draft:old", "opportunity:new"]);
  const full = [
    { key: "opportunity:a", type: "reply" as const },
    { key: "draft:b", type: "post" as const },
    { key: "lead:c", type: "lead" as const },
    { key: "task:d:2026-01-01", type: "reminder" as const },
  ];
  assert.deepEqual(selectPriorities([item("opportunity:urgent", "reply", 1)], full), full, "a later urgent item doesn't displace the morning's four");
});

// ---- Pure: status, progress, words ----------------------------------------------------------

test("status comes from the stored decision; progress counts final decisions only", () => {
  const now = new Date();
  const entry = { key: "draft:a", type: "post" as const };
  assert.equal(priorityStatus(entry, undefined, true, now), "pending");
  assert.equal(priorityStatus(entry, undefined, false, now), "gone");
  assert.equal(priorityStatus(entry, { decision: "approved", snoozedUntil: null }, false, now), "approved");
  assert.equal(priorityStatus(entry, { decision: "accepted", snoozedUntil: null }, false, now), "started");
  assert.equal(priorityStatus(entry, { decision: "snoozed", snoozedUntil: new Date(now.getTime() + HOUR) }, false, now), "snoozed");
  assert.equal(priorityStatus(entry, { decision: "snoozed", snoozedUntil: new Date(now.getTime() - HOUR) }, true, now), "pending", "an expired snooze is back");
  assert.equal(REVIEWED.has("snoozed"), false, "moving to tomorrow isn't reviewing");
  assert.equal(REVIEWED.has("pending"), false);
  assert.deepEqual(briefingProgress(["approved", "declined", "pending"]), { reviewed: 2, total: 3 });
  assert.deepEqual(briefingProgress(["approved", "gone", "snoozed"]), { reviewed: 1, total: 2 }, "a card that left without a decision isn't counted");
});

test("every word of a priority comes from the item; no scores, percentages or invented urgency", () => {
  const reply = item("opportunity:a", "reply", 3, { context: { author: "founder", text: "How do you find customers?", url: null }, signals: ["One of your core topics: SaaS"], meta: "2 hours ago" });
  const view = describePriority({ key: reply.key, type: "reply" }, reply, "pending");
  assert.equal(view.title, "Reply to @founder");
  assert.equal(view.context, "How do you find customers?");
  assert.equal(view.why, "why opportunity:a");
  assert.deepEqual(view.source, ["One of your core topics: SaaS", "2 hours ago"]);
  assert.doesNotMatch(view.selected, /last 12 hours/, "not urgent: no urgency claim");
  assert.match(describePriority({ key: "x", type: "reply" }, { ...reply, rank: 1 }, "pending").selected, /last 12 hours and scored 80\+/);
  for (const text of [view.title, view.context, view.why, view.selected, ...view.source]) assert.doesNotMatch(String(text), /\d+\s*%|guarantee/i);
  // A card that left Home: its kind only, nothing stale
  const gone = describePriority({ key: "draft:z", type: "post" }, undefined, "gone");
  assert.deepEqual([gone.title, gone.context, gone.why, gone.source], ["Post draft", null, null, []]);
});

test("summary: new today vs waiting from earlier; the scan line says 'today' only for a scan today", () => {
  const midnight = new Date("2026-11-27T00:00:00Z");
  const today = { foundAt: "2026-11-27T08:00:00Z" };
  const earlier = { foundAt: "2026-11-25T08:00:00Z" };
  assert.equal(briefingSummary([today, today], ["2 replies ready"], midnight), "New today: 2 replies ready.");
  assert.equal(briefingSummary([earlier], ["1 post ready for review"], midnight), "Waiting from earlier: 1 post ready for review.");
  assert.equal(
    briefingSummary([today, earlier, {}], ["1 reply ready", "1 post ready for review", "1 reminder"], midnight),
    "On Home: 1 reply ready, 1 post ready for review and 1 reminder. 1 of 3 are new today.",
  );
  assert.equal(briefingSummary([], [], midnight), "");
  const rel = () => "2 days ago";
  assert.equal(scanLine(new Date("2026-11-27T09:14:00Z"), midnight, "UTC", rel), "Scout last scanned your watchlist today at 9:14 AM.");
  assert.equal(scanLine(new Date("2026-11-26T23:59:00Z"), midnight, "UTC", rel), "Scout last scanned your watchlist 2 days ago.");
  assert.equal(scanLine(null, midnight, "UTC", rel), null);
});

test("card anchors are safe ids", () => {
  assert.equal(cardAnchor("task:0b5c2a52-6f0e-4b8e-9a51-6c1b2f3a4d5e:2026-11-27"), "card-task-0b5c2a52-6f0e-4b8e-9a51-6c1b2f3a4d5e-2026-11-27");
  assert.match(cardAnchor(`opportunity:"><script>`), /^card-[a-z0-9-]+$/i);
});

// ---- Database: states ------------------------------------------------------------------------

test("new user: setup steps to real pages, an empty baseline, no paid calls", async () => {
  const me = await newProfile();
  const { briefing } = await briefingFor(me.id);
  assert.equal(briefing.state, "setup");
  assert.deepEqual(briefing.priorities, []);
  assert.deepEqual(
    briefing.steps.map((step) => (step.kind === "link" ? step.href : step.kind)),
    ["/watchlist", "/strategy"],
    "the Brain exists; no watchlist and no plan yet",
  );
  assert.deepEqual((await rows(me.id)).map((r) => r.items), [[]]);
  assertNoPaidCalls();
});

test("missing X connection (sign-in with X on): a Connect X step, no X call", async () => {
  const me = await newProfile();
  process.env.X_OAUTH_ENABLED = "true";
  try {
    const { briefing } = await briefingFor(me.id);
    const step = briefing.steps.find((st) => st.kind === "link" && st.href === "/api/x/oauth/start");
    assert.ok(step, "connect step offered");
  } finally {
    process.env.X_OAUTH_ENABLED = "false";
  }
  assertNoPaidCalls();
});

test("watchlist but never scanned: 'Run your first scan'; scanned with nothing pending: caught up", async () => {
  const me = await newProfile();
  await watchSomeone(me.id);
  assert.deepEqual((await briefingFor(me.id)).briefing.steps.map((st) => st.kind), ["scan", "link"]);
  await db.insert(s.scoutRunsTable).values({ profileId: me.id, status: "completed", completedAt: new Date() });
  const { briefing } = await briefingFor(me.id);
  assert.equal(briefing.state, "caught_up");
  assert.equal(briefing.canScan, true);
  assert.match(briefing.scan ?? "", /today at/);
  assertNoPaidCalls();
});

// ---- Database: a real day ------------------------------------------------------------------------

test("real data: three priorities that are inbox cards (no duplicates, nothing invented)", async () => {
  const me = await newProfile();
  // Found just now (ageHours 0), so "new today" holds even right after midnight
  const opp = await opportunity(me.id, { ageHours: 0 });
  await replyFor(opp.id);
  const draft = await scoutDraft(me.id);
  const l = await lead(me.id);
  await opportunity(me.id, { score: 70, ageHours: 0, author: "other", content: "Any tips for cold outreach?" });

  const { inbox, briefing } = await briefingFor(me.id);
  assert.equal(briefing.state, "plan");
  const keys = briefing.priorities.map((p) => p.key);
  assert.equal(keys.length, 3);
  assert.equal(new Set(keys).size, 3, "no priority twice");
  const inboxKeys = new Set(inbox.items.map((i) => i.key));
  for (const key of keys) assert.ok(inboxKeys.has(key), `${key} is a card on Home`);
  // Day 57 lane order: Engage (the strongest match, not the second conversation), Create, Convert
  assert.deepEqual(keys, [`opportunity:${opp.id}`, `draft:${draft.id}`, `lead:${l.id}`]);
  assert.deepEqual(
    briefing.priorities.map((p) => [p.title, p.status]),
    [
      ["Reply to @founder", "pending"],
      ["Review your next post", "pending"],
      ["Possible customer: @buyer", "pending"],
    ],
  );
  assert.deepEqual(briefing.progress, { reviewed: 0, total: 3 });
  assert.match(briefing.summary, /^New today: /);
  // Deliverable: the briefing as the user sees it, from this test data
  console.log("EXAMPLE BRIEFING", JSON.stringify({ summary: briefing.summary, scan: briefing.scan, progress: briefing.progress, priorities: briefing.priorities }, null, 2));
  assertNoPaidCalls();
});

test("decisions in the inbox update the briefing: approve and decline are reviewed, the baseline holds", async () => {
  const me = await newProfile();
  const opp = await opportunity(me.id);
  await replyFor(opp.id);
  const draft = await scoutDraft(me.id);
  const l = await lead(me.id);
  const first = (await briefingFor(me.id)).briefing.priorities.map((p) => p.key);

  const profile = await getProfile(me.id);
  assert.ok((await actOnItem(profile, `draft:${draft.id}`, "approve")).ok);
  assert.ok((await actOnItem(profile, `lead:${l.id}`, "dismiss")).ok);
  ai.calls.length = 0;
  // Something new arrives after the decisions: it doesn't take a reviewed slot
  await opportunity(me.id, { score: 95, author: "late" });

  const { briefing } = await briefingFor(me.id);
  assert.deepEqual(briefing.priorities.map((p) => p.key), first, "same three, same order");
  assert.deepEqual(
    briefing.priorities.map((p) => p.status),
    ["pending", "approved", "dismissed"],
  );
  assert.deepEqual(briefing.progress, { reviewed: 2, total: 3 });
  const approved = briefing.priorities.find((p) => p.status === "approved")!;
  assert.equal(approved.title, "Post draft", "described by kind once it left Home");
  assertNoPaidCalls();
});

test("a deleted source: 'no longer on Home', no stale text, not counted", async () => {
  const me = await newProfile();
  const draft = await scoutDraft(me.id);
  assert.equal((await briefingFor(me.id)).briefing.priorities[0].status, "pending");
  await db.delete(s.contentDraftsTable).where(eq(s.contentDraftsTable.id, draft.id));
  const { briefing } = await briefingFor(me.id);
  assert.equal(briefing.priorities[0].status, "gone");
  assert.equal(briefing.priorities[0].context, null);
  assert.deepEqual(briefing.progress, { reviewed: 0, total: 0 });
});

test("a quiet morning fills up later: free slots take new work, once", async () => {
  const me = await newProfile();
  await briefingFor(me.id);
  assert.deepEqual((await rows(me.id))[0].items, []);
  const draft = await scoutDraft(me.id);
  const { briefing } = await briefingFor(me.id);
  assert.deepEqual(briefing.priorities.map((p) => p.key), [`draft:${draft.id}`]);
  assert.equal((await rows(me.id)).length, 1, "still one row for the day");
});

test("concurrent requests (tabs) make one baseline, and all see the same priorities", async () => {
  const me = await newProfile();
  const opp = await opportunity(me.id);
  await replyFor(opp.id);
  await scoutDraft(me.id);
  const results = await Promise.all(Array.from({ length: 5 }, () => briefingFor(me.id)));
  const lists = results.map((r) => JSON.stringify(r.briefing.priorities.map((p) => p.key)));
  assert.equal(new Set(lists).size, 1);
  assert.equal((await rows(me.id)).length, 1);
  // Concurrent top-ups of a quiet day: one wins, nobody gets a different list
  const quiet = await newProfile();
  await briefingFor(quiet.id);
  await scoutDraft(quiet.id);
  const filled = await Promise.all(Array.from({ length: 4 }, () => briefingFor(quiet.id)));
  assert.equal(new Set(filled.map((r) => JSON.stringify(r.briefing.priorities.map((p) => p.key)))).size, 1);
  assert.equal((await rows(quiet.id))[0].items.length, 1);
});

test("local days: the user's time zone decides the day; midnight starts a new baseline; UTC without one", async () => {
  const me = await newProfile();
  // No time zone stored: UTC (documented fallback, never the server's zone)
  const noon = new Date("2026-11-27T12:00:00Z");
  assert.equal((await briefingFor(me.id, noon)).inbox.local.date, "2026-11-27");

  await setTimeZone(me.id, "America/Los_Angeles");
  // 07:30 UTC is still Nov 26 in Los Angeles (UTC-8)
  const beforeMidnight = new Date("2026-11-27T07:30:00Z");
  const afterMidnight = new Date("2026-11-27T08:30:00Z");
  const a = await briefingFor(me.id, beforeMidnight);
  assert.equal(a.inbox.local.date, "2026-11-26");
  assert.match(a.inbox.greeting, /evening/i, "23:30 local");
  const b = await briefingFor(me.id, afterMidnight);
  assert.equal(b.inbox.local.date, "2026-11-27");
  const days = (await rows(me.id)).map((r) => r.day).sort();
  assert.deepEqual(days, ["2026-11-26", "2026-11-27"], "one row per local day; the UTC row and the LA row for the 27th are the same day");
});

test("old days are deleted when a new day starts (two weeks kept)", async () => {
  const me = await newProfile();
  await db.insert(s.dailyBriefingsTable).values([
    { profileId: me.id, day: "2026-10-01", items: [] },
    { profileId: me.id, day: "2026-11-20", items: [] },
  ]);
  await briefingFor(me.id, new Date("2026-11-27T12:00:00Z"));
  assert.deepEqual((await rows(me.id)).map((r) => r.day).sort(), ["2026-11-20", "2026-11-27"]);
});

test("isolation: one user's items and decisions never reach another's briefing", async () => {
  const me = await newProfile();
  const other = await newProfile();
  const mine = await scoutDraft(me.id);
  const theirs = await scoutDraft(other.id);
  // The other user tries to decide on my draft: refused, my priority stays pending
  assert.equal((await actOnItem(await getProfile(other.id), `draft:${mine.id}`, "approve")).ok, false);
  const a = await briefingFor(me.id);
  const b = await briefingFor(other.id);
  assert.deepEqual(a.briefing.priorities.map((p) => [p.key, p.status]), [[`draft:${mine.id}`, "pending"]]);
  assert.deepEqual(b.briefing.priorities.map((p) => p.key), [`draft:${theirs.id}`]);
  const stored = await db
    .select()
    .from(s.dailyBriefingsTable)
    .where(and(eq(s.dailyBriefingsTable.profileId, other.id)));
  assert.ok(stored.every((r) => r.items.every((e) => e.key !== `draft:${mine.id}`)));
});

test("at the spending limit the briefing still opens and costs $0", async () => {
  const me = await newProfile();
  await setOverrides(me.id, { monthlyApiCapUsd: 0 });
  const opp = await opportunity(me.id);
  await replyFor(opp.id);
  await scoutDraft(me.id);
  const usageBefore = await aiUsageRows(me.id);
  const { briefing } = await briefingFor(me.id);
  assert.equal(briefing.state, "plan");
  assert.equal(briefing.priorities.length, 2);
  assert.equal(await aiUsageRows(me.id), usageBefore, "no AI usage recorded");
  assertNoPaidCalls();
});

test("opening Home never calls OpenAI, X, a Brain rebuild or preparation: the code has no path to them", () => {
  for (const file of ["services/briefing/dailyBriefing.ts", "lib/briefing/briefing.ts", "db/queries/briefings.ts", "components/inbox/DailyBriefing.tsx", "components/inbox/PriorityList.tsx"]) {
    const code = readFileSync(file, "utf8");
    assert.doesNotMatch(code, /openai|getOpenAI|fetch\(|xClient|services\/x\/(?!oauthConnection)|prepareInbox|preparePost|analyzeBrain|syncX|runScout\(/i, file);
  }
});

// ---- Final validation (Day 49) ---------------------------------------------------------

test("reviewed, approved and published stay distinct: published only when the publication record says so", async () => {
  const me = await newProfile();
  const a = await scoutDraft(me.id, "First draft.");
  const first = (await briefingFor(me.id)).briefing.priorities.map((p) => p.key);
  assert.deepEqual(first, [`draft:${a.id}`]);
  const profile = await getProfile(me.id);
  assert.ok((await actOnItem(profile, `draft:${a.id}`, "approve")).ok);
  ai.calls.length = 0;

  let view = (await briefingFor(me.id)).briefing;
  assert.equal(view.priorities[0].status, "approved", "approved, not published");
  // A publication that's still on its way doesn't count as published
  await db.insert(s.xPublicationsTable).values({ profileId: me.id, draftId: a.id, text: "First draft.", status: "scheduled" });
  view = (await briefingFor(me.id)).briefing;
  assert.equal(view.priorities[0].status, "approved");
  await db.update(s.xPublicationsTable).set({ status: "published" }).where(eq(s.xPublicationsTable.draftId, a.id));
  view = (await briefingFor(me.id)).briefing;
  assert.equal(view.priorities[0].status, "published");
  assert.equal(view.progress.reviewed, 1, "published is also reviewed");
  // Someone else's published publication never marks my post
  const other = await newProfile();
  const theirs = await scoutDraft(other.id);
  await db.insert(s.xPublicationsTable).values({ profileId: other.id, draftId: theirs.id, text: "x", status: "published" });
  assert.equal((await briefingFor(other.id)).briefing.priorities[0].status, "published");
  assert.equal((await briefingFor(me.id)).briefing.priorities.filter((p) => p.status === "published").length, 1);
  assertNoPaidCalls();
});

test("a time zone change mid-day: the new zone's local day decides; the old day's row stays as it was", async () => {
  const me = await newProfile();
  await scoutDraft(me.id);
  const at = new Date("2026-11-27T10:00:00Z");
  await setTimeZone(me.id, "Europe/Belgrade"); // 11:00, Nov 27
  const morning = await briefingFor(me.id, at);
  assert.equal(morning.inbox.local.date, "2026-11-27");
  // Same moment, a zone where it's still Nov 26: that day's own baseline
  await setTimeZone(me.id, "Pacific/Pago_Pago"); // 23:00, Nov 26
  const moved = await briefingFor(me.id, at);
  assert.equal(moved.inbox.local.date, "2026-11-26");
  assert.match(moved.inbox.greeting, /evening/i);
  // Back again: the Nov 27 row is reused, not remade
  await setTimeZone(me.id, "Europe/Belgrade");
  const back = await briefingFor(me.id, at);
  assert.deepEqual(back.briefing.priorities.map((p) => p.key), morning.briefing.priorities.map((p) => p.key));
  assert.deepEqual((await rows(me.id)).map((r) => r.day).sort(), ["2026-11-26", "2026-11-27"]);
});

test("across local midnight: yesterday's progress stays yesterday's; today starts fresh from what's still open", async () => {
  const me = await newProfile();
  await setTimeZone(me.id, "Europe/Belgrade");
  const opp = await opportunity(me.id, { ageHours: 0 });
  await replyFor(opp.id);
  const draft = await scoutDraft(me.id);
  const late = new Date(Date.now()); // the fixtures are "now"; the day is whatever Belgrade says now
  const today = (await briefingFor(me.id, late)).briefing;
  const profile = await getProfile(me.id);
  assert.ok((await actOnItem(profile, `draft:${draft.id}`, "approve")).ok);
  ai.calls.length = 0;
  // One minute past the next local midnight, by the calendar: a day the clocks change isn't 24 hours long
  const local = (await briefingFor(me.id, late)).inbox.local;
  const nextDay = new Date(Date.parse(local.date) + 24 * HOUR).toISOString().slice(0, 10);
  const nextMidnight = zonedTimeToUtc(nextDay, "00:01", "Europe/Belgrade")!;
  const tomorrow = (await briefingFor(me.id, nextMidnight)).briefing;
  assert.equal(today.priorities.length, 2);
  assert.deepEqual(tomorrow.priorities.map((p) => p.key), [`opportunity:${opp.id}`], "the approved post isn't carried over");
  assert.deepEqual(tomorrow.progress, { reviewed: 0, total: 1 });
  assert.equal((await rows(me.id)).length, 2);
  assertNoPaidCalls();
});

test("stale sources: an expired conversation and a snoozed item are shown as such, never with a link", async () => {
  const me = await newProfile();
  const opp = await opportunity(me.id, { ageHours: 0 });
  const draft = await scoutDraft(me.id);
  const before = (await briefingFor(me.id)).briefing;
  assert.equal(before.priorities.length, 2);
  // The conversation ages out of Home (older than 48 hours)
  const old = new Date(Date.now() - 60 * HOUR);
  await db.update(s.opportunitiesTable).set({ createdAt: old, postedAt: old }).where(eq(s.opportunitiesTable.id, opp.id));
  await db.insert(s.inboxDecisionsTable).values({ profileId: me.id, itemKey: `draft:${draft.id}`, itemType: "post", decision: "snoozed", snoozedUntil: new Date(Date.now() + 24 * HOUR) });
  const after = (await briefingFor(me.id)).briefing;
  const status = Object.fromEntries(after.priorities.map((p) => [p.key, p.status]));
  assert.equal(status[`opportunity:${opp.id}`], "gone");
  assert.equal(status[`draft:${draft.id}`], "snoozed");
  assert.ok(after.priorities.every((p) => p.status !== "pending" && p.context === null), "no stale text, no link");
  assert.deepEqual(after.progress, { reviewed: 0, total: 1 }, "snoozed counts, unreviewed; gone doesn't count");
});

