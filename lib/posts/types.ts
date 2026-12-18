// ---------------------------------------------------------------------------
// Scout's source-agnostic formats. Every post source (X API, imports, other
// providers) converts its data into these; nothing downstream knows where
// a post came from. Field names match the social_accounts / posts columns.
// ---------------------------------------------------------------------------

export type NormalizedProfile = {
  platformUserId: string;
  handle: string;
  displayName: string | null;
  avatarUrl: string | null;
};

export type NormalizedPost = {
  platformPostId: string;
  content: string;
  url: string;
  publishedAt: Date;
  /** Day 62.5.1: null when the source didn't return the counts (never zeros) */
  metrics: {
    likes: number;
    replies: number;
    reposts: number;
    quotes?: number;
    bookmarks?: number;
    impressions?: number;
  } | null;
  /** Day 33: what X says it is; replies carry the post they answer */
  kind?: "post" | "reply" | "quote";
  replyToPostId?: string | null;
  metricsSource?: "x_api" | "csv_import";
  metricsFetchedAt?: Date;
};

export type NormalizedProfileCounts = {
  followers: number | null;
  following: number | null;
  postCount: number | null;
};

export type PostKind = "post" | "reply" | "quote" | "repost";

/**
 * A post by someone on the watchlist, as every post source delivers it.
 * From here on nothing in Scout knows what the provider's response looked like.
 */
export type NormalizedCandidatePost = {
  platform: "x";
  platformPostId: string;
  /** Null when the source only knows the handle (e.g. imported exports) */
  authorPlatformUserId: string | null;
  authorHandle: string;
  content: string;
  url: string;
  postedAt: Date;
  kind: PostKind;
  /** Quotes only: false when the source didn't include the quoted post's text */
  quotedPostIncluded?: boolean;
  /** Posts this one replies to, quotes or reposts, when the source knows them */
  referencedPostIds?: string[];
  metrics?: {
    likes?: number;
    replies?: number;
    reposts?: number;
    impressions?: number;
  };
};
