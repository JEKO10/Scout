# Scout Roadmap (autopilot)

Goal: paying users who come back daily, then public launch. Not feature count.
"Day XX" labels are work units, not calendar days. Autopilot may finish several in one night.

Status: `[ ]` todo · `[~]` partial · `[x]` done · `[-]` dropped (with reason)

---

## Owner gates (only the owner ticks these)

- [ ] **G1 Owner info**: answers to Day 66 questions 1–11 (legal data, X Batch Compliance and Lead Scout policy, Vercel/Neon/OpenAI/X console checks, Neon Auth dev branch). Write answers in STATE.md "Owner notes" (never secrets).
- [ ] **G2 Production deploy** authorized (Day 66 phases 6–7, done with the owner present, not by autopilot)
- [ ] **G3 Real API spend** approved for internal testing and evals. Max budget: $____
- [ ] **G4 First 2–3 beta testers** approved and invited (owner action)
- [ ] **G5 Paddle Live** approved
- [ ] **G6 New external service** approved (email provider, uptime monitor). Which: ____
- [ ] **G7 Public launch** approved

---

## Track A: Private beta readiness

- [x] **Day 66b: Beta blockers** (split into 66b1–66b3; all done 2026-12-25)
  - [x] **Day 66b1:** Lead Scout disabled for beta accounts, including indirect paths (Daily Mission "Convert", Autopilot, Scout Team, automations, scheduler), with regression tests
  - [x] **Day 66b2:** OpenAI reservation accounting, safe version: release the reservation (or charge actual reported cost) **only when it is certain nothing was billed**, e.g. the request never reached OpenAI or OpenAI rejected it before processing. On uncertain outcomes (timeout, dropped connection, unknown status) keep the reservation, as Day 47.1 intends, so spending can never exceed limits. Make the distinction explicit in code and cover each case with tests. Report how often uncertain outcomes could eat a tester's $4 cap and propose (do not apply) mitigations.
  - [x] **Day 66b3:** Local autosave for drafts and text editing; drafts never in analytics or logs. Home card long-word wrapping verified (or noted as needing owner browser check)
- [ ] **Day 66c: Legal pages final text** · needs G1
  - Fill placeholders from owner answers; keep "needs lawyer review" note where the owner asked for it
  - A15 (accepted 2026-12-27): "AI processing" in the Privacy Policy must say that the weekly plan (`/strategy`) sends OpenAI account numbers too: follower count, views and engagement rate, the accounts watched in Scout and, with X connected, profile and link clicks, which X shows only to the account's owner
  - After Day 90, "Retention and deletion" can say more: the shared cache of posts goes after 30 days at the latest (the two exceptions no longer keep it longer), and deleting an account deletes the beta access request with the same verified email
- [ ] **Day 66d: Real Neon Auth verification on the dev branch** · needs G1
  - User creation, email confirmation, sign-in, auth deletion on account delete, using the file path the owner provides (never print its contents)

Day 66 phases 7–10 (production deploy, internal real-world testing, inviting testers) are owner-run sessions under G2–G4.

## Track B: First value and conversion (no gates)

- [x] **Day 67: Billing readiness in sandbox** (done 2026-12-25; real sandbox checkout and founding price: owner)
  - Founding plan defined in config (price set by owner; placeholder until then)
  - Sandbox checkout, webhook idempotency, entitlement mapping, upgrade from beta grant to paid plan, cancellation and expiry
  - Paddle Live stays off (G5). Tests for all webhook paths.
- [x] **Day 68: Onboarding to first value** (done 2026-12-25; browser check: owner)
  - Guided first run with a checklist (Brain → watchlist → first scan → first approved reply)
  - Clearly labeled sample mission from synthetic data, shown before the first real scan
  - Helpful empty states everywhere in the core flow
  - Track time to first useful recommendation
- [x] **Day 69: Content Quality Gate** (done 2026-12-25; browser check: owner)
  - Deterministic checks on every draft: X length limits, banned AI-isms list, repetition, duplicate of recent drafts, unsupported claims flagged
  - Optional structured AI self-check behind a flag (off; mocked in tests)
  - Fixtures and unit tests
- [x] **Day 70: Voice and style learning from decisions** (done 2026-12-25; effect with a real model unverified: G3)
  - Learn from approve, edit and decline: edits become stored style preferences (minimal data, no raw third-party text kept longer than retention rules allow)
  - Offline eval harness with local fixtures. Real-model eval runs only under G3.
