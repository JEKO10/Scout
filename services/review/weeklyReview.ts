import "server-only";

import { getProfileTimeZone } from "@/db/queries/content";
import { countActiveDiscoveryTopics } from "@/db/queries/discovery";
import { getAccountSnapshots, getGrowthAccount, getGrowthPosts } from "@/db/queries/growth";
import { countActiveWatchlist } from "@/db/queries/watchlist";
import { countReadyDrafts, getWeekCounts, lastXPostRead, topApprovedTopic } from "@/db/queries/weeklyReview";
import type { Profile } from "@/db/schema";
import { isValidTimeZone } from "@/lib/content/calendar";
import { overview } from "@/lib/growth/analyze";
import { chooseWeek, engagementStatus, NO_ENGAGEMENT, type WeekEngagement, weekFocus, type WeeklyReview, type WeekWindow } from "@/lib/review/week";

/**
 * Day 73: the weekly summary, from stored data only (no AI, no X calls).
 * `requested` is "last" or "this"; anything else picks the week.
 */
export async function buildWeeklyReview(profile: Profile, requested = "", now = new Date()): Promise<WeeklyReview> {
  const savedTz = await getProfileTimeZone(profile.id);
  const week = chooseWeek(requested, profile.createdAt, savedTz && isValidTimeZone(savedTz) ? savedTz : "UTC", now);
  const [counts, previous, engagement, topTopic, readyPosts, watched, topics] = await Promise.all([
    getWeekCounts(profile.id, week.from, week.to),
    week.which === "last" ? getWeekCounts(profile.id, week.previousFrom, week.from) : null,
    weekEngagement(profile, week),
    topApprovedTopic(profile.id, week.from, week.to),
    countReadyDrafts(profile.id),
    countActiveWatchlist(profile.id),
    countActiveDiscoveryTopics(profile.id),
  ]);
  const focus = weekFocus({ counts, engagement: engagement.status, activeSources: watched + topics, readyPosts, topTopic });
  return { week, counts, previous, engagement, focus };
}

/** The same numbers and definitions as Growth Intelligence, for this week's posts */
async function weekEngagement(profile: Profile, week: WeekWindow): Promise<WeekEngagement> {
  const account = await getGrowthAccount(profile.id, profile.xHandle);
  if (!account) return NO_ENGAGEMENT;
  const [rows, read, readings] = await Promise.all([
    getGrowthPosts(account.id, week.from),
    lastXPostRead(account.id),
    getAccountSnapshots(account.id, new Date(week.previousFrom.getTime() - 14 * 86_400_000)),
  ]);
  // Readings are kept by UTC day; the week ends in the user's zone
  const snapshots = readings.filter((reading) => reading.capturedAt < week.to);
  const posts = rows
    .filter((post) => post.publishedAt < week.to)
    .map(({ metrics: m }) => ({ likes: m?.likes ?? null, replies: m?.replies ?? null, reposts: m?.reposts ?? null, impressions: m?.impressions ?? null }));
  const totals = overview(posts, [], {
    complete: Boolean(read && read.reachedBackTo <= week.from),
    previousComplete: false,
    snapshots,
    start: week.from,
    previousStart: week.previousFrom,
    now: new Date(week.to.getTime() - 1),
  });
  const { net, since } = totals.followers;
  // Without a reading from the week itself, the change belongs to an earlier one
  const measured = snapshots.some((reading) => reading.capturedAt >= week.from && reading.followers !== null);
  return {
    status: engagementStatus(read?.at ?? null, posts.length, week),
    posts: posts.length,
    complete: totals.complete,
    impressions: totals.impressions.value,
    engagement: totals.engagement.value,
    followers: measured && net !== null && since ? { net, since } : null,
  };
}
