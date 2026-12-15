import { AsyncLocalStorage } from "node:async_hooks";

import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";

import { relations } from "./relations";

/** A Postgres on this machine (tests, local development); never a hosted database */
export function isLocalDatabase(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

/** Connection cap and warm-up size of the local pool (tests run one file at a time) */
const POOL_MAX = 10;
const WARM_CONNECTIONS = 4;

/**
 * The same Drizzle API over a local Postgres (the node-postgres driver;
 * Neon's HTTP driver only speaks to Neon). The one thing node-postgres
 * lacks is neon-http's db.batch: here it is a real transaction on one
 * connection. While a batch runs, its queries (built on this same db) are
 * routed to that connection, so the batch stays atomic like Neon's.
 */
export function localDatabase(url: string) {
  if (!isLocalDatabase(url)) throw new Error("localDatabase is only for a Postgres on this machine");
  const pool = new Pool({
    connectionString: url,
    // At most this many connections, however many requests run at once (the rest wait their turn)
    max: POOL_MAX,
    // UTC like Neon: date_trunc, ::date and day keys mean the same day on both
    options: "-c TimeZone=UTC",
    // Idle connections stay open, so concurrent requests run concurrently like over Neon's HTTP
    // (a cold pool queues them behind new connections); they never keep the process alive
    idleTimeoutMillis: 0,
    allowExitOnIdle: true,
    // A database that doesn't answer fails the request instead of hanging it
    connectionTimeoutMillis: 10_000,
  });
  // An idle connection the server dropped (restart, network) is removed from the pool; without a
  // listener the error would crash the process
  pool.on("error", (error) => console.error("Local database connection lost:", error.message));
  // Warm-up: a few connections opened up front, released at once (a failure just leaves the pool cold)
  for (let i = 0; i < WARM_CONNECTIONS; i++) {
    pool.connect().then(
      (connection) => connection.release(),
      () => {},
    );
  }
  const inBatch = new AsyncLocalStorage<PoolClient>();
  const client = {
    // Drizzle calls query(config) or query(text, values); both pass through unchanged
    query: (...args: unknown[]) => (inBatch.getStore() ?? pool).query(...(args as [string, unknown[]])),
  };
  const db = drizzle({ client: client as unknown as Pool, relations });

  async function batch<T extends readonly PromiseLike<unknown>[]>(queries: T): Promise<{ [K in keyof T]: Awaited<T[K]> }> {
    const connection = await pool.connect();
    let broken = false;
    try {
      await connection.query("begin");
      const results = await inBatch.run(connection, async () => {
        const out: unknown[] = [];
        for (const query of queries) out.push(await query);
        return out;
      });
      await connection.query("commit");
      return results as { [K in keyof T]: Awaited<T[K]> };
    } catch (error) {
      // A connection that can't even roll back is destroyed, not returned to the pool
      await connection.query("rollback").catch(() => {
        broken = true;
      });
      throw error;
    } finally {
      connection.release(broken);
    }
  }

  return Object.assign(db, { batch });
}
