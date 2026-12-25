// Day 73 Weekly Growth Review: whole weeks in the user's time zone, counts of
// what Scout recorded (theirs only, never text), numbers X reported or none at
// all, a fixed-rule focus, an email that is written but never sent, and
// nothing of it while the flag is off. No AI and no X calls. How the page
// looks in a browser isn't covered here.
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import * as s from "@/db/schema";
import { activeEmailProvider, type EmailMessage, sendEmail } from "@/lib/email/provider";
import { weeklyReviewEnabled } from "@/lib/features";
import { weeklyReviewEmail } from "@/lib/review/email";
import { activityRows, chooseWeek, ENGAGEMENT_NOTE, engagementRows, engagementStatus, type FocusInput, MAX_FOCUS, NO_ENGAGEMENT, type WeekCounts, weekFocus, weekWindow } from "@/lib/review/week";
import { trackDaily } from "@/services/analytics/track";
import { buildWeeklyReview } from "@/services/review/weeklyReview";

import { cleanup, getProfile, newProfile, rememberXUsage } from "./helpers/db";
import { draft, opportunity, watchSomeone, xAccount } from "./helpers/fixtures";
import { ai, installMocks, nextId, x } from "./helpers/mocks";

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  ai.calls.length = 0;
  x.calls.length = 0;
});
afterEach(() => {
  delete process.env.WEEKLY_REVIEW_ENABLED;
});

const source = (path: string) => readFileSync(join(__dirname, "..", path), "utf8");

/** A Wednesday. Last week is Dec 14 to 20, the week before it Dec 7 to 13 (UTC). */
const NOW = new Date("2026-12-23T12:00:00Z");
const LAST = new Date("2026-12-16T10:00:00Z");
const BEFORE = new Date("2026-12-09T10:00:00Z");
const THIS = new Date("2026-12-22T10:00:00Z");

const COUNTS: WeekCounts = { found: 0, approvedReplies: 0, approvedPosts: 0, openedReplies: 0, copiedReplies: 0, confirmedReplies: 0, confirmedPosts: 0 };

async function me() {
  const { id } = await newProfile();
  return getProfile(id);
}
/** A conversation found at `at`, its reply opened or copied then */
async function handed(profileId: string, at: Date, values: Partial<typeof s.replyIntentsTable.$inferInsert> = {}) {
  const row = await opportunity(profileId);
  await db.update(s.opportunitiesTable).set({ createdAt: at }).where(eq(s.opportunitiesTable.id, row.id));
  await db.insert(s.replyIntentsTable).values({ profileId, opportunityId: row.id, platformPostId: row.platformPostId, text: "SECRETWORD", source: "x_web_intent", previousStatus: "new", openedAt: at, ...values });
}
const decided = (profileId: string, at: Date, itemType: "reply" | "post" | "conversation", topic: string | null = null, decision: "approved" | "declined" = "approved") =>
  db.insert(s.inboxDecisionsTable).values({ profileId, itemKey: `test:${nextId()}`, itemType, decision, meta: { topic }, createdAt: at });

// ---- Weeks (pure) -----------------------------------------------------------------------

test("weeks run Monday to Sunday in the user's zone, across a clock change and a new year", () => {
  const utc = weekWindow("last", "UTC", NOW);
  assert.deepEqual([utc.from, utc.to, utc.previousFrom].map((d) => d.toISOString().slice(0, 16)), ["2026-12-14T00:00", "2026-12-21T00:00", "2026-12-07T00:00"]);
  assert.equal(utc.label, "Dec 14 to Dec 20");

  // Clocks go forward in Belgrade on Sunday, March 29: that week is an hour short
  const spring = weekWindow("last", "Europe/Belgrade", new Date("2026-04-01T12:00:00Z"));
  assert.equal(spring.from.toISOString(), "2026-03-22T23:00:00.000Z");
  assert.equal(spring.to.toISOString(), "2026-03-29T22:00:00.000Z");

  // Still Sunday in UTC, already Monday in Tokyo
  const edge = new Date("2026-12-20T16:00:00Z");
  assert.equal(weekWindow("last", "UTC", edge).label, "Dec 7 to Dec 13");
  assert.equal(weekWindow("last", "Asia/Tokyo", edge).label, "Dec 14 to Dec 20");

  const running = weekWindow("this", "UTC", new Date("2027-01-01T08:00:00Z"));
  assert.equal(running.label, "Dec 28 to Jan 3");
  assert.equal(running.to.toISOString(), "2027-01-01T08:00:00.000Z", "never past now");
});

