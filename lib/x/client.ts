import "server-only";

import { getXUsageToday, recordXUsage, reserveXRequest } from "@/db/queries/xApiUsage";
import type { PostPrivateMetrics } from "@/db/schema";
import { type Reservation, reserveSpend, settleSpend } from "@/lib/billing/spend";
import type {
  NormalizedCandidatePost,
  NormalizedPost,
  NormalizedProfile,
  NormalizedProfileCounts,
} from "@/lib/posts/types";
import { getScoutLimits } from "@/lib/scout/testLimits";
import type { XRunUsage } from "@/lib/scout/types";
import { opsAlert } from "@/services/monitoring/alerts";

import {
  normalizeXCandidatePost,
  normalizeXPost,
  normalizeXPrivateMetrics,
  normalizeXUser,
  normalizeXUserCounts,
} from "./normalize";
import { X_PRICING } from "./pricing";
import { publishCostUsd } from "./publishing";
import type {
  XApiTimelineResponse,
  XApiTweet,
  XApiUserResponse,
} from "./types";

const X_API_BASE_URL = "https://api.x.com/2";
const REQUEST_TIMEOUT_MS = 15_000;
/** Waiting longer than this for a rate limit would hold the whole scan */
const MAX_RETRY_WAIT_MS = 10_000;
const RETRY_DELAY_MS = 1_000;

export class XApiRequestError extends Error {
  constructor(
    message: string,
    /** 0 when the request never got a response (network error, timeout) */
    readonly status: number,
    readonly rateLimitResetAt?: Date,
  ) {
    super(message);
    this.name = "XApiRequestError";
  }
}

/** Today's request budget is used up; nothing was sent. */
export class XApiBudgetError extends Error {
  constructor(limit: number, what: "request" | "post read" = "request") {
    super(`Daily X API ${what} limit reached (${limit}). Scout stops calling X until tomorrow (UTC).`);
    this.name = "XApiBudgetError";
  }
}

/** Per-run counters a caller can pass in; the daily totals live in the database. */
export type XRequestStats = Omit<XRunUsage, "stoppedReason">;

async function toRequestError(res: Response): Promise<XApiRequestError> {
  if (res.status === 429) {
    const reset = res.headers.get("x-rate-limit-reset");
    const retryAfter = res.headers.get("retry-after");
    const resetAt = retryAfter
      ? new Date(Date.now() + Number(retryAfter) * 1000)
      : reset
        ? new Date(Number(reset) * 1000)
        : undefined;
    return new XApiRequestError("X API rate limit reached.", 429, resetAt);
  }
  const body = await res.json().catch(() => null);
  const detail = body?.detail ?? body?.title ?? res.statusText;
  return new XApiRequestError(`X API error (${res.status}): ${detail}`, res.status);
}

/**
 * How long to wait before retrying, or null when retrying can't help: bad
 * token, no credits, no access, bad request, or a long rate-limit window.
 */
function retryDelay(error: XApiRequestError): number | null {
  if (error.status === 429) {
    if (!error.rateLimitResetAt) return null;
    const wait = error.rateLimitResetAt.getTime() - Date.now();
    return wait <= MAX_RETRY_WAIT_MS ? Math.max(wait, 0) : null;
  }
  if (error.status === 0 || error.status >= 500) return RETRY_DELAY_MS;
  return null;
}

/**
 * Day 47.1: the most one read request can cost, from what it asks for. X
 * bills every resource returned: posts on the page, expanded referenced
 * posts and (unverified, counted to be safe) expanded user objects. Null for
 * a path Scout doesn't know how to bound: never sent.
 */
export function xReadCeilingUsd(path: string, params: Record<string, string | undefined>): number | null {
  if (path === "/users/me" || path.startsWith("/users/by/username/")) return X_PRICING.userRead;
  const page = Number(params.max_results ?? 0);
  if (!Number.isFinite(page) || page <= 0) return null;
  const expansions = params.expansions ?? "";
  if (/^\/users\/[^/]+\/tweets$/.test(path)) {
    return page * X_PRICING.postRead * (expansions.includes("referenced_tweets.id") ? 2 : 1);
  }
  if (path === "/tweets/search/recent") {
    return page * X_PRICING.postRead + (expansions.includes("author_id") ? page * X_PRICING.userRead : 0);
  }
  return null;
}

