// Day 53: which database the tests may use. Pure, so it's tested itself.
// Fails closed: no test URL, an unreadable one, or one that may be the
// application's database stops the run before anything connects. Messages
// never include a URL, host, user or password.

/** Production's Neon endpoint (a hostname prefix, not a secret) */
export const KNOWN_PRODUCTION_ENDPOINTS = ["ep-lingering"];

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
  if (appUrls.some((url) => endpointOf(url) === endpoint)) return "the test database is the application's own database";
  return null;
}
