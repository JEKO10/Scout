import "server-only";

import { and, desc, eq, gte, isNull, ne } from "drizzle-orm";

import db from "@/db";
import { contentDraftsTable, opportunitiesTable, repliesTable } from "@/db/schema";

// Day 69 Content Quality Gate: the user's own recent texts, to compare a
// draft with. Reads only, scoped by profileId.

/** Other drafts changed since `since`, newest first (archived ones, declined included, don't count) */
export async function recentDraftTexts(profileId: string, exceptDraftId: string | null, since: Date, limit = 50) {
  return db
    .select({ title: contentDraftsTable.title, posts: contentDraftsTable.posts })
    .from(contentDraftsTable)
    .where(
      and(
        eq(contentDraftsTable.profileId, profileId),
        isNull(contentDraftsTable.archivedAt),
        gte(contentDraftsTable.updatedAt, since),
        exceptDraftId ? ne(contentDraftsTable.id, exceptDraftId) : undefined,
      ),
    )
    .orderBy(desc(contentDraftsTable.updatedAt))
    .limit(limit);
}

/** Replies to other conversations written since `since`, newest first (discarded ones don't count) */
export async function recentReplyTexts(profileId: string, exceptOpportunityId: string | null, since: Date, limit = 100): Promise<string[]> {
  const rows = await db
    .select({ content: repliesTable.content })
    .from(repliesTable)
    .innerJoin(opportunitiesTable, eq(repliesTable.opportunityId, opportunitiesTable.id))
    .where(
      and(
        eq(opportunitiesTable.profileId, profileId),
        ne(repliesTable.status, "discarded"),
        gte(repliesTable.createdAt, since),
        exceptOpportunityId ? ne(opportunitiesTable.id, exceptOpportunityId) : undefined,
      ),
    )
    .orderBy(desc(repliesTable.createdAt))
    .limit(limit);
  return rows.map((row) => row.content);
}
