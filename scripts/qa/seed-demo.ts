// Day 83: demo accounts for a look at Scout in the browser, in the local
// scout_qa database only. Invented data, no paid calls. See docs/qa-session.md.
//
//   npx tsx scripts/qa/seed-demo.ts --migrate                         apply missing migrations first
//   npx tsx scripts/qa/seed-demo.ts --user-id <id>                    the active account, for your dev sign-in
//   npx tsx scripts/qa/seed-demo.ts --user-id <id> --as new|expired|internal   the same sign-in in another state
//   npx tsx scripts/qa/seed-demo.ts --reset                           remove the demo accounts
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { parse } from "dotenv";
import { sql } from "drizzle-orm";

import { LOCAL_QA_DATABASE } from "../../db/guard";
import { safeErrorMessage } from "../../lib/logging/safeError";
import { DemoRefusal, resetDemo, seedDemo, type View, VIEWS } from "./demo";
import { qaDatabase, userIdProblem } from "./target";

const REPO = resolve(__dirname, "..", "..");
const refuse = (why: string): never => {
  throw new DemoRefusal(why);
};

/** The tests' database URL (.env.local, then the shell), to find the local Postgres. Never printed */
function localTestUrl(): string | undefined {
  const file = join(REPO, ".env.local");
  const local = existsSync(file) ? parse(readFileSync(file)) : {};
  return process.env.TEST_DATABASE_URL ?? process.env.DATABASE_TEST_URL ?? local.TEST_DATABASE_URL ?? local.DATABASE_TEST_URL;
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { "user-id": { type: "string" }, as: { type: "string" }, reset: { type: "boolean" }, migrate: { type: "boolean" } } });
  const userId = values["user-id"];
  const view = values.as ?? "active";
  if (!(VIEWS as readonly string[]).includes(view)) refuse(`--as must be one of: ${VIEWS.join(", ")}`);
  if (values.as && !userId) refuse("--as needs --user-id: it says what that sign-in sees");
  if (userId !== undefined && userIdProblem(userId)) refuse(userIdProblem(userId)!);
  if (values.reset && (userId || values.migrate)) refuse("--reset stands alone");

  // The target is decided before anything connects
  const target = qaDatabase(process.env, localTestUrl());
  if ("problem" in target) return refuse(target.problem);

  if (values.migrate) {
    console.log(`Applying migrations to the local ${LOCAL_QA_DATABASE} database.`);
    // drizzle.config.ts checks again that this URL is that database
    const env = { ...process.env, SCOUT_DB_TARGET: "local-qa", DATABASE_URL: target.url };
    if (spawnSync(process.execPath, [join(REPO, "node_modules/drizzle-kit/bin.cjs"), "migrate"], { cwd: REPO, env, stdio: "inherit" }).status !== 0) refuse("the migrations failed: nothing was seeded");
  }

  // db/index.ts reads this when it is loaded, and runs its own check
  process.env.DATABASE_URL = target.url;
  const { default: db } = await import("../../db");
  // The server's own answer, not only the URL's
  const { rows } = await db.execute<{ name: string }>(sql`select current_database() as name`);
  if (rows[0]?.name !== LOCAL_QA_DATABASE) refuse(`the connection didn't reach ${LOCAL_QA_DATABASE}`);

  if (values.reset) {
    await resetDemo(db);
    console.log("Demo accounts removed. Anything else in the database is as it was.");
    return;
  }
  const counts = await seedDemo(db, { now: new Date(), userId, view: view as View });
  console.log(`Demo accounts ready in ${LOCAL_QA_DATABASE}:`);
  for (const [name, count] of Object.entries(counts)) console.log(`  ${String(count).padStart(3)}  ${name}`);
  console.log(userId ? `\nYour sign-in now opens the "${view}" state.` : "\nNo --user-id: nobody can sign in to these accounts yet (docs/qa-session.md, step 1).");
}

main().then(
  () => process.exit(0),
  (error) => {
    const code = (error as { cause?: { code?: unknown } })?.cause?.code;
    if (error instanceof DemoRefusal) console.error(`REFUSED: ${error.message}.`);
    else if (code === "3D000") console.error(`ERROR: the ${LOCAL_QA_DATABASE} database doesn't exist (docs/qa-session.md, step 1).`);
    else if (code === "42P01" || code === "42703") console.error(`ERROR: ${LOCAL_QA_DATABASE} is missing migrations: run again with --migrate.`);
    else console.error(`ERROR: ${safeErrorMessage(error)}`);
    process.exit(1);
  },
);
