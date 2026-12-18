import Link from "next/link";

import { EmptyState } from "@/components/EmptyState";
import { InfoHint, TitleWithHint } from "@/components/InfoHint";
import {
  type Competitor,
  FRESHNESS_LABEL,
  GAP_REQUIREMENTS,
  type Period,
  PRELIMINARY_TOPIC_NOTE,
  studioHref,
  TOP_SORT_LABEL,
  TOP_SORTS,
  topPosts,
  type TopSort,
} from "@/lib/competitors/analysis";
import { FORMAT_LABEL, FORMAT_RULE } from "@/lib/competitors/formats";
import {
  AUDIOVISUAL_NOTE,
  COMPARABILITY_NOTE,
  evidenceText,
  FIT_LABEL,
  HOOK_LABEL,
  HOOK_RULE,
  patternFit,
  patternGuidance,
  PATTERNS,
  readingCoverage,
  readingCoverageText,
  SAMPLE_NOTE,
  STRENGTH_LABEL,
} from "@/lib/content/patterns";
import { formatRelative } from "@/lib/format";
import { PEER_MIN_POSTS } from "@/lib/strategy/types";
import { LIFECYCLE_LABEL } from "@/lib/trends/lifecycle";
import type { CompetitorIntelligence } from "@/services/competitors/intelligence";
import type { ContentPatterns } from "@/services/content/patterns";

// Day 51: the Competitor Intelligence page body. Renders stored data only;
// sorting and filtering are links (no client code, no requests).

const fmtDate = (date: Date) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(date);
const fmtPeriod = (p: Period) => (p ? `${fmtDate(p.first)}–${fmtDate(p.last)} (${p.days} ${p.days === 1 ? "day" : "days"})` : "no posts yet");
const pct = (share: number) => `${Math.round(share * 100)}%`;
const num = (value: number | null) => (value === null ? "–" : value.toLocaleString("en-US"));

