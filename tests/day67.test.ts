// Day 67 billing readiness: the founding offer, live payments behind their
// own flag, the way from a beta invitation to a paid plan and back, and
// webhooks arriving twice, at once or with prices Scout no longer sells.
// Paddle is a fake here (no request leaves the machine); the database is the
// local test one.
import "./setup/env";

import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";

import { eq, like } from "drizzle-orm";

import { POST } from "@/app/api/webhooks/paddle/route";
import db from "@/db";
import { deleteEndedGrants } from "@/db/queries/betaGrants";
import { saveSubscriptionState } from "@/db/queries/billing";
import { getProfileById } from "@/db/queries/profiles";
import * as s from "@/db/schema";
import { FOUNDING_PLAN } from "@/lib/billing/founding";
import { canSubscribe, type PricingAccount } from "@/lib/billing/pricing";
import { createCheckoutBinding, verifyCheckoutBinding } from "@/lib/paddle/binding";
import { isCheckoutOpen, isFoundingOpen, readPaddleConfig } from "@/lib/paddle/config";
import { enterBilling, enterScout, lapsedBilling } from "@/services/beta/access";
import { cancelAtPeriodEnd, changePlan, getBillingOverview, openBillingPortal, prepareCheckout } from "@/services/billing/account";
import { handlePaddleEvent } from "@/services/billing/paddleWebhook";

import { cleanup, getProfile, newProfile, rememberXUsage } from "./helpers/db";

const DAY = 86_400_000;
const SECRET = "pdl_ntfset_test_secret";
const PRICES = { starter: "pri_test_starter", pro: "pri_test_pro", founding: "pri_test_founding" } as const;
const RUN = `evt_day67_${Date.now()}_`;

type Entity = {
  id: string;
  status: string;
  customer_id: string;
  custom_data: Record<string, unknown> | null;
  items: { price: { id: string; unit_price: { amount: string; currency_code: string } } }[];
  current_billing_period: { ends_at: string } | null;
  scheduled_change: { action: string; effective_at: string } | null;
  created_at: string;
  updated_at: string;
};

const paddle = new Map<string, Entity>();
let clock = Date.now();
const tick = () => new Date((clock += 1_000)).toISOString();
const item = (id: string) => [{ price: { id, unit_price: { amount: "900", currency_code: "USD" } } }];

const realFetch = globalThis.fetch;
const fakePaddle = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname !== "sandbox-api.paddle.com") throw new Error(`Unexpected request to ${url.hostname}`);
  const body = JSON.parse(String(init?.body ?? "{}"));
  if (url.pathname.endsWith("/portal-sessions")) {
    return Response.json({ data: { urls: { general: { overview: "https://customer-portal.paddle.com/x" } } } });
  }
  const [, id, cancel] = url.pathname.match(/^\/subscriptions\/([^/]+)(\/cancel)?$/)!;
  const entity = paddle.get(id)!;
  if (cancel) {
    if (body.effective_from === "immediately") entity.status = "canceled";
    else entity.scheduled_change = { action: "cancel", effective_at: entity.current_billing_period!.ends_at };
    entity.updated_at = tick();
  } else if (init?.method === "PATCH") {
    entity.items = item(body.items[0].price_id);
    entity.updated_at = tick();
  }
  return Response.json({ data: structuredClone(entity) });
}) as typeof fetch;

let n = 0;
const event = (type: string, data: unknown) => ({ event_id: `${RUN}${++n}`, event_type: type, occurred_at: new Date(clock).toISOString(), data });

function change(id: string, values: Partial<Entity>): Entity {
  const next = { ...paddle.get(id)!, ...values, updated_at: tick() };
  paddle.set(id, next);
  return structuredClone(next);
}

