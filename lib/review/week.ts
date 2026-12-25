// Day 73 Weekly Growth Review: one Monday-to-Sunday week in the user's time
// zone, from what Scout already stored. Pure: no I/O, no AI, and nothing is
// estimated (a number Scout doesn't have stays missing).
import { calendarDays, shiftAnchor, zonedParts, zonedTimeToUtc } from "@/lib/content/calendar";

const WEEKS = ["last", "this"] as const;
export type ReviewWeek = (typeof WEEKS)[number];

export type WeekWindow = {
  which: ReviewWeek;
  from: Date;
  /** Exclusive. For the running week: now. */
  to: Date;
  /** The start of the week before */
  previousFrom: Date;
  /** "Dec 14 to Dec 20" */
  label: string;
};

/** Midnight in the zone, or 1 am where the clocks skip midnight that day */
function dayStart(date: string, tz: string): Date {
  const at = zonedTimeToUtc(date, "00:00", tz) ?? zonedTimeToUtc(date, "01:00", tz);
  if (!at) throw new Error(`No start of day for ${date}`);
  return at;
}

export function weekWindow(which: ReviewWeek, tz: string, now: Date): WeekWindow {
  const today = zonedParts(now, tz).date;
  const days = calendarDays(which === "this" ? today : shiftAnchor(today, "week", -1), "week");
  const monday = days[0];
  const format = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const name = (date: string) => format.format(new Date(`${date}T00:00:00Z`));
  return {
    which,
    from: dayStart(monday, tz),
    to: which === "this" ? now : dayStart(shiftAnchor(monday, "week", 1), tz),
    previousFrom: dayStart(shiftAnchor(monday, "week", -1), tz),
    label: `${name(monday)} to ${name(days[6])}`,
  };
}

/** The week asked for; otherwise the last full one, or the running one for an account that didn't exist yet */
export function chooseWeek(requested: string, accountCreatedAt: Date, tz: string, now: Date): WeekWindow {
  if ((WEEKS as readonly string[]).includes(requested)) return weekWindow(requested as ReviewWeek, tz, now);
  const last = weekWindow("last", tz, now);
  return accountCreatedAt < last.to ? last : weekWindow("this", tz, now);
}

/** What the user did in a window, as Scout recorded it */
export type WeekCounts = {
  /** Conversations Scout found */
  found: number;
  /** Approved on Home */
  approvedReplies: number;
  approvedPosts: number;
  /** Replies last opened in X's composer, or copied, in the window: not proof of posting */
  openedReplies: number;
  copiedReplies: number;
  /** The user said they posted it (or Scout published it) */
  confirmedReplies: number;
  confirmedPosts: number;
};

/** What X reported for the user's own posts published in the week */
export type WeekEngagement = {
  /**
   * unread: Scout hasn't read X since the week began, so it knows nothing about it.
   * partial: last read during the week, or posts known only from the user's own X export.
   */
  status: "no_account" | "unread" | "partial" | "read";
  posts: number;
  /** False: the last read of X didn't reach back past the week's start, so posts may be missing */
  complete: boolean;
  /** null: X didn't report it */
  impressions: number | null;
  engagement: number | null;
  /** Net change between two follower readings, with the first one's day */
  followers: { net: number; since: string } | null;
};

export const NO_ENGAGEMENT: WeekEngagement = { status: "no_account", posts: 0, complete: false, impressions: null, engagement: null, followers: null };

export function engagementStatus(lastReadAt: Date | null, posts: number, window: Pick<WeekWindow, "from" | "to">): WeekEngagement["status"] {
  if (lastReadAt && lastReadAt >= window.to) return "read";
  // Posts without a read since: from the user's own X export
  return posts > 0 || (lastReadAt && lastReadAt > window.from) ? "partial" : "unread";
}

export type Focus = { title: string; why: string; href: string; action: string };

export type FocusInput = {
  counts: WeekCounts;
  engagement: WeekEngagement["status"];
  /** Now: watched accounts plus Discovery topics a scan would read */
  activeSources: number;
  /** Now: drafts marked ready and not posted */
  readyPosts: number;
  /** The topic most approvals of the week share, if at least two do */
  topTopic: string | null;
};

export const MAX_FOCUS = 2;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * What to do next, most limiting step first: sources, finding, deciding,
 * posting. Fixed rules on the week's own numbers; the same week always
 * gives the same answer.
 */