export function CompetitorIntelligenceView({
  data,
  patterns,
  sort,
  focus,
  now,
}: {
  data: CompetitorIntelligence;
  /** Day 60: hooks and formats with evidence strength and personal fit */
  patterns: ContentPatterns;
  sort: TopSort;
  /** One of the user's own tracked accounts, to filter top posts */
  focus: Competitor | undefined;
  now: Date;
}) {
  const pool = focus ? data.posts.filter((p) => p.peerId === focus.id) : data.posts;
  const top = topPosts(pool, sort, now);
  // Day 62.5: how many of the compared numbers have a recorded read time
  const readings = readingCoverageText(readingCoverage(patterns.posts));
  const query = (next: { sort?: TopSort; peer?: string | null }) => {
    const search = new URLSearchParams();
    const s = next.sort ?? sort;
    const p = next.peer === undefined ? focus?.id : next.peer;
    if (s !== "engagement") search.set("sort", s);
    if (p) search.set("peer", p);
    const text = search.toString();
    return `/competitors${text ? `?${text}` : ""}#top-posts`;
  };

  return (
    <main className="workspace shell enter-content ci-page">
      <section className="workspace-heading">
        <div>
          <TitleWithHint
            title="Competitor Intelligence"
            hint={
              <>
                Built from posts Scout already read from the accounts you track (your scans, and peer refreshes where enabled). Opening this
                page reads nothing from X and uses no AI. Only public likes, replies and reposts are used: Scout doesn&apos;t see other
                accounts&apos; impressions, reach or follower growth.
              </>
            }
          />
          <p className="lede">What the accounts you track discuss, what appears to work for them, and where you could differentiate.</p>
        </div>
      </section>

      {data.competitors.length === 0 ? (
        <EmptyState
          title="No competitors tracked yet."
          description="Add the accounts you'd like to learn from in Growth Strategy. Scout analyzes the posts your scans already read from them; add them to your watchlist so scans read their posts."
          action={{ href: "/strategy#peers-title", label: "Add accounts to compare" }}
        />
      ) : (
        <>
          <section className="ci-summary" aria-label="Data used">
            <p>
              <strong>{data.posts.length}</strong> posts from <strong>{data.competitors.length}</strong>{" "}
              {data.competitors.length === 1 ? "account" : "accounts"} · {fmtPeriod(data.period)}
            </p>
            <p className="memory-note">
              Stored observations, not live activity. Posts stay countable for 90 days; their text is kept 14 days, so older posts show
              numbers only{data.textlessPosts ? ` (${data.textlessPosts} here)` : ""}.{" "}
              {data.refreshEnabled ? "You can refresh an account once a week in Growth Strategy." : "Reading accounts directly from X isn't enabled; your scans keep this up to date."}
            </p>
            {data.posts.length < 30 && data.posts.length > 0 && (
              <p className="ci-preliminary">Preliminary: under 30 posts in total, so every finding here is an early signal.</p>
            )}
            <nav className="ci-jump" aria-label="Sections">
              <a href="#actions">Recommended actions ({data.recommendations.length})</a>
              <a href="#discuss">What your peers discuss</a>
              <a href="#works">What appears to work</a>
              <a href="#differentiate">Where you could differentiate ({data.gaps.length})</a>
              <a href="#top-posts">Top posts</a>
            </nav>
          </section>

          <section className="dash-card" id="actions" aria-labelledby="actions-title">
            <div className="dash-card-head">
              <h2 id="actions-title">Recommended actions</h2>
              <InfoHint label="How these are chosen">
                Each action comes from observed posts or topics, ranked by evidence and by your own preferences (what you said first, then
                what Scout learned, when personalization is on). Topics you chose to avoid are left out, and a structure is only suggested
                when it isn&apos;t against your style. Facts are what Scout observed; Scout&apos;s read is its interpretation. Nothing here
                promises followers or engagement, and nothing is posted for you.
              </InfoHint>
            </div>
            {data.recommendations.length === 0 ? (
              <p className="memory-note">
                No action is well supported yet. Scout needs more posts from your tracked accounts that mention your topics: keep them on
                your watchlist and check back after a few scans.
              </p>
            ) : (
              <>
                <p className="memory-note">
                  {COMPARABILITY_NOTE}
                  {readings && ` ${readings}`}
                </p>
                <ol className="ci-actions">
                  {data.recommendations.map((rec) => (
                    <li key={rec.id} className="ci-action">
                      <h3>
                        {rec.action}
                        {rec.preliminary && <span className="strategy-pill">Preliminary</span>}
                      </h3>
                      <p>
                        <strong>Facts:</strong> {rec.evidence}
                      </p>
                      <p className="memory-note">
                        <strong>Scout&apos;s read:</strong> {rec.why}
                      </p>
                      {rec.relevance && (
                        <p className="memory-note">
                          <strong>Why it fits you:</strong> {rec.relevance}
                        </p>
                      )}
                      <div className="ci-next-row">
                        <Link href={rec.nextStep.href} className="secondary-button ci-next">
                          {rec.nextStep.label}
                        </Link>
                        {rec.related && (
                          <Link href={rec.related.href} className="text-link">
                            {rec.related.label} →
                          </Link>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              </>
            )}
          </section>

          <section className="dash-card" id="discuss" aria-labelledby="discuss-title">
            <div className="dash-card-head">
              <h2 id="discuss-title">What your peers discuss</h2>
              <InfoHint label="How topics are found">
                The topics on your Scout Brain, found in the accounts&apos; posts by keyword rules (no AI). Frequency, momentum and
                performance are separate: &ldquo;more often&rdquo; compares the earlier and later half of the observed period among the
                accounts you track (it isn&apos;t a trend across X), and performance compares each account only with its own posts read at
                a similar age. A linked trend comes from your own scans, with its lifecycle.
              </InfoHint>
            </div>
            <p className="memory-note">
              {data.topicCoverage.tagged} of {data.topicCoverage.total} posts mention one of your topics; the rest are about other things
              or couldn&apos;t be matched, so this isn&apos;t everything these accounts discuss.
            </p>
            {data.topics.length === 0 ? (
              <p className="memory-note">None of your Scout Brain topics appear in the analyzed posts yet.</p>
            ) : (
              <ul className="ci-patterns">
                {data.topics.map((topic) => (
                  <li key={topic.topic} className="ci-pattern" data-avoided={topic.avoided || undefined}>
                    <div className="ci-bar-row">
                      <strong>{topic.topic}</strong>
                      <span>
                        {topic.posts} posts · {pct(topic.share)} · {topic.accounts} {topic.accounts === 1 ? "account" : "accounts"} · last seen{" "}
                        {fmtDate(topic.lastPostAt)}
                      </span>
                    </div>
                    <div className="ci-bar" aria-hidden="true">
                      <span style={{ width: pct(topic.share) }} />
                    </div>
                    <p className="memory-note">
                      <strong>Momentum:</strong>{" "}
                      {topic.direction === "more"
                        ? "appearing more frequently among the accounts you track."
                        : topic.direction === "less"
                          ? "appearing less frequently among the accounts you track."
                          : topic.direction === "steady"
                            ? "about as frequent as earlier in the period."
                            : "too little data to compare the two halves of the period."}
                      {topic.preliminary && ` (${PRELIMINARY_TOPIC_NOTE})`}
                    </p>
                    <p className="memory-note">
                      <strong>Performance:</strong>{" "}
                      {topic.evidence ? (
                        <>
                          <span className="strategy-pill">{STRENGTH_LABEL[topic.evidence.strength]}</span>{" "}
                          {evidenceText({ ...topic.evidence, scope: "tracked_accounts" })}
                        </>
                      ) : (
                        "not compared."
                      )}
                    </p>
                    {topic.trend && (
                      <p className="memory-note">
                        <strong>In your scans:</strong>{" "}
                        <Link href={`/trends/${topic.trend.id}`} className="text-link">
                          {topic.trend.label}
                        </Link>{" "}
                        · {LIFECYCLE_LABEL[topic.trend.lifecycle]}
                        {!topic.trend.promotable && " (Scout doesn't put it forward on its own)"}
                      </p>
                    )}
                    {topic.personalReason && <p className="memory-note">{topic.personalReason}</p>}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="dash-card" id="works" aria-labelledby="patterns-title">
            <div className="dash-card-head">
              <h2 id="patterns-title">What appears to work: formats</h2>
              <InfoHint label="How formats are recognized">
                <ul className="strategy-list">
                  {Object.entries(FORMAT_RULE).map(([format, rule]) => (
                    <li key={format}>
                      <strong>{FORMAT_LABEL[format as keyof typeof FORMAT_LABEL]}:</strong> {rule}
                    </li>
                  ))}
                  <li>Media isn&apos;t available to Scout for these posts, so it isn&apos;t a format here. Many posts match no format.</li>
                </ul>
              </InfoHint>
            </div>
            {data.patterns.length === 0 ? (
              <p className="memory-note">No format markers found yet in the posts Scout has text for.</p>
            ) : (
              <>
                <p className="memory-note">
                  {COMPARABILITY_NOTE}
                  {readings && ` ${readings}`}
                </p>
                <ul className="ci-patterns">
                  {data.patterns.map((pattern) => (
                    <li key={pattern.format} className="ci-pattern">
                      <div className="ci-bar-row">
                        <strong>{FORMAT_LABEL[pattern.format]}</strong>
                        <span>
                          {pattern.posts} posts · {pct(pattern.share)}
                        </span>
                      </div>
                      <div className="ci-bar" aria-hidden="true">
                        <span style={{ width: pct(pattern.share) }} />
                      </div>
                      {pattern.evidence ? (
                        <p className="memory-note">
                          <span className="strategy-pill">{STRENGTH_LABEL[pattern.evidence.strength]}</span>{" "}
                          {evidenceText({ ...pattern.evidence, scope: "tracked_accounts" })}
                          {pattern.accountsHigher.length > 0 && ` Above the usual post at ${pattern.accountsHigher.map((h) => `@${h}`).join(", ")}.`}
                          {pattern.accountsLower.length > 0 && ` Below it at ${pattern.accountsLower.map((h) => `@${h}`).join(", ")}.`}
                        </p>
                      ) : (
                        <p className="memory-note">
                          Not compared: X&apos;s thread information isn&apos;t stored, so a thread is only what the author called one.
                        </p>
                      )}
                      <p className="memory-note">
                        Descriptive only: median public engagement {num(pattern.medianEngagement)} vs {num(pattern.otherMedianEngagement)} for
                        other posts, all accounts and reading ages together (not a comparison).
                        {pattern.preliminary && " Preliminary: small sample."}
                      </p>
                      {pattern.examples.length > 0 && (
                        <details className="more-list">
                          <summary>Examples ({pattern.examples.length})</summary>
                          <ul className="ci-examples">
                            {pattern.examples.map((post) => (
                              <li key={post.platformPostId}>
                                <span>
                                  @{post.handle}: {post.text}
                                </span>{" "}
                                <a href={post.url} className="text-link" target="_blank" rel="noopener noreferrer">
                                  Open on X
                                </a>
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>

          <section className="dash-card" id="hooks" aria-labelledby="hooks-title">
            <div className="dash-card-head">
              <h2 id="hooks-title">What appears to work: opening hooks</h2>
              <InfoHint label="How hooks are recognized">
                <ul className="strategy-list">
                  {Object.entries(HOOK_RULE).map(([hook, rule]) => (
                    <li key={hook}>
                      <strong>{HOOK_LABEL[hook as keyof typeof HOOK_LABEL]}:</strong> {rule}
                    </li>
                  ))}
                  <li>
                    Only the first sentence counts, and only English posts are classified: posts in other languages stay unclassified rather than guessed. Posts
                    whose text is gone (older than Scout keeps it, or removed on X) have no hook. Each post is compared with the same account&apos;s other posts
                    ({PATTERNS.baselinePosts}+ of them, last {PATTERNS.windowDays} days), using only engagement Scout read at least {PATTERNS.matureHours} hours
                    after posting; a reading taken earlier, or at an unknown time, is counted but not compared.
                    A supported pattern needs {PATTERNS.supportedPosts}+ comparable posts from {PATTERNS.supportedAuthors}+ accounts, no single account behind most of
                    it, and most accounts pointing the same way.
                  </li>
                  <li>{AUDIOVISUAL_NOTE}</li>
                </ul>
              </InfoHint>
            </div>
            {(() => {
              const hooks = patterns.observed.filter((e) => e.dimension === "hook");
              // The same rule as everywhere else: enough evidence, above usual, fits, never clickbait
              const recommended = new Set(patternGuidance(patterns.observed, patterns.ctx, Infinity).map((g) => g.key));
              if (hooks.length === 0) {
                return (
                  <p className="memory-note">
                    No recognizable openings yet in the {patterns.sample.withText} posts Scout still has text for. Most posts are plain statements, and that&apos;s fine.
                  </p>
                );
              }
              return (
                <>
                  <ul className="ci-patterns">
                    {hooks.map((evidence) => {
                      const fit = patternFit(evidence.key, patterns.ctx);
                      const own = patterns.own.find((e) => e.key === evidence.key && e.strength !== "insufficient");
                      return (
                        <li key={evidence.key} className="ci-pattern">
                          <div className="ci-bar-row">
                            <strong>{evidence.label}</strong>
                            <span>
                              {evidence.posts} posts · {evidence.authors} {evidence.authors === 1 ? "account" : "accounts"} · {pct(evidence.share)}
                            </span>
                          </div>
                          <div className="ci-bar" aria-hidden="true">
                            <span style={{ width: pct(evidence.share) }} />
                          </div>
                          <p className="memory-note">
                            <span className="strategy-pill">{STRENGTH_LABEL[evidence.strength]}</span> {evidenceText(evidence)}
                            {evidence.dominantAuthor && ` Mostly @${evidence.dominantAuthor}'s posts.`}
                          </p>
                          <p className="memory-note">
                            <strong>Scout&apos;s read:</strong> {FIT_LABEL[fit.level]}. {fit.reasons.join(" ")}
                            {own && ` Your own posts: ${evidenceText(own)}`}
                          </p>
                          {recommended.has(evidence.key) && (
                            <Link href={`/studio?pattern=${encodeURIComponent(evidence.key)}`} className="text-link">
                              Prepare a post with this structure →
                            </Link>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  <p className="memory-note">{SAMPLE_NOTE}</p>
                </>
              );
            })()}
          </section>

          <section className="dash-card" id="differentiate" aria-labelledby="gaps-title">
            <div className="dash-card-head">
              <h2 id="gaps-title">Where you could differentiate</h2>
              <InfoHint label="What counts as a gap">
                {GAP_REQUIREMENTS} &ldquo;Less represented&rdquo; is about the accounts you track only: it doesn&apos;t prove nobody covers
                it. Scout doesn&apos;t guess other accounts&apos; strategies.
              </InfoHint>
            </div>
            <p className="memory-note">
              Measured only on posts from the accounts you track whose text Scout still holds (about the last 14 days), so a small or
              uneven sample can hide or miss a gap.
            </p>
            {data.owned.length > 0 && (
              <>
                <h3 className="ci-subhead">Already your ground</h3>
                <ul className="ci-gaps">
                  {data.owned.map((topic) => (
                    <li key={topic.topic}>
                      <strong>{topic.topic}</strong>
                      <p className="memory-note">
                        <strong>Facts:</strong> {topic.evidence}
                      </p>
                      <p className="memory-note">
                        <strong>Scout&apos;s read:</strong> you cover what the accounts you track rarely do; keep building on it.
                      </p>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {data.gapsInsufficient ? (
              <p className="memory-note">{data.gapsInsufficient}</p>
            ) : data.gaps.length === 0 ? (
              <p className="memory-note">
                No well-supported gaps: your topics either appear often in these accounts&apos; posts, or Scout has no evidence yet that your
                audience cares about them.
              </p>
            ) : (
              <>
                <h3 className="ci-subhead">Possible gaps</h3>
                <ul className="ci-gaps">
                  {data.gaps.map((gap) => (
                    <li key={gap.topic}>
                      <strong>{gap.topic}</strong> <span className="strategy-pill">Less represented in the accounts you track</span>
                      <p className="memory-note">
                        <strong>Facts:</strong> {gap.evidence}
                      </p>
                      <p className="memory-note">
                        <strong>Why it fits you:</strong> {gap.suitability}.{gap.personalReason && ` ${gap.personalReason}`}
                      </p>
                      <div className="ci-next-row">
                        <Link href={studioHref(gap.topic)} className="text-link">
                          Create an original post on this topic →
                        </Link>
                        {gap.trend && (
                          <Link href={`/trends/${gap.trend.id}`} className="text-link">
                            Trend: {gap.trend.label} →
                          </Link>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {data.gapsRejected.length > 0 && (
              <details className="more-list">
                <summary>Rare here, but not counted as gaps ({data.gapsRejected.length})</summary>
                <ul className="ci-examples">
                  {data.gapsRejected.map((r) => (
                    <li key={r.topic}>
                      <strong>{r.topic}:</strong> {r.reason}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>

          <section className="dash-card" aria-labelledby="overview-title">
            <div className="dash-card-head">
              <h2 id="overview-title">Competitor overview</h2>
            </div>
            <ul className="ci-competitors">
              {data.competitors.map((c) => (
                <li key={c.competitor.id} className="ci-competitor" data-freshness={c.freshness}>
                  <div className="ci-competitor-head">
                    <div>
                      <strong>{c.competitor.displayName ?? `@${c.competitor.handle}`}</strong>{" "}
                      <a href={`https://x.com/${c.competitor.handle}`} className="text-link" target="_blank" rel="noopener noreferrer">
                        @{c.competitor.handle}
                      </a>
                    </div>
                    <span className="strategy-pill" data-freshness={c.freshness}>
                      {FRESHNESS_LABEL[c.freshness]}
                    </span>
                  </div>
                  <p className="memory-note">
                    {c.postsAnalyzed} {c.postsAnalyzed === 1 ? "post" : "posts"} analyzed · {fmtPeriod(c.period)}
                    {c.lastRecordedAt && ` · last new data ${formatRelative(c.lastRecordedAt)}`}
                    {c.competitor.followers !== null && ` · ${c.competitor.followers.toLocaleString("en-US")} followers when added (${fmtDate(c.competitor.lookedUpAt)})`}
                  </p>
                  {c.postsAnalyzed < PEER_MIN_POSTS ? (
                    <p className="memory-note">Scout needs {PEER_MIN_POSTS}+ posts from this account before describing it.</p>
                  ) : (
                    <dl className="ci-facts">
                      <div>
                        <dt>Median per post</dt>
                        <dd>
                          {num(c.medians.likes)} likes · {num(c.medians.replies)} replies · {num(c.medians.reposts)} reposts
                        </dd>
                      </div>
                      <div>
                        <dt>Your topics they mention</dt>
                        <dd>{c.topTopics.length ? c.topTopics.map((t) => `${t.topic} (${t.posts})`).join(", ") : "None of your topics so far"}</dd>
                      </div>
                      <div>
                        <dt>Formats</dt>
                        <dd>
                          {c.formatMix.length
                            ? c.formatMix.map((f) => `${FORMAT_LABEL[f.format]} ${pct(f.share)}`).join(" · ")
                            : c.formatsKnown
                              ? "No clear format markers"
                              : "Unknown (older posts without text)"}
                        </dd>
                      </div>
                    </dl>
                  )}
                  <Link href={query({ peer: c.competitor.id })} className="text-link">
                    Their top posts →
                  </Link>
                </li>
              ))}
            </ul>
          </section>

          <section className="dash-card" id="top-posts" aria-labelledby="top-title">
            <div className="dash-card-head">
              <h2 id="top-title">Top-performing posts{focus ? ` · @${focus.handle}` : ""}</h2>
              <InfoHint label="About these numbers">
                Public likes, replies and reposts at the time Scout read the post; &ldquo;public engagement&rdquo; adds the three and is
                shown only when all are known. It isn&apos;t reach or impressions. Larger accounts get more of everything, older posts have
                had longer to collect it, and a high number doesn&apos;t show why a post did well.
              </InfoHint>
            </div>
            <nav className="ci-tabs" aria-label="Sort posts by">
              {TOP_SORTS.map((option) => (
                <Link key={option} href={query({ sort: option })} aria-current={option === sort ? "page" : undefined} className="ci-tab">
                  {TOP_SORT_LABEL[option]}
                </Link>
              ))}
              {focus && (
                <Link href={query({ peer: null })} className="ci-tab">
                  All accounts ✕
                </Link>
              )}
            </nav>
            <p className="memory-note">
              Larger accounts collect more of everything, so open one account&apos;s top posts to compare like with like. Posts span{" "}
              {fmtPeriod(data.period)}; older ones have had longer to collect engagement.
            </p>
            {top.length === 0 ? (
              <p className="memory-note">No posts with this number yet.</p>
            ) : (
              <ol className="ci-posts">
                {top.map((post) => (
                  <li key={`${post.peerId}:${post.platformPostId}`} className="ci-post">
                    <p className="ci-post-meta">
                      <strong>@{post.handle}</strong> · {fmtDate(post.postedAt)}
                      {post.stillGrowing && <span className="strategy-pill">Under 48h: still collecting</span>}
                    </p>
                    {post.text ? <p className="ci-post-text">{post.text}</p> : <p className="memory-note">Text no longer stored (older than 14 days). Numbers only.</p>}
                    <p className="ci-post-metrics">
                      {num(post.likes)} likes · {num(post.replies)} replies · {num(post.reposts)} reposts
                      {post.engagement !== null && ` · ${post.engagement.toLocaleString("en-US")} public engagement`}
                      {post.topics.length > 0 && ` · ${post.topics.join(", ")}`}
                      {post.formats?.length ? ` · ${post.formats.map((f) => FORMAT_LABEL[f]).join(", ")}` : ""}
                    </p>
                    <a href={post.url} className="text-link" target="_blank" rel="noopener noreferrer">
                      Open on X
                    </a>
                  </li>
                ))}
              </ol>
            )}
          </section>

        </>
      )}
    </main>
  );
}