/** What happens after a checkout: Paddle has a subscription carrying the server's binding, and reports it */
async function buy(profile: Pick<s.Profile, "id" | "plan" | "userId">, offer: keyof typeof PRICES, endsInDays = 30) {
  const prepared = await prepareCheckout(profile, offer);
  assert.ok(prepared.ok, "checkout allowed");
  const id = `sub_${randomUUID()}`;
  paddle.set(id, {
    id,
    status: "active",
    customer_id: "ctm_test",
    custom_data: { scoutBinding: prepared.binding },
    items: item(prepared.priceId),
    current_billing_period: { ends_at: new Date(Date.now() + endsInDays * DAY).toISOString() },
    scheduled_change: null,
    created_at: new Date().toISOString(),
    updated_at: tick(),
  });
  assert.equal(await handlePaddleEvent(event("subscription.created", paddle.get(id))), "applied");
  return id;
}

const setGrant = (userId: string, set: Partial<s.BetaGrantRow>) => db.update(s.betaGrantsTable).set(set).where(eq(s.betaGrantsTable.userId, userId));
/** A tester on the free Starter of an invitation; the days may be negative (it has ended) */
async function tester(days: number) {
  const p = await newProfile();
  await setGrant(p.userId, { plan: "starter", expiresAt: new Date(Date.now() + days * DAY) });
  return p;
}
const enter = (p: Pick<s.Profile, "userId">) => enterScout({ id: p.userId, email: null, emailVerified: true });
const planNow = async (p: Pick<s.Profile, "userId">) => {
  const entry = await enter(p);
  return entry.ok ? entry.profile.plan : entry.reason;
};
const storedSubscription = async (id: string) =>
  (await db.select().from(s.billingSubscriptionsTable).where(eq(s.billingSubscriptionsTable.paddleSubscriptionId, id)))[0];

const SANDBOX_ENV = {
  PADDLE_WEBHOOK_SECRET: SECRET,
  PADDLE_API_KEY: "pdl_sdbx_apikey_test",
  NEXT_PUBLIC_PADDLE_ENVIRONMENT: "sandbox",
  NEXT_PUBLIC_PADDLE_CLIENT_TOKEN: "test_fake",
  NEXT_PUBLIC_PADDLE_STARTER_PRICE_ID: PRICES.starter,
  NEXT_PUBLIC_PADDLE_PRO_PRICE_ID: PRICES.pro,
  NEXT_PUBLIC_PADDLE_FOUNDING_PRICE_ID: PRICES.founding,
  FOUNDING_PLAN_ENABLED: "true",
};

before(rememberXUsage);
beforeEach(() => {
  globalThis.fetch = fakePaddle;
  Object.assign(process.env, SANDBOX_ENV);
  delete process.env.PADDLE_LIVE_ENABLED;
});
after(async () => {
  globalThis.fetch = realFetch;
  await db.delete(s.paddleWebhookEventsTable).where(like(s.paddleWebhookEventsTable.eventId, `${RUN}%`));
  await cleanup();
});

// ---- What can be bought ---------------------------------------------------------------------------

test("live keys alone never open checkout: it takes PADDLE_LIVE_ENABLED, exactly \"true\"", async () => {
  Object.assign(process.env, { NEXT_PUBLIC_PADDLE_ENVIRONMENT: "production", NEXT_PUBLIC_PADDLE_CLIENT_TOKEN: "live_0000", PADDLE_API_KEY: "pdl_live_apikey_test" });
  const p = await newProfile();
  for (const value of [undefined, "", "1", "TRUE", "false"]) {
    if (value === undefined) delete process.env.PADDLE_LIVE_ENABLED;
    else process.env.PADDLE_LIVE_ENABLED = value;
    assert.equal(isCheckoutOpen(readPaddleConfig()), false, `PADDLE_LIVE_ENABLED=${value}`);
    assert.equal((await prepareCheckout(p, "starter")).ok, false);
  }
  process.env.PADDLE_LIVE_ENABLED = "true";
  assert.equal(isCheckoutOpen(readPaddleConfig()), true);
  // Real money needs a real price: the placeholder is never sold
  assert.equal(isFoundingOpen(readPaddleConfig(), null), false);
  assert.equal(isFoundingOpen(readPaddleConfig(), 9), true);
});

