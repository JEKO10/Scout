// Day 83: the QA and demo data kit (scripts/qa). The seed refuses every
// database but the local scout_qa, writes the same rows every time and touches
// only its own; the QA server gets no key that could cost money. The rows are
// written to scout_test here, under "test-" users, and removed.
import "./setup/env";

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";

import { eq, inArray } from "drizzle-orm";

import db from "@/db";
import { getTesterRows } from "@/db/queries/betaOverview";
import { getRecentScoutRuns } from "@/db/queries/scoutRuns";
import { getRankedTrends, getTrends } from "@/db/queries/trends";
import * as s from "@/db/schema";
import { PLANS } from "@/lib/billing/plans";
import { checkQuality } from "@/lib/quality/checks";
import { LIFECYCLE_LABEL } from "@/lib/trends/lifecycle";
import { DEMO, DemoRefusal, demoRows, resetDemo, seedDemo, type View } from "@/scripts/qa/demo";
import { CONVERSATIONS, DISCOVERED, DRAFTS, OWN_POSTS, WATCHED } from "@/scripts/qa/demo-content";
import { EMPTIED, FLAG_SETS, type FlagSet, qaDatabase, qaServerEnv, SWITCHES, userIdProblem } from "@/scripts/qa/target";
import { enterScout } from "@/services/beta/access";
import { loadInbox } from "@/services/inbox/inbox";
import { loadFirstRun } from "@/services/onboarding/firstRun";
import { buildWeeklyReview } from "@/services/review/weeklyReview";
import { computeTrends } from "@/services/trends/compute";

import { cleanup, newProfile, rememberXUsage } from "./helpers/db";
import { ai, installMocks, x } from "./helpers/mocks";
import { rowsOf } from "./helpers/rows";

const LOCAL = "postgresql://u:p@localhost:5432";
const HOSTED = "postgresql://u:p@ep-lingering-demo.example.neon.tech/neondb";
const USER = "test-demo-signin-0001";
const now = new Date();
const seed = (view: View = "active", at = now) => seedDemo(db, { now: at, userId: USER, view, prefix: "test-demo" });

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(async () => {
  await resetDemo(db);
  await cleanup();
});

// ---- Where it may write ----------------------------------------------------------------------

test("the target is the local scout_qa or a refusal, and a refusal never shows a URL", () => {
  assert.deepEqual(qaDatabase({}, `${LOCAL}/scout_test`), { url: `${LOCAL}/scout_qa` }, "found next to scout_test");
  assert.deepEqual(qaDatabase({ DATABASE_URL: `${LOCAL}/scout_qa`, SCOUT_DB_TARGET: "local-qa" }, undefined), { url: `${LOCAL}/scout_qa` });
  const refused: [string, Record<string, string>, string | undefined][] = [
    ["production", { DATABASE_URL: HOSTED }, `${LOCAL}/scout_test`],
    ["production, named", { DATABASE_URL: HOSTED, SCOUT_DB_TARGET: "production" }, `${LOCAL}/scout_test`],
    ["a hosted target with a local URL", { DATABASE_URL: `${LOCAL}/scout_qa`, SCOUT_DB_TARGET: "hosted-dev" }, undefined],
    ["another hosted database", { DATABASE_URL: "postgresql://u:p@db.example.com/scout_qa" }, undefined],
    ["the tests' database", { DATABASE_URL: `${LOCAL}/scout_test` }, undefined],
    ["the tests' target", { SCOUT_DB_TARGET: "local-test" }, `${LOCAL}/scout_test`],
    ["another local database", { DATABASE_URL: `${LOCAL}/scout` }, undefined],
    ["a redirecting URL", { DATABASE_URL: `${LOCAL}/scout_qa?host=db.example.com` }, undefined],
    ["the test runner's flag", { SCOUT_TESTS_ISOLATED_DB: "true" }, `${LOCAL}/scout_test`],
    ["a hosted test database", {}, "postgresql://u:p@db.example.com/scout_test"],
    ["nothing to go on", {}, undefined],
  ];
  for (const [what, env, testUrl] of refused) {
    const result = qaDatabase(env, testUrl);
    assert.ok("problem" in result, what);
    assert.doesNotMatch(result.problem, /:\/\/|u:p|example/, what);
  }
});

