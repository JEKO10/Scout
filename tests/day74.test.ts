// Day 74 activation and retention: weekly cohorts, the activation funnel and
// the top blockers in the internal beta overview. Synthetic testers only.
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";

import { eq } from "drizzle-orm";

import { BetaOverview } from "@/components/beta/BetaOverview";
import db from "@/db";
import { getOpenGrant } from "@/db/queries/betaGrants";
import { countInvitations, getTesterRows } from "@/db/queries/betaOverview";
import * as s from "@/db/schema";
import { activation, blockerOf, cohorts, isQuiet, lastSeen, retention, type TesterRow, topBlockers } from "@/lib/beta/overview";
import { extendGrant, revokeAccess } from "@/services/beta/grants";

import { cleanup, newProfile, rememberXUsage } from "./helpers/db";
import { watchSomeone } from "./helpers/fixtures";
import { installMocks } from "./helpers/mocks";

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);

const DAY = 86_400_000;

/** Joined and did nothing else */
const NEW: TesterRow = {
  profileId: "p",
  acceptedAt: new Date("2026-12-09T22:00:00Z"),
  accessEnded: false,
  accessEndedAt: null,
  onboarded: false,
  hasBrain: false,
  watched: 0,
  topics: 0,
  scansCompleted: 0,
  scansFailed: 0,
  scansEmpty: 0,
  lastScanFailed: false,
  recommendations: 0,
  recommendationsUsed: 0,
  recommendationsDismissed: 0,
  drafts: 0,
  approved: 0,
  declined: 0,
  usedText: false,
  spentMicros: 0,
  refused: 0,
  activeDays: [],
  firstUsefulAt: null,
};
const SCANNED: TesterRow = { ...NEW, onboarded: true, hasBrain: true, watched: 5, scansCompleted: 1, recommendations: 3 };

test("cohorts: by the UTC week they joined, Monday to Sunday, newest first", () => {
  const now = new Date("2026-12-16T09:00:00Z");
  const joined = (at: string, more: Partial<TesterRow> = {}): TesterRow => ({ ...NEW, acceptedAt: new Date(at), ...more });
  const list = cohorts(
    [
      joined("2026-12-06T23:59:59Z", { activeDays: ["2026-12-07", "2026-12-13"], firstUsefulAt: new Date("2026-12-07T01:59:59Z") }), // Sunday
      joined("2026-12-07T00:00:00Z", { activeDays: ["2026-12-08"] }), // Monday
      joined("2026-12-13T23:00:00Z"), // Sunday of the same week
      joined("2026-12-15T08:00:00Z", { activeDays: ["2026-12-15", "2026-12-16"] }), // yesterday
    ],
    now,
  );
  assert.deepEqual(list, [
    {
      week: "2026-12-14",
      testers: 1,
      retention: [{ day: 1, returned: 0, eligible: 0 }, { day: 3, returned: 0, eligible: 0 }, { day: 7, returned: 0, eligible: 0 }],
      useful: { medianMs: null, reached: 0, total: 1 },
    },
    {
      week: "2026-12-07",
      testers: 2,
      retention: [{ day: 1, returned: 1, eligible: 2 }, { day: 3, returned: 0, eligible: 1 }, { day: 7, returned: 0, eligible: 1 }],
      useful: { medianMs: null, reached: 0, total: 2 },
    },
    {
      week: "2026-11-30",
      testers: 1,
      retention: [{ day: 1, returned: 1, eligible: 1 }, { day: 3, returned: 0, eligible: 1 }, { day: 7, returned: 1, eligible: 1 }],
      useful: { medianMs: 2 * 3_600_000, reached: 1, total: 1 },
    },
  ]);
  assert.deepEqual(cohorts([], now), []);
});

test("retention leaves out someone whose access ended by that day", () => {
  const ended: TesterRow = { ...NEW, accessEnded: true, accessEndedAt: new Date("2026-12-12T12:00:00Z"), activeDays: ["2026-12-10"] };
  assert.deepEqual(retention([ended], new Date("2026-12-30T00:00:00Z")), [
    { day: 1, returned: 1, eligible: 1 },
    { day: 3, returned: 0, eligible: 0 },
    { day: 7, returned: 0, eligible: 0 },
  ]);
});