/** What a read response cost, from what X returned */
function xReadCostUsd(body: unknown): number {
  const b = body as { data?: unknown; includes?: { tweets?: unknown[]; users?: unknown[] } } | null;
  if (!b) return 0;
  const posts = (Array.isArray(b.data) ? b.data.length : 0) + (b.includes?.tweets?.length ?? 0);
  const users = (b.data && !Array.isArray(b.data) ? 1 : 0) + (b.includes?.users?.length ?? 0);
  return posts * X_PRICING.postRead + users * X_PRICING.userRead;
}

/** Settles an X request X answered with an error: refused outright costs nothing; 5xx or no answer stays counted */
async function settleFailed(reservation: Reservation, status: number): Promise<void> {
  if (status >= 400 && status < 500) await settleSpend(reservation, 0);
}

/** Day 66: X failures a person has to fix or know about. A user's own token or limit is theirs: Scout asks them to reconnect. */
export async function reportXFailure(status: number, userToken: boolean): Promise<void> {
  if (status === 402) await opsAlert("x_credits", { status });
  else if (status === 0 || status >= 500) await opsAlert("x_unavailable", { status });
  else if (userToken) return;
  else if (status === 401 || status === 403) await opsAlert("x_auth", { status });
  else if (status === 429) await opsAlert("x_rate_limited", { status });
}

/**
 * The only place Scout talks to X. Every attempt, retries included, is
 * reserved in the daily budget before it is sent and counted even if it fails.
 */
