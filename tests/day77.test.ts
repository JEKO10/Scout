// Day 77 public launch readiness: creating an account without an invitation
// (only while NEXT_PUBLIC_REGISTRATION_OPEN is "true"), who that must never let
// back in, what the public pages say in each state, and the Instagram demand
// signal. Everything is off by default. No request leaves the machine.
import "./setup/env";

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, afterEach, before, test } from "node:test";

import { inArray } from "drizzle-orm";

import db from "@/db";
import { renewAsSelfServe } from "@/db/queries/betaGrants";
import { countInvitations, getTesterRows } from "@/db/queries/betaOverview";
import { getProfileById, getStoredProfileByUserId } from "@/db/queries/profiles";
import * as s from "@/db/schema";
import { CLIENT_EVENTS, FUNNEL } from "@/lib/analytics/events";
import { betaStage } from "@/lib/auth/registration";
import { type BetaGrant, SELF_SERVE, selfServeStep } from "@/lib/beta/access";
import { PLANS } from "@/lib/billing/plans";
import { instagramWaitlistEnabled } from "@/lib/features";
import * as landing from "@/lib/site/landing";
import { enterBilling, enterScout, maySelfServe } from "@/services/beta/access";
import { grantAccess, revokeAccess } from "@/services/beta/grants";
import { getBillingOverview } from "@/services/billing/account";

import { cleanup, newProfile, rememberXUsage, trackProfile } from "./helpers/db";
import { onPlan } from "./helpers/fixtures";

const DAY = 86_400_000;
const FLAG = "NEXT_PUBLIC_REGISTRATION_OPEN";
const read = (path: string) => readFileSync(path, "utf8");
const saved = { [FLAG]: process.env[FLAG], INSTAGRAM_WAITLIST_ENABLED: process.env.INSTAGRAM_WAITLIST_ENABLED };
const open = () => void (process.env[FLAG] = "true");
const close = () => void delete process.env[FLAG];
const restore = () => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
};

const people: string[] = [];
const person = () => {
  const id = `test-${randomUUID()}`;
  people.push(id);
  return { id, email: `${id}@Example.test`, emailVerified: true };
};
const DENIED = { ok: false, reason: "no_access" };
const grantsOf = (userId: string) => db.select().from(s.betaGrantsTable).where(inArray(s.betaGrantsTable.userId, [userId]));
async function enter(user: ReturnType<typeof person>, now = new Date()) {
  const entry = await enterScout(user, now);
  if (entry.ok) trackProfile(entry.profile.id);
  return entry;
}
/** A tester whose 5-day invitation ran out (counted from 10 days ago) */
async function expiredTester() {
  const user = person();
  const start = new Date(Date.now() - 10 * DAY);
  const given = await grantAccess({ email: user.email, starter: true, days: 5, grantedBy: "tests" }, start);
  assert.ok(given.ok);
  const entry = await enter(user, start);
  assert.ok(entry.ok && entry.profile.plan === "starter");
  return { user, profile: entry.profile, grantId: given.grant.id };
}

before(rememberXUsage);
afterEach(restore);
after(async () => {
  if (people.length) await db.delete(s.betaGrantsTable).where(inArray(s.betaGrantsTable.userId, people));
  await cleanup();
});

// ---- The rule --------------------------------------------------------------------------------

test("rule: new people start, a tester who ran out continues, everyone else needs a person to decide", () => {
  const NOW = new Date("2026-12-25T12:00:00.000Z");
  const past = new Date(+NOW - DAY);
  const me = { id: "u1", emailVerified: true };
  const grant = (over: Partial<BetaGrant> = {}): BetaGrant => ({ email: "a@example.test", userId: "u1", plan: "starter", expiresAt: past, revokedAt: null, ...over });
  const kind = (...args: Parameters<typeof selfServeStep>) => selfServeStep(...args)?.kind ?? null;

  assert.equal(kind([], me, null, NOW), "create");
  assert.equal(kind([grant()], me, "free", NOW), "renew");
  assert.equal(kind([grant({ userId: null })], me, null, NOW), "renew", "an invitation nobody used in time");

  for (const emailVerified of [false, null, undefined]) {
    assert.equal(kind([], { id: "u1", emailVerified }, null, NOW), null, `email verified: ${emailVerified}`);
  }
  assert.equal(kind([], me, "free", NOW), null, "an account whose grant is gone may have been revoked");
  assert.equal(kind([grant({ revokedAt: past })], me, "free", NOW), null, "revoked");
  assert.equal(kind([grant({ userId: "u2", revokedAt: past })], me, null, NOW), null, "a new sign-in with a revoked address");
  assert.equal(kind([grant({ userId: null }), grant({ revokedAt: past })], me, "free", NOW), null, "revoked, whatever else there is");
  assert.equal(kind([grant({ userId: "u2" })], me, null, NOW), null, "someone else's");
  assert.equal(kind([grant()], me, "internal", NOW), null, "internal access never comes back by itself");
  assert.equal(kind([grant({ expiresAt: null })], me, "free", NOW), null, "nothing to renew");
});

