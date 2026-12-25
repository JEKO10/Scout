import "server-only";

import { sql } from "drizzle-orm";

import db from "@/db";
import type { FirstRunFacts } from "@/lib/onboarding/firstRun";
import type { ScoringStats } from "@/lib/scout/types";

/** scoring: the newest scan's, whatever its status */
type StoredFacts = Omit<FirstRunFacts, "hasBrain" | "notScored"> & { scoring: ScoringStats | null };

/** Day 68: how far this account got after onboarding, in one read */
export async function getFirstRunFacts(profileId: string): Promise<StoredFacts> {
  const result = await db.execute<StoredFacts>(sql`select
    (select count(*)::int from watchlist_accounts where "profileId" = ${profileId}::uuid and "isActive") as "activeAccounts",
    exists (select 1 from scout_runs where "profileId" = ${profileId}::uuid and status = 'completed') as scanned,
    (select status::text from scout_runs where "profileId" = ${profileId}::uuid order by "createdAt" desc limit 1) as "lastScan",
    (select stats -> 'scoring' from scout_runs where "profileId" = ${profileId}::uuid order by "createdAt" desc limit 1) as scoring,
    (exists (select 1 from inbox_decisions where "profileId" = ${profileId}::uuid and "itemType" = 'reply' and decision = 'approved')
      or exists (select 1 from reply_intents where "profileId" = ${profileId}::uuid)) as "approvedReply"`);
  return result.rows[0];
}
