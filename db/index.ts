import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";

import { appDatabaseProblem } from "./guard";
import { isLocalDatabase, localDatabase } from "./local";
import { relations } from "./relations";

const url = process.env.DATABASE_URL!;

// Day 57.1: never the test database outside the tests (see ./guard)
const problem = appDatabaseProblem(url, {
  DATABASE_TEST_URL: process.env.DATABASE_TEST_URL,
  TEST_DATABASE_URL: process.env.TEST_DATABASE_URL,
  SCOUT_TESTS_ISOLATED_DB: process.env.SCOUT_TESTS_ISOLATED_DB,
  NEXT_PHASE: process.env.NEXT_PHASE,
});
if (problem) throw new Error(`Refusing to connect: ${problem}.`);

function neonDatabase() {
  return drizzle({ client: neon(url), relations });
}

// Neon (production, preview, the Neon test branch) over HTTP. A Postgres on
// this machine (tests, local development) can't speak Neon's HTTP protocol:
// it gets node-postgres with the same API (see ./local).
const db: ReturnType<typeof neonDatabase> = isLocalDatabase(url) ? (localDatabase(url) as unknown as ReturnType<typeof neonDatabase>) : neonDatabase();

export default db;