test("the funnel counts up to the furthest step, and everyone stops at most once", () => {
  const testers: TesterRow[] = [
    NEW,
    { ...NEW, onboarded: true, hasBrain: true },
    SCANNED,
    { ...SCANNED, recommendationsUsed: 1, watched: 0 }, // emptied the watchlist afterwards
    { ...SCANNED, firstUsefulAt: new Date(NEW.acceptedAt.getTime() + DAY) },
  ];
  const steps = activation(testers);
  assert.deepEqual(steps.map((step) => step.count), [5, 4, 4, 3, 3, 3, 2]);
  assert.deepEqual(steps.map((step) => step.stopped), [1, 0, 1, 0, 0, 1, 0]);
  // A Studio post proves nothing about scans, and a useful moment before joining isn't the beta's
  const studio: TesterRow = { ...NEW, onboarded: true, hasBrain: true, drafts: 2, approved: 1, usedText: true };
  assert.equal(activation([studio]).findLast((step) => step.count === 1)!.label, "Scout Brain created");
  assert.equal(activation([{ ...NEW, firstUsefulAt: new Date(NEW.acceptedAt.getTime() - 1) }]).at(-1)!.count, 0);
  assert.ok(activation([]).every((step) => step.count === 0 && step.stopped === 0));
});

test("a discovery topic is enough to scan: no watchlist needed, and no watchlist blocker", async () => {
  const topicOnly: TesterRow = { ...NEW, onboarded: true, hasBrain: true, topics: 1 };
  assert.equal(activation([topicOnly]).findLast((step) => step.count === 1)!.label, "Added accounts or a discovery topic");
  assert.equal(blockerOf(topicOnly), "Never scanned");
  assert.equal(blockerOf({ ...topicOnly, topics: 0 }), "Nothing to scan (no active accounts or topics)");

  const p = await newProfile();
  await db.update(s.betaGrantsTable).set({ plan: "starter", expiresAt: new Date(Date.now() + DAY) }).where(eq(s.betaGrantsTable.userId, p.userId));
  const topic = { profileId: p.id, name: "Pricing", keywords: ["pricing"] };
  await db.insert(s.discoveryTopicsTable).values([topic, { ...topic, name: "Paused", isActive: false }]);
  const account = await watchSomeone(p.id);
  const sources = async () => {
    const row = (await getTesterRows()).find((r) => r.profileId === p.id)!;
    return [row.watched, row.topics];
  };
  assert.deepEqual(await sources(), [1, 1], "a paused topic isn't searched");
  await db.update(s.watchlistAccountsTable).set({ isActive: false }).where(eq(s.watchlistAccountsTable.id, account.id));
  assert.deepEqual(await sources(), [0, 1], "nor a paused account scanned");
});

test("quiet testers: three UTC days without a visit, only while they have access", () => {
  const at = (day: string) => new Date(`${day}T00:30:00Z`);
  assert.equal(lastSeen(NEW), "2026-12-09");
  assert.equal(isQuiet(NEW, at("2026-12-11")), false);
  assert.equal(isQuiet(NEW, at("2026-12-12")), true);
  const visited = { ...NEW, activeDays: ["2026-12-11", "2026-12-10"] };
  assert.equal(lastSeen(visited), "2026-12-11");
  assert.equal(isQuiet(visited, at("2026-12-13")), false);
  assert.equal(isQuiet({ ...NEW, accessEnded: true }, at("2026-12-20")), false);
});

test("top blockers: most testers first, then the ones with more quiet testers", () => {
  const now = new Date("2026-12-14T09:00:00Z");
  const here = { activeDays: ["2026-12-14"] };
  const list = topBlockers(
    [{ ...SCANNED, ...here }, { ...NEW, onboarded: true, hasBrain: true }, NEW, { ...NEW, ...here }, { ...SCANNED, usedText: true }],
    now,
  );
  assert.deepEqual(list, [
    { blocker: "Onboarding not finished", count: 2, quiet: 1 },
    { blocker: "Nothing to scan (no active accounts or topics)", count: 1, quiet: 1 },
    { blocker: "Nothing approved or copied yet", count: 1, quiet: 0 },
  ]);
});

