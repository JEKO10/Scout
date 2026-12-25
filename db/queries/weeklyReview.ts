import "server-only";

import { and, count, desc, eq, gte, inArray, isNotNull, isNull, lt, max, min, ne, sql } from "drizzle-orm";

import db from "@/db";
import { contentDraftsTable, inboxDecisionsTable, opportunitiesTable, postsTable, replyIntentsTable } from "@/db/schema";
import type { WeekCounts } from "@/lib/review/week";

// Day 73 Weekly Growth Review. Counts only, scoped by profileId; no post,
// reply or draft text is read.

/** Replies and posts approved in [from, to). They can't be snoozed, so createdAt is when they were decided. */
const approvedIn = (profileId: string, from: Date, to: Date) =>
  and(
    eq(inboxDecisionsTable.profileId, profileId),
    eq(inboxDecisionsTable.decision, "approved"),
    inArray(inboxDecisionsTable.itemType, ["reply", "post"]),
    gte(inboxDecisionsTable.createdAt, from),
    lt(inboxDecisionsTable.createdAt, to),
  );

/** What happened in [from, to) */
export async function getWeekCounts(profileId: string, from: Date, to: Date): Promise<WeekCounts> {
  const o = opportunitiesTable;
  const i = replyIntentsTable;
  const d = contentDraftsTable;
  const mine = and(eq(i.profileId, profileId), ne(i.status, "returned"));
  const [[found], approvals, handed, [confirmed], [posted]] = await Promise.all([
    db.select({ n: count() }).from(o).where(and(eq(o.profileId, profileId), gte(o.createdAt, from), lt(o.createdAt, to))),
    db.select({ type: inboxDecisionsTable.itemType, n: count() }).from(inboxDecisionsTable).where(approvedIn(profileId, from, to)).groupBy(inboxDecisionsTable.itemType),
    db.select({ source: i.source, n: count() }).from(i).where(and(mine, gte(i.openedAt, from), lt(i.openedAt, to))).groupBy(i.source),
    db.select({ n: count() }).from(i).where(and(mine, eq(i.status, "confirmed"), gte(i.confirmedAt, from), lt(i.confirmedAt, to))),
    db.select({ n: count() }).from(d).where(and(eq(d.profileId, profileId), gte(d.publishedConfirmedAt, from), lt(d.publishedConfirmedAt, to))),
  ]);
  return {
    found: found.n,
    approvedReplies: approvals.find((row) => row.type === "reply")?.n ?? 0,
    approvedPosts: approvals.find((row) => row.type === "post")?.n ?? 0,
    openedReplies: handed.find((row) => row.source === "x_web_intent")?.n ?? 0,
    copiedReplies: handed.find((row) => row.source === "clipboard")?.n ?? 0,
    confirmedReplies: confirmed.n,
    confirmedPosts: posted.n,
  };
}

/** The topic most approvals in [from, to) share (at least two), as Scout stored it */
export async function topApprovedTopic(profileId: string, from: Date, to: Date): Promise<string | null> {
  const topic = sql<string>`${inboxDecisionsTable.meta}->>'topic'`;
  const [row] = await db
    .select({ topic, n: count() })
    .from(inboxDecisionsTable)
    .where(and(approvedIn(profileId, from, to), isNotNull(topic)))
    .groupBy(topic)
    .having(gte(count(), 2))
    .orderBy(desc(count()), topic)
    .limit(1);
  return row?.topic ?? null;
}

/** Posts one read of X returned are stamped as they arrive: seconds apart, never minutes */
const ONE_READ_MS = 10 * 60_000;

/**
 * The latest time X itself returned the account's posts, and how far back
 * that read went. Not socialAccounts.lastSyncedAt (a CSV import sets it too)
 * nor a snapshot's refreshedAt (set when a read fails too).
 */
export async function lastXPostRead(socialAccountId: string): Promise<{ at: Date; reachedBackTo: Date } | null> {
  const p = postsTable;
  const fromX = and(eq(p.socialAccountId, socialAccountId), eq(p.metricsSource, "x_api"));
  const [latest] = await db.select({ at: max(p.metricsFetchedAt) }).from(p).where(fromX);
  if (!latest?.at) return null;
  const [oldest] = await db
    .select({ at: min(p.publishedAt) })
    .from(p)
    .where(and(fromX, gte(p.metricsFetchedAt, new Date(latest.at.getTime() - ONE_READ_MS))));
  return { at: latest.at, reachedBackTo: oldest.at ?? latest.at };
}

/** Drafts marked ready that weren't posted, right now */
export async function countReadyDrafts(profileId: string): Promise<number> {
  const d = contentDraftsTable;
  const [row] = await db
    .select({ n: count() })
    .from(d)
    .where(and(eq(d.profileId, profileId), eq(d.status, "ready"), isNull(d.publishedConfirmedAt), isNull(d.archivedAt)));
  return row.n;
}