// ---- With the database -------------------------------------------------------------------------

test("closed (the default): a stranger gets nothing, and an invitation that ran out stays ended", async () => {
  close();
  const stranger = person();
  assert.deepEqual(await enter(stranger), DENIED);
  assert.equal(await maySelfServe(stranger), false);
  process.env[FLAG] = "TRUE";
  assert.deepEqual(await enter(stranger), DENIED, "only the exact string opens it");
  assert.equal((await grantsOf(stranger.id)).length, 0);
  close();
  const { user } = await expiredTester();
  assert.deepEqual(await enter(user), DENIED);
});

test("open: a verified newcomer is let in once, on Free, also when many requests arrive together", async () => {
  open();
  const user = person();
  assert.deepEqual(await enter({ ...user, emailVerified: false }), DENIED);
  assert.equal((await grantsOf(user.id)).length, 0, "nothing before the email is confirmed");
  assert.equal(await getStoredProfileByUserId(user.id), undefined);
  assert.equal(await maySelfServe(user), true);

  const entries = await Promise.all(Array.from({ length: 5 }, () => enter(user)));
  const again = await enter(user);
  assert.ok(again.ok);
  assert.deepEqual(entries.map((e) => e.ok && e.profile.id), entries.map(() => again.profile.id), "all let in, one profile");
  assert.equal(again.profile.plan, "free");
  const [grant, ...others] = await grantsOf(user.id);
  assert.equal(others.length, 0);
  assert.deepEqual([grant.grantedBy, grant.plan, grant.expiresAt, grant.email], [SELF_SERVE, null, null, user.email.toLowerCase()]);

  // Closing again stops newcomers, not the people already in
  close();
  assert.ok((await enter(user)).ok);
  assert.ok(await getProfileById(again.profile.id));
  assert.deepEqual(await enter(person()), DENIED);
});

test("open: requests that arrive together never refuse someone another of them just let in (repeated: it depends on timing)", async () => {
  open();
  for (let round = 0; round < 25; round++) {
    const user = person();
    const entries = await Promise.all(Array.from({ length: 6 }, () => enter(user)));
    assert.deepEqual(entries.map((e) => e.ok), entries.map(() => true), `newcomer, round ${round}`);
  }
  for (let round = 0; round < 15; round++) {
    close();
    const { user } = await expiredTester();
    open();
    const entries = await Promise.all(Array.from({ length: 6 }, () => enter(user)));
    assert.deepEqual(entries.map((e) => e.ok), entries.map(() => true), `expired tester, round ${round}`);
  }
});

test("open: an invitation still wins, with its free Starter", async () => {
  open();
  const user = person();
  assert.ok((await grantAccess({ email: user.email, starter: true, days: 30, grantedBy: "tests" })).ok);
  const entry = await enter(user);
  assert.ok(entry.ok && entry.profile.plan === "starter");
  assert.equal((await grantsOf(user.id)).length, 1);
});

test("open: revoked stays revoked, also after the grant itself is cleaned up or with a new sign-in", async () => {
  open();
  const user = person();
  const given = await grantAccess({ email: user.email, starter: true, days: 30, grantedBy: "tests" });
  assert.ok(given.ok && (await enter(user)).ok);
  assert.ok((await revokeAccess(given.grant.id, { reason: "test" })).ok);
  assert.deepEqual(await enter(user), DENIED);
  assert.equal(await maySelfServe(user), false, "and /no-access doesn't send them in circles");
  assert.deepEqual(await enter({ ...person(), email: user.email }), DENIED);

  await db.delete(s.betaGrantsTable).where(inArray(s.betaGrantsTable.id, [given.grant.id]));
  assert.deepEqual(await enter(user), DENIED);
});

