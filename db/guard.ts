/**
 * Which database a connection string points at, and who may use it. Pure, so
 * it's tested itself. Messages never include a URL, host, user or password.
 *
 * Day 57.1: the application never serves from the test database (it would
 * write to profiles the tests' isolation proof fingerprints).
 * Day 64: host AND database name decide, not the host alone (a QA server and
 * the tests share localhost), and a developer machine never reaches a hosted
 * database by accident: `.env` holds production's URL, so everything that
 * would use it needs SCOUT_DB_TARGET said out loud.
 */

/** The Neon test branch's endpoint (a hostname prefix, not a secret) */
export const KNOWN_TEST_ENDPOINTS = ["ep-withered-rice"];
/** Production's Neon endpoint (a hostname prefix, not a secret) */
export const KNOWN_PRODUCTION_ENDPOINTS = ["ep-lingering"];

/** The designated local databases, each with one purpose */
export const LOCAL_TEST_DATABASE = "scout_test";
export const LOCAL_QA_DATABASE = "scout_qa";
/** Throwaway databases for validating migrations: scout_mig_<anything> */
const DISPOSABLE_DATABASE = /^scout_mig_[a-z0-9_]+$/;

export type DatabaseKind =
  | "production"
  | "neon-test"
  /** A hosted database Scout doesn't know (a Neon development branch, say) */
  | "hosted-other"
  | "local-test"
  | "local-qa"
  | "disposable-migration"
  | "local-other"
  /** Missing, unreadable, or written so that what it connects to isn't what it says */
  | "unknown";

/** Connection parameters that can send a connection somewhere other than the URL's host and path */
const REDIRECTING_PARAMS = ["host", "hostaddr", "port", "dbname", "database", "service"];

type Parsed = { host: string; endpoint: string; port: string; database: string; local: boolean };

function parse(url: string | undefined | null): Parsed | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") return null;
    if ([...u.searchParams.keys()].some((key) => REDIRECTING_PARAMS.includes(key.toLowerCase()))) return null;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const database = decodeURIComponent(u.pathname.slice(1));
    if (!host || !database) return null;
    const local = host === "localhost" || host === "127.0.0.1" || host === "::1";
    return { host, endpoint: local ? "localhost" : host.split(".")[0].replace(/-pooler$/, ""), port: u.port || "5432", database, local };
  } catch {
    return null;
  }
}

export function databaseKind(url: string | undefined | null): DatabaseKind {
  const p = parse(url);
  if (!p) return "unknown";
  if (p.local) {
    if (p.database === LOCAL_TEST_DATABASE) return "local-test";
    if (p.database === LOCAL_QA_DATABASE) return "local-qa";
    return DISPOSABLE_DATABASE.test(p.database) ? "disposable-migration" : "local-other";
  }
  if (KNOWN_PRODUCTION_ENDPOINTS.some((e) => p.endpoint.startsWith(e))) return "production";
  return KNOWN_TEST_ENDPOINTS.some((e) => p.endpoint.startsWith(e)) ? "neon-test" : "hosted-other";
}

/** Whether two URLs reach one database: on this machine by port and name, hosted by endpoint (pooled and direct are one) */
export function sameDatabase(a: string | undefined | null, b: string | undefined | null): boolean {
  const [x, y] = [parse(a), parse(b)];
  if (!x || !y || x.endpoint !== y.endpoint) return false;
  return x.local ? x.port === y.port && x.database === y.database : true;
}

// ---- The application ---------------------------------------------------------------

type GuardEnv = {
  DATABASE_TEST_URL?: string;
  TEST_DATABASE_URL?: string;
  /** Set only by the test runner (tests/setup/env.ts) once it checked the test database */
  SCOUT_TESTS_ISOLATED_DB?: string;
  NEXT_PHASE?: string;
  NODE_ENV?: string;
  /** "production" or "hosted-dev": the only way to a hosted database from a developer machine */
  SCOUT_DB_TARGET?: string;
  /** Set by Vercel for a deployment (see onDeveloperMachine) */
  VERCEL?: string;
  VERCEL_DEPLOYMENT_ID?: string;
  /** Set by WSL in every Linux shell it starts */
  WSL_DISTRO_NAME?: string;
};

