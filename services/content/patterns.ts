import "server-only";

import { competitorPostRows } from "@/db/queries/competitors";
import { getGrowthAccount, getGrowthPosts } from "@/db/queries/growth";
import type { Profile } from "@/db/schema";
import { type CompetitorPost, toPatternPost } from "@/lib/competitors/analysis";
import { knownFormats } from "@/lib/competitors/formats";
import {
  analyzePatterns,
  type FitContext,
  type PatternEvidence,
  type PatternGuidance,
  patternGuidance,
  type PatternPost,
  PATTERNS,
} from "@/lib/content/patterns";
import { explicitPreferences } from "@/services/personalization/personalization";
import { resolveScoutBrain } from "@/services/scout-brain/resolveBrain";

// Day 60 Hook & Format Analyzer: the user's content patterns from data Scout
// already holds. Database reads only (tracked accounts' stored post stats,
// the cached text still within retention, the user's own posts): no X or
// OpenAI call, nothing written, and no new copy of anyone's text.

const DAY_MS = 86_400_000;

export type ContentPatterns = {
  /** Tracked accounts' public posts */
  observed: PatternEvidence[];
  /** The user's own original posts, compared only with themselves */
  own: PatternEvidence[];
  guidance: PatternGuidance[];
  ctx: FitContext;
  /** Tracked posts in the window, for trend-specific evidence */
  posts: PatternPost[];
  /** The user's own original posts in the window (Day 61: what they already cover) */
  ownPosts: PatternPost[];
  sample: { posts: number; accounts: number; withText: number; ownPosts: number };
};

/** This profile's tracked posts in the comparison window only (one query) */
async function trackedPosts(profileId: string, now: Date): Promise<PatternPost[]> {
  const rows = await competitorPostRows(profileId, now, { days: PATTERNS.windowDays });
  // Text only while the shared cache still holds it: a removed or expired post has none
  return rows.map((row) => ({
    authorId: row.peerId,
    handle: row.handle,
    postedAt: row.postedAt,
    text: row.text ?? null,
    storedFormats: knownFormats(row.formats),
    engagement: sum(row.likes, row.replies, row.reposts),
    // Day 62.5: the recorded read time when known, else the earliest it could have been (first cached)
    metricsAt: row.metricsFetchedAt ?? row.fetchedAt ?? null,
    metricsExact: row.metricsFetchedAt !== null,
  }));
}

const sum = (a: number | null | undefined, b: number | null | undefined, c: number | null | undefined) =>
  a === null || a === undefined || b === null || b === undefined || c === null || c === undefined ? null : a + b + c;

/**
 * Day 60.1: a caller that already read the tracked posts in this request
 * (Competitor Intelligence, Autopilot research) passes them in, so they're
 * not read twice. They must be this profile's own rows from the same moment.
 */
export async function loadContentPatterns(profile: Profile, now = new Date(), { tracked }: { tracked?: CompetitorPost[] } = {}): Promise<ContentPatterns> {
  const since = new Date(now.getTime() - PATTERNS.windowDays * DAY_MS);
  const [posts, account] = await Promise.all([
    tracked ? Promise.resolve(tracked.map(toPatternPost)) : trackedPosts(profile.id, now),
    getGrowthAccount(profile.id, profile.xHandle),
  ]);
  const ownRows = account ? await getGrowthPosts(account.id, since) : [];

  // Original posts only; public engagement, the same definition as above but never pooled with it
  const ownPosts: PatternPost[] = ownRows
    .filter((post) => post.kind !== "reply")
    .map((post) => ({
      authorId: "self",
      handle: profile.xHandle ?? "you",
      postedAt: post.publishedAt,
      text: post.content,
      storedFormats: null,
      engagement: sum(post.metrics?.likes, post.metrics?.replies, post.metrics?.reposts),
      // Lifetime totals as of this reading: exact for an X API reading; a CSV export's own read time isn't known (the import time is later)
      metricsAt: post.metricsFetchedAt,
      metricsExact: post.metricsSource === "x_api" && post.metricsFetchedAt !== null,
    }));

  const brain = resolveScoutBrain(profile);
  const explicit = explicitPreferences(profile);
  const own = analyzePatterns(ownPosts, { scope: "own_posts", now });
  const ctx: FitContext = {
    voice: brain
      ? {
          tone: brain.voice.tone.map((t) => t.label),
          directness: brain.voice.directness,
          formatting: brain.voice.formatting,
          postStyle: brain.voice.postStyle,
          perspective: brain.voice.perspective,
          avoid: brain.voice.avoid.map((a) => a.label),
        }
      : null,
    rules: explicit.rules,
    own,
  };
  const observed = analyzePatterns(posts, { scope: "tracked_accounts", now });
  const inWindow = posts.filter((p) => p.postedAt >= since && p.postedAt <= now);

  return {
    observed,
    own,
    guidance: patternGuidance(observed, ctx),
    ctx,
    posts: inWindow,
    ownPosts,
    sample: {
      posts: inWindow.length,
      accounts: new Set(inWindow.map((p) => p.authorId)).size,
      withText: inWindow.filter((p) => p.text !== null).length,
      ownPosts: ownPosts.length,
    },
  };
}