test("the week shown: the one asked for, else the last full one, else the running one for a new account", () => {
  const old = new Date("2026-11-01T00:00:00Z");
  assert.equal(chooseWeek("", old, "UTC", NOW).which, "last");
  assert.equal(chooseWeek("nonsense", old, "UTC", NOW).which, "last");
  assert.equal(chooseWeek("", THIS, "UTC", NOW).which, "this");
  assert.equal(chooseWeek("last", THIS, "UTC", NOW).which, "last");
  assert.equal(chooseWeek("this", old, "UTC", NOW).which, "this");
});

// ---- What is said (pure) ----------------------------------------------------------------

test("focus: the most limiting step first, at most two, and always something", () => {
  const input = (counts: Partial<WeekCounts>, rest: Partial<FocusInput> = {}): FocusInput => ({ counts: { ...COUNTS, ...counts }, engagement: "read", activeSources: 3, readyPosts: 0, topTopic: null, ...rest });
  const first = (i: FocusInput) => weekFocus(i)[0];
  assert.equal(first(input({}, { activeSources: 0 })).href, "/watchlist");
  assert.equal(first(input({})).title, "Run Scout");
  assert.match(first(input({ found: 5 })).why, /found 5 conversations/);
  assert.match(first(input({ found: 5, approvedReplies: 4, openedReplies: 1 })).why, /approved 4 replies and opened or copied 1/);
  assert.match(first(input({ found: 5, approvedReplies: 1, openedReplies: 1 }, { readyPosts: 1 })).why, /1 draft is ready/);
  assert.match(first(input({ found: 5, approvedReplies: 3, openedReplies: 3 }, { topTopic: "SaaS pricing" })).why, /SaaS pricing/);
  assert.match(first(input({ found: 5, approvedReplies: 1 })).why, /approved 1 reply and opened or copied 0/);
  const kept = first(input({ found: 5, openedReplies: 1 }));
  assert.equal(kept.title, "Keep the pace: 1 reply again");
  assert.doesNotMatch(kept.why, /approv/, "nothing was approved");
  assert.equal(first(input({ found: 5, approvedPosts: 1 })).title, "Add replies to your posts");
  assert.equal(weekFocus(input({ found: 5, approvedReplies: 3, openedReplies: 3 }, { engagement: "unread" }))[1].href, "/growth");
  assert.equal(weekFocus(input({}, { activeSources: 0, readyPosts: 2, engagement: "no_account" })).length, MAX_FOCUS);
});

test("numbers X didn't report are missing, never zero; unread weeks show none", () => {
  const window = { from: new Date("2026-12-14T00:00:00Z"), to: new Date("2026-12-21T00:00:00Z") };
  assert.equal(engagementStatus(null, 0, window), "unread");
  assert.equal(engagementStatus(BEFORE, 0, window), "unread");
  assert.equal(engagementStatus(LAST, 0, window), "partial");
  assert.equal(engagementStatus(null, 2, window), "partial", "from the user's own export");
  assert.equal(engagementStatus(window.to, 0, window), "read");

  assert.deepEqual(engagementRows(NO_ENGAGEMENT), []);
  assert.deepEqual(engagementRows({ ...NO_ENGAGEMENT, status: "unread" }), []);
  const rows = engagementRows({ ...NO_ENGAGEMENT, status: "read", posts: 2 });
  assert.deepEqual(rows.map((r) => r.value), ["2", "—", "—", "—"]);
  assert.match(rows[0].note, /may not have read them all/);
  assert.equal(rows[1].note, "Not reported");
  assert.equal(engagementRows({ ...NO_ENGAGEMENT, status: "read" })[1].note, "No posts to count");
  assert.equal(engagementRows({ ...NO_ENGAGEMENT, status: "read", followers: { net: -3, since: "2026-12-13" } })[3].value, "-3");
});

// ---- From stored data -------------------------------------------------------------------

