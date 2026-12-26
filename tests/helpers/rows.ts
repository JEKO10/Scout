// Every row a profile owns, as text, by table: for "this changed nothing"
// (Day 76; its own file since Day 80).
import assert from "node:assert/strict";

import { sql } from "drizzle-orm";

import db from "@/db";

let owned: { table: string; where: string }[] | undefined;

/** The tables whose rows belong to a profile, and how to find them */
export async function ownedTables() {
  owned ??= [
    ...(await db.execute<{ table: string }>(sql`select table_name as "table" from information_schema.columns where table_schema = 'public' and column_name = 'profileId' order by 1`)).rows.map(({ table }) => ({ table, where: `"profileId" = '%'` })),
    { table: "profiles", where: `"id" = '%'` },
    { table: "posts", where: `"socialAccountId" in (select "id" from "social_accounts" where "profileId" = '%')` },
    { table: "replies", where: `"opportunityId" in (select "id" from "opportunities" where "profileId" = '%')` },
    { table: "eval_results", where: `"runId" in (select "id" from "eval_runs" where "profileId" = '%')` },
    { table: "peer_post_stats", where: `"peerId" in (select "id" from "growth_peers" where "profileId" = '%')` },
  ];
  return owned;
}

export async function rowsOf(profileId: string): Promise<Map<string, string[]>> {
  assert.match(profileId, /^[0-9a-f-]{36}$/);
  const union = (await ownedTables()).map(({ table, where }) => `select '${table}' as "table", t::text as "row" from "${table}" t where ${where.replace("%", profileId)}`).join(" union all ");
  const found = new Map<string, string[]>();
  for (const { table, row } of (await db.execute<{ table: string; row: string }>(sql.raw(`${union} order by 1, 2`))).rows) found.set(table, [...(found.get(table) ?? []), row]);
  return found;
}