test("open: a tester whose invitation ran out continues on Free with the same account; the invitation stays as history", async () => {
  const { user, profile } = await expiredTester();
  open();
  assert.equal(await maySelfServe(user), true);
  const entries = await Promise.all(Array.from({ length: 4 }, () => enter(user)));
  for (const entry of entries) assert.ok(entry.ok && entry.profile.id === profile.id && entry.profile.plan === "free");
  const grants = await grantsOf(user.id);
  assert.deepEqual(grants.map((g) => [g.grantedBy, g.plan, g.revokedReason]).sort(), [["self-serve", null, null], ["tests", "starter", "replaced"]].sort());
  assert.equal((await enterBilling(user)).ok, true);
});

test("the beta overview: a tester who continued on Free still has access and counts once as accepted", async () => {
  const { user, profile } = await expiredTester();
  const row = async () => (await getTesterRows()).find((r) => r.profileId === profile.id)!;
  const before = await countInvitations();
  assert.equal((await row()).accessEnded, true);
  open();
  assert.ok((await enter(user)).ok);
  assert.equal((await row()).accessEnded, false);
  assert.deepEqual(await countInvitations(), { ...before, accepted: before.accepted + 1, expired: before.expired - 1 });

  const current = (await grantsOf(user.id)).find((g) => !g.revokedAt)!;
  assert.ok((await revokeAccess(current.id, { reason: "test" })).ok);
  assert.equal((await row()).accessEnded, true, "and once that is revoked it has ended");
});

test("renewing starts from an open, expired grant: one revoked in between gives nothing", async () => {
  const { user, grantId } = await expiredTester();
  assert.ok((await revokeAccess(grantId, { reason: "test" })).ok);
  await renewAsSelfServe(grantId, user.id, new Date());
  assert.deepEqual((await grantsOf(user.id)).map((g) => g.revokedReason), ["test"]);
});

test("open: who pays keeps the paid plan and their invitation; Settings says what comes after", async () => {
  const { user, profile } = await expiredTester();
  await onPlan(profile.id, "pro");
  const stored = (await getStoredProfileByUserId(user.id))!;
  close();
  assert.equal((await getBillingOverview(stored)).afterPaid, "no_access");
  open();
  const entry = await enter(user);
  assert.ok(entry.ok && entry.profile.plan === "pro");
  assert.equal((await grantsOf(user.id)).length, 1, "nothing to renew while they pay");
  assert.equal((await getBillingOverview(stored)).afterPaid, "free");
});

test("open: an internal account whose access ran out isn't let back in, nor one being deleted", async () => {
  open();
  const { user, profile } = await expiredTester();
  await onPlan(profile.id, "internal");
  assert.deepEqual(await enter(user), DENIED);

  const leaving = await newProfile();
  people.push(leaving.userId);
  await db.delete(s.betaGrantsTable).where(inArray(s.betaGrantsTable.userId, [leaving.userId]));
  await db.update(s.profilesTable).set({ deletionRequestedAt: new Date() }).where(inArray(s.profilesTable.id, [leaving.id]));
  assert.equal(await maySelfServe({ id: leaving.userId, email: "leaving@example.test", emailVerified: true }), false);
});

// ---- Words -------------------------------------------------------------------------------------

