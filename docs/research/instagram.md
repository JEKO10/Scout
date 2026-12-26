# Scout for Instagram: feasibility

P1 from the roadmap, 2026-12-26. Research only: no Meta app was created and no code calls Meta.

**Nothing about Meta in this document was checked online.** Web access was refused in the autopilot session, so sections 2 to 6 come from the author's prior knowledge of Meta's documentation. Meta changes permissions and limits often. Treat every Meta fact as something to confirm in the listed pages (section 9), and don't start work or promise anything on this document alone. Facts about Scout were read from the repo.

Confidence in each Meta fact: **high** (long-standing and central to how the API works), **medium** (likely right, but numbers or names may have changed), **low** (check first).

## 1. Recommendation

**Don't build Scout for Instagram now.** Three reasons, in order (confidence in each is in sections 4 and 5):

1. **The core loop loses its last step.** On X, Scout finds a conversation, writes the reply and opens it on X with the text filled in. On Instagram, an app can't comment on other people's posts, and we know of no link that opens a post with a comment filled in. The user would copy the text, open the post and paste it.
2. **Scout would see less.** It could read recent posts of professional accounts the user names. It couldn't read the comments under them, personal accounts, or a general keyword search. "Conversations worth joining" would become "new posts from accounts you already follow".
3. **It needs Meta's approval.** App Review and business verification have to pass before the first outside user, and the business details behind G1 are still open.

**What to do instead**

