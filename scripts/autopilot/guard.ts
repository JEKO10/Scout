// The autopilot's only entry point for risky operations (docs/AUTOPILOT.md).
// Every subcommand works on this machine's scout_test database (or a
// scout_mig_autopilot_* copy it makes and drops itself), never reads or
// changes .env, never prints a URL, password or secret.
//
//   npx tsx scripts/autopilot/guard.ts preflight
//   npx tsx scripts/autopilot/guard.ts build
//   npx tsx scripts/autopilot/guard.ts test-file tests/<name>.test.ts
//   npx tsx scripts/autopilot/guard.ts migrate-test
//   npx tsx scripts/autopilot/guard.ts rollback-check
//   npx tsx scripts/autopilot/guard.ts commit "<message>" <path> [<path> ...]
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { parse } from "dotenv";
import { Client } from "pg";

import {
  AUTOPILOT_BRANCH,
  commitMessageProblem,
  commitPathProblem,
  disposableName,
  findSecrets,
  isDisposableName,
  latestMigration,
  localBuildEnv,
  productionTargetProblem,
  siblingDatabaseUrl,
  testDatabaseProblem,
  testFileProblem,
} from "./rules";

const REPO = resolve(__dirname, "..", "..");
const NODE = process.execPath;

class Refusal extends Error {}
const refuse = (why: string): never => {
  throw new Refusal(why);
};

/** scout_test's URL, as the test runner finds it (.env.local, then the shell). Never printed */
function testDatabaseUrl(): string {
  const file = join(REPO, ".env.local");
  const local = existsSync(file) ? parse(readFileSync(file)) : {};
  const a = (process.env.TEST_DATABASE_URL ?? local.TEST_DATABASE_URL)?.trim() || undefined;
  const b = (process.env.DATABASE_TEST_URL ?? local.DATABASE_TEST_URL)?.trim() || undefined;
  if (a && b && a !== b) refuse("TEST_DATABASE_URL and DATABASE_TEST_URL differ");
  const url = a ?? b;
  const problem = testDatabaseProblem(url);
  if (problem) refuse(problem);
  return url!;
}

function noProductionTarget() {
  const problem = productionTargetProblem(process.env);
  if (problem) refuse(problem);
}

