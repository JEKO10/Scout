// Day 80: runs last (files run in alphabetical order) and looks at what the
// others left in scout_test. A row one file leaves behind is a row another
// file can trip over in the next run (Day 62.5.1, Day 76). Read-only.
import "./setup/env";

import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";

import { sql } from "drizzle-orm";

import db from "@/db";

import { assertIsolatedDatabase } from "./helpers/db";

test("this file is the last to run", () => {
  assert.equal(readdirSync("tests").filter((file) => file.endsWith(".test.ts")).sort().at(-1), "zLeftovers.test.ts");
});

test("no test file leaves a row behind, in any table", async () => {
  await assertIsolatedDatabase();
  const { rows: tables } = await db.execute<{ name: string }>(sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`);
  assert.ok(tables.length > 40);
  // The rows of tests/tools/local-canary.sql belong there: its fixed ids, and its one counter day
  const known = `t::text like '%00000000-0000-4000-8000-00000000c0%' or t::text like '(2026-01-01,7,%'`;
  const counts = tables.map(({ name }) => `select '${name}' as name, count(*)::int as n from "${name}" as t where not (${known})`).join(" union all ");
  const { rows } = await db.execute<{ name: string; n: number }>(sql.raw(`select name, n from (${counts}) as c where n > 0 order by name`));
  assert.deepEqual(Object.fromEntries(rows.map(({ name, n }) => [name, n])), {}, "rows left by a test, or by a run that was stopped halfway (see tests/README.md)");
});
