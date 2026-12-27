import "server-only";

import { and, count, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";

import db from "@/db";
import { type ScoutCandidate, scoutCandidatesTable } from "@/db/schema";
import type { NormalizedCandidatePost } from "@/lib/posts/types";
import type { PrefilterReason } from "@/lib/scout/prefilter";
import type { CandidateFilterReason } from "@/lib/scout/types";

/** Which of these posts earlier scans already turned into candidates. */
export async function getSeenPlatformPostIds(
  profileId: string,
  platformPostIds: string[],
): Promise<Set<string>> {
  if (platformPostIds.length === 0) return new Set();

  const rows = await db
    .select({ id: scoutCandidatesTable.platformPostId })
    .from(scoutCandidatesTable)
    .where(
      and(
        eq(scoutCandidatesTable.profileId, profileId),
        inArray(scoutCandidatesTable.platformPostId, platformPostIds),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

export type CandidateToSave = NormalizedCandidatePost & {
  /** Null for Smart Discovery results */
  watchlistAccountId: string | null;
  /** Day 26: the Smart Discovery topic that found it */
  discoveryTopicId?: string | null;
  source: string;
};

/**
 * Returns how many were new. UNIQUE(profileId, platform, platformPostId) is
 * the last guard against processing a post twice, e.g. two overlapping runs.
 * With `rejectedReason` the posts are stored as delivered but turned down by
 * the filters: never scored, never delivered again.
 */
export async function saveCandidates(
  runId: string,
  profileId: string,
  candidates: (CandidateToSave & { rejectedReason?: CandidateFilterReason })[],
): Promise<number> {
  if (candidates.length === 0) return 0;

  const inserted = await db
    .insert(scoutCandidatesTable)
    .values(
      // Only the columns: normalized posts carry extra source details
      candidates.map((candidate) => ({
        runId,
        profileId,
        watchlistAccountId: candidate.watchlistAccountId,
        discoveryTopicId: candidate.discoveryTopicId ?? null,
        source: candidate.source,
        platform: candidate.platform,
        platformPostId: candidate.platformPostId,
        authorPlatformUserId: candidate.authorPlatformUserId,
        authorHandle: candidate.authorHandle,
        content: candidate.content,
        referencedPostIds: candidate.referencedPostIds ?? [],
        url: candidate.url,
        kind: candidate.kind,
        metrics: candidate.metrics ?? null,
        postedAt: candidate.postedAt,
        rejectedReason: candidate.rejectedReason ?? null,
      })),
    )
    .onConflictDoNothing({
      target: [
        scoutCandidatesTable.profileId,
        scoutCandidatesTable.platform,
        scoutCandidatesTable.platformPostId,
      ],
    })
    .returning({ id: scoutCandidatesTable.id });
  return inserted.length;
}

/** A profile's newest candidates across runs, for review and labeling. */
export async function getRecentCandidates(
  profileId: string,
  limit = 100,
): Promise<ScoutCandidate[]> {
  return db
    .select()
    .from(scoutCandidatesTable)
    .where(
      and(eq(scoutCandidatesTable.profileId, profileId), isNull(scoutCandidatesTable.rejectedReason)),
    )
    .orderBy(desc(scoutCandidatesTable.postedAt))
    .limit(limit);
}

/** The user's blind YES / MAYBE / NO; null clears it. */
export async function setCandidateLabel(
  profileId: string,
  candidateId: string,
  label: ScoutCandidate["userLabel"],
): Promise<boolean> {
  const updated = await db
    .update(scoutCandidatesTable)
    .set({ userLabel: label, labeledAt: label ? new Date() : null })
    .where(
      and(
        eq(scoutCandidatesTable.id, candidateId),
        eq(scoutCandidatesTable.profileId, profileId),
      ),
    )
    .returning({ id: scoutCandidatesTable.id });
  return updated.length > 0;
}

/** Candidates the Opportunity Engine hasn't judged yet, from any run. */
export async function getUnscoredCandidates(
  profileId: string,
  limit: number,
): Promise<ScoutCandidate[]> {
  return db
    .select()
    .from(scoutCandidatesTable)
    .where(
      and(
        eq(scoutCandidatesTable.profileId, profileId),
        isNull(scoutCandidatesTable.scoredAt),
        isNull(scoutCandidatesTable.rejectedReason),
      ),
    )
    .orderBy(desc(scoutCandidatesTable.postedAt))
    .limit(limit);
}

export type CandidateScore = Pick<
  ScoutCandidate,
  "id" | "score" | "scoreBreakdown" | "shouldEngage" | "reason" | "suggestedAngle" | "topic"
>;

/** Day 86: a run's scores in one statement (it was one round trip per post, up to 60 a scan) */
export async function saveCandidateScores(profileId: string, scores: CandidateScore[]): Promise<void> {
  if (scores.length === 0) return;
  await db.execute(sql`
    update ${scoutCandidatesTable} c
    set "score" = v."score", "scoreBreakdown" = v."scoreBreakdown", "shouldEngage" = v."shouldEngage",
        "reason" = v."reason", "suggestedAngle" = v."suggestedAngle", "topic" = v."topic",
        "scoredAt" = now(), "updatedAt" = now()
    from jsonb_to_recordset(${JSON.stringify(scores)}::jsonb)
      as v("id" uuid, "score" integer, "scoreBreakdown" jsonb, "shouldEngage" boolean, "reason" text, "suggestedAngle" text, "topic" text)
    where c."id" = v."id" and c."profileId" = ${profileId}::uuid
  `);
}

/**
 * Day 20 pre-filter: candidates not worth a model call. Rejected like the
 * scan filters' rejects, so they are never scored, charged or retried.
 */
export async function rejectCandidates(
  profileId: string,
  candidateIds: string[],
  reason: PrefilterReason,
): Promise<void> {
  if (candidateIds.length === 0) return;
  await db
    .update(scoutCandidatesTable)
    .set({ rejectedReason: reason })
    .where(
      and(
        eq(scoutCandidatesTable.profileId, profileId),
        inArray(scoutCandidatesTable.id, candidateIds),
        isNull(scoutCandidatesTable.scoredAt),
      ),
    );
}

export async function countUnscoredCandidates(profileId: string, postedAfter?: Date): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(scoutCandidatesTable)
    .where(
      and(
        eq(scoutCandidatesTable.profileId, profileId),
        isNull(scoutCandidatesTable.scoredAt),
        isNull(scoutCandidatesTable.rejectedReason),
        postedAfter ? gte(scoutCandidatesTable.postedAt, postedAfter) : undefined,
      ),
    );
  return row.value;
}