- [x] **Day 71: Approval Inbox speed** (done 2026-12-25; browser check, also at 375px: owner)
  - Keyboard shortcuts, batch approve/decline, undo
  - "Open reply on X" via web intent link so the user posts manually; no API posting
  - Mobile at 375px
- [x] **Day 72: API cost and performance audit** (done 2026-12-25; prices not re-checked online; proposals in docs/cost-model.md wait for the owner)
  - Compare per-operation estimates in code with actual request shapes (tokens, calls), including `LEAD_CHECK_USD` and scoring reservations
  - Caching of shared X data, cheaper model routing for low-risk steps behind a flag
  - Write `docs/cost-model.md`. Do not change limits, prices or models in production config; propose changes to the owner.
- [x] **Day 73: Weekly Growth Review** (done 2026-12-25; browser check, also at 375px: owner; no email is sent until G6)
  - In-app weekly summary: actions approved, replies copied/opened, available engagement, next week's focus
  - Email-ready template and a provider interface with no provider active (G6 to activate)
- [x] **Day 74: Activation and retention analytics** (done 2026-12-25; browser check, also at 375px: owner)
  - D1/D3/D7 cohorts, activation funnel and top blockers in the internal beta overview
  - Privacy-minimal, internal only
- [x] **Day 75: Landing and pricing rewrite** (done 2026-12-25; owner: headline decision before deploy, founding section, browser check also at 375px)
  - Lead with one outcome: "Every morning, the X conversations worth joining, with replies already written in your voice."
  - Founding offer section, FAQ, waitlist. No fabricated testimonials, numbers or logos (clearly marked placeholders only).
- [x] **Day 76: Security and production QA (local)** (done 2026-12-25; owner: run the secret scan and `npm audit`, patch `app/auth/[path]/page.tsx`, browser check before enforcing CSP)
  - Authorization tests across every route handler and server action, rate limits, security headers and CSP
  - Report-only scan for committed secrets; list direct dependencies and versions so the owner can run `npm audit` (needs network, owner task)
- [x] **Day 77: Public launch readiness (flags off)** (done 2026-12-26; owner: Terms and Privacy still say invitation-only, browser check of the open state also at 375px)
  - Self-serve registration path behind `NEXT_PUBLIC_REGISTRATION_OPEN`
  - Instagram waitlist button with click tracking (demand signal)
  - `docs/launch-checklist.md`
- [x] **Day 78: Trend-to-Content and Hook Generator** (flag off; done 2026-12-26; browser check, also at 375px: owner; quality with a real model unverified: G3)
  - Reuse existing Trend Intelligence; only data allowed during beta (no historical aggregates while `TREND_HISTORY_ENABLED` is off)

## Parking lot (only when Track A/B items are done or blocked)

Local only, behind flags that are off, no external API calls.

- [~] **P1: Instagram feasibility research** (docs only; written 2026-12-26, recommendation: don't build now; Meta facts not checked online, waits for web access or the owner, don't pick again until then): Graph API permissions, App Review, what is accessible for own vs others' accounts, rate limits, cost. Recommendation in `docs/research/instagram.md`. No Meta app creation, no code calling Meta.
- [x] **P2: Content Repurposing** prototype (flag off; done 2026-12-26; browser check, also at 375px, and a privacy sentence before turning it on: owner; quality with a real model unverified: G3)
- [x] **P3: Video Script and Storyboard Studio** prototype (flag off; done 2026-12-26; words only, nothing stored; browser check, also at 375px, and a privacy sentence before turning it on: owner; quality with a real model unverified: G3)
- [x] **P4: Multi-agent coordination** design doc only (`docs/research/multi-agent.md`; done 2026-12-26, recommendation: keep coordination in code, no free-form agents), including cost impact. Implementation needs owner approval: steps A, B and C in the document.

## Track C: Pre-beta hardening and owner prep (added 2026-12-26 by the owner)

