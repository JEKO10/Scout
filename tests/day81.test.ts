// Day 81: the release documents and the deploy check stay in step with the code.
// No database: only files are read, and the check runs on made-up values.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const read = (path: string) => readFileSync(path, "utf8");
const SCRIPT = "scripts/ops/check-deploy-config.ts";

function sources(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => join(dir, file));
}

/** Every switch the application compares with "true", which is how all are read today; one read another way isn't seen here */
function switchesInCode(): string[] {
  const names = new Set<string>();
  for (const file of ["app", "actions", "components", "db", "lib", "services"].flatMap(sources)) {
    for (const [, name] of read(file).matchAll(/\benv\.([A-Z][A-Z0-9_]+) [!=]== "true"/g)) names.add(name);
  }
  // Set by the test runner only (tests/setup/env.ts)
  names.delete("SCOUT_TESTS_ISOLATED_DB");
  return [...names].sort();
}

/** The first column of every table row in docs/flags.md that starts with a name */
const documented = () => [...read("docs/flags.md").matchAll(/^\| `([A-Z][A-Z0-9_]+)`/gm)].map(([, name]) => name);

test("docs/flags.md lists every switch in the code once, and no other", () => {
  const code = switchesInCode();
  assert.ok(code.length > 20, "the scan finds the switches");
  assert.deepEqual(documented().sort(), code);
});

test("the deploy check knows every switch in the code", () => {
  const script = read(SCRIPT);
  for (const name of switchesInCode()) assert.ok(script.includes(name), name);
});

test("the runbook lists every migration production doesn't have yet, in order, and each can be rolled back", () => {
  const all = readdirSync("drizzle").filter((name) => /^\d{14}_/.test(name)).sort();
  // Production's last recorded deploy had 46
  const pending = all.slice(46);
  const listed = [...read("docs/release-runbook.md").matchAll(/^\| (\d+) \| `(\d{14}_[a-z0-9_]+)`/gm)].map(([, number, name]) => [Number(number), name]);
  assert.deepEqual(listed, pending.map((name, index) => [47 + index, name]));
  const rollbacks = readdirSync(join("drizzle", "rollbacks"));
  for (const name of pending) assert.ok(rollbacks.includes(`${name}.down.sql`), name);
});

const GOOD = {
  OPENAI_DAILY_USD_LIMIT: "5",
  SCOUT_X_DAILY_POST_READ_LIMIT: "1000",
  DATABASE_URL: "made-up",
  OPENAI_API_KEY: "made-up",
  X_BEARER_TOKEN: "made-up",
  TOKEN_ENCRYPTION_KEY: "made-up",
  NEON_AUTH_BASE_URL: "made-up",
  NEON_AUTH_COOKIE_SECRET: "made-up",
  CRON_SECRET: "made-up",
  APP_URL: "made-up",
};

/** Runs the check on these values alone: nothing of Scout's from this process gets in */
function check(env: Record<string, string>) {
  const system = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(PATH|SYSTEMROOT|TEMP|TMP|HOME|USERPROFILE)$/i.test(name)));
  const result = spawnSync(process.execPath, [join("node_modules", "tsx", "dist", "cli.mjs"), SCRIPT], {
    env: { ...system, ...env } as unknown as NodeJS.ProcessEnv,
    encoding: "utf8",
    timeout: 60_000,
  });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

test("deploy check: what the owner decides is shown on or off, never a fault, and no value is printed", () => {
  const off = check(GOOD);
  assert.equal(off.code, 0, off.out);
  assert.match(off.out, /note {2}FIRST_RUN_GUIDE_ENABLED is off \(first testers: on/);
  assert.match(off.out, /note {2}SCOUT_TEST_MODE is off/);
  assert.doesNotMatch(off.out, /REASONING_EFFORT|SCORING_STRATEGY|neither/);

  const on = check({ ...GOOD, FIRST_RUN_GUIDE_ENABLED: "true", HOOK_GENERATOR_ENABLED: "true", X_ANALYTICS_AUTO_ENABLED: "true", X_OAUTH_ENABLED: "true", SCOUT_TEST_MODE: "true", OPENAI_SCORING_REASONING_EFFORT: "default" });
  assert.equal(on.code, 0, on.out);
  assert.match(on.out, /note {2}FIRST_RUN_GUIDE_ENABLED is on/);
  assert.match(on.out, /note {2}HOOK_GENERATOR_ENABLED is on .*paid OpenAI call/);
  assert.match(on.out, /note {2}X_ANALYTICS_AUTO_ENABLED is on/);
  assert.match(on.out, /X_OAUTH_ENABLED is on but has no effect/);
  assert.match(on.out, /note {2}SCOUT_TEST_MODE is on/);
  assert.match(on.out, /OPENAI_SCORING_REASONING_EFFORT is set and not "low"/);
  assert.doesNotMatch(off.out + on.out, /made-up/);
});

test("deploy check: a value that only looks like \"true\" is pointed out, without printing it", () => {
  const { code, out } = check({ ...GOOD, WEEKLY_REVIEW_ENABLED: "TRUE", CSP_ENFORCED: "false" });
  assert.equal(code, 0, out);
  assert.match(out, /WEEKLY_REVIEW_ENABLED is off/);
  assert.match(out, /WEEKLY_REVIEW_ENABLED is neither "true" nor "false"/);
  assert.doesNotMatch(out, /TRUE|CSP_ENFORCED is neither/);
});
