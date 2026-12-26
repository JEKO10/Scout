// Day 83: where the QA kit may write and what a QA server may use. Pure, so
// the refusals are tested on their own (tests/day83.test.ts). Messages never
// include a URL, a password or a key.
import { authServerProblem, databaseKind, LOCAL_QA_DATABASE } from "../../db/guard";
import { productionTargetProblem, testDatabaseProblem } from "../autopilot/rules";

type Env = Record<string, string | undefined>;
export type QaDatabase = { url: string } | { problem: string };

/**
 * The local scout_qa database, and nothing else: DATABASE_URL when the shell
 * names it, otherwise the same server as the tests' scout_test (`testUrl`,
 * from .env.local). DATABASE_URL in an .env file is production's: the caller
 * must pass the shell's environment only.
 */
export function qaDatabase(shell: Env, testUrl: string | undefined): QaDatabase {
  const target = shell.SCOUT_DB_TARGET?.trim();
  const hosted = productionTargetProblem(shell);
  if (hosted) return { problem: "SCOUT_DB_TARGET names another database: this works only on the local scout_qa" };
  if (target && target !== "local-qa") return { problem: `SCOUT_DB_TARGET is "${target}": this works only on the local ${LOCAL_QA_DATABASE}` };
  // The test runner's flag would let db/index.ts connect to scout_test
  if (shell.SCOUT_TESTS_ISOLATED_DB) return { problem: "SCOUT_TESTS_ISOLATED_DB is set: that is for the test runner" };
  if (shell.DATABASE_URL) {
    return databaseKind(shell.DATABASE_URL) === "local-qa" ? { url: shell.DATABASE_URL } : { problem: `DATABASE_URL in this shell isn't the local ${LOCAL_QA_DATABASE} database` };
  }
  const problem = testDatabaseProblem(testUrl);
  if (problem) return { problem: `can't find the local Postgres: ${problem}` };
  const url = new URL(testUrl!);
  url.pathname = `/${LOCAL_QA_DATABASE}`;
  return databaseKind(url.toString()) === "local-qa" ? { url: url.toString() } : { problem: `can't reach the local ${LOCAL_QA_DATABASE} database` };
}

/** Null for a sign-in ID as Neon Auth writes them (a UUID or a short token) */
export function userIdProblem(id: string): string | null {
  return /^[A-Za-z0-9_-]{8,64}$/.test(id) ? null : "--user-id must be the id from neon_auth.user (not the email)";
}

// ---- The QA server ---------------------------------------------------------------------

/** Settings that can cost money, reach someone or name another database. Emptied, so the ones in .env don't apply */
export const EMPTIED = [
  "OPENAI_API_KEY",
  // Empty: every OpenAI request is refused before it is sent
  "OPENAI_DAILY_USD_LIMIT",
  "X_BEARER_TOKEN",
  "X_CLIENT_ID",
  "X_CLIENT_SECRET",
  "X_ANALYTICS_AUTO_MAX_PER_DAY",
  "SLACK_CLIENT_ID",
  "SLACK_CLIENT_SECRET",
  "PADDLE_API_KEY",
  "PADDLE_WEBHOOK_SECRET",
  "NEXT_PUBLIC_PADDLE_ENVIRONMENT",
  "NEXT_PUBLIC_PADDLE_CLIENT_TOKEN",
  "NEXT_PUBLIC_PADDLE_STARTER_PRICE_ID",
  "NEXT_PUBLIC_PADDLE_PRO_PRICE_ID",
  "NEXT_PUBLIC_PADDLE_FOUNDING_PRICE_ID",
  "CRON_SECRET",
  "DATABASE_URL_POOLED",
  "DATABASE_TEST_URL",
  "TEST_DATABASE_URL",
  "SCOUT_DB_TARGET",
  "SCOUT_TESTS_ISOLATED_DB",
  "VERCEL",
  "VERCEL_ENV",
  "VERCEL_URL",
  "VERCEL_DEPLOYMENT_ID",
  "VERCEL_PROJECT_PRODUCTION_URL",
] as const;