test("the founding offer: off by default, needs a price of its own, and never breaks the other plans", async () => {
  const p = await newProfile();
  const open = () => isFoundingOpen(readPaddleConfig());
  assert.equal(open(), true);
  const prepared = await prepareCheckout(p, "founding");
  assert.ok(prepared.ok && prepared.priceId === PRICES.founding);
  assert.equal(verifyCheckoutBinding(prepared.binding, new Date())?.tier, "founding");

  for (const flag of ["", "false", "1"]) {
    process.env.FOUNDING_PLAN_ENABLED = flag;
    assert.equal(open(), false);
    assert.equal((await prepareCheckout(p, "founding")).ok, false, "refused by the server, whatever the browser sends");
  }
  process.env.FOUNDING_PLAN_ENABLED = "true";
  for (const id of ["", "not-a-price", PRICES.starter, PRICES.pro]) {
    process.env.NEXT_PUBLIC_PADDLE_FOUNDING_PRICE_ID = id;
    assert.equal(open(), false, `founding price "${id}"`);
    assert.ok((await prepareCheckout(p, "starter")).ok, "Starter still sells");
  }
});

test("a founding purchase gives that plan's limits, and keeps them after the offer closes", async () => {
  const p = await newProfile();
  const id = await buy(p, "founding");
  assert.equal((await getProfile(p.id)).plan, FOUNDING_PLAN.plan);
  assert.equal((await getBillingOverview(await getProfile(p.id))).subscription?.founding, true);

  process.env.FOUNDING_PLAN_ENABLED = "false";
  await handlePaddleEvent(event("transaction.completed", { subscription_id: id }));
  assert.equal((await getProfile(p.id)).plan, FOUNDING_PLAN.plan, "a renewal after the offer closed");

  assert.deepEqual(await changePlan(await getProfile(p.id), "pro"), { ok: true, plan: "pro" });
  const billing = await getBillingOverview(await getProfile(p.id));
  assert.deepEqual([billing.plan, billing.subscription?.founding], ["pro", false], "the founding price is given up");
});

test("the pricing page offers a checkout to whoever the server would let through", () => {
  const account = (values: Partial<PricingAccount>): PricingAccount => ({ currentTier: "free", subscription: null, freeStarterUntil: null, internal: false, mayBuy: true, accessEnded: false, paused: false, ...values });
  const offers = (a: PricingAccount | null) => (["starter", "pro", "founding"] as const).filter((offer) => canSubscribe(a, offer));
  assert.deepEqual(offers(null), ["starter", "pro", "founding"], "signed out: asked to sign in");
  assert.deepEqual(offers(account({})), ["starter", "pro", "founding"]);
  assert.deepEqual(offers(account({ currentTier: "starter", freeStarterUntil: new Date() })), ["starter", "pro", "founding"], "a tester can keep Starter");
  assert.deepEqual(offers(account({ currentTier: "starter", subscription: { plan: "starter", founding: true, changeBlockedBy: null } })), []);
  assert.deepEqual(offers(account({ currentTier: null, internal: true })), []);
  assert.deepEqual(offers(account({ currentTier: null })), ["starter", "pro", "founding"], "the invitation ran out");
  assert.deepEqual(offers(account({ currentTier: null, mayBuy: false })), [], "revoked");
  assert.deepEqual(offers(account({ paused: true })), [], "Day 75: a paused subscription is resumed, not doubled");
});

// ---- From an invitation to a paid plan, and back ----------------------------------------------------

test("a tester buys the Starter they have for free: paid takes over, nothing is counted twice", async () => {
  const p = await tester(10);
  assert.equal(await planNow(p), "starter");
  assert.ok((await getBillingOverview((await getProfileById(p.id))!)).freeStarterUntil);
  await buy((await getProfileById(p.id))!, "starter");
  assert.equal((await getProfile(p.id)).plan, "starter", "stored now, not only from the invitation");
  const billing = await getBillingOverview((await getProfileById(p.id))!);
  assert.equal(billing.freeStarterUntil, null, "no longer shown as free");
  assert.equal((await prepareCheckout((await getProfileById(p.id))!, "pro")).ok, false, "never a second subscription");

  await setGrant(p.userId, { expiresAt: new Date(Date.now() - DAY) });
  assert.equal(await planNow(p), "starter", "the invitation ends, what they pay for doesn't");
});

