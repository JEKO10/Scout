// Day 48: the landing page (honest copy, working navigation, pricing from
// the plan config, SEO metadata) and the private beta request (validation,
// duplicates, rate limits, honeypot, privacy, retention). Registration stays
// closed; nothing here creates an account or reaches X or OpenAI.
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";

import { and, count, eq, gte, inArray, like, sql } from "drizzle-orm";

import { POST as eventsPost } from "@/app/api/events/route";
import db from "@/db";
import { deleteOldBetaRequests, deleteOldRateLimits, hitRateLimit } from "@/db/queries/betaRequests";
import * as s from "@/db/schema";
import { CLIENT_EVENTS, FUNNEL, SERVER_EVENTS } from "@/lib/analytics/events";
import { BETA_REQUEST_HREF, registrationOpen, signUpCta } from "@/lib/auth/registration";
import { BETA_LIMITS, BETA_MESSAGES, BETA_SUCCESS_MESSAGE, betaRequestSchema } from "@/lib/beta/request";
import { PLANS } from "@/lib/billing/plans";
import { monthlyCapacity, PRICING_TIERS } from "@/lib/billing/pricing";
import { BETA_REQUEST_RETENTION_DAYS, RATE_LIMIT_RETENTION_HOURS } from "@/lib/compliance/retention";
import { FAQ, FEATURES, FINAL_CTA, HERO, NAV_LINKS, PROBLEMS, SITE_TITLE, STEPS, WHY } from "@/lib/site/landing";
import { clientIpFrom, keyedHash, requestBetaAccess } from "@/services/beta/requestAccess";
import { runHourlyRetention } from "@/services/scheduler/cleanup";

import { RETENTION_EPOCH } from "./helpers/fixtures";

const DOMAIN = "@day48.scout-test.example";
const page = readFileSync("app/page.tsx", "utf8");
const landing = readFileSync("lib/site/landing.ts", "utf8");

/** Each test uses its own hour, far from now, so rate-limit windows never overlap */
let hourSeed = 0;
const isolatedHour = () => new Date(Date.UTC(2031, 0, 1, hourSeed++, 10));
const usedWindows: Date[] = [];
function at() {
  const now = isolatedHour();
  usedWindows.push(new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000), new Date(Math.floor(now.getTime() / 86_400_000) * 86_400_000));
  return now;
}

const rows = (email: string) => db.select().from(s.betaRequestsTable).where(eq(s.betaRequestsTable.email, email));
const requests = async () => (await db.select({ n: count() }).from(s.betaRequestsTable).where(like(s.betaRequestsTable.email, `%${DOMAIN}`)))[0].n;

/** Day 56: this file's anonymous events are the ones it caused since it started (a minute of clock slack) */
const fileStartedAt = new Date(Date.now() - 60_000);

after(async () => {
  await db.delete(s.betaRequestsTable).where(like(s.betaRequestsTable.email, `%${DOMAIN}`));
  if (usedWindows.length) await db.delete(s.publicRateLimitsTable).where(inArray(s.publicRateLimitsTable.windowStart, usedWindows));
  await db
    .delete(s.analyticsEventsTable)
    .where(
      and(
        inArray(s.analyticsEventsTable.name, ["beta_request_created", "hero_cta_click"]),
        sql`${s.analyticsEventsTable.profileId} is null`,
        gte(s.analyticsEventsTable.createdAt, fileStartedAt),
      ),
    );
});

// ---- Landing page ----------------------------------------------------------------------------

test("landing: the approved hero, brand line and final call to action", () => {
  // Day 87b: the owner's accepted headline (docs/owner-decisions.md, A1), word for word
  assert.equal(HERO.title, "The X conversations worth joining, with replies in your voice one tap away.");
  assert.equal(HERO.brand, "Scout does the work. You make the decisions.");
  assert.match(HERO.lede, /shortlists the posts worth your time/);
  assert.equal(FINAL_CTA.title, "Join the private beta waitlist");
  assert.match(FINAL_CTA.note, /Request access/);
  assert.match(page, /See How Scout Works/);
  assert.match(page, /\{HERO\.title\}/);
  assert.equal((page.match(/<h1\b/g) ?? []).length, 1, "one h1");
  assert.ok((page.match(/<h2\b/g) ?? []).length >= 7, "every section has an h2");
});

