STATUS: CONTINUE
CURRENT: none (next: Day 78)
LAST_CYCLE: 2026-12-26, Day 77 done (cb1ae90 on autopilot; report docs/reports/day-77.md)

## Waiting on owner
- Day 77, before public launch (G7), not before the beta: Terms section 3 and the Privacy Policy still say invitation-only; look at the open state locally with NEXT_PUBLIC_REGISTRATION_OPEN=true, also at 375px (docs/launch-checklist.md, sections 2–3).
- Day 77: turn on the Instagram interest button (INSTAGRAM_WAITLIST_ENABLED) already in the beta? (docs/reports/day-77.md, question 3). Not blocking.
- Day 76: run `npx tsx scripts/scan-secrets.ts` (never run yet) and `npm audit --omit=dev`; apply the two-line redirect patch in app/auth/[path]/page.tsx (docs/reports/day-76.md, questions 1–2). Not blocking, but before launch.
- Day 76: browser check with the console open before setting CSP_ENFORCED=true; Neon Auth's trusted domains before registration opens (questions 3–4). The second belongs in Day 77's launch checklist.
- Guard refuses commit paths with `[` or `]` (scripts/autopilot/rules.ts), so Next.js dynamic routes (e.g. app/crm/[id]/page.tsx) can't be committed. Unblocks any item that must edit a dynamic route. See docs/reports/day-66b1.md, question 1.
- G1: answers to Day 66 questions 1–11 (see docs/reports/day-66.md). Unblocks Day 66c, 66d. Question 7 also decides when LEAD_SCOUT_ENABLED may be turned on.
- Day 75, before this code is deployed (the new landing copy has no flag): keep the headline "Every morning … replies already written" although in the beta a reply is written on a tap and scans have no set hour? A truer line is proposed (docs/reports/day-75.md, question 1).
- Day 75: show the founding section (FOUNDING_SECTION_ENABLED) before it has a price? Look at / and /pricing, also at 375px, and at /opengraph-image (questions 2–3). Not blocking.
- Day 72: check in Vercel that `OPENAI_SCORING_REASONING_EFFORT` is unset or `low` (`default` costs about 70% more per scored post), and in the X console whether searches bill for authors (docs/reports/day-72.md, questions 1–2). Not blocking.
- Day 72: approve the proposals in docs/cost-model.md section 6 (planning estimates, scoring output cap 5,000), and decide on SHARED_HANDLE_CACHE_ENABLED (needs migration 55) and LIGHT_MODEL_ENABLED (docs/reports/day-72.md, questions 3–5). Not blocking.
- Day 67: founding plan price, and whether it gives Starter (proposed) or Pro limits; is buying after an invitation expired OK? (docs/reports/day-67.md, questions 1–2). Needed before selling it (G5), not blocking.
- Day 67: one real Paddle Sandbox run (buy, switch, cancel) with a founding price, plus a 375px look at /pricing and /no-access (question 3). Not blocking.
- Day 68: look at the first-run checklist and sample mission (Home, last onboarding screen, also at 375px) with FIRST_RUN_GUIDE_ENABLED=true locally, and decide whether to turn it on for the first testers (docs/reports/day-68.md, questions 1–2). Not blocking.
- Day 69: look at the draft checks (Home, Opportunities, Studio, also at 375px) with CONTENT_QUALITY_GATE_ENABLED=true locally; decide whether to turn them on for testers, and whether X Premium accounts may approve posts over 280 characters (docs/reports/day-69.md, questions 1–3). Not blocking.
- Day 70: keep STYLE_LEARNING_ENABLED off until a short check with a real model (G3)? Proposed: yes. The privacy page sentence about learning was extended; look at it with Day 66c (docs/reports/day-70.md, questions 1–2). Not blocking.
- Day 71: try shortcuts, selecting several drafts and undo on Home (also at 375px) with INBOX_SPEED_ENABLED=true locally, and decide whether to turn it on for testers (docs/reports/day-71.md, questions 1–2). Not blocking.
- Day 73: look at /review and its link on Home (also at 375px) with WEEKLY_REVIEW_ENABLED=true locally, and decide whether to turn it on for testers. Weekly email: wanted, and through which service (G6)? (docs/reports/day-73.md, questions 1–3). Not blocking.
- Day 74: look at "Private beta" on /dev/runs with an internal account, also at 375px (docs/reports/day-74.md, question 1). Not blocking.
- Day 66b3: unsaved draft text stays in localStorage after sign-out (up to 7 days, or until another profile signs in on that browser). OK for beta on shared devices, or shorten? docs/reports/day-66b3.md, question 1. Not blocking.
- Day 66b3: browser check at 375px of Home long-word wrapping and the "Restore unsaved changes" notice (docs/reports/day-66b3.md, question 2). Not blocking.
- Day 66b2: pick any of the proposed mitigations for uncertain OpenAI outcomes eating a tester's $4 cap (docs/reports/day-66b2.md, "Predlozi"). Not blocking.
- Optional: add `LEAD_SCOUT_ENABLED=false` to .env.example (autopilot doesn't touch .env* files).

## Owner notes
- 2026-12-24: Preflight blocker fixed by the owner. Headless runs now use the Bash tool (scripts/autopilot.ps1 sets CLAUDE_CODE_USE_POWERSHELL_TOOL=0), and .claude/settings.json mirrors every rule for PowerShell. Continue with Day 66b. (Handled: Day 66b split into 66b1–66b3; all done.)

## Notes for next cycle
- Day 77: the way in without an invitation is selfServeStep (lib/beta/access.ts, pure) plus enterScout; it writes a beta_grants row with grantedBy "self-serve" and plan null, so every other access check stays the same. Public words that depend on open registration take `open` in lib/site/landing.ts, or betaStage(); never write "private beta" on a public page as a fact. In opengraph-image.tsx a div may hold only one child unless it is flex: the build fails, tests don't see it.
- Validation order that works: guard build with eslint beside it, then `npm test` with tsc and the day-reviewer beside it. Shell `for` loops need approval.
- Day 76: a new server action or route must be added to ACTIONS or ROUTES in tests/day76.test.ts (`own(...)` if it takes a row id). A new action that sends something, calls Paddle or adds a row each time needs `withinUserLimit` (services/security/userLimits.ts). A redirect taken from a URL goes through `sameSitePath` (lib/auth/redirect.ts). A new outside host in the browser must be added to lib/security/headers.ts. See docs/security.md.
- Tests that run real actions or routes: import tests/helpers/session.ts and use signInAs/outcomeOf. Rows in x_accounts outlive a profile: call trackXUser, or the next test file refuses to start.
- A test must not take "the first row" of a query without an order: that was the day65 failure (fixed on Day 76).
- Day 75: every public word is in lib/site/landing.ts, checked by tests/day48.test.ts and tests/day75.test.ts. Advertise only what is on in the beta; when a flag changes (Lead Scout, automatic preparation), update that file. Only HERO.title may say "morning". The landing page is prerendered: flags read in it change only with a new build. Day 77's Instagram button can follow `founding_cta_click` (CLIENT_EVENTS and FUNNEL).
- In headless runs `cat > file` and `python` need approval too: write files with the Write tool.
- Day 74: beta numbers are pure in lib/beta/overview.ts, rows from getTesterRows. A new activation step must need every step before it (a Studio post doesn't need a scan). Whether a tester has access follows resolveAccess; whether they can scan follows runScout (active accounts or active topics).
- Edit no source while `npm test` runs. The day-reviewer can run beside it if told to run no tests or build.
- Day 73: the page and the email share activityRows/engagementRows (lib/review/week.ts), so change both there. "Scout read X" means lastXPostRead (db/queries/weeklyReview.ts), never lastSyncedAt (a CSV import sets it too) or refreshedAt (a failed read sets it too). Before any email goes out: consent, an unsubscribe page and a schedule, none of which exist.
- Don't run the guard's build beside `npm test` (a day65 failure once blamed on this was probably the row order fixed on Day 76, but the two together are untested). tsc and eslint beside the suite are fine. If a test fails, keep its error output.
- Day 72: the cost table in docs/cost-model.md is printed by tests/day72.test.ts; add every new AI operation there. `lightStepModel()` (lib/ai/client.ts) is only for steps whose result the user reviews, never for scoring, lead checks or writing. x_handle_cache holds public profiles for about 24 hours; the proposals in section 6 are not applied and need the owner's answer first.
- Day 71: undo reads inbox_decisions.meta.before (states and ids, never text). An action on Home that changes more when deciding a draft or conversation must also be put back in undoDraftDecision/undoOpportunityDecision (db/queries/inbox.ts). List rules are pure in lib/inbox/speed.ts; a decided card stays on screen through `hold` until `release`. Before X publishing is ever turned on, approveForPublishing must lock the draft row (race with undo, see the report).
- The guard's commit message must be one line: a newline cuts off the file list on Windows. Put the attribution inline at its end, in parentheses.
- Day 70: style facts are names from the closed list in lib/inbox/style.ts, stored in inbox_decisions.meta (patterns, kept, traits); never store text there. Every new way to approve or decline on Home must go through actOnItem, so the facts are recorded. An AI rewrite of a Scout-prepared post must call keepAiVersion (services/content/studio.ts). After changing learning rules, check the eval in tests/day70.test.ts.
- Day 69: rules live in lib/quality/checks.ts (pure; fixtures in tests/helpers/qualityFixtures.ts). `facts` (about the user) and `source` (other people's words) must stay separate. A phrase newly forbidden in a writing prompt must also be added to AI_PHRASES or AI_OPENERS (a test checks it). New draft editors can render `<DraftChecks>`; its flags come from AppHeader through DraftChecksSwitch. Count X characters only with countXChars/xWeightedLength.
- tests/day66b1.test.ts expects LEAD_SCOUT_ENABLED to be the last flag in scripts/ops/check-deploy-config.ts: add new flags before it.
- Bash chains with `sed -i`, `node -e` or `${...}` need approval in headless runs: edit with the Edit tool, keep commands simple.
- Day 68: feed empty states come from feedEmptyCopy/unscoredReason (lib/opportunities/feedEmpty.ts). `first_useful_recommendation` is recorded once per account; any new way to save, approve, copy or open a reply must track it too. Day 74 can reuse timeToUseful (lib/beta/overview.ts).
- The full suite (about 4 min) must stay one sequential run: test files share scout_test.
- Day 67: profiles.plan is written only by saveSubscriptionState (db/queries/billing.ts), derived from stored subscriptions under a profile lock. Actions for accounts without access: only checkout and portal, via requireBillingProfile. The /pricing leftovers for paused and lapsed accounts were fixed on Day 75; a signed-in person who was never invited still sees "Open dashboard" and the waitlist there.
- Guard's secret scan refuses fake tokens of 24+ characters in tests: use short ones ("test_fake").
- Autopilot set up on 2026-12-24. Autopilot works on branch `autopilot` created from master.
- Browser QA needs a running dev server, which is not in the autopilot allow list (to avoid real API calls). Record any browser checks as "needs owner check".
- Lead Scout is behind LEAD_SCOUT_ENABLED (off by default, on in tests/setup/env.ts). New code that reads leads must check leadScoutEnabled().
- `git restore` is not allowed in autopilot; undo your own edits with the Edit tool.
- OpenAI reservation outcomes live in lib/ai/outcome.ts (Day 66b2). Tests that need a custom OpenAI answer can wrap globalThis.fetch after installMocks(), as tests/day66b2.test.ts does.
- Day 66b3: log errors that may carry user text with `safeErrorMessage` (lib/logging/safeError.ts), never raw `error`/`error.message` (Drizzle messages contain query params). New text editors can use `useLocalBackup` (components/drafts/).
- ESLint enforces react-hooks/set-state-in-effect: read browser storage with useSyncExternalStore (see useLocalBackup.ts, TimeZoneHint.tsx).