No new product features. Same hard rules. If a part needs a dynamic route (`[` `]` in the path, which the guard can't commit yet), skip that part and list it for the owner.

- [x] **Day 79: Leftovers sweep** (done 2026-12-26; browser check, also at 375px: owner)
  - Go through the "Rizici i ograničenja" and unfixed reviewer P2/P3 notes in every report from day-66b1 to day-p4. Fix each one that is code-fixable without an owner decision (e.g. Day 67 /pricing leftovers for paused and expired accounts, Day 66b1 help texts that still advertise Lead Scout while it is off, visibleBrief keeping a step that names a deleted trend, RepurposeContent missing unstable_rethrow).
  - Report a table: item, source report, fixed / skipped (why).
- [x] **Day 80: Test suite hardening**
  - Find tests that take "the first row" without an order, depend on the real clock, or share rows between files (the Day 62.5.1 and day65 failure types) and fix them.
  - Add behaviour tests for gated actions that only have service-level tests (e.g. startLeadReplyAction, leadOpenedAction).
  - Run the full suite three times in a row; report any flaky test.
- [x] **Day 81: Release candidate prep** (done 2026-12-26; nothing merged or deployed; owner: check Vercel Preview's database, confirm the flag recommendations)
  - Update `docs/release-runbook.md` for everything added since Day 66: every new migration, env variable and flag, in deploy order.
  - Make sure `scripts/ops/check-deploy-config.ts` knows every new flag and its required beta value (edit only, do not run against production).
  - Write `docs/flags.md`: one table of every feature flag, default, what it does, whether a click costs money, recommended state for the first 2–3 testers.
  - Write `docs/merge-plan.md`: what merging `autopilot` into `master` brings (commits, migrations, flags), risks, and the exact owner steps. Do not merge.
- [x] **Day 82: Owner decision pack** (done 2026-12-26; owner: answer in STATE.md "Owner notes", see `docs/owner-decisions.md`)
  - Write `docs/owner-decisions.md`: every open question from STATE.md "Waiting on owner" and the reports, grouped by deadline (before deploy, before first testers, before public launch, later). For each: one-line question, recommended answer with a one-line reason, what happens by default if the owner says nothing. Short enough to finish in 20 minutes.
  - Then shorten STATE.md "Waiting on owner" to a pointer to that document plus the top 5 items.

## Track D: Owner time savers (added 2026-12-26 by the owner)

No new product features, no flags turned on, same hard rules. These make the owner's browser review, beta launch and build-in-public videos faster.

- [x] **Day 83: QA and demo data kit** (done 2026-12-26; never run against the real scout_qa: owner, by docs/qa-session.md, needs AP8)
  - `scripts/qa/seed-demo.ts`: fills the local `scout_qa` database (refuses any other target, same checks as the guard) with one or two realistic synthetic accounts: Brain, watchlist, opportunities, drafts in several states, a week of activity, trends, billing on a beta grant. Invented handles and text only; no real people, no real X content.
  - Deterministic (same data every run), idempotent (re-run replaces only its own rows), with a `--reset` option.
  - Tests that the seed refuses non-local targets and creates the expected rows (run against scout_test via the test suite).
  - `docs/qa-session.md`: a step-by-step browser review script for the owner: how to start the dev server on scout_qa with real OpenAI and X calls off, which flags to turn on in which order, the URLs to open at desktop and 375px, what to look for on each screen, and where each check maps to a question in docs/owner-decisions.md. Target: the whole review in under 90 minutes.
- [x] **Day 84: Beta tester kit** (docs only; done 2026-12-26; owner: fill in the brackets, try a tester's first sign-in, BP4)
  - `docs/beta/`: invitation message (short, personal, for X DM and email), a one-page "how to get value in 10 minutes" guide matching the current onboarding, a known-limitations list (what is off in the beta and why, in plain words), a feedback form with 5–7 questions (what they would pay, what they'd miss, what confused them), and a day 1 / day 3 / day 7 check-in message.
  - Only describe what is actually on for testers per docs/flags.md recommendations. No promises about features that are off.
- [x] **Day 85: Accessibility pass** (done 2026-12-27; never tried in a browser or with a screen reader: owner, 4 checks in docs/reports/day-85.md)
  - Audit the core flow (onboarding, Home, Opportunities, Watchlist, Studio, settings, pricing): form labels, button names, focus order and visible focus, keyboard use, colour contrast of text tokens, `aria-live` for async results, reduced motion.
  - Fix what is code-fixable without changing the design direction. Report a table: issue, screen, fixed / skipped (why).
- [x] **Day 86: Performance pass** (done 2026-12-27; migration 56 waits for production; sign-in, sign-out, account settings and the account menu never tried in a browser: owner, 5 checks in docs/reports/day-86.md)
  - Find N+1 queries and missing indexes on the hottest paths (Home, Opportunities, scheduler tick, scans) using the query layer and EXPLAIN on scout_test with seeded data.
  - Additive index migrations only, each with a rollback, validated with migrate-test and rollback-check, added to the runbook table.
  - Check client bundle weight of the core pages from the build output; remove obvious waste. Report before/after numbers that were actually measured.

## Track E: Build-in-public content (added 2026-12-27 by the owner)

Docs only, no code changes. Source material: docs/reports/, git log on `autopilot`, docs/flags.md, the demo data from Day 83. Honesty rule: never claim users, revenue, testimonials or results that don't exist. Scout has not launched; say so plainly where it matters. Write in English (the audience is on X); short, plain, no hype words.

- [x] **Day 87: Episode pack, Day 66–86** (done 2026-12-27; 26 episodes; owner: read the checks at the top of the document before recording; demo screens need AP8)
  - `docs/content/episodes.md`: one entry per work unit (or grouped where a single day is too thin), each with: a hook line (first 2 seconds), a 30–40 second script in 3 beats, on-screen text, which demo screen or terminal to show (from scripts/qa/seed-demo.ts screens), and an X caption under 280 characters.
  - Include 2–3 "honest lesson" episodes: building 22 modules before users, the autopilot setup and what it caught (logged draft text, webhook race), why Lead Scout is off.
- [x] **Day 87b: Accepted decisions in code** (added by autopilot from the owner's note of 2026-12-27; done 2026-12-27; owner: B8, how long to wait for OpenAI, and a browser look at the headline, also at 375px)
  - A1: the new `HERO.title` from `docs/owner-decisions.md`, with its tests (day48, day75) and the texts that quote the old one (`docs/content/episodes.md`, episode 16).
  - A5: `docs/cost-model.md` section 6, points 3–5 (scoring output cap 5,000, corrected estimates, `BRAIN_INPUT_TOKENS`).
  - B3: `docs/reports/day-66b2.md`, proposals 1 and 4 (one retry instead of two for user calls; an alert on SDK timeouts).
  - C4: draft text only, for Terms and Privacy Policy without "invitation only", as a document; the pages don't change.
  - Not here: A12–A14 (Day 66c, needs G1), D4 (only once testers make plans), D11 and D12 (owner), anything in `package.json` (owner).
- [x] **Day 88: X post bank and launch thread** (done 2026-12-27; owner: post by hand; the thread waits for G1, G2, G4 and BP4)
  - `docs/content/x-posts.md`: 20 standalone posts about the problem Scout solves and how it works, each tied to a real, shipped capability that is on for testers (docs/flags.md).
  - A 6–8 post thread for the private beta opening, with a placeholder for the signup link, and a short reply template for people who ask to join.
- [x] **Day 89: Founder FAQ** (done 2026-12-27; owner: A15–A18, and read X's current rules before using answer 11)
  - `docs/content/faq.md`: plain answers to the questions prospects will ask in DMs and replies: what it does in one sentence, price (founding offer placeholder), does it post for me (no), X rules and account safety, what data it keeps and for how long, what AI provider sees, what is not available yet. Every answer must match the current code, docs/flags.md and the legal pages.

## Accepted decisions in code (added by autopilot from the owner's note of 2026-12-27 23:17)

- [x] **Day 90: Deletion gaps** (A16–A18; done 2026-12-27; migration 57 waits for production, before the code; owner: A19, and empty quotation marks on the CRM lead page)
  - A16: the shared copy of a post (`x_posts`) goes after 30 days at the latest, also when an opportunity points at it or it still waits to be scored (`deleteExpiredCachedPosts`), with a test, no migration.
  - A17: `removeXContent` also removes a post's text where someone else quoted it, and finds posts imported from a CSV file when removing by author. First check whether the quoted post can be found reliably in what is stored.
  - A18: deleting an account also deletes the beta access request with the same email.
- [x] **Day 91: OpenAI timeout** (B8; done 2026-12-27: 80 s per attempt, 140 s for a Brain build; owner: Vercel's maximum request duration, and confirm the numbers after B1)
  - 80 seconds per attempt instead of the SDK's 10 minutes, longer for building the Scout Brain, with tests. The number is confirmed after the first real calls (B1, G3).