async function xFetch<T>(
  path: string,
  params: Record<string, string | undefined> = {},
  stats?: XRequestStats,
  /** The user's OAuth 2.0 access token (their own account); default: Scout's app token */
  userAccessToken?: string,
): Promise<T> {
  const token = userAccessToken ?? process.env.X_BEARER_TOKEN;
  if (!token) throw new Error("X_BEARER_TOKEN is not set.");
  const { maxXRetries, maxXRequestsPerDay, maxXPostReadsPerDay } = getScoutLimits();
  // The global spending cap: posts X returned today across all of Scout. A
  // response can still pass it by one page; every request after that stops.
  if (maxXPostReadsPerDay !== null) {
    const today = await getXUsageToday();
    if ((today?.postsReturned ?? 0) >= maxXPostReadsPerDay) {
      throw new XApiBudgetError(maxXPostReadsPerDay, "post read");
    }
  }

  const url = new URL(`${X_API_BASE_URL}${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, value);
  }

  for (let attempt = 0; ; attempt++) {
    const retry = attempt > 0;
    if (!(await reserveXRequest(maxXRequestsPerDay, { retry }))) {
      throw new XApiBudgetError(maxXRequestsPerDay ?? 0);
    }
    // Day 47.1: each attempt, retries included, reserves its worst case against the user's monthly cap
    const reservation = await reserveSpend("x", xReadCeilingUsd(path, params));
    if (stats) {
      stats.requests++;
      if (retry) stats.retried++;
    }

    let error: XApiRequestError;
    try {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (res.ok) {
        let body: T;
        try {
          body = (await res.json()) as T;
        } catch (cause) {
          // Billed, but unreadable: the reservation stays
          throw new XApiRequestError(`X API returned an unreadable body: ${cause instanceof Error ? cause.message : String(cause)}`, res.status);
        }
        await settleSpend(reservation, xReadCostUsd(body));
        return body;
      }
      await settleFailed(reservation, res.status);
      error = await toRequestError(res);
    } catch (cause) {
      if (cause instanceof XApiRequestError) throw cause;
      error = new XApiRequestError(
        `X API unreachable: ${cause instanceof Error ? cause.message : String(cause)}`,
        0,
      );
    }

    await recordXUsage({ failedRequests: 1 });
    if (stats) stats.failed++;
    const wait = retryDelay(error);
    if (wait === null || attempt >= maxXRetries) {
      await reportXFailure(error.status, Boolean(userAccessToken));
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

/**
 * Looks up a public X user. Returns null when the account doesn't exist or is
 * suspended, which X reports as 200 with `errors` and no `data`.
 */
export async function getXUserByHandle(
  handle: string,
): Promise<NormalizedProfile | null> {
  return (await getXUserWithCounts(handle))?.profile ?? null;
}

/**
 * The same single lookup, also returning the public follower / following /
 * post counts (Day 33 Growth Intelligence). One user read either way.
 */
export async function getXUserWithCounts(
  handle: string,
): Promise<{ profile: NormalizedProfile; counts: NormalizedProfileCounts } | null> {
  const body = await xFetch<XApiUserResponse>(
    `/users/by/username/${encodeURIComponent(handle)}`,
    { "user.fields": "profile_image_url,public_metrics" },
  );

  return body.data ? { profile: normalizeXUser(body.data), counts: normalizeXUserCounts(body.data) } : null;
}

/**
 * Day 35 Peer Intelligence: one public account with its counts, bio and
 * creation date, all in the same single user read.
 */
export async function getXPeerProfile(handle: string): Promise<{
  profile: NormalizedProfile;
  counts: NormalizedProfileCounts;
  bio: string | null;
  createdAt: Date | null;
} | null> {
  const body = await xFetch<XApiUserResponse>(`/users/by/username/${encodeURIComponent(handle)}`, {
    "user.fields": "profile_image_url,public_metrics,description,created_at",
  });
  if (!body.data) return null;
  return {
    profile: normalizeXUser(body.data),
    counts: normalizeXUserCounts(body.data),
    bio: body.data.description?.trim() || null,
    createdAt: body.data.created_at ? new Date(body.data.created_at) : null,
  };
}

export type XTimelineQuery = {
  /** One page, never paginated: every post read is billed */
  limit: number;
  /** Only posts with a larger ID */
  sinceId?: string;
  /** Only posts with a smaller ID */
  untilId?: string;
  /** Only posts after this moment; not sent together with sinceId */
  startTime?: Date;
  excludeReplies?: boolean;
  /**
   * Also return the posts these posts reference, in the same request. With
   * replies excluded that means only what quotes quote; never parent posts.
   */
  includeReferenced?: boolean;
};

/**
 * One page of a user's posts, newest first, never reposts. `hasMore` means X
 * has more matching posts than this page holds. `included` holds expanded
 * referenced posts by ID.
 */
async function fetchUserTweets(
  platformUserId: string,
  query: XTimelineQuery,
  stats?: XRequestStats,
  { userAccessToken, privateMetrics = false }: { userAccessToken?: string; privateMetrics?: boolean } = {},
): Promise<{ tweets: XApiTweet[]; included: Map<string, XApiTweet>; hasMore: boolean }> {
  const body = await xFetch<XApiTimelineResponse>(
    `/users/${encodeURIComponent(platformUserId)}/tweets`,
    {
      // X requires 5–100 results per page
      max_results: String(Math.min(Math.max(query.limit, 5), 100)),
      exclude: query.excludeReplies ? "retweets,replies" : "retweets",
      "tweet.fields": privateMetrics
        ? "created_at,public_metrics,non_public_metrics,organic_metrics,note_tweet,referenced_tweets"
        : "created_at,public_metrics,note_tweet,referenced_tweets",
      since_id: query.sinceId,
      until_id: query.untilId,
      start_time: query.sinceId ? undefined : query.startTime?.toISOString(),
      expansions: query.includeReferenced ? "referenced_tweets.id" : undefined,
    },
    stats,
    userAccessToken,
  );

  const tweets = (body.data ?? []).slice(0, query.limit);
  const included = body.includes?.tweets ?? [];
  // Everything X returned is billed: posts beyond `limit` (X's minimum page
  // is 5) and expanded quoted posts too
  const returned = (body.data?.length ?? 0) + included.length;
  if (stats) {
    stats.postsReturned += returned;
    stats.includedReturned = (stats.includedReturned ?? 0) + included.length;
  }
  await recordXUsage({ postsReturned: returned });
  return {
    tweets,
    included: new Map(included.map((tweet) => [tweet.id, tweet])),
    hasMore: Boolean(body.meta?.next_token) || (body.data?.length ?? 0) > query.limit,
  };
}

/**
 * X OAuth: the account the user's token belongs to (ownership proof), with
 * its public counts. One user read.
 */
export async function getXAuthenticatedUser(
  userAccessToken: string,
): Promise<{ profile: NormalizedProfile; counts: NormalizedProfileCounts } | null> {
  const body = await xFetch<XApiUserResponse>(
    "/users/me",
    { "user.fields": "profile_image_url,public_metrics" },
    undefined,
    userAccessToken,
  );
  return body.data ? { profile: normalizeXUser(body.data), counts: normalizeXUserCounts(body.data) } : null;
}

/**
 * X OAuth: the user's own posts since `startTime` with their private metrics.
 * X only has private metrics for posts from the last 30 days, so callers
 * keep `startTime` inside that window. Posts outside it are never requested.
 */
export async function getOwnPostsWithPrivateMetrics(
  userAccessToken: string,
  account: { platformUserId: string; handle: string },
  { limit, startTime }: { limit: number; startTime: Date },
  stats?: XRequestStats,
): Promise<{ post: NormalizedPost; privateMetrics: PostPrivateMetrics | null }[]> {
  const { tweets } = await fetchUserTweets(account.platformUserId, { limit, startTime }, stats, {
    userAccessToken,
    privateMetrics: true,
  });
  return tweets.map((tweet) => ({ post: normalizeXPost(tweet, account.handle), privateMetrics: normalizeXPrivateMetrics(tweet) }));
}

/** The user's own posts, for the Scout Brain. */
export async function getXUserPosts(
  platformUserId: string,
  handle: string,
  { limit = 100 }: { limit?: number } = {},
  stats?: XRequestStats,
): Promise<NormalizedPost[]> {
  const { tweets } = await fetchUserTweets(platformUserId, { limit }, stats);
  return tweets.map((tweet) => normalizeXPost(tweet, handle));
}

/** A watched account's posts, for the scan pipeline. */
export async function getXUserCandidatePosts(
  author: { platformUserId: string; handle: string },
  query: XTimelineQuery,
  stats?: XRequestStats,
): Promise<{ posts: NormalizedCandidatePost[]; hasMore: boolean }> {
  const { tweets, included, hasMore } = await fetchUserTweets(
    author.platformUserId,
    query,
    stats,
  );
  return {
    posts: tweets.map((tweet) => normalizeXCandidatePost(tweet, author, included)),
    hasMore,
  };
}

type XApiSearchResponse = {
  data?: XApiTweet[];
  includes?: { users?: { id: string; username: string }[] };
  meta?: { result_count: number; newest_id?: string; next_token?: string };
};

/**
 * Day 26 Smart Discovery: one page of X's recent search (last 7 days), newest
 * first, with each post's author. Same request path as timelines: the global
 * daily caps, retries and usage accounting all apply. Every post X returns is
 * billed, so `limit` is the page size.
 */
export async function searchRecentXPosts(
  query: { query: string; limit: number; sinceId?: string | null; startTime?: Date },
  stats?: XRequestStats,
): Promise<{ posts: NormalizedCandidatePost[]; newestId: string | null }> {
  const body = await xFetch<XApiSearchResponse>(
    "/tweets/search/recent",
    {
      query: query.query,
      // X requires 10–100 results per page for search
      max_results: String(Math.min(Math.max(query.limit, 10), 100)),
      "tweet.fields": "created_at,public_metrics,note_tweet,referenced_tweets,author_id",
      expansions: "author_id",
      "user.fields": "username",
      since_id: query.sinceId ?? undefined,
      start_time: query.sinceId ? undefined : query.startTime?.toISOString(),
    },
    stats,
  );
  const tweets = body.data ?? [];
  if (stats) stats.postsReturned += tweets.length;
  await recordXUsage({ postsReturned: tweets.length });

  const handles = new Map((body.includes?.users ?? []).map((user) => [user.id, user.username]));
  const posts = tweets
    .filter((tweet) => tweet.author_id && handles.has(tweet.author_id))
    .map((tweet) =>
      normalizeXCandidatePost(tweet, { platformUserId: tweet.author_id!, handle: handles.get(tweet.author_id!)! }),
    );
  return { posts, newestId: body.meta?.newest_id ?? tweets[0]?.id ?? null };
}

// ---- Day 40: publishing the user's own approved posts -------------------------------

/**
 * What one POST /2/tweets attempt ended in. "ambiguous": X never gave a
 * clear answer (network error, timeout, 5xx), so the post may or may not
 * exist; the caller must check before trying again.
 */
export type XPublishResult =
  | { kind: "created"; id: string }
  | { kind: "rejected"; status: number; message: string; retryAt?: Date }
  | { kind: "ambiguous"; message: string };

const PUBLISH_TIMEOUT_MS = 20_000;

/**
 * Publishes one post as the user (their OAuth 2.0 token with tweet.write).
 * Made exactly once: never retried here, because a request that timed out
 * may still have created the post. Counted in the global daily request cap.
 */
export async function createXPost(userAccessToken: string, text: string): Promise<XPublishResult> {
  const { maxXRequestsPerDay } = getScoutLimits();
  if (!(await reserveXRequest(maxXRequestsPerDay, { retry: false }))) {
    return { kind: "rejected", status: 0, message: "Scout's daily X request limit is reached. Try again tomorrow." };
  }
  // Day 47.1: reserved against the user's monthly cap (throws SpendCapError before anything is sent)
  const reservation = await reserveSpend("x", publishCostUsd(text));
  let res: Response;
  try {
    res = await fetch(`${X_API_BASE_URL}/tweets`, {
      method: "POST",
      headers: { Authorization: `Bearer ${userAccessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(PUBLISH_TIMEOUT_MS),
    });
  } catch (cause) {
    await recordXUsage({ failedRequests: 1 });
    return { kind: "ambiguous", message: `X didn't answer (${cause instanceof Error ? cause.name : "error"}).` };
  }
  if (res.ok) {
    const body = (await res.json().catch(() => null)) as { data?: { id?: string } } | null;
    const id = body?.data?.id;
    // Created (or probably): the reservation is the price, kept
    // A success without an ID: it probably exists, but Scout can't link it
    if (!id) return { kind: "ambiguous", message: "X answered without the post's ID." };
    return { kind: "created", id };
  }
  await recordXUsage({ failedRequests: 1 });
  if (res.status >= 500) return { kind: "ambiguous", message: `X answered ${res.status}.` };
  await settleFailed(reservation, res.status);
  const error = await toRequestError(res);
  return { kind: "rejected", status: res.status, message: error.message, retryAt: error.rateLimitResetAt };
}