test("landing: the problem, the three steps and the six features", () => {
  assert.equal(PROBLEMS.length, 4);
  assert.deepEqual(
    STEPS.map((step) => step.title),
    ["Scout reads.", "Scout shortlists and drafts.", "You decide."],
  );
  assert.match(STEPS[2].body, /never posts on its own/);
  assert.deepEqual(
    FEATURES.map((feature) => feature.title),
    // Day 75: Lead Scout is switched off for the beta (Day 66b1), so it isn't advertised
    ["Opportunity Scout", "Topic Discovery", "Scout Brain", "Home Approval Inbox", "Content Studio", "Growth Intelligence"],
  );
  assert.equal(WHY.length, 5);
  assert.match(page, /Publishing to X from Scout isn&apos;t switched on in the beta/);
});

test("landing: nothing fabricated (no metrics, customers, testimonials or guaranteed growth)", () => {
  for (const [name, source] of [["app/page.tsx", page], ["lib/site/landing.ts", landing]] as const) {
    assert.doesNotMatch(source, /\b\d+(\.\d+)?\s?[KM]\b|\d+%|\+\d+ followers|match\b/i, `${name}: a made-up metric`);
    assert.doesNotMatch(source, /testimonial|trusted by|customers love|\d+\+? (users|founders|creators|teams)/i, `${name}: social proof that doesn't exist`);
    assert.doesNotMatch(source, /(?<!Does Scout )guarantee(d|s)? (growth|results|followers)|10x|skyrocket/i, `${name}: a growth promise`);
    assert.doesNotMatch(source, /(?<!none is )unlimited/i, `${name}: no plan is unlimited`);
  }
  // Switched-off features aren't advertised
  assert.doesNotMatch(page + landing, /Trend Scout|Content Calendar|auto-?publish(es|ing)? for you|posts for you/i);
  assert.doesNotMatch(landing, /private metrics|impressions/i, "connected-X metrics aren't on in the beta");
});

test("landing: every navigation link has its section; Sign In and the beta form are reachable", () => {
  assert.deepEqual(
    NAV_LINKS.map((link) => link.label),
    ["How It Works", "Product", "Pricing", "FAQ"],
  );
  for (const link of NAV_LINKS) assert.match(page, new RegExp(`id="${link.href.slice(1)}"`), `${link.href} has a section`);
  assert.equal(BETA_REQUEST_HREF, "/#request-access");
  assert.match(page, /id="request-access"/);
  assert.match(page, /href="\/auth\/sign-in"[^>]*>\s*Sign In/);
  // Mobile: a real menu, not hidden links
  assert.match(page, /<MobileMenu>/);
  assert.match(readFileSync("components/marketing/MobileMenu.tsx", "utf8"), /<details/);
  const footer = readFileSync("components/marketing/SiteFooter.tsx", "utf8");
  for (const href of ["/privacy", "/terms", "/refund-policy", "/contact", "/auth/sign-in"]) assert.match(footer, new RegExp(`href="${href}"`));
});

test("landing pricing: Free $0, Starter $12, Pro $24 from the plan config; planned, not for sale; limits in plain words", () => {
  assert.deepEqual(
    PRICING_TIERS.map((tier) => [tier.id, PLANS[tier.id].monthlyPriceUsd]),
    [["free", 0], ["starter", 12], ["pro", 24]],
  );
  assert.match(page, /\$\{plan\.monthlyPriceUsd\}/, "prices come from PLANS");
  assert.doesNotMatch(page, /\$(12|24)\b/, "no hard-coded price");
  assert.match(page, /Planned pricing/);
  assert.match(page, /aren&apos;t on sale yet/);
  // Paid calls to action lead to the beta request, never a checkout
  assert.doesNotMatch(page, /checkout|subscribe|paddle/i);
  assert.match(page, /event="pricing_cta_click"/);
  const capacity = monthlyCapacity(PLANS.starter.limits);
  assert.ok(PRICING_TIERS[1].features.some((line) => line.includes(`About ${capacity.scoredPosts} new posts`)));
});

