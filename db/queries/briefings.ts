import "server-only";

import { and, eq, inArray, lt, or, sql } from "drizzle-orm";

import db from "@/db";
import { type DailyBriefingRow, dailyBriefingsTable, xPublicationsTable } from "@/db/schema";
import type { BriefingEntry } from "@/lib/briefing/briefing";

/** Older days than this are deleted when a user's new day starts */
export const BRIEFING_KEEP_DAYS = 14;

export async function getBriefing(profileId: string, day: string): Promise<DailyBriefingRow | undefined> {
  const [row] = await db
    .select()
    .from(dailyBriefingsTable)
    .where(and(eq(dailyBriefingsTable.profileId, profileId), eq(dailyBriefingsTable.day, day)));
  return row;
}

/**
 * Today's baseline, made once. Concurrent requests both try the insert; the
 * primary key lets exactly one through and both then read the same row.
 * The first insert of a day also deletes this user's rows older than two weeks.
 */
export async function getOrCreateBriefing(profileId: string, day: string, items: BriefingEntry[]): Promise<DailyBriefingRow> {
  const inserted = await db.insert(dailyBriefingsTable).values({ profileId, day, items }).onConflictDoNothing().returning();
  if (inserted.length > 0) {
    const cutoff = new Date(`${day}T00:00:00Z`);
    cutoff.setUTCDate(cutoff.getUTCDate() - BRIEFING_KEEP_DAYS);
    await db
      .delete(dailyBriefingsTable)
      .where(and(eq(dailyBriefingsTable.profileId, profileId), lt(dailyBriefingsTable.day, cutoff.toISOString().slice(0, 10))));
    return inserted[0];
  }
  const row = await getBriefing(profileId, day);
  if (!row) throw new Error("daily briefing row vanished after a conflicting insert");
  return row;
}

/**
 * Adds priorities to a day that had free slots, only if nobody changed the
 * row since it was read (compare-and-set). The losing request keeps the
 * winner's row: two tabs never end up with different baselines.
 */
export async function topUpBriefing(profileId: string, day: string, before: BriefingEntry[], after: BriefingEntry[]): Promise<DailyBriefingRow> {
  const [row] = await db
    .update(dailyBriefingsTable)
    .set({ items: after, updatedAt: new Date() })
    .where(
      and(
        eq(dailyBriefingsTable.profileId, profileId),
        eq(dailyBriefingsTable.day, day),
        sql`${dailyBriefingsTable.items} = ${JSON.stringify(before)}::jsonb`,
      ),
    )
    .returning();
  if (row) return row;
  const current = await getBriefing(profileId, day);
  if (!current) throw new Error("daily briefing row missing during top-up");
  return current;
}

/**
 * Which of these posts X actually published, by the publication record
 * (status "published"), as Home keys: "draft:<id>" and "publication:<id>".
 * An approval alone is never treated as published.
 */
export async function publishedKeys(profileId: string, draftIds: string[], publicationIds: string[]): Promise<Set<string>> {
  if (draftIds.length === 0 && publicationIds.length === 0) return new Set();
  const t = xPublicationsTable;
  const rows = await db
    .select({ id: t.id, draftId: t.draftId })
    .from(t)
    .where(
      and(
        eq(t.profileId, profileId),
        eq(t.status, "published"),
        or(...(draftIds.length ? [inArray(t.draftId, draftIds)] : []), ...(publicationIds.length ? [inArray(t.id, publicationIds)] : [])),
      ),
    );
  return new Set(rows.flatMap((r) => [`publication:${r.id}`, ...(r.draftId ? [`draft:${r.draftId}`] : [])]));
}