test("an invitation that ran out: Scout stays closed, checkout doesn't, and paying brings the same account back", async () => {
  const p = await tester(-1);
  assert.equal(await planNow(p), "no_access");
  const lapsed = await lapsedBilling(p.userId);
  assert.ok(lapsed?.mayBuy);
  assert.equal(lapsed.profile.plan, "free");
  assert.equal(await planNow(p), "no_access", "looking at billing opens nothing");
  await buy(lapsed.profile, "pro");
  const back = await enter(p);
  assert.ok(back.ok && back.profile.id === p.id && back.profile.plan === "pro");
});

test("revoked, being deleted or unknown: nothing to buy; a revoked payer can still reach their own billing", async () => {
  const p = await tester(10);
  await buy((await getProfileById(p.id))!, "starter");
  await setGrant(p.userId, { revokedAt: new Date() });
  assert.equal(await planNow(p), "no_access");
  const lapsed = await lapsedBilling(p.userId);
  assert.equal(lapsed?.mayBuy, false);
  assert.ok(await openBillingPortal(lapsed!.profile), "so they can stop paying");

  assert.equal(await lapsedBilling(`test-${randomUUID()}`), null);
  const leaving = await tester(-1);
  await db.update(s.profilesTable).set({ deletionRequestedAt: new Date() }).where(eq(s.profilesTable.id, leaving.id));
  assert.equal(await lapsedBilling(leaving.userId), null);
});

test("who gets as far as billing: every case, by the function the actions use", async () => {
  const at = async (p: Pick<s.Profile, "userId">) => {
    const entry = await enterBilling({ id: p.userId, email: null, emailVerified: true });
    return entry.ok ? [entry.profile.plan, entry.mayBuy] : entry.reason;
  };
  const active = await tester(10);
  assert.deepEqual(await at(active), ["starter", true]);
  const expired = await tester(-1);
  assert.deepEqual(await at(expired), ["free", true], "no free Starter any more");
  await setGrant(expired.userId, { revokedAt: new Date() });
  assert.deepEqual(await at(expired), ["free", false]);
  await db.update(s.profilesTable).set({ deletionRequestedAt: new Date() }).where(eq(s.profilesTable.id, active.id));
  assert.equal(await at(active), "deleting");
  assert.equal(await at({ userId: `test-${randomUUID()}` }), "no_access", "never invited");
});

test("a paused subscription is resumed, not doubled: no second checkout until it's canceled", async () => {
  const p = await newProfile();
  const id = await buy(p, "starter");
  await handlePaddleEvent(event("subscription.paused", change(id, { status: "paused" })));
  const refused = await prepareCheckout(await getProfile(p.id), "pro");
  assert.match(refused.ok ? "" : refused.message, /paused/);
  await handlePaddleEvent(event("subscription.canceled", change(id, { status: "canceled" })));
  assert.ok((await prepareCheckout(await getProfile(p.id), "pro")).ok);
});

test("checkout and the portal are the only actions open to a lapsed account, and checkout looks at mayBuy", () => {
  const actions = readFileSync("actions/billing.ts", "utf8");
  const body = (name: string) => {
    const start = actions.indexOf(`export async function ${name}`);
    const end = actions.indexOf("export async function", start + 1);
    return actions.slice(start, end < 0 ? undefined : end);
  };
  assert.match(body("prepareCheckoutAction"), /requireBillingProfile\(\);\s+if \(!mayBuy\) return/);
  assert.match(body("openBillingPortalAction"), /requireBillingProfile\(\)/);
  assert.equal(actions.match(/requireBillingProfile\(\)/g)?.length, 2);
});

