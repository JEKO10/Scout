# Scout cost model

Day 72 audit, 2026-12-25. What each paid operation sends, what the code assumes it costs, and what should change.

Day 72 changed no limits, prices or models. On Day 87b (2026-12-27) the accepted proposals 3 to 5 of section 6 went into the code, and the numbers below follow it. The other proposals are not applied. Nothing here is deployed yet.

## 1. How to read the numbers

- **Measured**: from stored live evaluation runs (`evals/scoring`, November 2026) or production usage noted in the code. Samples are small.
- **Request bytes**: measured on Day 72 from the requests the code really builds, with synthetic data sized like a full account (Brain of about 9 KB, 100 own posts, posts of 240 characters). OpenAI and X were mocked.
- **Expected**: request bytes / 4 (about four characters a token) at the input price, plus expected output tokens at the output price. An estimate unless marked measured.
- **Reserved**: what the code holds against the user's month before sending. It counts one byte as one token and the whole output cap, so it is a true worst case.

To refresh the table: `npx tsx scripts/autopilot/guard.ts test-file tests/day72.test.ts` prints it.

**Prices were not re-checked in this audit** (web access was not available). They are the ones in the repo: OpenAI checked 2026-11-09, X checked 2026-11-19. `gpt-5.4-mini` and `gpt-5.4-nano` come from third-party price trackers (2026-11-12) and need checking on OpenAI's page before they are relied on.

| | Input / 1M | Cached input / 1M | Output / 1M |
|---|---:|---:|---:|
| gpt-5.5 | $5 | $0.50 | $30 |
| gpt-5.4-mini | $0.75 | $0.075 | $4.50 |

X: $0.005 per post read, $0.01 per user read.

## 2. AI operations

All use gpt-5.5 by default. "Planned" is the constant the code compares with the remaining budget before it starts.

| Operation | Request bytes | Output cap | Expected output tokens | Planned | Expected | Reserved |
|---|---:|---:|---|---:|---:|---:|
| Scoring, batch of 10 | 24,300 | 5,000 | 1,100 (estimate, checked against measured cost) | $0.100 | $0.063 | $0.272 |
| Reply, two drafts | 13,914 | 4,000 | 551 (measured maximum, n=2) | none | $0.034 | $0.190 |
| Reply, one draft (Home) | 13,568 | 4,000 | 350 (estimate) | none | $0.028 | $0.188 |
| Inbox edit | 3,803 | 1,200 | 250 (estimate) | $0.015 | $0.012 | $0.055 |
| Content ideas | 3,909 | 1,800 | 700 (estimate) | $0.025 | $0.026 | $0.074 |
| Suggested openings (Day 78, off) | 5,646 | 1,800 | 450 (estimate) | $0.025 | $0.021 | $0.082 |
| Reusing own writing (P2, off), longest English text allowed | 14,351 | 1,800 | 700 (estimate) | $0.025 | $0.039 | $0.126 |
| Video script (P3, off), 90 seconds from the longest English text allowed | 15,278 | 1,800 | 900 (estimate) | $0.025 | $0.046 | $0.130 |
| Content draft | 3,754 | 1,800 | 300 (estimate) | $0.025 | $0.014 | $0.073 |
| Content review | 3,456 | 1,800 | 600 (estimate) | $0.025 | $0.022 | $0.071 |
| Draft self-check | 4,077 | 1,800 | 400 (estimate) | $0.025 | $0.017 | $0.074 |
| Trend insight | 6,351 | 4,000 | 900 (estimate) | $0.035 | $0.035 | $0.152 |
| Growth strategy | 14,883 | 6,000 | 1,500 (estimate) | $0.070 | $0.064 | $0.254 |
| Lead checks, 5 posts | 8,187 | 6,000 | 2,500 (estimate) | $0.075 | $0.085 | $0.221 |
| Customer profile | 1,797 | 2,000 | 232 (measured, n=1) | none | $0.009 | $0.069 |
| Discovery search terms | 1,913 | 2,000 | 300 (estimate) | none | $0.011 | $0.070 |
| Scout Brain, 100 posts | 42,561 | 10,000 | 4,000 (estimate) | none | $0.173 | $0.513 |
| Scout Brain, cold start | 11,119 | 6,000 | 2,500 (estimate) | none | $0.089 | $0.236 |