test("counts: only the week's, only the user's, returned replies left out; no AI or X calls", async () => {
  const profile = await me();
  const other = await me();
  await watchSomeone(profile.id);
  await handed(profile.id, LAST);
  await handed(profile.id, LAST, { source: "clipboard", status: "confirmed", confirmedAt: LAST });
  await handed(profile.id, LAST, { status: "returned", returnedAt: LAST });
  await handed(profile.id, BEFORE);
  await handed(profile.id, THIS);
  await handed(other.id, LAST);
  for (const topic of ["SaaS pricing", "SaaS pricing", "Hiring"]) await decided(profile.id, LAST, "reply", topic);
  await decided(profile.id, LAST, "post");
  await decided(profile.id, LAST, "conversation");
  await decided(profile.id, LAST, "reply", null, "declined");
  await decided(profile.id, BEFORE, "post");
  await decided(other.id, LAST, "reply");
  const posted = await draft(profile.id);
  await db.update(s.contentDraftsTable).set({ status: "ready", publishedConfirmedAt: LAST }).where(eq(s.contentDraftsTable.id, posted.id));

  const review = await buildWeeklyReview(profile, "last", NOW);
  assert.deepEqual(review.counts, { found: 3, approvedReplies: 3, approvedPosts: 1, openedReplies: 1, copiedReplies: 1, confirmedReplies: 1, confirmedPosts: 1 });
  assert.deepEqual(review.previous, { ...COUNTS, found: 1, approvedPosts: 1, openedReplies: 1 });
  assert.match(review.focus[0].why, /SaaS pricing/);
  assert.equal(activityRows(review)[1].note, "3 replies, 1 post · 1 the week before");
  assert.ok(!JSON.stringify(review).includes("SECRETWORD"));

  const running = await buildWeeklyReview(profile, "this", NOW);
  assert.equal(running.counts.openedReplies, 1);
  assert.equal(running.previous, null, "a running week isn't compared");
  assert.deepEqual([ai.calls, x.calls], [[], []]);
});

test("a boundary moment belongs to one week; the saved time zone decides which", async () => {
  const profile = await me();
  // Sunday 23:30 UTC is Monday 00:30 in Belgrade
  await handed(profile.id, new Date("2026-12-20T23:30:00Z"));
  await handed(profile.id, new Date("2026-12-21T00:00:00Z"));
  const opened = async (week: string) => (await buildWeeklyReview(profile, week, NOW)).counts.openedReplies;
  assert.deepEqual([await opened("last"), await opened("this")], [1, 1]);
  await db.insert(s.notificationSettingsTable).values({ profileId: profile.id, timezone: "Europe/Belgrade" });
  assert.deepEqual([await opened("last"), await opened("this")], [0, 2]);
});

test("ready drafts: posted and archived ones don't count", async () => {
  const profile = await me();
  await watchSomeone(profile.id);
  await handed(profile.id, LAST);
  const [, posted, archived] = [await draft(profile.id), await draft(profile.id), await draft(profile.id)];
  await db.update(s.contentDraftsTable).set({ status: "ready" }).where(eq(s.contentDraftsTable.profileId, profile.id));
  await db.update(s.contentDraftsTable).set({ publishedConfirmedAt: BEFORE }).where(eq(s.contentDraftsTable.id, posted.id));
  await db.update(s.contentDraftsTable).set({ archivedAt: LAST }).where(eq(s.contentDraftsTable.id, archived.id));
  assert.match((await buildWeeklyReview(profile, "last", NOW)).focus[0].why, /^1 draft is ready/);
});

