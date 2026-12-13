import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";

import { appDatabaseProblem } from "./guard";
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

const sql = neon(url);
const db = drizzle({ client: sql, relations });

export default db;