/** Deletes one of the user's posts (tweet.write). True when X confirms. */
export async function deleteXPost(userAccessToken: string, postId: string): Promise<boolean> {
  const { maxXRequestsPerDay } = getScoutLimits();
  if (!(await reserveXRequest(maxXRequestsPerDay, { retry: false }))) throw new XApiBudgetError(maxXRequestsPerDay ?? 0);
  const reservation = await reserveSpend("x", X_PRICING.postDelete);
  const res = await fetch(`${X_API_BASE_URL}/tweets/${encodeURIComponent(postId)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${userAccessToken}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    await recordXUsage({ failedRequests: 1 });
    await settleFailed(reservation, res.status);
    throw await toRequestError(res);
  }
  const body = (await res.json().catch(() => null)) as { data?: { deleted?: boolean } } | null;
  return body?.data?.deleted === true;
}

/**
 * The user's newest own posts since a moment (their token): how Scout checks
 * whether a request X didn't answer created the post. Billed like any read.
 */
export async function getOwnRecentPosts(
  userAccessToken: string,
  platformUserId: string,
  { since, limit = 10 }: { since: Date; limit?: number },
): Promise<{ posts: { id: string; text: string }[]; returned: number }> {
  const { tweets } = await fetchUserTweets(platformUserId, { limit, startTime: since }, undefined, { userAccessToken });
  return { posts: tweets.map((tweet) => ({ id: tweet.id, text: tweet.note_tweet?.text ?? tweet.text })), returned: tweets.length };
}
