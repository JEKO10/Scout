import "server-only";

import { count, countDistinct, gte, sql } from "drizzle-orm";

import db from "@/db";
import { analyticsEventsTable } from "@/db/schema";

export async function insertAnalyticsEvent(values: typeof analyticsEventsTable.$inferInsert): Promise<void> {
  // A milestone already recorded for this profile is simply kept
  await db.insert(analyticsEventsTable).values(values).onConflictDoNothing();
}

/** One row per profile and UTC day; two requests at the same moment may write two, so readers count days, not rows */
export async function insertDailyEvent(name: string, profileId: string, now: Date): Promise<void> {
  const t = analyticsEventsTable;
  const dayStart = `${now.toISOString().slice(0, 10)}T00:00:00Z`;
  await db.execute(sql`
    insert into ${t} ("name", "profileId", "createdAt")
    select ${name}, ${profileId}::uuid, ${now.toISOString()}::timestamptz
    where not exists (
      select 1 from ${t} where ${t}."name" = ${name} and ${t}."profileId" = ${profileId}::uuid
        and ${t}."createdAt" >= ${dayStart}::timestamptz and ${t}."createdAt" < ${dayStart}::timestamptz + interval '1 day')
  `);
}

/** Events and distinct profiles per event name over the last `days` days */
export async function countAnalyticsEvents(days: number) {
  const since = new Date(Date.now() - days * 86_400_000);
  return db
    .select({
      name: analyticsEventsTable.name,
      events: count(),
      profiles: countDistinct(analyticsEventsTable.profileId),
    })
    .from(analyticsEventsTable)
    .where(gte(analyticsEventsTable.createdAt, since))
    .groupBy(analyticsEventsTable.name);
}