test("the command itself refuses other databases, before connecting, without printing a URL", () => {
  const run = (env: Record<string, string>, ...args: string[]) => {
    const clean = { ...process.env, ...env };
    for (const key of ["SCOUT_TESTS_ISOLATED_DB", ...("SCOUT_DB_TARGET" in env ? [] : ["SCOUT_DB_TARGET"])]) delete clean[key];
    const r = spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/qa/seed-demo.ts", ...args], { encoding: "utf8", env: clean });
    return { status: r.status, out: r.stdout + r.stderr };
  };
  for (const [env, args] of [
    [{ DATABASE_URL: HOSTED }, []],
    [{ DATABASE_URL: HOSTED, SCOUT_DB_TARGET: "production" }, ["--reset"]],
    [{ DATABASE_URL: `${LOCAL}/scout_test` }, ["--migrate"]],
    [{ DATABASE_URL: `${LOCAL}/scout_test` }, ["--user-id", "someone@example.com"]],
  ] as [Record<string, string>, string[]][]) {
    const { status, out } = run(env, ...args);
    assert.equal(status, 1, out);
    assert.match(out, /^REFUSED: /m);
    assert.doesNotMatch(out, /:\/\/|u:p|ep-lingering/);
  }
});

test("a sign-in id is an id, not an email", () => {
  assert.equal(userIdProblem("3f0c1a52-8f0e-4d3b-9a55-0c6f5b1d2e3f"), null);
  for (const bad of ["", "me@example.com", "short", "a b c d e f g h", "x'; drop"]) assert.ok(userIdProblem(bad), bad);
});

// ---- The data --------------------------------------------------------------------------------

test("the same moment gives the same rows, and another moment the same ids and words", () => {
  const options = { now: new Date("2026-12-26T10:00:00Z"), userId: USER };
  assert.deepEqual(demoRows(options), demoRows(options));
  // Any hour of the day and across a month and a year: the scores never leave their outcome (demoRows checks)
  for (const later of ["2026-12-31T23:59:00Z", "2027-01-01T00:10:00Z", "2027-03-28T02:30:00Z"]) {
    const [a, b] = [demoRows(options), demoRows({ ...options, now: new Date(later) })];
    const words = (rows: typeof a) => [rows.opportunities.map((o) => [o.id, o.content, o.score]), rows.drafts.map((d) => [d.id, d.posts]), rows.trends.map((t) => [t.id, t.status])];
    assert.deepEqual(words(b), words(a), later);
  }
});

