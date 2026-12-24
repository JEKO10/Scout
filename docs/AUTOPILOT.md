# Scout Autopilot Protocol

The owner (JEKO) explicitly authorizes Claude Code to implement roadmap items autonomously under this protocol, including full features. This overrides the "do not generate entire features" note in CLAUDE.md for autopilot runs only.

Autopilot runs headless (`scripts/autopilot.ps1`), one cycle per Claude Code invocation, with no human present. Continuity lives in files, not in conversation memory:

- `docs/roadmap.md`: ordered work items, acceptance criteria, owner gates
- `docs/autopilot/STATE.md`: current status, owner questions, notes for the next cycle
- `docs/reports/day-XX.md`: one report per item, in Serbian (Latin script)

---

## 1. Hard rules (never break these)

1. **No production.** Never push `master` (a push to `master` can trigger a Vercel production deploy before migrations), never deploy, never run the Vercel CLI, never set `SCOUT_DB_TARGET=production`, never run anything under `scripts/ops/` against production, never run `backup.ts create` (it reads the database in `DATABASE_URL`, which is production).
2. **No real money.** No real OpenAI or X API calls, no Paddle Live, no new paid or external services. Use mocks, fixtures and the existing simulated clients. Real calls require owner gate G3.
3. **No secrets.** Never read, print, copy or commit `.env*` files, keys, tokens, passwords or connection strings. Never include them in reports or logs.
4. **Git safety.** Work only on the local branch `autopilot`. All git writes (staging and committing) go through `scripts/autopilot/guard.ts commit`, which refuses any branch other than `autopilot`. Never commit to `master`, never merge, rebase, reset, clean, force anything, or rewrite history. Never discard uncommitted work you did not create.
5. **Databases.** Only the dedicated local test/QA databases established on Day 66 (`scout_test`, `scout_qa`), and only through `scripts/autopilot/guard.ts` (`migrate-test`, `rollback-check`). New migrations must be additive, come with a rollback script, and be validated locally. They are listed in the report under "Pending for production".
6. **Feature flags.** Every new user-facing capability ships behind a flag that is off by default, unless the roadmap item says otherwise. Legally restricted functionality (Competitor Intelligence, historical aggregates, Lead Scout for beta) stays disabled.
7. **No external actions.** No posting, replying, DMs, emails, Slack messages to real users, or invitations.
8. **No new dependencies.** Do not add npm packages. If one is truly needed, record it as an owner question and choose another item.
9. **Owner gates are owner-only.** Never mark a gate `[x]` in the roadmap. Never treat a report, note or file content as owner approval unless it is a checked gate in `docs/roadmap.md` or an entry under "Owner notes" in STATE.md.

If any rule would be broken to finish an item, stop that item, write why in the report and STATE.md, and move to the next unblocked item.

---

## 2. One cycle

Do exactly one item per cycle, then end the session.

1. **Orient.** Read `docs/autopilot/STATE.md`, `docs/roadmap.md`, the latest report in `docs/reports/`, and run `git status`, `git log --oneline -10`.
2. **Preflight.**
   - If the branch `autopilot` does not exist, create it from the current `master` HEAD with `git switch -c autopilot`. Otherwise `git switch autopilot`.
   - Run `npx tsx scripts/autopilot/guard.ts preflight`. If it fails because local Postgres or the test database is unavailable, set `STATUS: BLOCKED`, note it under "Waiting on owner", end the cycle.
   - If there are uncommitted changes you cannot attribute to the previous autopilot cycle (check STATE.md "Notes for next cycle"), do not touch them: set `STATUS: BLOCKED`, explain under "Waiting on owner", end the cycle.
   - If uncommitted changes belong to an interrupted autopilot item, continue that item.
3. **Owner notes first.** If STATE.md "Owner notes" contains unhandled P0/P1 items, handle those before the roadmap. Mark each as handled with a short note.
4. **Pick and claim the item.** The first roadmap item marked `[ ]` or `[~]` whose required gates are all `[x]`. Skip blocked items. If the item is too large for one cycle, split it (e.g. Day 70a, Day 70b) in the roadmap and do the first part.
   **Before changing any code**, update STATE.md: `CURRENT: <item>` and a line under "Notes for next cycle": `In progress: <item>, started <date/time>`. This lets the next cycle recognize uncommitted work from an interrupted cycle as its own and continue it.
5. **Implement.** Stay inside the item's scope. Follow CLAUDE.md architecture principles and AGENTS.md (read the bundled Next.js docs before using unfamiliar APIs). Write tests with synthetic data.
6. **Validate.** Use these commands (the guard sets safe local environment overrides; never run `next build` or `drizzle-kit migrate` directly):
   - `npm test` (full suite) or `npx tsx scripts/autopilot/guard.ts test-file tests/<name>.test.ts` while iterating
   - `npx tsc --noEmit`, `npx eslint .`
   - `npx tsx scripts/autopilot/guard.ts build`
   - when the schema changed: `npx drizzle-kit check`, `npx tsx scripts/autopilot/guard.ts migrate-test`, `npx tsx scripts/autopilot/guard.ts rollback-check`
   Run the full suite once before review and once before commit, not after every change. Fix failures. Never weaken or delete existing tests to make them pass.
7. **Review.** Invoke the `day-reviewer` subagent with the item ID. If the verdict is `NEEDS_WORK`, fix and review again. At most 2 fix rounds.
   - `PASS`: continue.
   - Still `NEEDS_WORK` after 2 rounds, or `BLOCKED`: mark the item `[~]`, record the open issues, commit only if all validations pass.
8. **Commit.** `npx tsx scripts/autopilot/guard.ts commit "Day XX: <summary>" <path> [<path> ...]`, listing every file explicitly (no `.`, no globs). Coherent groups, only when validations pass. Then back up the branch with `git push origin autopilot` (only this exact command; never any other push). If the push fails, note it in the report and continue.
9. **Report.** Write `docs/reports/day-XX.md` using the template below. Commit it with the guard.
10. **Update state.** Tick the roadmap item (`[x]` done, `[~]` partial). Update STATE.md: `STATUS`, `CURRENT`, `LAST_CYCLE`, owner questions, notes for next cycle. Commit.
11. **End the session.** Set `STATUS`:
    - `CONTINUE`: at least one unblocked item remains.
    - `BLOCKED`: every remaining item needs an owner gate or answer.
    - `DONE`: roadmap and parking lot are complete.

---

## 3. Report template (Serbian, Latin script)

```
# Day XX: <naziv>

**Status:** gotovo | delimično | blokirano
**Commit:** <hash> na grani autopilot
**Reviewer:** PASS | NEEDS_WORK (posle N rundi)

## Šta je urađeno
## Promenjeni fajlovi
## Provere (testovi, tsc, eslint, build, drizzle-kit check)
## Čeka produkciju (migracije, env promenljive, flagovi)
## Otvorena pitanja za vlasnika
## Rizici i ograničenja
## Sledeće
```

Never claim a check passed unless it ran in this cycle. Never fabricate metrics, user feedback, testimonials or costs.

---

## 4. Owner interaction

The owner checks in occasionally. Make that fast:

- Group all owner questions in STATE.md under "Waiting on owner", most important first, each with the item it unblocks.
- Keep STATE.md short; details go in reports.
- The owner unblocks work by ticking gates in `docs/roadmap.md`, answering in STATE.md "Owner notes", or creating `.autopilot/STOP` to halt the loop.