function git(args: string[], input?: string): { status: number; out: string; err: string } {
  const r = spawnSync("git", args, { cwd: REPO, encoding: "utf8", input, maxBuffer: 256 * 1024 * 1024 });
  return { status: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

const currentBranch = () => git(["branch", "--show-current"]).out.trim();

/** Runs a local tool with node directly (no shell): its output goes straight to the terminal */
function run(script: string, args: string[], env: Record<string, string>): number {
  const path = join(REPO, script);
  if (!existsSync(path)) refuse(`${script} is missing (npm install?)`);
  const r = spawnSync(NODE, [path, ...args], { cwd: REPO, env: env as NodeJS.ProcessEnv, stdio: "inherit" });
  return r.status ?? 1;
}

async function query<T = Record<string, unknown>>(url: string, sql: string): Promise<T[]> {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    return (await client.query(sql)).rows as T[];
  } finally {
    await client.end();
  }
}

const migrationFolders = () => readdirSync(join(REPO, "drizzle")).filter((e) => /^\d{14}_/.test(e));

/** A driver message, with anything that looks like a connection string or key removed */
const redact = (text: string) => text.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<url>").replace(/\b(sk|npg|xox[a-z]?)[-_][A-Za-z0-9_-]{8,}/g, "<secret>").slice(0, 300);

// ---- subcommands ------------------------------------------------------------------------

async function preflight(): Promise<number> {
  let ok = true;
  const line = (good: boolean, text: string) => {
    console.log(`${good ? "ok  " : "FAIL"}  ${text}`);
    if (!good) ok = false;
  };
  const branch = currentBranch();
  line(branch === AUTOPILOT_BRANCH, `branch is "${branch || "(none)"}"${branch === AUTOPILOT_BRANCH ? "" : `: run "git switch ${AUTOPILOT_BRANCH}" (or "git switch -c ${AUTOPILOT_BRANCH}" if it doesn't exist)`}`);
  const targetProblem = productionTargetProblem(process.env);
  line(!targetProblem, targetProblem ?? "no production or hosted target set (SCOUT_DB_TARGET)");
  let url: string | null = null;
  try {
    url = testDatabaseUrl();
    line(true, "test database is the local scout_test");
  } catch (error) {
    line(false, error instanceof Error ? error.message : "test database unreadable");
  }
  if (url) {
    try {
      const [row] = await query<{ applied: string }>(url, "select count(*)::text as applied from drizzle.__drizzle_migrations");
      const expected = migrationFolders().length;
      line(true, "local Postgres and scout_test reachable");
      const applied = Number(row?.applied ?? 0);
      console.log(`${applied === expected ? "ok  " : "note"}  scout_test has ${applied} of ${expected} migrations${applied < expected ? ' (run "guard.ts migrate-test")' : ""}`);
    } catch (error) {
      line(false, `scout_test unreachable (${error instanceof Error ? error.constructor.name : "error"}): is local Postgres running?`);
    }
  }
  console.log(ok ? "\nPreflight OK." : "\nPreflight failed.");
  return ok ? 0 : 1;
}

function build(): number {
  noProductionTarget();
  const env = localBuildEnv(process.env, testDatabaseUrl());
  console.log("Building with the local scout_test database and a placeholder sign-in server (.env is not changed).");
  return run("node_modules/next/dist/bin/next", ["build"], env);
}

function testFile(path: string | undefined): number {
  noProductionTarget();
  const problem = testFileProblem(path ?? "");
  if (problem) refuse(problem);
  if (!existsSync(join(REPO, path!))) refuse(`${path} doesn't exist`);
  testDatabaseUrl(); // the suite's own setup checks again (tests/setup/env.ts)
  const env = { ...process.env } as Record<string, string>;
  delete env.SCOUT_DB_TARGET;
  // Same as `npm test`, for one file
  return run("node_modules/tsx/dist/cli.mjs", ["--conditions", "react-server", "--require", "./tests/setup/next-cache-stub.cjs", "--test", "--test-concurrency=1", path!.replace(/\\/g, "/")], env);
}

function migrateTo(url: string, target: "local-test" | "disposable-migration"): number {
  const env = localBuildEnv(process.env, testDatabaseUrl());
  env.DATABASE_URL = url;
  env.SCOUT_DB_TARGET = target; // drizzle.config.ts checks DATABASE_URL is that kind of database
  return run("node_modules/drizzle-kit/bin.cjs", ["migrate"], env);
}

function migrateTest(): number {
  noProductionTarget();
  const url = testDatabaseUrl();
  console.log("Applying migrations to the local scout_test database.");
  return migrateTo(url, "local-test");
}

const SNAPSHOT = `
select 'col ' || table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '') as item
  from information_schema.columns where table_schema = 'public'
union all
select 'idx ' || indexname || ' ' || indexdef from pg_indexes where schemaname = 'public'
union all
select 'con ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid)
  from pg_constraint where connamespace = 'public'::regnamespace
union all
select 'enum ' || t.typname || ' ' || string_agg(e.enumlabel, ',' order by e.enumsortorder)
  from pg_type t join pg_enum e on e.enumtypid = t.oid group by t.typname
order by 1`;

async function snapshot(url: string): Promise<string[]> {
  return (await query<{ item: string }>(url, SNAPSHOT)).map((r) => r.item);
}

async function applied(url: string): Promise<number> {
  const [row] = await query<{ n: string }>(url, "select count(*)::text as n from drizzle.__drizzle_migrations");
  return Number(row?.n ?? 0);
}

async function rollbackCheck(): Promise<number> {
  noProductionTarget();
  const testUrl = testDatabaseUrl();
  const latest = latestMigration(readdirSync(join(REPO, "drizzle")));
  if (!latest) refuse("no migrations found");
  const rollbackFile = join(REPO, "drizzle", "rollbacks", latest!.rollback);
  if (!existsSync(rollbackFile)) refuse(`drizzle/rollbacks/${latest!.rollback} is missing: every migration needs one`);

  const name = disposableName(Date.now(), randomUUID().slice(0, 8));
  const admin = siblingDatabaseUrl(testUrl, "postgres");
  const url = siblingDatabaseUrl(testUrl, name);
  console.log(`Rollback check of ${latest!.name} on a temporary database ${name}.`);
  await query(admin, `create database "${name}"`);
  try {
    if (migrateTo(url, "disposable-migration") !== 0) refuse("migrating the temporary database failed");
    const total = await applied(url);
    const before = await snapshot(url);
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      await client.query(readFileSync(rollbackFile, "utf8"));
    } finally {
      await client.end();
    }
    const afterDown = await applied(url);
    const down = await snapshot(url);
    if (afterDown !== total - 1) refuse(`after the rollback ${afterDown} migrations are recorded, expected ${total - 1} (does the script delete its own row?)`);
    if (down.join("\n") === before.join("\n")) refuse("the rollback changed nothing in the schema");
    if (migrateTo(url, "disposable-migration") !== 0) refuse("migrating again after the rollback failed");
    const again = await snapshot(url);
    if ((await applied(url)) !== total) refuse("migrating again didn't record the migration");
    if (again.join("\n") !== before.join("\n")) refuse("the schema after down + up differs from the original");
    console.log(`\nok    ${total} migrations, down to ${afterDown}, up to ${total}; schema identical after replay.`);
    return 0;
  } finally {
    if (isDisposableName(name)) {
      await query(admin, `drop database if exists "${name}" with (force)`);
      console.log(`Dropped ${name}.`);
    }
  }
}

function commit(message: string | undefined, paths: string[]): number {
  const messageProblem = commitMessageProblem(message);
  if (messageProblem) refuse(messageProblem);
  const branch = currentBranch();
  if (branch !== AUTOPILOT_BRANCH) refuse(`commits only on "${AUTOPILOT_BRANCH}", this is "${branch || "(detached)"}"`);
  if (paths.length === 0) refuse("list the files to commit");
  if (git(["diff", "--cached", "--name-only"]).out.trim()) refuse("something is already staged: the guard commits only what it stages itself");

  const files: string[] = [];
  for (const input of paths) {
    const absolute = resolve(REPO, input);
    const isDirectory = existsSync(absolute) ? statSync(absolute).isDirectory() : null;
    const check = commitPathProblem(input, REPO, isDirectory);
    if (!check.ok) refuse(`${input}: ${check.why}`);
    if (isDirectory === null && git(["ls-files", "--error-unmatch", "--", (check as { path: string }).path]).status !== 0) refuse(`${input}: doesn't exist and isn't tracked`);
    files.push((check as { path: string }).path);
  }

  if (git(["add", "--", ...files]).status !== 0) refuse("git add failed");
  const unstage = () => git(["reset", "-q", "--", ...files]);
  const staged = git(["diff", "--cached", "--name-only"]).out.trim();
  if (!staged) {
    unstage();
    refuse("nothing to commit in those files");
  }
  const hits = findSecrets(git(["diff", "--cached", "--unified=0", "--no-color"]).out);
  if (hits.length) {
    unstage();
    for (const hit of hits) console.error(`SECRET  ${hit.file}:${hit.line}  ${hit.kind}`);
    refuse("possible secret in the staged changes: unstaged, nothing committed");
  }
  const result = git(["commit", "-q", "-F", "-"], message!);
  if (result.status !== 0) {
    unstage();
    refuse(`git commit failed: ${result.err.split("\n")[0]}`);
  }
  console.log(`Committed ${git(["rev-parse", "--short", "HEAD"]).out.trim()} on ${AUTOPILOT_BRANCH}: ${files.length} file(s).`);
  return 0;
}

async function main(): Promise<number> {
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case "preflight":
      return preflight();
    case "build":
      return build();
    case "test-file":
      return testFile(rest[0]);
    case "migrate-test":
      return migrateTest();
    case "rollback-check":
      return rollbackCheck();
    case "commit":
      return commit(rest[0], rest.slice(1));
    default:
      console.error("Usage: guard.ts preflight | build | test-file <tests/x.test.ts> | migrate-test | rollback-check | commit \"<message>\" <path...>");
      return 2;
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    // Refusals say why; anything else only its kind (a driver error could quote a connection string)
    if (error instanceof Refusal) console.error(`REFUSED: ${error.message}`);
    else console.error(`ERROR: ${error instanceof Error ? redact(error.message) : "unknown"}`);
    process.exit(1);
  },
);