test("after canceling: access until the period ends, then what the invitation still gives", async () => {
  // Invitation outlasts the paid period: back to its free Starter
  const long = await tester(60);
  const longSub = await buy((await getProfileById(long.id))!, "pro");
  assert.ok((await cancelAtPeriodEnd(long)).ok);
  const billing = await getBillingOverview((await getProfileById(long.id))!);
  assert.deepEqual([billing.plan, billing.afterPaid], ["pro", "free_starter"]);
  await handlePaddleEvent(event("subscription.canceled", change(longSub, { status: "canceled", scheduled_change: null })));
  assert.equal(await planNow(long), "starter");

  // It ends before the period does: the page must not promise Free
  const short = await tester(5);
  const shortSub = await buy((await getProfileById(short.id))!, "starter");
  assert.equal((await getBillingOverview((await getProfileById(short.id))!)).afterPaid, "no_access");
  await setGrant(short.userId, { expiresAt: new Date(Date.now() - DAY) });
  await handlePaddleEvent(event("subscription.canceled", change(shortSub, { status: "canceled" })));
  assert.equal(await planNow(short), "no_access");
  assert.ok((await lapsedBilling(short.userId))?.mayBuy, "and may subscribe again");

  // Access without an end and without Starter: Free
  const open = await newProfile();
  await buy(open, "starter");
  assert.equal((await getBillingOverview(await getProfile(open.id))).afterPaid, "free");
});

test("a paused payer whose invitation is long over isn't cleaned out: resuming lets them back in", async () => {
  // Far in the past, so no other row is old enough to be touched
  const ended = new Date("2001-01-01T00:00:00.000Z");
  const later = new Date("2001-06-01T00:00:00.000Z");
  const p = await tester(10);
  const id = await buy((await getProfileById(p.id))!, "starter");
  await setGrant(p.userId, { expiresAt: ended });
  await handlePaddleEvent(event("subscription.paused", change(id, { status: "paused" })));
  assert.equal(await planNow(p), "no_access");
  assert.equal(await deleteEndedGrants(90, later, 100), 0);
  await handlePaddleEvent(event("subscription.resumed", change(id, { status: "active" })));
  assert.equal(await planNow(p), "starter");

  await handlePaddleEvent(event("subscription.canceled", change(id, { status: "canceled" })));
  assert.equal(await deleteEndedGrants(90, later, 100), 1, "canceled: the address isn't kept for longer");
});

// ---- Webhooks ---------------------------------------------------------------------------------------

test("the same event delivered five times at once is applied once and recorded once", async () => {
  const p = await newProfile();
  const id = await buy(p, "starter");
  const body = JSON.stringify(event("subscription.updated", change(id, { items: item(PRICES.pro) })));
  const ts = Math.floor(Date.now() / 1000);
  const signature = `ts=${ts};h1=${createHmac("sha256", SECRET).update(`${ts}:${body}`).digest("hex")}`;
  const send = () => POST(new Request("https://scout.test/api/webhooks/paddle", { method: "POST", body, headers: { "paddle-signature": signature } }));
  const responses = await Promise.all(Array.from({ length: 5 }, send));
  assert.deepEqual(responses.map((r) => r.status), [200, 200, 200, 200, 200]);
  assert.deepEqual(await (await send()).json(), { outcome: "duplicate" });
  assert.equal((await getProfile(p.id)).plan, "pro");
  assert.equal((await db.select().from(s.billingSubscriptionsTable).where(eq(s.billingSubscriptionsTable.profileId, p.id))).length, 1);
  const { event_id } = JSON.parse(body);
  assert.equal((await db.select().from(s.paddleWebhookEventsTable).where(eq(s.paddleWebhookEventsTable.eventId, event_id))).length, 1);
});

test("a slower, older state can't give the plan back after a cancellation", async () => {
  const p = await newProfile();
  const id = await buy(p, "pro");
  const old = await storedSubscription(id);
  await handlePaddleEvent(event("subscription.canceled", change(id, { status: "canceled" })));
  assert.equal((await getProfile(p.id)).plan, "free");

  // The write of a request that read everything before the cancellation was stored, and finishes after it
  assert.equal(await saveSubscriptionState({ subscription: old, event: null }), null);
  assert.equal((await storedSubscription(id)).status, "canceled");
  assert.equal((await getProfile(p.id)).plan, "free");
});

