// Imported first by every test. Real provider keys are replaced, so a test can
// never reach X, OpenAI or Slack for real: all are mocked (tests/helpers/mocks.ts).
// The database is TEST_DATABASE_URL or DATABASE_TEST_URL (the local scout_test, Day 64), required and
// checked (./dbGuard); tests create and delete their own profiles.
import { existsSync, readFileSync } from "node:fs";

import { config, parse } from "dotenv";

import { startClockAt } from "./clock";
import { pickTestDatabaseUrl, shellAppUrl, testDatabaseProblem } from "./dbGuard";
import { reverseUnorderedRows } from "./rowOrder";

process.env.SCOUT_TEST_MODE = "true";
process.env.X_BEARER_TOKEN = "test-token";
process.env.OPENAI_API_KEY = "test-key";
// Slack is mocked too (tests/helpers/mocks.ts); a fixed test key encrypts tokens
process.env.SLACK_CLIENT_ID = "test-client-id";
process.env.SLACK_CLIENT_SECRET = "test-client-secret";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.APP_URL = "https://scout.test";
// Day 64: sign-in is never production's in a test (.env holds that URL)
process.env.NEON_AUTH_BASE_URL = "https://auth.scout.test";
process.env.NEON_AUTH_COOKIE_SECRET = "test-cookie-secret-test-cookie-secret";
// A target chosen in the shell for another command doesn't apply here
delete process.env.SCOUT_DB_TARGET;
// X OAuth (mocked): off unless a test turns it on; automatic collection off
process.env.X_CLIENT_ID = "test-x-client";
process.env.X_CLIENT_SECRET = "test-x-secret";
process.env.X_OAUTH_ENABLED = "false";
process.env.X_ANALYTICS_AUTO_ENABLED = "false";
// Day 65: off in production; on here, so the features stay tested (tests/day65.test.ts turns them off)
process.env.COMPETITOR_INTELLIGENCE_ENABLED = "true";
process.env.TREND_HISTORY_ENABLED = "true";
// Day 66b1: same for Lead Scout (tests/day66b1.test.ts turns it off)
process.env.LEAD_SCOUT_ENABLED = "true";
// Day 47.1: Scout's daily OpenAI cap (required: without it no AI call is sent). Mocked calls cost nothing real
process.env.OPENAI_DAILY_USD_LIMIT = "100000";

// Day 56: whatever DATABASE_URL the shell set, before .env can add one (an application database
// unless it is the test URL itself)
const shellDatabaseUrl = process.env.DATABASE_URL;

config({ path: ".env.local", quiet: true });
config({ quiet: true });

// Either name works for the test database's connection string; both, pointing at different databases, is refused
const picked = pickTestDatabaseUrl({ TEST_DATABASE_URL: process.env.TEST_DATABASE_URL, DATABASE_TEST_URL: process.env.DATABASE_TEST_URL });
const testDatabaseUrl = picked.url;
// Day 53: fail closed. Without a verifiable test database (not production's endpoint, not the
// DATABASE_URL written in .env / .env.local or set by the shell, not SCOUT_FORBIDDEN_DB_ENDPOINTS)
// nothing runs. Day 56 adds the branch check once connected (tests/helpers/db.ts).
const appDatabaseUrl = (file: string) => (existsSync(file) ? parse(readFileSync(file)).DATABASE_URL : undefined);
const problem =
  picked.problem ??
  testDatabaseProblem(
    testDatabaseUrl,
    [appDatabaseUrl(".env"), appDatabaseUrl(".env.local"), shellAppUrl(shellDatabaseUrl, testDatabaseUrl)],
    (process.env.SCOUT_FORBIDDEN_DB_ENDPOINTS ?? "").split(","),
  );
if (problem) throw new Error(`Refusing to run tests: ${problem}. Use the local test database (tests/README.md).`);
if (testDatabaseUrl) {
  process.env.DATABASE_URL = testDatabaseUrl;
  process.env.SCOUT_TESTS_ISOLATED_DB = "true";
}
// Day 80: SCOUT_TEST_ROW_ORDER=reversed npm test finds hidden "first row" assumptions
if (process.env.SCOUT_TEST_ROW_ORDER === "reversed") reverseUnorderedRows();
// Day 80: SCOUT_TEST_CLOCK=2027-01-01T00:20:00Z npm test finds tests that only pass at some hours
if (process.env.SCOUT_TEST_CLOCK) startClockAt(process.env.SCOUT_TEST_CLOCK);