export function weekFocus({ counts, engagement, activeSources, readyPosts, topTopic }: FocusInput): Focus[] {
  const focus: Focus[] = [];
  const handed = counts.openedReplies + counts.copiedReplies;
  const approved = counts.approvedReplies + counts.approvedPosts;

  if (activeSources === 0) {
    focus.push({
      title: "Give Scout accounts to watch",
      why: "Nothing is active on your watchlist or in Discovery, so a scan has nothing to read.",
      href: "/watchlist",
      action: "Open Watchlist",
    });
  } else if (counts.found === 0) {
    focus.push({ title: "Run Scout", why: "No new conversations were found in this week.", href: "/opportunities", action: "Open Opportunities" });
  } else if (approved + handed === 0) {
    focus.push({
      title: "Answer one conversation a day",
      why: `Scout found ${plural(counts.found, "conversation")}, and you didn't approve, open or copy a reply.`,
      href: "/dashboard",
      action: "Open Home",
    });
  }
  if (handed * 2 < counts.approvedReplies) {
    focus.push({
      title: "Post replies the day you approve them",
      why: `You approved ${plural(counts.approvedReplies, "reply", "replies")} and opened or copied ${handed}. A reply works best while the conversation is fresh.`,
      href: "/dashboard",
      action: "Open Home",
    });
  }
  if (readyPosts > 0 && counts.confirmedPosts === 0) {
    focus.push({
      title: "Publish one ready post",
      why: `${plural(readyPosts, "draft is", "drafts are")} ready, and no post was marked as posted in this week.`,
      href: "/studio",
      action: "Open Content Studio",
    });
  }
  if (focus.length === 0) {
    focus.push(
      handed > 0
        ? {
            title: `Keep the pace: ${plural(handed, "reply", "replies")} again`,
            why: topTopic ? `The topic you approved most was ${topTopic}. Look for those conversations first.` : "That's how many you opened on X or copied in this week.",
            href: "/opportunities",
            action: "Open Opportunities",
          }
        : { title: "Add replies to your posts", why: "You approved posts in this week, but no replies.", href: "/opportunities", action: "Open Opportunities" },
    );
  }
  if (engagement === "no_account") {
    focus.push({ title: "Add your X account", why: "Scout can't show how your posts did without it.", href: "/account/settings", action: "Open Settings" });
  } else if (engagement === "unread") {
    focus.push({ title: "Refresh your X numbers", why: "Scout has no posts of yours read from X since this week began.", href: "/growth", action: "Open Growth" });
  }
  return focus.slice(0, MAX_FOCUS);
}

export type WeeklyReview = {
  week: WeekWindow;
  counts: WeekCounts;
  /** The full week before; null while the week is still running (not comparable) */
  previous: WeekCounts | null;
  engagement: WeekEngagement;
  focus: Focus[];
};

export type ReviewRow = { label: string; value: string; note: string };

const num = (value: number) => value.toLocaleString("en-US");
const known = (value: number | null) => (value === null ? "—" : num(value));

/** The activity numbers in words, shared by the page and the email */
export function activityRows({ counts, previous }: Pick<WeeklyReview, "counts" | "previous">): ReviewRow[] {
  const row = (label: string, of: (counts: WeekCounts) => number, detail?: string): ReviewRow => ({
    label,
    value: num(of(counts)),
    note: [detail, previous && `${num(of(previous))} the week before`].filter(Boolean).join(" · "),
  });
  return [
    row("Conversations found", (c) => c.found),
    row("Approved on Home", (c) => c.approvedReplies + c.approvedPosts, `${plural(counts.approvedReplies, "reply", "replies")}, ${plural(counts.approvedPosts, "post")}`),
    row("Replies opened on X or copied", (c) => c.openedReplies + c.copiedReplies, `${num(counts.openedReplies)} opened, ${num(counts.copiedReplies)} copied`),
    row("Marked as posted", (c) => c.confirmedReplies + c.confirmedPosts, `${plural(counts.confirmedReplies, "reply", "replies")}, ${plural(counts.confirmedPosts, "post")}`),
  ];
}

/** What X reported; empty when Scout has nothing from that week */
export function engagementRows({ status, posts, complete, impressions, engagement, followers }: WeekEngagement): ReviewRow[] {
  if (status === "no_account" || status === "unread") return [];
  const missing = posts === 0 ? "No posts to count" : "Not reported";
  return [
    { label: "Posts and replies on X", value: num(posts), note: complete ? "" : "Scout may not have read them all" },
    { label: "Impressions", value: known(impressions), note: impressions === null ? missing : "" },
    { label: "Engagement", value: known(engagement), note: engagement === null ? missing : "Likes, replies and reposts" },
    {
      label: "Followers",
      value: followers ? `${followers.net > 0 ? "+" : ""}${num(followers.net)}` : "—",
      note: followers ? `Since ${followers.since}` : "Needs a reading that week and an earlier one",
    },
  ];
}

export const ENGAGEMENT_NOTE: Record<WeekEngagement["status"], string> = {
  no_account: "Scout has no X account of yours to read. Add it in Settings to see how your posts did.",
  // Also true after a read that found no posts at all (it leaves no trace)
  unread: "Scout has no posts of yours read from X since this week began, so there are no numbers for it.",
  // Also said about the running week, and about numbers from the user's own export
  partial: "From the last time Scout got your numbers. Newer posts and views may be missing.",
  read: "Totals when Scout last read X. Recent posts may still be collecting views.",
};

export const focusTitle = (which: ReviewWeek) => (which === "last" ? "Focus for the week ahead" : "What to do next");