test("words: open registration changes how to get in and nothing else; neither state says the other's", () => {
  const wordsOf = (isOpen: boolean) => JSON.stringify([landing.faq(isOpen), landing.pricingFaq(isOpen), landing.finalCta(isOpen), landing.foundingOffer(null, isOpen)]);
  const opened = wordsOf(true);
  assert.doesNotMatch(opened, /request (beta )?access|aren't open yet|by hand|spot opens|waitlist|Scout is in private beta/i);
  assert.match(wordsOf(false), /Join the private beta waitlist/);
  assert.doesNotMatch(wordsOf(false), /anyone can create an account|open beta/i);
  assert.doesNotMatch(opened, /guarantee(d|s) |unlimited|\d+ (users|founders|creators)/i);
  assert.match(opened, /paid plans aren't on sale yet/);
  assert.equal(PLANS.free.monthlyPriceUsd, 0, "\"New accounts are on the Free plan\" and it costs nothing");

  const same = (a: { q: string; a: string }[], b: { q: string; a: string }[]) => a.filter((item) => b.some((other) => other.q === item.q && other.a === item.a)).length;
  assert.equal(same(landing.faq(true), landing.faq(false)), landing.faq(false).length - 3);
  assert.deepEqual(landing.FAQ, landing.faq(false), "closed is what's shown by default");

  close();
  assert.equal(betaStage(), "private beta");
  open();
  assert.equal(betaStage(), "open beta");
});

test("pages: no public page states \"private beta\" as a fact whatever the flag says", () => {
  for (const file of ["components/marketing/SiteFooter.tsx", "components/pricing/PricingPlans.tsx", "app/pricing/page.tsx", "app/contact/page.tsx"]) {
    assert.doesNotMatch(read(file), /in (a )?private beta/, file);
  }
  for (const file of ["app/page.tsx", "app/opengraph-image.tsx"]) {
    assert.match(read(file), /registrationOpen\(\) \? "Open beta" : "Private beta"/, file);
  }
  const noAccess = read("app/no-access/page.tsx");
  assert.match(noAccess, /if \(await maySelfServe\(user\)\) redirect\("\/dashboard"\)/);
});

test("sign-up: the form says what is agreed to, and the terms are linked under it once accounts are open", () => {
  assert.match(read("app/providers.tsx"), /SIGN_UP_DESCRIPTION: "By creating an account, you agree to Scout's Terms of Service and Privacy Policy\."/);
  const layout = read("app/auth/layout.tsx");
  assert.match(layout, /\{registrationOpen\(\) && \(/);
  for (const href of ["/terms", "/privacy"]) assert.ok(layout.includes(`href="${href}"`), href);
});

// ---- Instagram ---------------------------------------------------------------------------------

test("Instagram: off by default, counts a click by name only, and promises nothing", () => {
  for (const value of [undefined, "", "false", "TRUE", "1"]) {
    if (value === undefined) delete process.env.INSTAGRAM_WAITLIST_ENABLED;
    else process.env.INSTAGRAM_WAITLIST_ENABLED = value;
    assert.equal(instagramWaitlistEnabled(), false, String(value));
  }
  process.env.INSTAGRAM_WAITLIST_ENABLED = "true";
  assert.equal(instagramWaitlistEnabled(), true);

  assert.match(read("app/page.tsx"), /\{instagramWaitlistEnabled\(\) && \(/);
  assert.match(read("components/marketing/InstagramWaitlist.tsx"), /sendEvent\("instagram_waitlist_click"\)/);
  assert.ok((CLIENT_EVENTS as readonly string[]).includes("instagram_waitlist_click"));
  assert.ok(FUNNEL.includes("instagram_waitlist_click"), "shown on /dev/runs");
  assert.match(landing.INSTAGRAM.body, /only with X today, and an Instagram version isn't being built/);
  assert.match(landing.INSTAGRAM.done, /only count clicks/);
  assert.doesNotMatch(JSON.stringify(landing.INSTAGRAM), /coming soon|we'll email|notify/i, "no contact is stored, so none is promised");
});

// ---- Deploying it --------------------------------------------------------------------------------

test("deploy check: open registration is a fault, except with --public-launch", () => {
  const check = (value: string, ...args: string[]) => {
    const result = spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/ops/check-deploy-config.ts", ...args], {
      env: { ...process.env, [FLAG]: value },
      encoding: "utf8",
    });
    return result.stdout;
  };
  assert.match(check("true"), /FAIL {2}NEXT_PUBLIC_REGISTRATION_OPEN/);
  const launch = check("true", "--public-launch");
  assert.doesNotMatch(launch, /FAIL {2}NEXT_PUBLIC_REGISTRATION_OPEN/);
  assert.match(launch, /docs\/launch-checklist\.md/);
  assert.match(launch, /X_PUBLISHING_ENABLED is not "true"/, "everything else is still checked");
});
