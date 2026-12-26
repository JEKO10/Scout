// Day 56: test-data isolation. The guard refuses unsafe databases (pure checks
// and the real env.ts in a child process with fake URLs), the test sources
// can't reach legacy data or wipe tables, and fixtures are synthetic and
// independent of anything else in the database.
import "./setup/env";

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { eq, inArray, notInArray, sql } from "drizzle-orm";

import db from "@/db";
import { nextAutomations } from "@/db/queries/automations";
import * as s from "@/db/schema";
import { runAutomations } from "@/services/automations/engine";
import { loadAutopilot } from "@/services/autopilot/autopilot";
import { applyRetention } from "@/services/compliance/xCompliance";
import { runHourlyRetention } from "@/services/scheduler/cleanup";
import { runSchedulerTick } from "@/services/scheduler/tick";

import { assertIsolatedDatabase, cleanup, createdProfileIds, newProfile, rememberXUsage, syntheticBrain } from "./helpers/db";
import {
  aiSpend,
  automation,
  beforeEpoch,
  customerDiscoveryUser,
  draft,
  lead,
  onPlan,
  opportunity,
  peer,
  plannedDraft,
  PRIVATE_MARKER,
  RETENTION_EPOCH,
  trend,
  xConnection,
} from "./helpers/fixtures";
import { ai, installMocks, x } from "./helpers/mocks";
import { branchProblem, pickTestDatabaseUrl, shellAppUrl, testDatabaseProblem } from "./setup/dbGuard";

const ROOT = process.cwd();
const TESTS = join(ROOT, "tests");

// Fake URLs only: no real host, user or password appears in this file
const TEST_URL = "postgresql://u:fakepw@ep-fake-test-111-pooler.c-2.eu-west-2.aws.neon.tech/neondb?sslmode=require";
/** Day 64: the only database the tests accept (never connected to here: the password is fake) */
const LOCAL_URL = "postgresql://u:fakepw@localhost:5432/scout_test";
const OTHER_TEST_URL = "postgresql://u:fakepw@ep-fake-other-222-pooler.c-2.eu-west-2.aws.neon.tech/neondb";
const APP_URL = "postgresql://owner:fakeprodpw@ep-fake-app-999-pooler.c-2.eu-west-2.aws.neon.tech/neondb";
const PROD_LIKE_URL = "postgresql://owner:fakeprodpw@ep-lingering-fake-000.c-2.eu-west-2.aws.neon.tech/neondb";

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);

// ---- Guard: pure checks ----------------------------------------------------------------

test("guard: two test URL names pointing at different databases are ambiguous and refused", () => {
  assert.match(pickTestDatabaseUrl({ TEST_DATABASE_URL: TEST_URL, DATABASE_TEST_URL: OTHER_TEST_URL }).problem!, /different databases/);
  assert.equal(pickTestDatabaseUrl({ TEST_DATABASE_URL: TEST_URL, DATABASE_TEST_URL: TEST_URL.replace("-pooler", "") }).problem, null, "pooled and direct: one database");
  assert.equal(pickTestDatabaseUrl({ DATABASE_TEST_URL: TEST_URL }).url, TEST_URL);
  assert.equal(pickTestDatabaseUrl({ TEST_DATABASE_URL: "  ", DATABASE_TEST_URL: TEST_URL }).url, TEST_URL, "a blank name doesn't count");
  assert.deepEqual(pickTestDatabaseUrl({}), { url: undefined, problem: null });
  const message = pickTestDatabaseUrl({ TEST_DATABASE_URL: TEST_URL, DATABASE_TEST_URL: OTHER_TEST_URL }).problem!;
  assert.ok(!message.includes("fakepw") && !message.includes("ep-") && !message.includes("neon.tech"), "no URL in the message");
});

