/**
 * Day 57.1: the application never serves from the test database. The Neon
 * test branch holds legacy (pre-Day 56) profiles that the tests' isolation
 * proof fingerprints; a development server pointed at it wrote to one
 * (Home's daily briefing). Pure, so it's tested itself. Messages never
 * include a URL, host or password.
 */

/** The Neon test branch's endpoint (a hostname prefix, not a secret) */
export const KNOWN_TEST_ENDPOINTS = ["ep-withered-rice"];

function endpointOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host ? host.split(".")[0].replace(/-pooler$/, "") : null;
  } catch {
    return null;
  }
}

type GuardEnv = {
  DATABASE_TEST_URL?: string;
  TEST_DATABASE_URL?: string;
  /** Set only by the test runner (tests/setup/env.ts) once it checked the test database */
  SCOUT_TESTS_ISOLATED_DB?: string;
  NEXT_PHASE?: string;
};

/** Null when the app may use this database; otherwise why not */
export function appDatabaseProblem(url: string | undefined, env: GuardEnv): string | null {
  // The tests are meant to use it; `next build` (validation with the test configuration) serves no one
  if (env.SCOUT_TESTS_ISOLATED_DB === "true" || env.NEXT_PHASE === "phase-production-build") return null;
  const endpoint = endpointOf(url);
  if (!endpoint) return null;
  const testEndpoints = [...KNOWN_TEST_ENDPOINTS, endpointOf(env.DATABASE_TEST_URL), endpointOf(env.TEST_DATABASE_URL)].filter(Boolean) as string[];
  if (testEndpoints.some((test) => endpoint.startsWith(test))) {
    return "DATABASE_URL points at the test database. The app doesn't run there (it would write to profiles the tests protect); use your own development database";
  }
  return null;
}