test("SEO: title, description, canonical, Open Graph and Twitter metadata", () => {
  assert.match(page, /title: \{ absolute: SITE_TITLE \}/);
  assert.equal(SITE_TITLE, "Scout — The X conversations worth joining, with replies in your voice");
  assert.match(page, /description: SITE_DESCRIPTION/);
  assert.match(page, /alternates: \{ canonical: "\/" \}/);
  assert.match(page, /openGraph: \{[^}]*title: SITE_TITLE/);
  assert.match(page, /twitter: \{ card: "summary_large_image"/);
  const layout = readFileSync("app/layout.tsx", "utf8");
  assert.match(layout, /metadataBase: new URL\(appUrl\(\)\)/);
  assert.doesNotMatch(layout + readFileSync("app/opengraph-image.tsx", "utf8"), /Free beta/);
});

test("FAQ: the required questions, with answers that match the product and the policy", () => {
  const questions: string[] = FAQ.map((item) => item.q);
  for (const q of [
    "What is Scout?",
    "Who is it for?",
    "Does Scout post automatically?",
    "Does Scout guarantee growth?",
    "Can I edit what Scout writes?",
    "Is Scout available now?",
    "How do I join the beta?",
    "What happens to my X data?",
  ]) {
    assert.ok(questions.includes(q), q);
  }
  const answer = (q: string) => FAQ.find((item) => item.q === q)!.a;
  assert.match(answer("Does Scout post automatically?"), /^No\./);
  assert.match(answer("Does Scout guarantee growth?"), /^No\./);
  assert.match(answer("Is Scout available now?"), /private beta/);
  assert.match(answer("How do I join the beta?"), /by hand/);
  const privacy = readFileSync("app/privacy/page.tsx", "utf8");
  assert.match(privacy, /id="beta-requests"/, "the policy covers beta requests");
  assert.match(privacy, /Beta access requests: 12 months/);
  assert.equal(BETA_REQUEST_RETENTION_DAYS, 365);
  assert.match(privacy, /doesn&apos;t train or fine-tune AI models/, "the X data answer matches the policy");
});

// ---- Registration stays closed ---------------------------------------------------------------

test("registration stays closed: every call to action is the beta request, and the form never creates an account", async () => {
  assert.equal(registrationOpen(), false);
  assert.deepEqual(signUpCta(), { href: "/#request-access", label: "Request Beta Access" });
  const auth = readFileSync("app/auth/[path]/page.tsx", "utf8");
  assert.match(auth, /if \(path === authViewPaths\.SIGN_UP && !registrationOpen\(\)\) return <RegistrationPaused \/>/);
  assert.match(auth, /href=\{BETA_REQUEST_HREF\}/);
  const service = readFileSync("services/beta/requestAccess.ts", "utf8");
  assert.doesNotMatch(service, /auth|profilesTable|signUp/i, "no account is touched");

  const profilesBefore = (await db.select({ n: count() }).from(s.profilesTable))[0].n;
  await requestBetaAccess({ email: `no-account${DOMAIN}` }, { ip: "203.0.113.10", now: at() });
  assert.equal((await db.select({ n: count() }).from(s.profilesTable))[0].n, profilesBefore);
});

// ---- The beta request ------------------------------------------------------------------------

test("beta request: validates email, X handle and note before anything is stored", async () => {
  const before = await requests();
  const now = at();
  const bad = [
    [{ email: "" }, "email"],
    [{ email: "not-an-email" }, "email"],
    [{ email: `${"a".repeat(250)}${DOMAIN}` }, "email"],
    [{ email: `ok${DOMAIN}`, xHandle: "this handle has spaces" }, "xHandle"],
    [{ email: `ok${DOMAIN}`, xHandle: "x".repeat(16) }, "xHandle"],
    [{ email: `ok${DOMAIN}`, useCase: "y".repeat(501) }, "useCase"],
  ] as const;
  for (const [input, field] of bad) {
    const result = await requestBetaAccess(input, { ip: "203.0.113.20", now });
    assert.equal(result.status, "error", JSON.stringify(input).slice(0, 60));
    assert.equal(result.status === "error" && result.field, field);
  }
  assert.equal(await requests(), before, "nothing stored");
  // Normalized: trimmed, lowercased email; "@name" and profile links become the handle
  const parsed = betaRequestSchema.parse({ email: "  Mixed.Case@Example.COM ", xHandle: "https://x.com/Some_Handle?s=20", useCase: "  hi\u0007 there  " });
  assert.deepEqual(parsed, { email: "mixed.case@example.com", xHandle: "Some_Handle", useCase: "hi there" });
  assert.equal(betaRequestSchema.parse({ email: "a@b.co", xHandle: "@name", useCase: "   " }).useCase, undefined);
});

test("beta request: stored once; a repeat gets the same answer and changes nothing", async () => {
  const email = `dupe${DOMAIN}`;
  const now = at();
  const first = await requestBetaAccess({ email, xHandle: "@first", useCase: "Find SaaS conversations" }, { ip: "203.0.113.30", now });
  assert.deepEqual(first, { status: "success", message: BETA_SUCCESS_MESSAGE });
  const again = await requestBetaAccess({ email: email.toUpperCase(), xHandle: "someone_else", useCase: "overwrite" }, { ip: "203.0.113.31", now });
  assert.deepEqual(again, first, "no way to tell whether an email is already on the list");
  const stored = await rows(email);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].xHandle, "first");
  assert.equal(stored[0].useCase, "Find SaaS conversations");
  assert.equal(stored[0].status, "new", "nobody is approved automatically");
});