test("guard: a shell DATABASE_URL counts as the application's database unless it is the test URL", () => {
  assert.equal(shellAppUrl(TEST_URL, TEST_URL), undefined);
  assert.equal(shellAppUrl(undefined, TEST_URL), undefined);
  assert.equal(shellAppUrl(APP_URL, TEST_URL), APP_URL);
  // The direct host of the test database, passed as the app's: the same endpoint is refused
  assert.match(testDatabaseProblem(TEST_URL, [shellAppUrl(TEST_URL.replace("-pooler", ""), TEST_URL)])!, /application's own database/);
  assert.match(testDatabaseProblem(PROD_LIKE_URL, [])!, /known production endpoint/);
});

test("guard: the connected Neon branch can be pinned or forbidden; messages hold no branch id", () => {
  assert.equal(branchProblem("br-test-1"), null);
  assert.equal(branchProblem(null), null, "nothing configured: the URL checks decide");
  assert.equal(branchProblem("br-test-1", { expected: "br-test-1" }), null);
  assert.match(branchProblem("br-main-9", { expected: "br-test-1" })!, /pinned test branch/);
  assert.match(branchProblem("br-main-9", { forbidden: ["br-other", " BR-MAIN-9 "] })!, /forbidden branch/);
  assert.match(branchProblem(null, { forbidden: ["br-main-9"] })!, /can't be identified/, "fails closed");
  assert.match(branchProblem(undefined, { expected: "br-test-1" })!, /pinned/);
  for (const m of [branchProblem("br-main-9", { expected: "br-test-1" }), branchProblem("br-main-9", { forbidden: ["br-main-9"] })]) {
    assert.ok(m && !m.includes("br-main") && !m.includes("br-test"));
  }
});

test("guard: the connection this run uses passed the runtime check (isolated flag, endpoint, branch)", async () => {
  await assertIsolatedDatabase();
  assert.equal(process.env.SCOUT_TESTS_ISOLATED_DB, "true");
});

// ---- Guard: the real env.ts, in a child process, with fake URLs -------------------------

/** Runs tests/setup/env.ts in a scratch folder whose .env holds only fake URLs; nothing connects */
function runEnvGuard(env: Record<string, string>, dotEnv = `DATABASE_URL=${APP_URL}\n`) {
  const dir = mkdtempSync(join(tmpdir(), "scout-guard-"));
  try {
    writeFileSync(join(dir, ".env"), dotEnv);
    const childEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v === undefined || /DATABASE|^SCOUT_|^PG/.test(k)) continue;
      childEnv[k] = v;
    }
    const r = spawnSync(process.execPath, [join(ROOT, "node_modules/tsx/dist/cli.mjs"), join(ROOT, "tests/setup/env.ts")], {
      cwd: dir,
      env: { ...childEnv, ...env } as NodeJS.ProcessEnv,
      encoding: "utf8",
      timeout: 60_000,
    });
    // The thrown message (not the source line Node prints above it)
    const refusal = /Error: Refusing to run tests: ([^\n]*)/.exec(r.stderr)?.[1] ?? null;
    return { ok: r.status === 0, refusal, output: r.stdout + r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("guard (env.ts): missing, production, app-equal, ambiguous, shell-app and forbidden configs are refused before connecting", () => {
  const cases: [string, Record<string, string>, RegExp][] = [
    ["no test URL", {}, /no test database/],
    ["production endpoint", { TEST_DATABASE_URL: PROD_LIKE_URL }, /known production endpoint/],
    ["test URL is the .env DATABASE_URL", { TEST_DATABASE_URL: APP_URL.replace("-pooler", "") }, /application's own database/],
    ["two names, two databases", { TEST_DATABASE_URL: TEST_URL, DATABASE_TEST_URL: OTHER_TEST_URL }, /different databases/],
    ["shell DATABASE_URL is the test endpoint's direct host", { DATABASE_URL: TEST_URL.replace("-pooler", ""), TEST_DATABASE_URL: TEST_URL }, /application's own database/],
    ["forbidden endpoint", { TEST_DATABASE_URL: TEST_URL, SCOUT_FORBIDDEN_DB_ENDPOINTS: "ep-fake-test" }, /known production endpoint/],
    ["a hosted test branch", { TEST_DATABASE_URL: TEST_URL }, /isn't the local scout_test/],
    ["another local database", { TEST_DATABASE_URL: LOCAL_URL.replace("scout_test", "scout_qa") }, /isn't the local scout_test/],
    ["a redirected host", { TEST_DATABASE_URL: `${LOCAL_URL}?host=elsewhere.example` }, /isn't the local scout_test/],
    ["not Postgres", { TEST_DATABASE_URL: "https://ep-fake-test-111.neon.tech/db" }, /isn't a Postgres URL/],
  ];
  for (const [name, env, expected] of cases) {
    const r = runEnvGuard(env);
    assert.equal(r.ok, false, `${name}: refused`);
    assert.match(r.refusal ?? "", expected, name);
    assert.ok(!r.output.includes("fakepw") && !r.output.includes("fakeprodpw"), `${name}: no password in the output`);
  }
  assert.equal(runEnvGuard({ TEST_DATABASE_URL: LOCAL_URL }).ok, true, "the local test database is accepted");
  assert.equal(runEnvGuard({ DATABASE_URL: LOCAL_URL, DATABASE_TEST_URL: LOCAL_URL }).ok, true, "the guarded command form (shell DATABASE_URL = test URL)");
});

// ---- Static: the test sources can't reach legacy data or wipe tables ---------------------

function testSources() {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name));
      else if (/\.(ts|cjs|mjs)$/.test(entry.name)) files.push(join(dir, entry.name));
    }
  };
  walk(TESTS);
  return files.map((file) => ({ file: file.slice(ROOT.length + 1).replace(/\\/g, "/"), text: readFileSync(file, "utf8") }));
}

/** Statements starting at each match, up to the end of the statement (";" at depth 0) */
function statementsFrom(text: string, pattern: RegExp) {
  const out: string[] = [];
  for (const m of text.matchAll(pattern)) {
    let depth = 0;
    let i = m.index!;
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === "(" || c === "{" || c === "[") depth++;
      else if (c === ")" || c === "}" || c === "]") depth--;
      if ((c === ";" && depth <= 0) || depth < 0) break;
    }
    out.push(text.slice(m.index!, i));
  }
  return out;
}

test("static: every database test imports the guard first", () => {
  for (const { file, text } of testSources().filter((f) => f.file.endsWith(".test.ts"))) {
    if (!/from "@\/db|helpers\/db"|helpers\/fixtures"/.test(text)) continue;
    const firstImport = /^import\s[^;]*;/m.exec(text)?.[0];
    assert.equal(firstImport, 'import "./setup/env";', `${file}: import "./setup/env" must come first`);
  }
});

test("static: no blanket deletes or updates, no TRUNCATE/DROP, no copying a stored Brain", () => {
  const problems: string[] = [];
  for (const { file, text } of testSources()) {
    if (file === "tests/isolation.test.ts") continue;
    for (const st of statementsFrom(text, /\bdb\s*\.\s*(delete|update)\s*\(/g)) {
      if (!/\.where\s*\(/.test(st)) problems.push(`${file}: ${st.slice(0, 60)} (no .where)`);
      if (/\.where\s*\(\s*undefined\s*\)/.test(st)) problems.push(`${file}: .where(undefined)`);
    }
    // SQL a test runs (quoted test inputs, e.g. an injection attempt, aside)
    const code = text.replace(/\/\/.*$/gm, "").replace(/'[^'\n]*'|"[^"\n]*"/g, "''");
    const executed = /\b(execute|query)\(\s*["'][^"'\n]*\b(truncate|drop\s+table|drop\s+schema)\b/i.test(text);
    if (executed || /\b(truncate|drop\s+table|drop\s+schema)\b/i.test(code)) problems.push(`${file}: TRUNCATE/DROP`);
    if (/sourceBrain|brainSource|synthetic:\s*(true|false)/.test(text)) problems.push(`${file}: copies a stored Brain`);
    // Reading profiles is only ever by id / user id, never "the first stored profile"
    // (a count reads no row)
    for (const st of statementsFrom(text, /\bselect\((?!\s*\{\s*n:\s*count\(\)\s*\}\s*\))[^;]{0,200}?\.from\(\s*s\.profilesTable\s*\)/g)) {
      if (!/\.where\s*\(/.test(st)) problems.push(`${file}: profiles read without a filter`);
    }
  }
  assert.deepEqual(problems, []);
});

test("static: synthetic users only: newProfile makes test- users with the fixed Brain", () => {
  const helper = readFileSync(join(TESTS, "helpers/db.ts"), "utf8");
  assert.match(helper, /userId: `test-\$\{randomUUID\(\)\}`/);
  assert.match(helper, /const brain = syntheticBrain\(\);/);
  for (const { file, text } of testSources()) {
    if (file.startsWith("tests/helpers/") || file === "tests/isolation.test.ts") continue;
    assert.ok(!/insert\(\s*s\.profilesTable\s*\)/.test(text), `${file}: profiles are created only by newProfile()`);
  }
});

// ---- Fixtures: synthetic, composable, independent of other data --------------------------

test("fixtures: synthetic profile, Brain, plan, X connection, content, CRM and usage compose without legacy data", async () => {
  const me = await newProfile();
  assert.match(me.userId, /^test-[0-9a-f-]{36}$/);
  assert.deepEqual(me.voiceBrain, syntheticBrain().voice, "the fixed Brain, not a copy");
  await onPlan(me.id, "starter");
  const conn = await xConnection(me.id);
  assert.match(conn.xUserId, /^19\d{17}$/, "a fake X id from the test sequence");
  assert.ok(!conn.encryptedAccessToken.includes("fake-access"), "stored encrypted, as the app does");
  const [l, o, t, p, d, planned] = [await lead(me.id), await opportunity(me.id), await trend(me.id, "Pricing"), await peer(me.id), await draft(me.id), await plannedDraft(me.id)];
  await aiSpend(me.id, 12_345);
  assert.ok(l.content.includes(PRIVATE_MARKER) && l.evidence.includes(PRIVATE_MARKER), "third-party text is marked");
  assert.equal(o.profileId, me.id);
  assert.equal(t.key, "pricing");
  assert.equal(p.source, "manual");
  assert.equal(d.origin, "scout");
  assert.ok(planned.plannedAt! > new Date() && planned.origin === "studio");
  const [stored] = await db.select().from(s.profilesTable).where(eq(s.profilesTable.id, me.id));
  assert.equal(stored.plan, "starter");
  const usage = await db.select().from(s.aiUsageTable).where(eq(s.aiUsageTable.profileId, me.id));
  assert.equal(usage[0].costMicros, 12_345);
  assert.deepEqual(ai.calls, [], "no OpenAI call");
  assert.equal(x.calls.length, 0, "no X call");
});

test("fixtures: two ready-made users are independent (nothing of one shows up for the other)", async () => {
  const [a, b] = await Promise.all([customerDiscoveryUser(), customerDiscoveryUser({ leadAuthor: "otherbuyer" })]);
  const [viewA, viewB] = [await loadAutopilot(a.profile), await loadAutopilot(b.profile)];
  assert.deepEqual(viewA.tasks.options.engagement!.sources.map((src) => src.key), [`lead:${a.lead.id}`]);
  assert.deepEqual(viewB.tasks.options.engagement!.sources.map((src) => src.key), [`lead:${b.lead.id}`]);
  assert.notEqual(a.planId, b.planId);
  // Only the creating file's profiles own these rows
  const owners = await db.select({ id: s.profilesTable.id, userId: s.profilesTable.userId }).from(s.profilesTable).where(inArray(s.profilesTable.id, [a.me.id, b.me.id]));
  assert.ok(owners.every((row) => row.userId.startsWith("test-")));
  assert.deepEqual(ai.calls, []);
});

// ---- Global workers: scoped to synthetic data ---------------------------------------------

/** A hash of every automation this file didn't create (pre-existing ones included); never printed */
async function othersAutomationsHash() {
  const mine = [...createdProfileIds()];
  const rows = await db
    .select({ h: sql<string>`coalesce(md5(string_agg(t::text, '|' order by t::text)), '-')` })
    .from(sql`${s.automationsTable} t`)
    .where(mine.length ? notInArray(sql`t."profileId"`, mine) : undefined);
  return rows[0].h;
}

test("workers: a scoped scheduler tick and automation pass never claim an unrelated enabled automation", async () => {
  const mine = await newProfile();
  const unrelated = await newProfile();
  const ownAutomation = await automation(mine.id);
  const unrelatedAutomation = await automation(unrelated.id);
  const othersBefore = await othersAutomationsHash();

  // Only `mine` is in scope: the unrelated (and any pre-existing) enabled automation is left exactly as it was
  await runAutomations({ onlyProfileIds: [mine.id] });
  await runSchedulerTick({ maxJobs: 0, cleanup: false, automationProfileIds: [mine.id] });
  const [own] = await db.select().from(s.automationsTable).where(eq(s.automationsTable.id, ownAutomation.id));
  const [other] = await db.select().from(s.automationsTable).where(eq(s.automationsTable.id, unrelatedAutomation.id));
  assert.ok(own.lastRunAt, "the scoped automation ran");
  assert.deepEqual(other, unrelatedAutomation, "the unrelated automation is untouched");
  assert.equal((await db.select().from(s.automationRunsTable).where(eq(s.automationRunsTable.automationId, unrelatedAutomation.id))).length, 0);
  assert.equal(await othersAutomationsHash(), othersBefore, "nothing outside this file's scope changed");

  // An empty scope claims nothing
  const result = await runAutomations({ onlyProfileIds: [] });
  assert.equal(result.automations, 0);
  assert.deepEqual(ai.calls, []);
});

test("workers: retention run at RETENTION_EPOCH touches only rows dated before it", async () => {
  const me = await newProfile();
  const oldOne = await opportunity(me.id, { ageHours: (Date.now() - beforeEpoch(60).getTime()) / 3_600_000 });
  const current = await opportunity(me.id, { ageHours: 24 * 400 });
  const others = async () =>
    (
      await db
        .select({ h: sql<string>`coalesce(md5(string_agg(t::text, '|' order by t::text)), '-')` })
        .from(sql`${s.opportunitiesTable} t`)
        .where(notInArray(sql`t."profileId"`, [me.id]))
    )[0].h;
  const before = await others();
  await applyRetention(RETENTION_EPOCH);
  await runHourlyRetention(RETENTION_EPOCH, { force: true });
  const [o] = await db.select().from(s.opportunitiesTable).where(eq(s.opportunitiesTable.id, oldOne.id));
  const [c] = await db.select().from(s.opportunitiesTable).where(eq(s.opportunitiesTable.id, current.id));
  assert.equal(o.contentRemovedReason, "retention", "dated before the epoch: removed");
  assert.equal(c.contentRemovedAt, null, "a year old today, but after the epoch: kept");
  assert.equal(await others(), before, "no other profile's opportunity changed");
});

test("static: global workers in tests are scoped (automations by profile, retention at the epoch, no cleanup in ticks)", () => {
  const problems: string[] = [];
  for (const { file, text } of testSources()) {
    if (file === "tests/isolation.test.ts" || file.startsWith("tests/helpers/")) continue;
    for (const st of statementsFrom(text, /\brunSchedulerTick\(/g)) {
      if (!/cleanup:\s*false/.test(st) || !/automationProfileIds:/.test(st)) problems.push(`${file}: runSchedulerTick without cleanup: false and automationProfileIds`);
    }
    for (const st of statementsFrom(text, /\brunAutomations\(/g)) {
      if (!/onlyProfileIds:/.test(st)) problems.push(`${file}: runAutomations without onlyProfileIds`);
    }
    for (const st of statementsFrom(text, /\b(applyRetention|runHourlyRetention|deleteOldAnalyticsEvents)\(/g)) {
      if (!/RETENTION_EPOCH/.test(st)) problems.push(`${file}: ${st.slice(0, 40)} not at RETENTION_EPOCH`);
    }
    for (const st of statementsFrom(text, /\b(deleteExpiredCachedPosts|deleteOldRejectedCandidates|deleteOldJobs)\(/g)) {
      if (/\(\s*\d/.test(st)) problems.push(`${file}: ${st.slice(0, 40)} with a fixed day count (use daysBackToEpoch)`);
    }
    if (/\brunCleanup\(/.test(text)) problems.push(`${file}: runCleanup runs every retention step on real time`);
    const usesWorker = /\b(runSchedulerTick|runAutomations|runPublishing|deliverPendingNotifications|runDueGrowthCollections|runInboxPreparation|runComplianceJobs|resumeAccountDeletions)\(/.test(text);
    if (usesWorker && !/rememberXUsage\(\)/.test(text)) problems.push(`${file}: global worker without the foreign-work check (rememberXUsage in before)`);
  }
  assert.deepEqual(problems, []);
});

test("static: a file that creates profiles snapshots the daily counters, and marks its grants so cleanup finds them (Day 80)", () => {
  const problems: string[] = [];
  for (const { file, text } of testSources()) {
    if (!file.endsWith(".test.ts") || file === "tests/isolation.test.ts") continue;
    if (/\bnewProfile\(/.test(text) && !/rememberXUsage\(\)|before\(rememberXUsage\)/.test(text)) problems.push(`${file}: newProfile without rememberXUsage in before (its counters stay behind)`);
    for (const [, mark] of text.matchAll(/\bgrantedBy: "([^"]*)"/g)) {
      if (mark !== "tests") problems.push(`${file}: grantedBy "${mark}" (cleanup deletes "tests")`);
    }
  }
  assert.deepEqual(problems, []);
});

test("workers: the automation profile filter: undefined = every profile, [] = none (never unrestricted), [id] = only that profile", async () => {
  const a = await newProfile();
  const b = await newProfile();
  const [autoA, autoB] = [await automation(a.id), await automation(b.id)];
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
  const now = new Date();

  // nextAutomations is a read (nothing claimed), so the unrestricted case can be checked here
  const all = ids(await nextAutomations(now, 10_000));
  assert.ok(all.includes(autoA.id) && all.includes(autoB.id), "undefined: every profile's, as in production");
  assert.deepEqual(await nextAutomations(now, 10_000, []), [], "[]: none");
  assert.deepEqual(ids(await nextAutomations(now, 10_000, [a.id])), [autoA.id], "[a]: only a's");

  // runAutomations and the tick claim and run, so only scoped calls (an unscoped one would claim other data)
  assert.equal((await runAutomations({ onlyProfileIds: [] })).automations, 0, "runAutomations []: none");
  const tickNone = await runSchedulerTick({ maxJobs: 0, cleanup: false, automationProfileIds: [] });
  assert.equal(tickNone.automations?.automations, 0, "runSchedulerTick []: none");
  const untouched = async () => (await db.select().from(s.automationsTable).where(inArray(s.automationsTable.id, [autoA.id, autoB.id]))).sort((x, y) => x.id.localeCompare(y.id));
  const before = await untouched();
  assert.ok(before.every((row) => row.lastRunAt === null), "the [] passes claimed nothing");

  const tickA = await runSchedulerTick({ maxJobs: 0, cleanup: false, automationProfileIds: [a.id] });
  assert.equal(tickA.automations?.automations, 1, "runSchedulerTick [a]: exactly a's");
  const [afterA, afterB] = await untouched().then((rows) => [rows.find((r) => r.id === autoA.id)!, rows.find((r) => r.id === autoB.id)!]);
  assert.ok(afterA.lastRunAt, "a's ran");
  assert.deepEqual(afterB, autoB, "b's untouched");
  assert.equal((await runAutomations({ onlyProfileIds: [b.id], now: new Date(Date.now() + 60_000) })).automations, 1, "runAutomations [b]: exactly b's");

  // undefined is passed through unchanged (no default scope), and [] short-circuits before any query
  const tick = readFileSync(join(ROOT, "services/scheduler/tick.ts"), "utf8");
  const engine = readFileSync(join(ROOT, "services/automations/engine.ts"), "utf8");
  const query = readFileSync(join(ROOT, "db/queries/automations.ts"), "utf8");
  assert.match(tick, /onlyProfileIds: automationProfileIds,/);
  assert.match(engine, /nextAutomations\(now, maxAutomations, onlyProfileIds\)/);
  assert.match(query, /if \(onlyProfileIds && onlyProfileIds\.length === 0\) return \[\];/);
  assert.deepEqual(ai.calls, []);
});