/** docs/flags.md, section 1: recommended for the first testers */
const TESTERS = ["FIRST_RUN_GUIDE_ENABLED", "CONTENT_QUALITY_GATE_ENABLED", "INBOX_SPEED_ENABLED", "WEEKLY_REVIEW_ENABLED", "SHARED_HANDLE_CACHE_ENABLED", "SCOUT_TEST_MODE"];

/** Which switches a QA server turns on, on this machine only. Everything else in SWITCHES is off */
export const FLAG_SETS = {
  none: [],
  testers: TESTERS,
  // The three panels only to look at: a click is refused, because OpenAI is off
  panels: [...TESTERS, "HOOK_GENERATOR_ENABLED", "CONTENT_REPURPOSING_ENABLED", "VIDEO_SCRIPT_ENABLED"],
  csp: [...TESTERS, "CSP_ENFORCED"],
  public: [...TESTERS, "FOUNDING_SECTION_ENABLED", "INSTAGRAM_WAITLIST_ENABLED", "NEXT_PUBLIC_REGISTRATION_OPEN"],
} as const satisfies Record<string, readonly string[]>;
export type FlagSet = keyof typeof FLAG_SETS;

/** Every switch in docs/flags.md (a test compares them) */
export const SWITCHES = [
  ...FLAG_SETS.panels,
  "CSP_ENFORCED",
  "FOUNDING_SECTION_ENABLED",
  "INSTAGRAM_WAITLIST_ENABLED",
  "NEXT_PUBLIC_REGISTRATION_OPEN",
  "STYLE_LEARNING_ENABLED",
  "LIGHT_MODEL_ENABLED",
  "X_COMPLIANCE_JOBS_ENABLED",
  "X_ANALYTICS_AUTO_ENABLED",
  "LEAD_SCOUT_ENABLED",
  "COMPETITOR_INTELLIGENCE_ENABLED",
  "PEER_REFRESH_ENABLED",
  "TREND_HISTORY_ENABLED",
  "CONTENT_QUALITY_AI_CHECK_ENABLED",
  "INBOX_AUTO_PREPARE_ENABLED",
  "X_PUBLISHING_ENABLED",
  "PADDLE_LIVE_ENABLED",
  "FOUNDING_PLAN_ENABLED",
  "AUTOMATIONS_KILL_SWITCH",
  "X_PUBLISHING_PAUSED",
  "X_OAUTH_ENABLED",
] as const;

/** `auth`: .env.qa.local, the owner's file with the development sign-in server */
export function authProblem(auth: Env): string | null {
  if (!auth.NEON_AUTH_BASE_URL || !auth.NEON_AUTH_COOKIE_SECRET) return "NEON_AUTH_BASE_URL and NEON_AUTH_COOKIE_SECRET must both be in .env.qa.local (docs/qa-session.md, step 1)";
  // An empty environment: no setting can make production's sign-in acceptable here
  const problem = authServerProblem(auth.NEON_AUTH_BASE_URL, {});
  return problem ? "NEON_AUTH_BASE_URL in .env.qa.local is production's sign-in server or can't be read: use the development branch's" : null;
}

/**
 * The QA server's environment. Next fills in from .env only what isn't set at
 * all, so what is set here, empty values included, wins over those files.
 */
export function qaServerEnv(shell: Env, database: string, auth: Env, flags: FlagSet): Record<string, string> {
  if (databaseKind(database) !== "local-qa") throw new Error("refusing: not the local QA database");
  const problem = authProblem(auth);
  if (problem) throw new Error(`refusing: ${problem}`);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(shell)) if (value !== undefined) out[key] = value;
  for (const key of EMPTIED) out[key] = "";
  const on: readonly string[] = FLAG_SETS[flags];
  for (const key of SWITCHES) out[key] = on.includes(key) ? "true" : "false";
  out.DATABASE_URL = database;
  out.NEON_AUTH_BASE_URL = auth.NEON_AUTH_BASE_URL!;
  out.NEON_AUTH_COOKIE_SECRET = auth.NEON_AUTH_COOKIE_SECRET!;
  out.APP_URL = "http://localhost:3000";
  // Per-person limits refuse every action without a key. Not a secret: it protects only demo rows on this machine
  out.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, "scout-qa").toString("base64");
  return out;
}