test("beta request: per-network limit, then per-email and global limits; counters hold no IP or email", async () => {
  const now = at();
  const ip = "198.51.100.7";
  for (let i = 0; i < BETA_LIMITS.perIpPerHour; i++) {
    assert.equal((await requestBetaAccess({ email: `ip${i}${DOMAIN}` }, { ip, now })).status, "success");
  }
  const blocked = await requestBetaAccess({ email: `ip-over${DOMAIN}` }, { ip, now });
  assert.deepEqual(blocked, { status: "error", message: BETA_MESSAGES.rateLimited });
  assert.equal((await rows(`ip-over${DOMAIN}`)).length, 0);
  // Another network isn't affected
  assert.equal((await requestBetaAccess({ email: `other-net${DOMAIN}` }, { ip: "198.51.100.8", now })).status, "success");

  // Per email: past the limit the answer is the usual one and nothing is written
  const email = `email-limit${DOMAIN}`;
  const emailNow = at();
  for (let i = 0; i < BETA_LIMITS.perEmailPerDay; i++) await hitRateLimit(`beta:email:${keyedHash("email", email)}`, new Date(Math.floor(emailNow.getTime() / 86_400_000) * 86_400_000));
  assert.deepEqual(await requestBetaAccess({ email }, { ip: "198.51.100.9", now: emailNow }), { status: "success", message: BETA_SUCCESS_MESSAGE });
  assert.equal((await rows(email)).length, 0);

  // Global: a flood from many networks stops at the hourly cap
  const floodNow = at();
  const hour = new Date(Math.floor(floodNow.getTime() / 3_600_000) * 3_600_000);
  await db.insert(s.publicRateLimitsTable).values({ key: "beta:all", windowStart: hour, hits: BETA_LIMITS.globalPerHour });
  assert.deepEqual(await requestBetaAccess({ email: `flood${DOMAIN}` }, { ip: "198.51.100.10", now: floodNow }), { status: "error", message: BETA_MESSAGES.busy });
  assert.equal((await rows(`flood${DOMAIN}`)).length, 0);

  const keys = (await db.select({ key: s.publicRateLimitsTable.key }).from(s.publicRateLimitsTable).where(inArray(s.publicRateLimitsTable.windowStart, usedWindows))).map((r) => r.key);
  assert.ok(keys.length > 0);
  for (const key of keys) {
    assert.doesNotMatch(key, /198\.51\.100|203\.0\.113|@|scout-test/, "only keyed hashes");
  }
});