Except for a scan, which sends one request per batch, every operation above is one request. The test checks that, and that each request has an output cap, a priced model and `store: false`. For scoring, the expected $0.063 is inside the measured range for 10 posts with low effort, $0.050 to $0.066.

Not in the table: the Brain evaluation (development only), automatic drafts of replies and posts (the one-draft reply and content draft requests, with low reasoning effort and smaller output caps of 1,200 and 600 tokens, so they reserve less) and lookups of accounts you compare with (off in the beta).

Earlier production measurements in `lib/billing/simulation.ts` agree with the estimates where both exist: a two-draft reply $0.028, a content draft $0.011, a review about $0.02, ideas about $0.024, a strategy $0.056.

### What doesn't match

1. **Writing estimates were too low; corrected on Day 87b.** `CONTENT_USD` went from $0.01 to $0.025 and `REVISION_USD` from $0.01 to $0.015. Of the calls that are on, only ideas are expected to cost more, by about a tenth of a cent. Two that are off can cost more: reusing a long text (P2, $0.039) and a video script from one (P3, $0.046). Started with 2.5 cents left, they would pass the writing budget by up to about 2 cents. The monthly cap holds either way, because the real worst case is reserved separately. The other side: the last 2.5 cents of a writing budget no longer start a Studio call.
2. **`INSIGHT_USD` was too low; corrected on Day 87b** from $0.02 to $0.035, the expected cost.
3. **`STRATEGY_USD` was too high; corrected on Day 87b** from $0.12 to $0.07 (measured $0.056). A plan is no longer refused with 7 to 12 cents of scoring budget left.
4. **`LEAD_CHECK_USD` is about right**: $0.015 per post planned, $0.017 expected. Its output is the least certain number here, because reasoning was never measured. Recalibrate from the first real usage.
5. **The default scoring estimate is conservative**: $0.010 per post, used only while an account has no scored run in the last 30 days. After its first scored run the account's own average replaces it. Measured with low reasoning effort: $0.0050 to $0.0066 (40 posts, 3 runs). Measured with the model's default effort: $0.0090 (160 posts). Effect: only the first scan, or one after 30 idle days, may score fewer posts than the account could afford.
6. **A Brain build reserved more than the economics code said; corrected on Day 87b.** `BRAIN_BUILD_WORST_USD` is $0.515 (43,000 input tokens), was $0.375. This is reporting only: a build from 100 posts of 240 characters still reserves $0.51. A Starter tester with less than that left can't rebuild, although the build costs about $0.17.

### Scoring reservations

A batch reserves $0.27 ($0.36 before Day 87b) and costs about $0.06, so roughly four times more is held than spent, for the seconds the call takes. Two batches run at once, so a scan holds up to $0.54 of a tester's $4. When less than two reservations is left, batches run one at a time; when less than one is left, batches get smaller (`affordableBatch`). Near the end of the month scans get slower and smaller before the money is really gone. When scoring leaves less than one page of X reads ($0.05), a scan of up to four posts keeps a smaller answer cap free instead, so it can still read (Day 87b); with more posts wanted there is no smaller cap to use, and such a scan reads nothing new. The page is priced as a watched account's. A discovery search of 10 posts can take up to $0.15 of the month (section 3), so near the end of a month it can still use up what was kept for scoring; the cap holds, and the posts wait. Point 2 of section 6 settles that.

Just over half of the reservation is the 5,000-token output cap. The largest measured output for a batch of 10 is 2,953 tokens (37 calls). A longer answer than the cap is cut off: it is paid for, saves nothing, and its posts are scored again in the next scan. If batches start failing with "No candidate judgments returned", raise `MAX_OUTPUT_TOKENS.scoring` (`lib/ai/limits.ts`).

