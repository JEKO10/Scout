// Day 56: read-only fingerprint of every application table, whole. Run it
// before and after the suite (or one test file) and compare. Tests delete
// what they create, so between runs the database holds only pre-existing
// data: production-derived profiles and everything they own, global rows
// (X cache, usage counters, compliance jobs, beta requests) and historical
// leftovers. Equal fingerprints mean the run changed none of it and left
// nothing behind. No table is excluded.
//
//   npx tsx tests/tools/legacy-audit.ts > before.txt
//   npm test
//   npx tsx tests/tools/legacy-audit.ts > after.txt && diff before.txt after.txt
//
// Same guard as the tests (tests/setup/env.ts): only the isolated test
// database. One READ ONLY transaction: it can't write. It prints table
// names, row counts and a short hash, never a row, id, handle, text or
// connection detail. It refuses while synthetic test profiles exist (a
// suite is running or a file didn't clean up), since its result would mix
// test data in.
import "../setup/env";

import { neon } from "@neondatabase/serverless";

const sql = neon(process.env.DATABASE_URL!);

async function main() {
  const branch = (await sql`select current_setting('neon.branch_id', true) as branch`)[0]?.branch as string | null;
  if (process.env.SCOUT_TESTS_ISOLATED_DB !== "true" || !branch) throw new Error("Refusing: not the isolated test database.");

  const tables = ((await sql`
    select table_name from information_schema.tables
    where table_schema = 'public' and table_type = 'BASE TABLE'
    order by table_name`) as { table_name: string }[]).map((t) => t.table_name);

  // Names come from information_schema, quoted as identifiers; the first query counts live test profiles
  const results = await sql.transaction(
    [
      sql`select count(*)::int as n from profiles where "userId" like 'test-%'`,
      ...tables.map((name) =>
        sql.query(`select count(*)::int as n, coalesce(substr(md5(string_agg(t::text, '|' order by t::text)), 1, 12), '-') as h from "${name.replace(/"/g, "")}" t`),
      ),
    ],
    { readOnly: true, isolationLevel: "RepeatableRead" },
  );
  const testProfiles = (results[0] as { n: number }[])[0].n;
  if (testProfiles > 0) throw new Error(`Refusing: ${testProfiles} synthetic test profile(s) exist; run the audit when no test is running.`);
  tables.forEach((name, i) => {
    const [row] = results[i + 1] as { n: number; h: string }[];
    console.log(`${name.padEnd(32)} ${String(row.n).padStart(6)}  ${row.h}`);
  });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "audit failed");
  process.exit(1);
});