test("beta request: a bot filling the honeypot is told it worked and nothing is stored", async () => {
  const email = `bot${DOMAIN}`;
  const result = await requestBetaAccess({ email }, { ip: "203.0.113.40", honeypot: "https://spam.example", now: at() });
  assert.deepEqual(result, { status: "success", message: BETA_SUCCESS_MESSAGE });
  assert.equal((await rows(email)).length, 0);
});

test("beta request: without its hashing key it refuses (fail closed) instead of storing raw values", async () => {
  const saved = process.env.TOKEN_ENCRYPTION_KEY;
  try {
    delete process.env.TOKEN_ENCRYPTION_KEY;
    const result = await requestBetaAccess({ email: `nokey${DOMAIN}` }, { ip: "203.0.113.50", now: at() });
    assert.deepEqual(result, { status: "error", message: BETA_MESSAGES.unavailable });
    assert.equal((await rows(`nokey${DOMAIN}`)).length, 0);
  } finally {
    process.env.TOKEN_ENCRYPTION_KEY = saved;
  }
});

// ---- Who can see requests --------------------------------------------------------------------

test("beta requests are visible to internal accounts only; no public route returns them", async () => {
  const runs = readFileSync("app/dev/runs/page.tsx", "utf8");
  assert.match(runs, /\{profile\.plan === "internal" && <BetaRequests \/>\}/);
  assert.match(runs, /const \{ profile \} = await requireProfile\(\)/, "signed in first");
  // The only readers of the list are that internal section and the query layer
  const { execSync } = await import("node:child_process");
  const readers = execSync('git grep --untracked -l -e getRecentBetaRequests -e betaRequestsTable -- app actions components services lib', { encoding: "utf8" })
    .trim()
    .split("\n")
    .sort();
  assert.deepEqual(readers, ["app/dev/runs/page.tsx"], "nothing else reads beta requests");
  // The action answers with a status and a message only: never other requests
  const result = await requestBetaAccess({ email: `shape${DOMAIN}` }, { ip: "203.0.113.60", now: at() });
  assert.deepEqual(Object.keys(result).sort(), ["message", "status"]);
});

// ---- Conversion events -----------------------------------------------------------------------

test("conversion events: client clicks and submissions by name only; a stored request is a server event", async () => {
  for (const name of ["landing_view", "hero_cta_click", "pricing_cta_click", "beta_cta_click", "beta_request_submitted"]) {
    assert.ok((CLIENT_EVENTS as readonly string[]).includes(name), name);
    assert.ok(FUNNEL.includes(name as never), `${name} in the funnel`);
  }
  assert.ok((SERVER_EVENTS as readonly string[]).includes("beta_request_created"));
  assert.match(page, /event="hero_cta_click"/);
  assert.match(readFileSync("components/marketing/BetaRequestForm.tsx", "utf8"), /sendEvent\("beta_request_submitted"\)/);

  // A browser can't fake the server event
  const post = (body: unknown) => eventsPost(new Request("https://scout.test/api/events", { method: "POST", headers: { origin: "https://scout.test" }, body: JSON.stringify(body) }));
  assert.equal((await post({ name: "beta_request_created" })).status, 400);
  assert.equal((await post({ name: "hero_cta_click" })).status, 204);

  const events = async () =>
    (await db.select({ n: count() }).from(s.analyticsEventsTable).where(and(eq(s.analyticsEventsTable.name, "beta_request_created"), sql`${s.analyticsEventsTable.profileId} is null`)))[0].n;
  const before = await events();
  const now = at();
  await requestBetaAccess({ email: `event${DOMAIN}` }, { ip: "203.0.113.70", now });
  await requestBetaAccess({ email: `event${DOMAIN}` }, { ip: "203.0.113.70", now });
  assert.equal(await events(), before + 1, "once per new request, not per repeat");
  const [last] = await db
    .select()
    .from(s.analyticsEventsTable)
    .where(eq(s.analyticsEventsTable.name, "beta_request_created"))
    .orderBy(sql`${s.analyticsEventsTable.createdAt} desc`)
    .limit(1);
  assert.equal(last.props, null, "no email, handle or note in analytics");
  assert.equal(last.profileId, null);
});