test("access ended: by revoking or expiry, but not for a tester who pays", async () => {
  const p = await newProfile();
  const accepted = new Date(Date.now() - 10 * DAY);
  const expired = new Date(Date.now() - 2 * DAY);
  const revoked = new Date(Date.now() - DAY);
  const grant = (values: Partial<typeof s.betaGrantsTable.$inferInsert>) => db.update(s.betaGrantsTable).set(values).where(eq(s.betaGrantsTable.userId, p.userId));
  const plan = (value: "free" | "starter") => db.update(s.profilesTable).set({ plan: value }).where(eq(s.profilesTable.id, p.id));
  const ended = async () => {
    const row = (await getTesterRows()).find((r) => r.profileId === p.id)!;
    assert.equal(row.accessEnded, row.accessEndedAt !== null);
    assert.equal(blockerOf(row) === "Access ended", row.accessEnded);
    return row.accessEndedAt?.getTime() ?? null;
  };
  await plan("free");
  await grant({ plan: "starter", acceptedAt: accepted, expiresAt: new Date(Date.now() + DAY) });
  assert.equal(await ended(), null);
  await grant({ expiresAt: expired });
  assert.equal(await ended(), expired.getTime());
  await grant({ revokedAt: revoked });
  assert.equal(await ended(), expired.getTime(), "it was over before it was revoked");
  await plan("starter");
  assert.equal(await ended(), revoked.getTime(), "nothing outlives a revoked one");
  await grant({ revokedAt: null });
  assert.equal(await ended(), null, "a paid plan outlives an expired invitation");
});

test("invitation counts: a paying tester is active, and an extended invitation isn't a revoked one", async () => {
  const before = await countInvitations();
  const p = await newProfile();
  const change = async () => {
    const now = await countInvitations();
    return [now.open - before.open, now.accepted - before.accepted, now.expired - before.expired, now.revoked - before.revoked];
  };
  await db.update(s.profilesTable).set({ plan: "free" }).where(eq(s.profilesTable.id, p.id));
  await db.update(s.betaGrantsTable).set({ plan: "starter", expiresAt: new Date(Date.now() - DAY) }).where(eq(s.betaGrantsTable.userId, p.userId));
  assert.deepEqual(await change(), [0, 0, 1, 0]);
  await db.update(s.profilesTable).set({ plan: "pro" }).where(eq(s.profilesTable.id, p.id));
  assert.deepEqual(await change(), [0, 1, 0, 0]);
  const [grant] = await db.select().from(s.betaGrantsTable).where(eq(s.betaGrantsTable.userId, p.userId));
  assert.ok((await extendGrant(grant.id, { days: 7, grantedBy: "tests" })).ok);
  assert.deepEqual(await change(), [0, 1, 0, 0]);
  const open = (await getOpenGrant(p.userId))!;
  assert.ok((await revokeAccess(open.id, { reason: "test" })).ok);
  assert.deepEqual(await change(), [0, 0, 0, 1]);
});

test("the overview shows cohorts, funnel and blockers without anything personal, to internal accounts only", async () => {
  const p = await newProfile();
  await db
    .update(s.betaGrantsTable)
    .set({ plan: "starter", acceptedAt: new Date(Date.now() - 5 * DAY), expiresAt: new Date(Date.now() + DAY) })
    .where(eq(s.betaGrantsTable.userId, p.userId));
  const [grant] = await db.select().from(s.betaGrantsTable).where(eq(s.betaGrantsTable.userId, p.userId));
  const page = JSON.stringify(await BetaOverview());
  for (const text of ["Stopped here", "Joined in the week of", "Everyone", "Top blockers", "Gone quiet", p.id.slice(0, 8)]) assert.ok(page.includes(text), text);
  assert.ok(!page.includes(grant.email) && !page.includes(p.userId));
  assert.match(readFileSync("app/dev/runs/page.tsx", "utf8"), /profile\.plan === "internal" && <BetaOverview \/>/);
});
