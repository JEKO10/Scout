// Day 53: which database the tests may use. Pure, so it's tested itself.
// Fails closed: no test URL, an unreadable one, or one that may be the
// application's database stops the run before anything connects. Messages
// never include a URL, host, user or password.

import { databaseKind, KNOWN_PRODUCTION_ENDPOINTS, LOCAL_TEST_DATABASE, sameDatabase } from "../../db/guard";

export { KNOWN_PRODUCTION_ENDPOINTS };

/** The Neon endpoint of a host: the pooled and direct hosts of one database are the same endpoint */
export function endpointOf(url: string | undefined | null): string | null {
  if (!url) return null;
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (!host) return null;
    return host.split(".")[0].replace(/-pooler$/, "");
  } catch {
    return null;
  }
}

/**
 * Null when the test URL is usable; otherwise why not. appUrls: the
 * application's own database URLs (.env, .env.local); extraEndpoints:
 * more endpoints known to hold production data (SCOUT_FORBIDDEN_DB_ENDPOINTS).
 */
export function testDatabaseProblem(testUrl: string | undefined, appUrls: (string | undefined)[], extraEndpoints: string[] = []): string | null {
  if (!testUrl) return "no test database is set (TEST_DATABASE_URL or DATABASE_TEST_URL)";
  let protocol: string;
  try {
    protocol = new URL(testUrl).protocol;
  } catch {
    return "the test database URL can't be read";
  }
  if (protocol !== "postgres:" && protocol !== "postgresql:") return "the test database URL isn't a Postgres URL";
  const endpoint = endpointOf(testUrl);
  if (!endpoint) return "the test database host can't be identified";
  const forbidden = [...KNOWN_PRODUCTION_ENDPOINTS, ...extraEndpoints.map((e) => e.trim().toLowerCase()).filter(Boolean)];
  if (forbidden.some((prefix) => endpoint.startsWith(prefix))) return "the test database is a known production endpoint";
  if (appUrls.some((url) => sameDatabase(url, testUrl))) return "the test database is the application's own database";
  // Day 64: host and name must both say so; a hosted branch or another local database is never it
  if (databaseKind(testUrl) !== "local-test") return `the test database isn't the local ${LOCAL_TEST_DATABASE} database`;
  return null;
}

/**
 * Day 56: which test URL to use when both names may be set. Two names that
 * point at different databases is ambiguous: refuse rather than guess.
 */
export function pickTestDatabaseUrl(env: { TEST_DATABASE_URL?: string; DATABASE_TEST_URL?: string }): { url: string | undefined; problem: string | null } {
  const a = env.TEST_DATABASE_URL?.trim() || undefined;
  const b = env.DATABASE_TEST_URL?.trim() || undefined;
  if (a && b && a !== b && !sameDatabase(a, b)) {
    return { url: undefined, problem: "TEST_DATABASE_URL and DATABASE_TEST_URL point at different databases" };
  }
  return { url: a ?? b, problem: null };
}

/**
 * Day 56: the application URL the shell already set (DATABASE_URL before the
 * tests replace it) counts as an application database too, unless it is the
 * test URL itself (a guarded command may pass the test URL that way).
 */
export function shellAppUrl(shellDatabaseUrl: string | undefined, testUrl: string | undefined): string | undefined {
  if (!shellDatabaseUrl || shellDatabaseUrl === testUrl) return undefined;
  return shellDatabaseUrl;
}

/**
 * Day 56: checked once connected, before a test writes anything: the Neon
 * branch the server reports. Null when fine; otherwise why not. expected:
 * SCOUT_TEST_DB_BRANCH (optional pin); forbidden: SCOUT_FORBIDDEN_DB_BRANCHES.
 * Messages never include the branch id.
 */
export function branchProblem(branchId: string | null | undefined, { expected, forbidden = [] }: { expected?: string; forbidden?: string[] } = {}): string | null {
  const id = branchId?.trim().toLowerCase() || null;
  const list = forbidden.map((b) => b.trim().toLowerCase()).filter(Boolean);
  if (expected?.trim() && id !== expected.trim().toLowerCase()) return "the connected branch isn't the pinned test branch (SCOUT_TEST_DB_BRANCH)";
  if (id && list.includes(id)) return "the connected branch is a forbidden branch (SCOUT_FORBIDDEN_DB_BRANCHES)";
  if (!id && (expected?.trim() || list.length)) return "the connected branch can't be identified";
  return null;
}