test("engagement: the week's posts still on X, and the follower change between two readings", async () => {
  const profile = await me();
  assert.equal((await buildWeeklyReview(profile, "last", NOW)).engagement.status, "no_account");
  const account = await xAccount(profile.id);
  assert.equal((await buildWeeklyReview(profile, "last", NOW)).engagement.status, "unread");

  const post = (publishedAt: Date, metrics: s.PostMetrics | null, extra = {}) => ({
    socialAccountId: account.id, platformPostId: nextId(), content: "SECRETWORD", publishedAt, metrics, metricsSource: "x_api" as const, metricsFetchedAt: NOW, ...extra,
  });
  await db.insert(s.postsTable).values([
    post(LAST, { likes: 5, replies: 2, reposts: 1, impressions: 400 }),
    post(LAST, { likes: 3, replies: 0, reposts: 0 }),
    post(LAST, null),
    post(LAST, { likes: 99, replies: 99, reposts: 99, impressions: 9_999 }, { unavailableAt: NOW }),
    post(BEFORE, { likes: 50, replies: 50, reposts: 50, impressions: 5_000 }),
    post(THIS, { likes: 70, replies: 70, reposts: 70, impressions: 7_000 }),
  ]);
  const reading = (day: string, followers: number) => ({ profileId: profile.id, socialAccountId: account.id, platform: "x" as const, day, capturedAt: new Date(`${day}T12:00:00Z`), followers });
  await db.insert(s.accountMetricSnapshotsTable).values([reading("2026-12-12", 100), reading("2026-12-19", 112), reading("2026-12-22", 150)]);

  const review = await buildWeeklyReview(profile, "last", NOW);
  assert.deepEqual(review.engagement, { status: "read", posts: 3, complete: true, impressions: 400, engagement: 11, followers: { net: 12, since: "2026-12-12" } });
  assert.ok(!JSON.stringify(review).includes("SECRETWORD"));
  assert.deepEqual(x.calls, []);
});

test("engagement: importing an export isn't reading X; a short read says posts may be missing", async () => {
  const profile = await me();
  const account = await xAccount(profile.id);
  // What importOwnPosts leaves behind: a sync time and CSV posts, here all from before the week
  await db.update(s.socialAccountsTable).set({ lastSyncedAt: NOW }).where(eq(s.socialAccountsTable.id, account.id));
  const post = (publishedAt: Date, metricsSource: "x_api" | "csv_import") => ({ socialAccountId: account.id, platformPostId: nextId(), content: "p", publishedAt, metrics: { likes: 1, replies: 0, reposts: 0 }, metricsSource, metricsFetchedAt: NOW });
  await db.insert(s.postsTable).values(post(BEFORE, "csv_import"));
  const engagement = async () => (await buildWeeklyReview(profile, "last", NOW)).engagement;
  assert.deepEqual(engagementRows(await engagement()), [], "unknown, not zero");
  assert.equal((await engagement()).status, "unread");

  await db.insert(s.postsTable).values(post(LAST, "csv_import"));
  assert.deepEqual([(await engagement()).status, (await engagement()).complete], ["partial", false]);

  // X returned a page that starts inside the week
  await db.insert(s.postsTable).values(post(new Date(LAST.getTime() + 1000), "x_api"));
  assert.deepEqual([(await engagement()).status, (await engagement()).posts, (await engagement()).complete], ["read", 2, false]);
  await db.insert(s.postsTable).values(post(BEFORE, "x_api"));
  assert.equal((await engagement()).complete, true);
});

test("followers: a reading taken after the user's week ended doesn't count toward it", async () => {
  const profile = await me();
  const account = await xAccount(profile.id);
  await db.insert(s.notificationSettingsTable).values({ profileId: profile.id, timezone: "America/New_York" });
  const reading = (at: string, followers: number) => ({ profileId: profile.id, socialAccountId: account.id, platform: "x" as const, day: at.slice(0, 10), capturedAt: new Date(at), followers });
  // Last week ends Monday 05:00 UTC in New York
  await db.insert(s.accountMetricSnapshotsTable).values([reading("2026-12-12T12:00:00Z", 100), reading("2026-12-19T12:00:00Z", 110), reading("2026-12-21T15:00:00Z", 500)]);
  assert.equal((await buildWeeklyReview(profile, "last", NOW)).engagement.followers?.net, 10);
});

test("followers: no reading during the week, no change claimed for it", async () => {
  const profile = await me();
  const account = await xAccount(profile.id);
  await db.insert(s.notificationSettingsTable).values({ profileId: profile.id, timezone: "Asia/Tokyo" });
  const reading = (at: string, followers: number) => ({ profileId: profile.id, socialAccountId: account.id, platform: "x" as const, day: at.slice(0, 10), capturedAt: new Date(at), followers });
  // In Tokyo last week starts on Sunday at 15:00 UTC, after both readings
  await db.insert(s.accountMetricSnapshotsTable).values([reading("2026-12-12T12:00:00Z", 100), reading("2026-12-13T10:00:00Z", 130)]);
  assert.equal((await buildWeeklyReview(profile, "last", NOW)).engagement.followers, null);
  await db.insert(s.accountMetricSnapshotsTable).values(reading("2026-12-17T10:00:00Z", 135));
  assert.equal((await buildWeeklyReview(profile, "last", NOW)).engagement.followers?.net, 35);
});

