STATUS: CONTINUE
CURRENT: none (next: Day 67)
LAST_CYCLE: 2026-12-25, Day 66b3 done (b0ae962 on autopilot, pushed; report docs/reports/day-66b3.md)

## Waiting on owner
- Guard refuses commit paths with `[` or `]` (scripts/autopilot/rules.ts), so Next.js dynamic routes (e.g. app/crm/[id]/page.tsx) can't be committed. Unblocks any item that must edit a dynamic route. See docs/reports/day-66b1.md, question 1.
- G1: answers to Day 66 questions 1–11 (see docs/reports/day-66.md). Unblocks Day 66c, 66d. Question 7 also decides when LEAD_SCOUT_ENABLED may be turned on.
- Day 66b3: unsaved draft text stays in localStorage after sign-out (up to 7 days, or until another profile signs in on that browser). OK for beta on shared devices, or shorten? docs/reports/day-66b3.md, question 1. Not blocking.
- Day 66b3: browser check at 375px of Home long-word wrapping and the "Restore unsaved changes" notice (docs/reports/day-66b3.md, question 2). Not blocking.
- Day 66b2: pick any of the proposed mitigations for uncertain OpenAI outcomes eating a tester's $4 cap (docs/reports/day-66b2.md, "Predlozi"). Not blocking.
- Optional: add `LEAD_SCOUT_ENABLED=false` to .env.example (autopilot doesn't touch .env* files).

## Owner notes
- 2026-12-24: Preflight blocker fixed by the owner. Headless runs now use the Bash tool (scripts/autopilot.ps1 sets CLAUDE_CODE_USE_POWERSHELL_TOOL=0), and .claude/settings.json mirrors every rule for PowerShell. Continue with Day 66b. (Handled: Day 66b split into 66b1–66b3; all done.)

## Notes for next cycle
- Autopilot set up on 2026-12-24. Autopilot works on branch `autopilot` created from master.
- Browser QA needs a running dev server, which is not in the autopilot allow list (to avoid real API calls). Record any browser checks as "needs owner check".
- Lead Scout is behind LEAD_SCOUT_ENABLED (off by default, on in tests/setup/env.ts). New code that reads leads must check leadScoutEnabled().
- `git restore` is not allowed in autopilot; undo your own edits with the Edit tool.
- OpenAI reservation outcomes live in lib/ai/outcome.ts (Day 66b2). Tests that need a custom OpenAI answer can wrap globalThis.fetch after installMocks(), as tests/day66b2.test.ts does.
- Day 66b3: log errors that may carry user text with `safeErrorMessage` (lib/logging/safeError.ts), never raw `error`/`error.message` (Drizzle messages contain query params). New text editors can use `useLocalBackup` (components/drafts/).
- ESLint enforces react-hooks/set-state-in-effect: read browser storage with useSyncExternalStore (see useLocalBackup.ts, TimeZoneHint.tsx).