/**
 * Whether this process is the Vercel deployment. Everything else (Windows,
 * macOS, Linux, WSL, a container, a script, `next start`) is a developer
 * machine: what can't be proven deployed is treated as local.
 *
 * VERCEL alone proves nothing (Vercel's CLI can put it in a local file), so the
 * deployment's own id is needed too: Vercel sets it when it builds a deployment.
 * Both need "Enable access to System Environment Variables" in the Vercel project.
 */
export function onDeveloperMachine(env: GuardEnv, platform: string = process.platform): boolean {
  const deployed =
    platform === "linux" && !env.WSL_DISTRO_NAME && env.NODE_ENV === "production" && env.VERCEL === "1" && Boolean(env.VERCEL_DEPLOYMENT_ID?.trim());
  return !deployed;
}

/** Null when the app may use this database; otherwise why not */
export function appDatabaseProblem(url: string | undefined, env: GuardEnv, platform: string = process.platform): string | null {
  const kind = databaseKind(url);
  if (env.SCOUT_TESTS_ISOLATED_DB === "true") {
    return kind === "local-test" ? null : `the tests run only on the local ${LOCAL_TEST_DATABASE} database`;
  }
  // Not configured: the driver says so itself
  if (!url) return null;
  const building = env.NEXT_PHASE === "phase-production-build";
  if (kind === "local-test" || kind === "neon-test" || sameDatabase(url, env.DATABASE_TEST_URL) || sameDatabase(url, env.TEST_DATABASE_URL)) {
    // `next build` (validation with the test configuration) serves no one
    if (building) return null;
    return `DATABASE_URL points at the test database. The app doesn't run there (it would write to profiles the tests protect); use the local ${LOCAL_QA_DATABASE} database`;
  }
  if (!onDeveloperMachine(env, platform) || kind === "local-qa") return null;
  if (kind === "production") {
    return env.SCOUT_DB_TARGET === "production" ? null : `DATABASE_URL is production's. Use the local ${LOCAL_QA_DATABASE} database, or set SCOUT_DB_TARGET=production for this one command if production is really meant`;
  }
  if (kind === "hosted-other") {
    return env.SCOUT_DB_TARGET === "hosted-dev" ? null : "DATABASE_URL is a hosted database Scout can't identify. Set SCOUT_DB_TARGET=hosted-dev if it is your own development database";
  }
  return `DATABASE_URL isn't a database the app may use on this machine. Use the local ${LOCAL_QA_DATABASE} database`;
}

// ---- Authentication ------------------------------------------------------------------

/** Null when this process may use the auth server; production's is never used by accident from a developer machine */
export function authServerProblem(baseUrl: string | undefined, env: GuardEnv, platform: string = process.platform): string | null {
  if (!baseUrl || !onDeveloperMachine(env, platform) || env.SCOUT_DB_TARGET === "production") return null;
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return "NEON_AUTH_BASE_URL can't be read";
  }
  return KNOWN_PRODUCTION_ENDPOINTS.some((e) => host.startsWith(e))
    ? "NEON_AUTH_BASE_URL is production's sign-in server. Use a development branch's Neon Auth URL, or set SCOUT_DB_TARGET=production for this one command if production is really meant"
    : null;
}

// ---- Migrations and scripts ------------------------------------------------------------

/** What a command may be told to work on, and the kind DATABASE_URL must then be */
const TARGETS: Record<string, DatabaseKind> = {
  "local-test": "local-test",
  "local-qa": "local-qa",
  "disposable-migration": "disposable-migration",
  "hosted-dev": "hosted-other",
  production: "production",
};

/**
 * Null when DATABASE_URL is what SCOUT_DB_TARGET says (and one of `allowed`,
 * when given); otherwise why not. Fails closed: no target is a refusal.
 */
export function explicitTargetProblem(env: Record<string, string | undefined>, allowed: string[] = Object.keys(TARGETS)): string | null {
  const target = env.SCOUT_DB_TARGET?.trim();
  if (!target) return `set SCOUT_DB_TARGET to say which database is meant (${allowed.join(", ")})`;
  if (!Object.hasOwn(TARGETS, target) || !allowed.includes(target)) return `SCOUT_DB_TARGET must be one of: ${allowed.join(", ")}`;
  return databaseKind(env.DATABASE_URL) === TARGETS[target] ? null : `DATABASE_URL isn't the "${target}" database SCOUT_DB_TARGET names`;
}