// ---- The email --------------------------------------------------------------------------

test("email: the same numbers in text and HTML, escaped, with a way to stop it", async () => {
  const profile = await me();
  const review = await buildWeeklyReview(profile, "last", NOW);
  review.focus = [{ title: "Keep the pace", why: `Topic: <img src=x onerror="alert(1)"> & co`, href: "/opportunities", action: "Open Opportunities" }];
  const urls = { appUrl: "https://scout.example", unsubscribeUrl: "https://scout.example/stop?a=1&b=2" };
  const email = weeklyReviewEmail(review, urls);
  assert.equal(email.subject, "Your week on X: Dec 14 to Dec 20");
  for (const body of [email.text, email.html]) {
    for (const row of activityRows(review)) assert.ok(body.includes(row.label), row.label);
    assert.ok(body.includes("https://scout.example/opportunities"));
    assert.ok(body.includes("https://scout.example/review?week=last"));
  }
  assert.ok(email.text.includes(ENGAGEMENT_NOTE.no_account));
  assert.ok(email.text.includes(urls.unsubscribeUrl));
  assert.ok(email.html.includes("stop?a=1&#38;b=2"));
  assert.ok(!email.html.includes("<img"), "stored words never become markup");
  assert.doesNotMatch(email.html, /<script|<img|src=x onerror="/);
});

test("email: no provider, so nothing is sent; the app never calls it", async () => {
  const message: EmailMessage = { to: "nobody@example.test", subject: "s", text: "t", html: "h" };
  assert.equal(activeEmailProvider(), null);
  assert.deepEqual(await sendEmail(message), { sent: false, reason: "no_provider" });

  const outbox: EmailMessage[] = [];
  assert.deepEqual(await sendEmail(message, { name: "fake", send: async (m) => void outbox.push(m) }), { sent: true });
  assert.deepEqual(outbox, [message]);
  await assert.rejects(sendEmail(message, { name: "down", send: async () => Promise.reject(new Error("refused")) }));

  for (const path of ["app/review/page.tsx", "services/review/weeklyReview.ts", "lib/review/email.ts", "services/scheduler/cleanup.ts"]) assert.doesNotMatch(source(path), /sendEmail/, path);
});

// ---- The flag and the page --------------------------------------------------------------

test("off unless exactly true; the page and its links check it; the page needs a session", () => {
  for (const value of [undefined, "", "1", "TRUE", "false"]) {
    if (value === undefined) delete process.env.WEEKLY_REVIEW_ENABLED;
    else process.env.WEEKLY_REVIEW_ENABLED = value;
    assert.equal(weeklyReviewEnabled(), false);
  }
  process.env.WEEKLY_REVIEW_ENABLED = "true";
  assert.equal(weeklyReviewEnabled(), true);

  const page = source("app/review/page.tsx");
  assert.match(page, /await requireProfile\(\);\s*if \(!weeklyReviewEnabled\(\)\) notFound\(\);/);
  assert.match(source("app/dashboard/page.tsx"), /\{weeklyReviewEnabled\(\) && \(\s*<Link href="\/review"/);
  assert.match(source("components/AppHeader.tsx"), /showReview=\{weeklyReviewEnabled\(\)\}/);
  assert.match(source("components/AppNav.tsx"), /href: "\/review"[^}]*review: true/);
  assert.match(source("proxy.ts"), /"\/review\/:path\*"/);
});

test("a view is counted once a day, with nothing about what was in it", async () => {
  const profile = await me();
  for (let i = 0; i < 2; i++) await trackDaily("weekly_review_viewed", profile.id);
  const rows = await db.select().from(s.analyticsEventsTable).where(eq(s.analyticsEventsTable.profileId, profile.id));
  assert.deepEqual(rows.map((r) => [r.name, r.props]), [["weekly_review_viewed", null]]);
});