test("the plan follows what is stored, not what a request read earlier", async () => {
  const at = (seconds: number) => new Date(clock + seconds * 1000);
  const state = (profileId: string, id: string, status: string, plan: "starter" | "pro", seconds: number) => ({
    profileId, paddleSubscriptionId: id, paddleCustomerId: "ctm_test", status, plan, priceId: PRICES[plan], lastEventAt: at(seconds),
  });
  const save = (subscription: ReturnType<typeof state>) => saveSubscriptionState({ subscription, event: null });

  // Activated and canceled, both handled at once: canceled is newer, in whichever order they are stored
  for (let round = 0; round < 10; round++) {
    const p = await newProfile();
    const id = `sub_${randomUUID()}`;
    const writes = [save(state(p.id, id, "active", "pro", 1)), save(state(p.id, id, "canceled", "pro", 2))];
    await Promise.all(round % 2 ? writes.reverse() : writes);
    assert.deepEqual([(await storedSubscription(id)).status, (await getProfile(p.id)).plan], ["canceled", "free"]);
  }

  // The old subscription's end is stored after the new one began: the new one still counts
  const p = await newProfile();
  const [first, second] = [`sub_${randomUUID()}`, `sub_${randomUUID()}`];
  assert.equal(await save(state(p.id, first, "active", "starter", 1)), "starter");
  assert.equal(await save(state(p.id, first, "canceled", "starter", 2)), "free");
  assert.equal(await save(state(p.id, second, "active", "pro", 3)), "pro");
  assert.equal(await save(state(p.id, first, "canceled", "starter", 2)), null, "the slower request, same state");
  assert.equal((await getProfile(p.id)).plan, "pro");
});

test("a price replaced in the configuration keeps its subscribers; a price Scout never sold gives nothing", async () => {
  const p = await newProfile();
  const id = await buy(p, "starter");
  process.env.NEXT_PUBLIC_PADDLE_STARTER_PRICE_ID = "pri_test_starter_2027";
  await handlePaddleEvent(event("transaction.completed", { subscription_id: id }));
  change(id, {});
  await handlePaddleEvent(event("subscription.updated", paddle.get(id)));
  assert.equal((await getProfile(p.id)).plan, "starter", "a renewal at the old price");

  await handlePaddleEvent(event("subscription.updated", change(id, { items: item("pri_unknown") })));
  assert.equal((await getProfile(p.id)).plan, "free");
});

test("without the price configuration nothing is applied or recorded: Paddle has to retry", async () => {
  const p = await newProfile();
  const prepared = await prepareCheckout(p, "starter");
  assert.ok(prepared.ok);
  const id = `sub_${randomUUID()}`;
  const data = { id, status: "active", customer_id: "ctm_test", custom_data: { scoutBinding: prepared.binding }, items: item(PRICES.starter), created_at: new Date().toISOString() };
  const e = event("subscription.created", data);
  paddle.set(id, { ...data, current_billing_period: null, scheduled_change: null, updated_at: tick() });
  delete process.env.NEXT_PUBLIC_PADDLE_STARTER_PRICE_ID;
  await assert.rejects(handlePaddleEvent(e), /isn't configured/);
  assert.equal(await storedSubscription(id), undefined);

  process.env.NEXT_PUBLIC_PADDLE_STARTER_PRICE_ID = PRICES.starter;
  assert.equal(await handlePaddleEvent(e), "applied", "the retry, once it's fixed");
  assert.equal((await getProfile(p.id)).plan, "starter");
});

test("a founding binding can't be forged into another offer", () => {
  const token = createCheckoutBinding({ userId: "u", tier: "founding" });
  const [v, , sig] = token.split(".");
  const forged = Buffer.from(JSON.stringify({ u: "someone", t: "pro", iat: Date.now(), exp: Date.now() + 1000 })).toString("base64url");
  assert.equal(verifyCheckoutBinding(`${v}.${forged}.${sig}`, new Date()), null);
});