test("nothing in it can be a real account, and nothing happens in the future except plans and grants", () => {
  const rows = demoRows({ now });
  const handles = [...WATCHED.map((w) => w.handle), DISCOVERED, ...rows.accounts.map((a) => a.handle), ...rows.profiles.flatMap((p) => p.xHandle ?? [])];
  // X's limit is 15 characters
  for (const handle of handles) assert.ok(handle.length > 15 && handle.startsWith("demo_"), handle);
  const texts = [...CONVERSATIONS.flatMap((c) => [c.text, ...(c.replies ?? []).map(([, text]) => text)]), ...OWN_POSTS, ...DRAFTS.flatMap((d) => d.posts)];
  for (const text of texts) assert.doesNotMatch(text, /@\w|https?:|#\w/, text);
  for (const email of DEMO.emails) assert.match(email, /\.example$/);
  for (const c of rows.candidates) assert.match(c.platformPostId, /^9\d{18}$/);
  for (const [name, list] of Object.entries(rows)) {
    for (const row of list as { createdAt?: Date; updatedAt?: Date }[]) {
      if (row.createdAt) assert.ok(row.createdAt <= now, name);
      if (row.updatedAt) assert.ok(row.updatedAt <= now, name);
    }
  }
});

const codes = (texts: string[]) => checkQuality(texts, { recent: [], facts: "", source: "", ownWriting: "" }).map((issue) => issue.code);

test("the drafts show each quality note, and the ready ones have none", () => {
  const draft = (key: string) => DRAFTS.find((d) => d.key === key)!.posts;
  assert.deepEqual(codes(draft("home")), ["too_long"]);
  assert.ok(codes(draft("flagged")).includes("ai_phrase") && codes(draft("flagged")).includes("unsupported_claim"));
  for (const d of DRAFTS) if (!["home", "flagged"].includes(d.key)) assert.deepEqual(codes(d.posts), [], d.key);
  const waiting = CONVERSATIONS.filter((c) => c.outcome === "replies").flatMap((c) => c.replies!.map(([, text]) => codes([text])));
  assert.deepEqual(waiting.filter((found) => found.length), [["ai_phrase"]], "one written reply shows a note");
});

// ---- In the database --------------------------------------------------------------------------

test("a run creates the accounts, a second replaces exactly them, and reset leaves nothing", async () => {
  const other = await newProfile();
  const others = await rowsOf(other.id);
  const counts = await seed();
  for (const name of ["profiles", "grants", "posts", "watchlist", "runs", "candidates", "opportunities", "replies", "intents", "decisions", "drafts", "trends", "aiUsage", "events"]) assert.ok(counts[name] > 0, name);

  const statuses = await db.selectDistinct({ status: s.opportunitiesTable.status }).from(s.opportunitiesTable).where(eq(s.opportunitiesTable.profileId, DEMO.active));
  assert.deepEqual(statuses.map((r) => r.status).sort(), ["dismissed", "new", "replied", "reply_opened", "saved"]);
  const all = async () => [await rowsOf(DEMO.active), await rowsOf(DEMO.fresh), await rowsOf(DEMO.internal)];
  const first = await all();

  // What the owner did in the browser meanwhile is replaced too
  await db.insert(s.feedbackTable).values({ profileId: DEMO.active, category: "general" });
  await db.update(s.contentDraftsTable).set({ title: "Changed" }).where(eq(s.contentDraftsTable.profileId, DEMO.active));
  await seed();
  assert.deepEqual(await all(), first);
  assert.deepEqual(await rowsOf(other.id), others, "another account isn't touched");

  await resetDemo(db);
  assert.deepEqual((await all()).map((rows) => rows.size), [0, 0, 0]);
  assert.equal((await db.select().from(s.betaGrantsTable).where(inArray(s.betaGrantsTable.email, DEMO.emails))).length, 0);
  assert.deepEqual(await rowsOf(other.id), others);
  await resetDemo(db); // nothing left to remove is fine
});

test("a sign-in with its own account or invitation is refused, and nothing is written", async () => {
  const mine = await newProfile();
  const before = await rowsOf(mine.id);
  await assert.rejects(seedDemo(db, { now, userId: mine.userId, prefix: "test-demo" }), DemoRefusal);
  const invited = "test-invited-only-01";
  await db.insert(s.betaGrantsTable).values({ email: "invited@example.test", userId: invited, acceptedAt: now, grantedBy: "tests" });
  await assert.rejects(seedDemo(db, { now, userId: invited, prefix: "test-demo" }), /its own invitation/);
  assert.deepEqual(await rowsOf(mine.id), before);
  assert.equal((await rowsOf(DEMO.active)).size, 0);
});

test("one sign-in sees each state", async () => {
  const enter = () => enterScout({ id: USER, email: "owner@example.test", emailVerified: true });
  await seed("active");
  const active = await enter();
  assert.ok(active.ok && active.profile.id === DEMO.active && active.profile.plan === "starter");
  await seed("new");
  const fresh = await enter();
  assert.ok(fresh.ok && fresh.profile.id === DEMO.fresh);
  await seed("internal");
  const internal = await enter();
  // /dev/runs shows the beta overview to this plan only, and both others in it as testers
  assert.ok(internal.ok && internal.profile.id === DEMO.internal && internal.profile.plan === "internal" && internal.profile.onboardingCompleted);
  const demoIds: string[] = [DEMO.active, DEMO.fresh, DEMO.internal];
  const testers = (await getTesterRows()).filter((row) => demoIds.includes(row.profileId));
  assert.deepEqual(testers.map((row) => [row.profileId, row.scansCompleted > 0, row.approved > 0]), [[DEMO.active, true, true], [DEMO.fresh, false, false]]);
  await seed("expired");
  assert.deepEqual(await enter(), { ok: false, reason: "no_access" });
  await resetDemo(db);
  assert.deepEqual(await enter(), { ok: false, reason: "no_access" });
});

test("the app's own pages have something to show: Home, the review, trends, the first run", async () => {
  process.env.FIRST_RUN_GUIDE_ENABLED = "true";
  try {
    await seed();
    const entry = await enterScout({ id: USER });
    assert.ok(entry.ok);
    const { profile } = entry;

    const { items } = await loadInbox(profile, now);
    const types = items.map((item) => item.type);
    assert.equal(types.filter((type) => type === "reply").length, 2, "two written replies");
    assert.ok(types.includes("conversation") && types.includes("post"));
    // What docs/qa-session.md says Home shows: one of the two replies with a note, the post too long
    const notes = (type: string) => items.filter((item) => item.type === type).map((item) => codes([item.text])).sort();
    assert.deepEqual(notes("reply"), [[], ["ai_phrase"]]);
    assert.deepEqual(notes("post"), [["too_long"]]);
    assert.deepEqual((await getRecentScoutRuns(profile.id)).filter((run) => run.status === "failed").length, 1, "/watchlist lists the failed scan");
    assert.deepEqual(Object.fromEntries((await getRankedTrends(profile.id, now)).map((t) => [t.label, LIFECYCLE_LABEL[t.lifecycle]])), { "SaaS pricing": "Rising", "Customer onboarding": "Established", "First customers": "Cooling" });
    assert.equal(await loadFirstRun(profile, items, now), null, "past the first run");

    for (const week of ["last", "this"]) assert.ok(await buildWeeklyReview(profile, week, now), week);

    const seeded = await getTrends(profile.id, {}, now);
    assert.deepEqual(Object.fromEntries(seeded.map((t) => [t.label, t.status])), { "SaaS pricing": "rising", "Customer onboarding": "stable", "First customers": "declining" });
    // The seed's trends are what the app computes from the same rows
    const facts = (list: typeof seeded) => list.map((t) => [t.key, t.status, t.score, t.opportunityScore, t.timing, t.momentum, t.dailyCounts, t.representativeCandidateIds]);
    await computeTrends(profile.id, now);
    assert.deepEqual(facts(await getTrends(profile.id, {}, now)), facts(seeded));

    await seed("new");
    const fresh = await enterScout({ id: USER });
    assert.ok(fresh.ok);
    const guide = await loadFirstRun(fresh.profile, [], now);
    assert.equal(guide?.showSample, true);
    assert.equal(guide?.steps.find((step) => step.state === "current")?.id, "scan");
  } finally {
    delete process.env.FIRST_RUN_GUIDE_ENABLED;
  }
  assert.deepEqual(ai.calls, [], "no OpenAI call");
  assert.equal(x.calls.length, 0, "no X call");
});

test("the invented usage stays inside the Starter plan", () => {
  const { limits } = PLANS.starter;
  const rows = demoRows({ now });
  assert.ok(rows.watchlist.filter((w) => w.profileId === DEMO.active && w.isActive).length <= limits.maxActiveWatchlist);
  assert.ok(rows.spendMonths.reduce((sum, m) => sum + m.committedMicros!, 0) < limits.monthlyApiCapUsd * 1e6);
  assert.ok(rows.runs.reduce((sum, r) => sum + (r.stats?.planXReads ?? 0), 0) < limits.monthlyXPostReads);
});

// ---- The QA server -----------------------------------------------------------------------------

const AUTH = { NEON_AUTH_BASE_URL: "https://ep-dev.example/auth", NEON_AUTH_COOKIE_SECRET: "local" };
const qaEnv = (flags: FlagSet = "testers", shell: Record<string, string> = {}) => qaServerEnv(shell, `${LOCAL}/scout_qa`, AUTH, flags);

test("the server's switches are docs/flags.md's; those that must stay off are off in every set", () => {
  const doc = readFileSync("docs/flags.md", "utf8");
  const names = (text: string) => [...text.matchAll(/^\| `([A-Z][A-Z0-9_]+)`/gm)].map(([, name]) => name).sort();
  assert.deepEqual([...SWITCHES].sort(), names(doc));
  const section = (n: number) => names(doc.split(`\n## ${n}. `)[1].split("\n## ")[0]);
  assert.deepEqual([...FLAG_SETS.testers].sort(), section(1), "the testers' set is section 1");
  for (const flags of Object.keys(FLAG_SETS) as FlagSet[]) {
    const env = qaEnv(flags);
    // CP4 asks for a look at open registration, on this machine only
    for (const name of section(3)) assert.equal(env[name], flags === "public" && name === "NEXT_PUBLIC_REGISTRATION_OPEN" ? "true" : "false", `${flags}: ${name}`);
  }
});

test("every setting the app reads is decided by the server's environment, not by .env", () => {
  const read = new Set<string>();
  const inFolders = ["app", "actions", "components", "db", "lib", "services"].flatMap((dir) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => join(dir, f)));
  for (const file of [...inFolders, "proxy.ts", "instrumentation.ts", "next.config.ts"]) {
    for (const [, name] of readFileSync(file, "utf8").matchAll(/\benv(?:\.|\[["'])([A-Z][A-Z0-9_]+)/g)) read.add(name);
  }
  const env = qaEnv();
  // Set by Next or the machine, or a choice of model that no request can use without a key
  const harmless = /^(NODE_ENV|NEXT_PHASE|NEXT_RUNTIME|WSL_DISTRO_NAME|OPENAI_(BRAIN_|REPLY_|LIGHT_)?MODEL|OPENAI_SCORING_(CHEAP_MODEL|MODEL|REASONING_EFFORT)|SCOUT_SCORING_STRATEGY|SCOUT_X_DAILY_POST_READ_LIMIT)$/;
  assert.deepEqual([...read].filter((name) => !(name in env) && !harmless.test(name)), []);
});

test("an empty value survives a child process and Next's own .env loading", () => {
  const dir = mkdtempSync(join(tmpdir(), "scout-qa-"));
  try {
    writeFileSync(join(dir, ".env"), [...EMPTIED, "LEAD_SCOUT_ENABLED", "PLAIN_VALUE"].map((name) => `${name}=from-file`).join("\n"));
    const script = `const { loadEnvConfig } = require(${JSON.stringify(resolve("node_modules/@next/env"))});
      loadEnvConfig(process.argv[1], true, { info() {}, error() {} });
      console.log(JSON.stringify(process.env));`;
    const env = qaEnv("testers", { ...(process.env as Record<string, string>), OPENAI_API_KEY: "from-shell" });
    const r = spawnSync(process.execPath, ["-e", script, dir], { encoding: "utf8", env: env as NodeJS.ProcessEnv });
    assert.equal(r.status, 0, r.stderr);
    const seen = JSON.parse(r.stdout) as Record<string, string>;
    assert.equal(seen.PLAIN_VALUE, "from-file", "the file was read");
    for (const name of EMPTIED) assert.equal(seen[name], "", name);
    assert.equal(seen.LEAD_SCOUT_ENABLED, "false");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("no server without the development sign-in, or on another database", () => {
  assert.throws(() => qaServerEnv({}, `${LOCAL}/scout_qa`, {}, "testers"), /\.env\.qa\.local/);
  assert.throws(() => qaServerEnv({}, `${LOCAL}/scout_qa`, { ...AUTH, NEON_AUTH_BASE_URL: "https://ep-lingering-x.example/auth" }, "testers"), /production's sign-in/);
  assert.throws(() => qaServerEnv({}, HOSTED, AUTH, "testers"), /not the local QA database/);
});
