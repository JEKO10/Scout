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

/**
 * The same Drizzle API over a local Postgres (the node-postgres driver;
 * Neon's HTTP driver only speaks to Neon). The one thing node-postgres
 * lacks is neon-http's db.batch: here it is a real transaction on one
 * connection. While a batch runs, its queries (built on this same db) are
 * routed to that connection, so the batch stays atomic like Neon's.
 */
export function localDatabase(url: string) {
  // UTC like Neon: date_trunc, ::date and day keys mean the same day on both
  const pool = new Pool({ connectionString: url, max: 10, options: "-c TimeZone=UTC" });
  const inBatch = new AsyncLocalStorage<PoolClient>();
  const client = {
    // Drizzle calls query(config) or query(text, values); both pass through unchanged
    query: (...args: unknown[]) => (inBatch.getStore() ?? pool).query(...(args as [string, unknown[]])),
  };
  const db = drizzle({ client: client as unknown as Pool, relations });

  async function batch<T extends readonly PromiseLike<unknown>[]>(queries: T): Promise<{ [K in keyof T]: Awaited<T[K]> }> {
    const connection = await pool.connect();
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
      await connection.query("rollback").catch(() => {});
      throw error;
    } finally {
      connection.release();
    }
  }

  return Object.assign(db, { batch });
}