1. Measure demand with the existing button (`INSTAGRAM_WAITLIST_ENABLED`, off, owner's decision). It counts clicks, not people, so also ask testers directly.
2. If there is interest, first try **Instagram captions in Content Studio** (could be part of P2, Content Repurposing). It needs no Meta access, no review and no Instagram data: Scout writes, the user posts by hand.
3. Consider the API only if both hold: testers who pay for or keep using Scout on X ask for Instagram, and they still want it after hearing that comments must be pasted by hand.

## 2. Two ways in

The older Basic Display API was shut down in December 2024 (high). Two options remain, both only for professional accounts (Business or Creator). Personal accounts can't connect (high).

| | Instagram API with Instagram Login | Instagram API with Facebook Login |
|---|---|---|
| Facebook Page needed | No | Yes, linked to the Instagram account |
| Own posts, comments, insights, publishing | Yes | Yes |
| Other professional accounts (Business Discovery) | No | Yes |
| Hashtag search | No | Yes |
| Posts where the user is mentioned | Limited (check) | Yes |
| Effort for the user | Low | High: Page, link, more consent screens |

Confidence: high for the Page requirement, medium for the rest.

This is the main trade-off. **A watchlist needs Facebook Login**, the harder sign-in. The easy one covers only the user's own account.

## 3. Permissions

Medium confidence: names changed in 2024 and 2025.

| Use | Instagram Login | Facebook Login |
|---|---|---|
| Profile and own posts | `instagram_business_basic` | `instagram_basic`, `pages_show_list`, `pages_read_engagement` |
| Own insights | `instagram_business_manage_insights` | `instagram_manage_insights` |
| Comments on own posts | `instagram_business_manage_comments` | `instagram_manage_comments` |
| Publishing | `instagram_business_content_publish` | `instagram_content_publish` |
| Messages | `instagram_business_manage_messages` | `instagram_manage_messages` |
| Other professional accounts | not available | `instagram_basic`, `instagram_manage_insights`, `pages_read_engagement` |
| Hashtag search | not available | `instagram_basic` and the feature Instagram Public Content Access |

Scout should never ask for publishing or messages in a first version: neither is needed, and each adds to the review.

## 4. What Scout could read and do

| | Own account | Other professional accounts | Personal accounts |
|---|---|---|---|
| Profile, follower count | Yes | Yes, by username | No |
| Recent posts: caption, time, link, like and comment counts | Yes | Yes (likes may be hidden) | No |
| Text of comments | Yes | **No** | No |
| Insights (reach, views, saves) | Yes | No | No |
| Stories | Own, about 24 hours | No | No |
| Write a comment | On own posts | **No**, except where the user is mentioned | No |

Confidence: high that comments on others' posts can't be read or written, medium for the exact fields. Accounts with an age limit aren't returned (medium).

**Hashtag search** is a poor replacement for Smart Discovery (medium):

- at most 30 different hashtags per account in 7 days
- "recent" covers about the last 24 hours; "top" goes further back, but shows popular posts, not fresh ones
- results don't say who posted, so Scout can't judge the author or avoid blocked accounts
- hashtags only, no keywords or language filter

**No scraping.** Reading Instagram outside the API breaks Meta's terms (high) and puts the user's account at risk. Unofficial data providers have the same problem.

### Scout's features on Instagram

| Feature | Fit |
|---|---|
| Watchlist | Possible, professional accounts only, with Facebook Login |
| Smart Discovery, Lead Scout | No: no keyword search, no authors from hashtags, no comments |
| Scoring | Possible, but weaker: Scout sees the caption, not the image, video or the discussion |
| Written replies | Yes, copy and paste only |
| Voice Brain | Weaker: captions show how someone writes posts, not how they comment |
| Weekly review, growth numbers | Good fit, own account only |
| Content Studio | Good fit, and works without the API |

## 5. App Review

Medium confidence unless marked.

- **Standard Access** works at once, but only for accounts that have a role on the app. Enough for a prototype on the owner's account.
- **Advanced Access** is needed for anyone else's account (high). It takes App Review for each permission, with a written reason and a screen recording of the feature, and business verification with legal documents.
- Meta also wants a public privacy policy, a way for users to have their data deleted, and a yearly confirmation of how data is used.
- **Time:** not something we can estimate reliably. Plan for rejections and repeated submissions.
- **Risk of refusal (low confidence):** a tool that writes comments with AI for posting on other accounts can look like engagement automation. The text must make clear that a person reviews and posts each comment.

Before any code, someone must read Meta's Platform Terms and Developer Policies on three points: how long other people's posts may be kept, whether they may be sent to an AI provider such as OpenAI, and what counts as profiling. Scout's own limit of 30 days for other people's posts, 90 for posts saved as leads (`lib/compliance/retention.ts`), was set for X and may be too long for Meta.

## 6. Rate limits

| Limit | Value | Confidence |
|---|---|---|
| Business Discovery, hashtag search | app-wide hourly limit, about 200 calls × number of users | medium |
| Most calls for a connected account | per account in 24 hours, 4,800 × the account's impressions | medium |
| Publishing | 50 or 100 posts in 24 hours, sources differ | low |
| Login token | about 60 days. With Instagram Login the app can renew it; with Facebook Login the user may have to sign in again | medium |
| Insights | up to 48 hours late | medium |

If the first line is right, limits aren't the obstacle: a Starter user with 8 watched accounts and 2 automatic scans a day makes about 16 calls a day. But the hourly limit is shared by the whole app, so one busy user can slow down others. As on X, accounts watched by several users would be read once and shared, if Meta's terms allow it.

## 7. Cost

- **API calls:** we know of no price per call (medium). On X Scout pays $0.005 per post read.
- **AI:** about the same per post as on X. Scoring measured $0.0050 to $0.0066 a post with low effort (`docs/cost-model.md`).

| A scan of 40 posts | X | Instagram, captions only |
|---|---:|---:|
| Reading | $0.20 | $0 |
| Scoring | $0.20 to $0.26 | $0.20 to $0.26, assumed the same |

- **Not included:** understanding images and video. Without it Scout misses much of what an Instagram post says; with it, scoring costs more. We have no measurement.
- **The real cost is work:** a second sign-in, App Review, separate rules for keeping data, and support for connecting a Page.

So Instagram may be cheaper to run than X, but that isn't what decides this.

## 8. If the owner decides to go ahead

What the repo already has, and what it doesn't:

- The scan accepts posts from any source as `NormalizedCandidatePost` (`services/post-sources/types.ts`), so an Instagram source fits there. But `FetchPostsInput` and its cursor use X types, and the scoring and reply prompts are written for X. They need Instagram versions and a new evaluation.
- The main tables for accounts, candidates, opportunities and leads have a `platform` column, but `platformEnum` in `db/schema.ts` has no `instagram`. Adding it is an additive migration; the rollback needs care, because Postgres can't simply drop an enum value.
- Shared posts and accounts (`x_posts`, `x_accounts`), sign-in, usage counting and compliance checks are written for X. Instagram needs its own.
- Links that open a reply with text (`lib/replies/xIntent.ts`) and length checks are X only.

Smallest useful order, each step behind a flag that is off:

1. **Captions in Content Studio.** No Meta access. Shows whether users want Instagram help at all.
2. **Own account, read only**, with Instagram Login: posts and insights in the weekly review. Probably the easiest App Review (low confidence).
3. **Watchlist** with Facebook Login: up to a few professional accounts, comments pasted by hand. Only if step 2 is used.

Steps 2 and 3 need the owner first: G1 (business details), a decision on Meta as a new outside service (G6 covers this kind of approval), a Meta app created by the owner, and a legal check of section 5.

**Stop** if Meta's terms don't allow sending other people's posts to an AI provider, or if App Review refuses the watchlist use.

## 9. What to confirm, and where

Not opened in this session. Most important first; paths may have moved.

1. Can posts read through Business Discovery be stored and sent to an AI provider? Meta Platform Terms (`developers.facebook.com/terms/`) and Developer Policies (`developers.facebook.com/devpolicy/`)
2. Is there still no way to comment on, or read comments under, other people's posts? `developers.facebook.com/docs/instagram-platform/comment-moderation`
3. Business Discovery: fields, account types, sign-in needed. `developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/business-discovery`
4. Hashtag search: limits, and whether the author is still left out. `.../instagram-api-with-facebook-login/hashtag-search`
5. Permission names and the two sign-ins. `developers.facebook.com/docs/instagram-platform/overview`
6. App Review and business verification. `developers.facebook.com/docs/instagram-platform/app-review`
7. Rate limits. `developers.facebook.com/docs/graph-api/overview/rate-limiting`
8. Publishing limit and insights. `.../instagram-platform/content-publishing` and `.../instagram-platform/insights`

If points 1 and 2 turn out differently, section 1 should be reconsidered. The others change effort, not the answer.