### Failed requests

A request with an unknown outcome (timeout, dropped connection, 5xx) keeps its whole reservation. Since Day 87b the SDK tries a failed request once more instead of twice (`OPENAI_MAX_RETRIES`, `lib/ai/client.ts`). Together with the smaller cap, one scoring batch that fails every attempt holds up to $0.54; before it was $1.09. Automatic drafts don't retry at all.

Since Day 91 one attempt may take 80 seconds, and 140 for a Brain build, instead of the SDK's 10 minutes (`OPENAI_TIMEOUT_MS`, `OPENAI_BRAIN_TIMEOUT_MS`). A shorter wait has a cost: an answer that would have arrived later is given up, stays counted in full, and is asked for once more. Scoring took 15 to 35 seconds a call, so it has room. Nothing else was ever timed: check it on the first real calls (B1). Lead checks (off in the beta) and the weekly plan come first, because their answers may be the longest (6,000 tokens), then Brain builds. Raise the number if `openai_unavailable` alerts say `reason timeout` while OpenAI is up.

## 3. X reads

| Read | Shared between users | Price counted in the plan | Reserved |
|---|---|---|---|
| Watched account's posts | Yes: one fetch per 15 minutes, one cursor, each post paid once | 1 read per post, 2 for a quote | page × $0.005, × 2 with quotes |
| Discovery search | No, per topic | 1 read per post ($0.005) | page × $0.015 (post and author) |
| Handle lookup (adding an account) | Meant to be; see below | not in reads; in the monthly cap | $0.01 |
| Own posts and counts | No (the user's own account) | posts + 2 reads | same |

- **Watched accounts need no further caching.** The cursor is shared, so fetching again after 15 minutes returns, and bills, only new posts.
- **Handle lookups may not really be cached in production.** They use `"use cache"`, which by default keeps entries in one instance's memory. The bundled Next.js docs say those entries may not be reused between requests on serverless. So the same handle can cost $0.01 more than once: when two users add the same account on the same day, when someone removes an account and adds it again, or when someone checks their own handle again. This follows from the docs; it was not measured on Vercel. `"use cache: remote"` would fix it but typically adds platform fees.
- **A discovery search uses up to three times more of the monthly cap than its plan reads suggest.** Each search asks for authors, because Scout needs their handles. The code reserves and settles posts and authors against the user's $4 cap (a 10-post search: up to $0.15) but counts only the posts as plan reads ($0.05). That happens today whether or not X bills the authors, which is unverified; the X Developer Console shows it. If X bills them, the plan reads are too low. If it doesn't, the cap charges users for something Scout never paid.
- **Sharing searches between users isn't worth building now.** Two users share a result only with the same keywords, language and starting point, which is unlikely with a handful of testers.

## 4. What Day 72 added (both off)

**`SHARED_HANDLE_CACHE_ENABLED`**: X's answer to a handle lookup is kept in the database (`x_handle_cache`) for 24 hours and shared. A stored answer costs and reserves nothing. It holds public profile data only and never who asked. Rows are deleted hourly after 24 hours, and with the account's content on a removal request. Saves $0.01 per repeated lookup. A Starter user who fills 8 watchlist places saves $0.08 (2% of the $4 cap) only if all 8 accounts were already looked up that day, so usually much less. Needs the migration.

**`LIGHT_MODEL_ENABLED`** (model: `OPENAI_LIGHT_MODEL`, default `gpt-5.4-mini`): moves two steps whose result the user reviews and edits before anything uses it, discovery search terms and the customer profile. Expected cost drops by about 85%, from about $0.010 to $0.0016 a call. These calls are rare, so the saving is cents a month. Quality with the small model has not been tested.

## 5. Why scoring and writing stay on the main model

Scoring is the largest AI cost, so it is the tempting place to save. The live evaluation says no (160 posts; the last two columns are against 67 posts rated by a person):

| Strategy | Cost per post | Seconds per call | Good posts found | Precision |
|---|---:|---:|---:|---:|
| baseline (default effort) | $0.0090 | 34 | 67% | 69% |
| optimized (short output, low effort, batches of 15) | $0.0045 | 14 | 56% | 75% |
| hybrid (small model first) | $0.0022 | 9 | 23% | 67% |
| cheap (`gpt-5.4-mini`) | $0.0007 | 7 | 16% | 64% |

The small model misses most conversations worth joining, which is the product. Production's current setting, the baseline with low effort, was evaluated separately on Day 21, on 40 posts of which a person rated 20 as good:

| Effort | Cost of 40 posts, 3 runs | Seconds per call | Good posts found | Precision |
|---|---|---:|---|---|
| default | $0.434, $0.301, $0.397 (mean $0.377) | 27 to 35 | 10/20, 13/20, 11/19 | 56%, 68%, 65% |
| low | $0.264, $0.205, $0.199 (mean $0.223) | 15 to 16 | 11/20, 13/20, 12/20 | 69%, 68%, 67% |

Low effort was about 40% cheaper and twice as fast, so default costs about 70% more. Quality showed no consistent difference, but the sample is small: an earlier run with default effort and other batches found 18 of 20 good posts, at 58% precision. A run with one post per call (default effort, only 20 posts) found 7 of 12 at 78% precision, for $0.427; it isn't comparable with the table. The third default run scored 39 posts, not 40. So this shows no consistent benefit from default effort, not that there is none.

Writing has not been evaluated on a smaller model. That needs real calls (G3).

### Speed

- Scoring dominates a scan. With low effort a call took 15 to 16 seconds (measured with 8 posts a batch), so 40 posts in 4 batches, two at a time, take about 31 seconds, perhaps a little more with 10 posts a batch. With default effort (27 to 35 seconds a call), 55 to 70.
- Discovery searches run one after another, up to 3 on Starter and 5 on Pro. Running two at once would save a few seconds at most.
- The Brain is sent with every batch, before the posts, so OpenAI's automatic prompt caching can apply. How much it really saves is in `ai_usage.cachedInputTokens` once there is real usage.

## 6. Proposals for the owner

Ordered by value. Points 3 to 5 were applied on Day 87b; the others are not.

1. **Check `OPENAI_SCORING_REASONING_EFFORT` in Vercel.** The local environment overrides the code's `low` with `default`. If production does too, every scored post costs about 70% more (40 posts, 3 runs each) and scoring takes twice as long, with no consistent benefit in a small sample (section 5). Fix: remove the variable or set it to `low`.
2. **Check in the X console whether searches bill for authors.** Discovery already uses up a tester's $4 up to three times faster than the plan reads show, so one side needs fixing either way:
   - If X bills them: count a discovery post as 3 plan reads, or lower the number of topics.
   - If it doesn't: stop charging search authors in `lib/x/client.ts` (`xReadCeilingUsd` and `xReadCostUsd`). The plan reads are then right.
3. **(Applied) Lower the scoring output cap from 8,000 to 5,000 tokens.** Still 1.7 times the largest measured output. A batch reserves $0.27 instead of $0.36, so scans keep their full size longer. Risk: a longer answer is cut off, paid for and scored again.
4. **(Applied) Correct the planning estimates**: `CONTENT_USD` $0.025, `REVISION_USD` $0.015, `INSIGHT_USD` $0.035, `STRATEGY_USD` $0.07. More accurate refusals; the caps don't change.
5. **(Applied) Raise `BRAIN_INPUT_TOKENS` in the economics code** to about 43,000 so the worst case ($0.51) matches the real reservation. Reporting only.
6. **Try low reasoning effort for replies and Studio** in an evaluation with real calls (G3). Automatic drafts already use it; drafts written on a click use the model's default.
7. **Confirm the `gpt-5.4-mini` price** before turning on `LIGHT_MODEL_ENABLED`.
