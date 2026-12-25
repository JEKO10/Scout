import "server-only";

import { sql } from "drizzle-orm";

import db from "@/db";
import type { TesterRow } from "@/lib/beta/overview";

/** Invitations with free Starter (the testers), by what became of them */
export async function countInvitations(): Promise<{ open: number; accepted: number; expired: number; revoked: number }> {
  const result = await db.execute<Record<"open" | "accepted" | "expired" | "revoked", number>>(sql`select
    (count(*) filter (where "revokedAt" is null and "userId" is null and "expiresAt" > now()))::int as open,
    (count(*) filter (where "revokedAt" is null and "userId" is not null and "expiresAt" > now()))::int as accepted,
    (count(*) filter (where "revokedAt" is null and "expiresAt" <= now()))::int as expired,
    (count(*) filter (where "revokedAt" is not null))::int as revoked
    from beta_grants where plan = 'starter'`);
  return result.rows[0];
}

/**
 * One row per tester (a claimed Starter invitation whose account still
 * exists), counts only. `since` the invitation was accepted, so an account
 * that existed before the beta isn't credited with its earlier use.
 */
export async function getTesterRows(): Promise<TesterRow[]> {
  const result = await db.execute<Record<keyof TesterRow, unknown>>(sql`
    with testers as (
      select distinct on (g."userId") p.id, g."acceptedAt", (g."revokedAt" is not null or g."expiresAt" <= now()) as ended,
        p."onboardingCompleted", p."voiceBrain" is not null as brain
      from beta_grants g join profiles p on p."userId" = g."userId"
      where g.plan = 'starter' and g."acceptedAt" is not null and p.plan <> 'internal'
      order by g."userId", g."revokedAt" desc nulls first
    )
    select t.id as "profileId", t."acceptedAt", t.ended as "accessEnded", t."onboardingCompleted" as onboarded, t.brain as "hasBrain",
      (select count(*)::int from watchlist_accounts w where w."profileId" = t.id) as watched,
      r.completed as "scansCompleted", r.failed as "scansFailed", r.empty as "scansEmpty",
      coalesce((select status = 'failed' from scout_runs where "profileId" = t.id order by "createdAt" desc limit 1), false) as "lastScanFailed",
      o.found as recommendations, o.used as "recommendationsUsed", o.dismissed as "recommendationsDismissed",
      (select count(*)::int from content_drafts d where d."profileId" = t.id and d."createdAt" >= t."acceptedAt")
        + (select count(distinct y."opportunityId")::int from replies y join opportunities q on q.id = y."opportunityId" where q."profileId" = t.id and y."createdAt" >= t."acceptedAt") as drafts,
      i.approved, i.declined,
      (i.approved > 0
        or exists (select 1 from reply_intents n where n."profileId" = t.id and n."createdAt" >= t."acceptedAt")
        or exists (select 1 from analytics_events e where e."profileId" = t.id and e.name in ('content_copied', 'content_opened_on_x') and e."createdAt" >= t."acceptedAt")) as "usedText",
      coalesce(m.spent, 0) as "spentMicros", coalesce(m.refused, 0) as refused,
      coalesce((select array_agg(distinct to_char(e."createdAt" at time zone 'utc', 'YYYY-MM-DD')) from analytics_events e
        where e."profileId" = t.id and e.name = 'app_active' and e."createdAt" >= t."acceptedAt" - interval '1 day'), '{}') as "activeDays",
      (select min(e."createdAt") from analytics_events e
        where e."profileId" = t.id and e.name = 'first_useful_recommendation') as "firstUsefulAt"
    from testers t
    cross join lateral (select (count(*) filter (where status = 'completed'))::int as completed, (count(*) filter (where status = 'failed'))::int as failed,
      (count(*) filter (where status = 'completed' and "opportunitiesFound" = 0))::int as empty
      from scout_runs where "profileId" = t.id and "createdAt" >= t."acceptedAt") r
    cross join lateral (select count(*)::int as found, (count(*) filter (where status in ('saved', 'replied', 'reply_opened')))::int as used,
      (count(*) filter (where status = 'dismissed'))::int as dismissed
      from opportunities where "profileId" = t.id and "createdAt" >= t."acceptedAt") o
    cross join lateral (select (count(*) filter (where decision = 'approved'))::int as approved, (count(*) filter (where decision = 'declined'))::int as declined
      from inbox_decisions where "profileId" = t.id and "createdAt" >= t."acceptedAt") i
    left join lateral (select "committedMicros" as spent, refused from api_spend_months
      where "profileId" = t.id and month = date_trunc('month', now() at time zone 'utc')::date) m on true
    order by t."acceptedAt"`);
  return result.rows.map((row) => ({
    ...(row as TesterRow),
    acceptedAt: new Date(row.acceptedAt as string),
    spentMicros: Number(row.spentMicros),
    refused: Number(row.refused),
    firstUsefulAt: row.firstUsefulAt ? new Date(row.firstUsefulAt as string) : null,
  }));
}