// ---- Retention -------------------------------------------------------------------------------

test("retention: requests older than 12 months and rate-limit counters older than two days are deleted", async () => {
  const now = new Date();
  const oldEmail = `old${DOMAIN}`;
  const freshEmail = `fresh${DOMAIN}`;
  await db.insert(s.betaRequestsTable).values([
    { email: oldEmail, createdAt: new Date(now.getTime() - (BETA_REQUEST_RETENTION_DAYS + 1) * 86_400_000) },
    { email: freshEmail },
  ]);
  const oldWindow = new Date(now.getTime() - (RATE_LIMIT_RETENTION_HOURS + 1) * 3_600_000);
  usedWindows.push(oldWindow);
  await db.insert(s.publicRateLimitsTable).values({ key: "beta:test-old", windowStart: oldWindow, hits: 1 });

  assert.ok((await deleteOldBetaRequests(BETA_REQUEST_RETENTION_DAYS, now, 1000)) >= 1);
  assert.ok((await deleteOldRateLimits(new Date(now.getTime() - RATE_LIMIT_RETENTION_HOURS * 3_600_000))) >= 1);
  assert.equal((await rows(oldEmail)).length, 0);
  assert.equal((await rows(freshEmail)).length, 1);

  // Wired into the hourly retention pass. Day 56: run at RETENTION_EPOCH, so the pass's other steps
  // (third-party text, analytics, account deletions) find nothing outside the tests' data old enough
  const result = (await runHourlyRetention(RETENTION_EPOCH, { force: true })) as Record<string, unknown>;
  assert.equal(typeof result.betaRequests, "number");
  assert.equal(typeof result.rateLimits, "number");
});

test("rate limiting trusts only the platform's address header, and only on Vercel", () => {
  const spoofed = new Headers({ "x-forwarded-for": "1.2.3.4", "x-real-ip": "5.6.7.8" });
  assert.equal(clientIpFrom(spoofed, {}), null, "off Vercel nothing a client sends is trusted");
  assert.equal(clientIpFrom(spoofed, { VERCEL: "1" }), null, "x-forwarded-for / x-real-ip are ignored");
  assert.equal(clientIpFrom(new Headers({ "x-vercel-forwarded-for": "203.0.113.9, 10.0.0.1" }), { VERCEL: "1" }), "203.0.113.9");
  assert.equal(clientIpFrom(new Headers({ "x-vercel-forwarded-for": "x".repeat(65) }), { VERCEL: "1" }), null);
  assert.doesNotMatch(readFileSync("actions/beta.ts", "utf8"), /x-forwarded-for|x-real-ip/);
});

test("a database failure during a request is answered safely, with no details", async () => {
  const saved = db.insert;
  try {
    (db as { insert: unknown }).insert = () => {
      throw Object.assign(new Error("connection reset with secrets"), { code: "ECONNRESET" });
    };
    const result = await requestBetaAccess({ email: `dbfail${DOMAIN}` }, { ip: "203.0.113.80", now: at() });
    assert.deepEqual(result, { status: "error", message: BETA_MESSAGES.unavailable });
  } finally {
    (db as { insert: unknown }).insert = saved;
  }
});

test("the nav logo isn't wrapped in a second link (nested <a> breaks hydration)", () => {
  assert.match(readFileSync("components/Logo.tsx", "utf8"), /<Link href=\{href\}/, "Logo is already a link");
  assert.doesNotMatch(page, /<Link[^>]*>\s*<Logo/);
});
