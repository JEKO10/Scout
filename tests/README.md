# Scout tests

`npm test` runs every `tests/*.test.ts` file with Node's test runner, one file at
a time (`--test-concurrency=1`), against the **local Postgres database `scout_test`**
(Day 64: host and database name must both match; a Neon branch is refused). X,
OpenAI, Slack and Paddle are mocked (`tests/helpers/mocks.ts`): no test makes a
real paid call.

## Which database

`tests/setup/env.ts` must be the **first import** of every test that touches the
database (`tests/isolation.test.ts` checks this). It replaces provider keys with
fake ones and picks the database:

| Setting | Meaning |
| --- | --- |
| `TEST_DATABASE_URL` or `DATABASE_TEST_URL` | The connection string of the local `scout_test` (required). If both are set they must point at the same database. |
| `SCOUT_FORBIDDEN_DB_ENDPOINTS` | Extra comma-separated Neon endpoint prefixes that hold real data. |
| `SCOUT_TEST_DB_BRANCH` | Optional: pin the Neon branch id the tests may run on. |
| `SCOUT_FORBIDDEN_DB_BRANCHES` | Optional: Neon branch ids the tests must never run on (e.g. the production branch). |

The run stops **before connecting** if the test URL is missing or unreadable,
isn't Postgres, is a known production endpoint (`KNOWN_PRODUCTION_ENDPOINTS` in
`tests/setup/dbGuard.ts`), is the same endpoint as a `DATABASE_URL` in `.env`,
`.env.local` or the shell, or if the two names disagree. Once connected,
`assertIsolatedDatabase()` (`tests/helpers/db.ts`) checks the endpoint again and
the branch the server reports, before the first write.

### The four databases (Day 64)

`db/guard.ts` tells them apart by host **and** name. `.env` holds production's
URL, so nothing on a developer machine uses it unless the command says
`SCOUT_DB_TARGET=production`. Every process is a developer machine (Windows, macOS,
Linux, WSL, containers, `next start`, scripts) unless it is provably a Vercel
deployment: Linux, `NODE_ENV=production`, `VERCEL=1` and a `VERCEL_DEPLOYMENT_ID`.
The Vercel project therefore needs "Enable access to System Environment Variables".

| Database | Where | Used by |
| --- | --- | --- |
| `scout_test` | local | `npm test` only |
| `scout_qa` | local | `next dev` / `next start`, with a development Neon Auth URL; demo accounts from `scripts/qa/seed-demo.ts` (docs/qa-session.md) |
| `scout_mig_<name>` | local, throwaway | validating migrations |
| production | Neon | the deployment; releases and ops scripts with `SCOUT_DB_TARGET=production` |

```sh
# migrations: say the target, and pass that database's URL
SCOUT_DB_TARGET=disposable-migration DATABASE_URL=<local scout_mig_x> npx drizzle-kit migrate
SCOUT_DB_TARGET=production npx drizzle-kit migrate      # releases only
npx drizzle-kit check                                   # files only: no target needed
```

### Diagnosing a guard failure

Messages never contain a URL, host, user, password or branch id.

| Message | Fix |
| --- | --- |
| `no test database is set` | Set `DATABASE_TEST_URL` (or `TEST_DATABASE_URL`) to the test branch. |
| `... known production endpoint` | You pointed tests at production. Use the local test database. |
| `... isn't the local scout_test database` | Another host or another database name. |
| `... the application's own database` | The test URL is the app's `DATABASE_URL` (pooled and direct hosts count as one). Use the test branch. |
| `... point at different databases` | Remove one of the two names or make them match. |
| `... pinned test branch` / `forbidden branch` | The connection reached another branch than the one configured. |
| `holds a non-test user's X connection` | The test branch has real OAuth tokens (copied from production). Use a clean branch. |

## Synthetic users and fixtures

Tests never read, copy or modify stored profiles. Everything a test needs is
created for it:

- `newProfile(limits?)` (`tests/helpers/db.ts`): a profile with user id
  `test-<uuid>` and the fixed **synthetic Brain** (`syntheticBrain()`, built
  from `MOCK_BRAIN`). Profiles are only ever inserted here.
- `tests/helpers/fixtures.ts`: composable builders, each owned by a profile
  you created: `onPlan`, `xAccount`, `xConnection` (fake ids, fake tokens
  encrypted with the test key), `watchSomeone`, `opportunity`, `lead`,
  `trend`, `peer`, `draft`, `plannedDraft` (calendar), `aiSpend` (recorded
  usage, no call), `autopilotPlan`, `runningTask`, and the ready-made
  `customerDiscoveryUser()`.
- Third-party text in fixtures contains `PRIVATE_MARKER`, so "never shown /
  never copied" checks can search for it.

```ts
import "./setup/env";
// ...
import { cleanup, newProfile, rememberXUsage } from "./helpers/db";
import { lead, trend } from "./helpers/fixtures";
import { installMocks } from "./helpers/mocks";

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);

test("...", async () => {
  const me = await newProfile();
  const l = await lead(me.id, { score: 95 });
  // ...
});
```

## Cleanup

`cleanup()` (in `after`) removes only what the file owns, identified explicitly:

| Data | How the file's own rows are identified |
| --- | --- |
| Profiles and everything they own | the file's profile ids (cascade) |
| `analytics_events`, `paddle_webhook_events`, `account_deletions` of its profiles | the file's profile ids, deleted before the profiles |
| Anonymous analytics events (landing page; events a test's account deletion kept without the profile) | ids not in the snapshot taken when the file started, within the snapshot's window |
| Paddle events with no profile | `billing.test.ts` names its event ids with a run prefix and deletes by that prefix |
| X compliance jobs (no owner column) | the X job ids the mocked X issued in this process (`issuedComplianceJobIds`) |
| Shared X cache (`x_accounts`, `x_posts`) | the fake X user ids the file registered (`trackXUser` / `watch`) |
| Daily counters (`x_api_usage`, `ai_daily_spend`) | snapshot by day key from yesterday on; values restored, new keys removed |

Never: `TRUNCATE`, `DROP`, a `delete`/`update` without `.where`, or a filter
that could match rows the file didn't create (`isolation.test.ts` checks the
sources for this).

`zLeftovers.test.ts` runs last (files run in alphabetical order) and fails if any
table still holds a row that isn't from `tests/tools/local-canary.sql`. Either a
file doesn't clean up after itself (fix the file: usually a missing
`rememberXUsage()`, `trackXUser()` or `trackProfile()`), or an earlier run was
stopped halfway. In the second case look at the rows, then delete exactly those,
by their `test-` ids or their day. Never empty a table.

## Row order and the clock (Day 80)

A query without `order by` may return its rows in any order, and "today" changes
at UTC midnight. Two switches, off by default, run the suite under both:

| Variable | Effect |
| --- | --- |
| `SCOUT_TEST_ROW_ORDER=reversed` | rows of every query without an outer `order by` arrive in reverse (`tests/setup/rowOrder.ts`) |
| `SCOUT_TEST_CLOCK=2027-01-01T00:20Z` | every file starts at that moment, in JavaScript and in SQL's `now()` (`tests/setup/clock.ts`) |

```sh
SCOUT_TEST_ROW_ORDER=reversed SCOUT_TEST_CLOCK=2027-10-30T22:30Z npm test
```

Moments worth trying: just after UTC midnight, the turn of a month or year, and a
night the clocks change. The row-order switch doesn't see `limit` without
`order by`, or ties inside an `order by`. A file that would start in the last 90
seconds of the UTC day waits for the new day (`rememberXUsage()`).

## Global workers

Some services act on every profile in the database. Tests keep them away from
anything that isn't theirs:

- **Automations** (`runAutomations`, and the automation step of
  `runSchedulerTick`): scoped with `onlyProfileIds` / `automationProfileIds`
  set to `createdProfileIds()`. Production passes nothing and runs all.
- **Retention** (`applyRetention`, `runHourlyRetention`,
  `deleteOldAnalyticsEvents`): run at `RETENTION_EPOCH` (2001-01-01), with the
  test's old rows dated before it (`beforeEpoch`). Stored data is newer, so it
  is never old enough. Cleanup queries that count back from the database clock
  (`deleteExpiredCachedPosts`, `deleteOldRejectedCandidates`, `deleteOldJobs`)
  get `daysBackToEpoch()`.
- **Ticks** always pass `cleanup: false` (`runCleanup` runs every retention
  step on real time; tests never call it).
- **Everything else** (scan queue, deliveries, publishing, inbox preparation,
  growth collection, account-deletion resume, compliance jobs): before a file
  starts, `rememberXUsage()` checks, read-only, that nothing outside the tests
  is eligible for any of them (and that no stored X id is in the tests' fake
  id range). If something is, the run refuses instead of touching it.

`isolation.test.ts` enforces these rules on the sources and proves the
automation scope and the retention epoch against an unrelated synthetic
profile.

## Adding a test

1. `import "./setup/env";` first.
2. `installMocks()` and `rememberXUsage()` in `before`, `cleanup` in `after`.
3. Build data with `newProfile()` and the fixtures; filter every query by your
   profile's id.
4. If the code under test is a **global worker** (scheduler tick, retention,
   compliance jobs, account-deletion resume) it acts on every profile in the
   database. Assert on your own rows only, and see "Known limits" below.
5. Need a new kind of row? Add a builder to `fixtures.ts` instead of copying
   one between files.

## Proving the suite doesn't touch other data

On the local database use `tests/tools/local-fingerprint.sql` (with `psql -At -f`);
it hashes every table the same way. `legacy-audit.ts` is the older version for the
Neon test branch, which the guard has refused since Day 64.

`tests/tools/legacy-audit.ts` prints, read-only, a row count and a short hash
of **every table, whole** (no table is excluded). Between runs the database
holds only pre-existing data, so equal output means the run changed nothing
and left nothing behind. It prints no rows, ids or text, and refuses while
test profiles exist (a run in progress).

```sh
npx tsx tests/tools/legacy-audit.ts > before.txt
npm test
npx tsx tests/tools/legacy-audit.ts > after.txt
diff before.txt after.txt   # no output: nothing outside the tests' own data changed
```

## Known limits

- **Sequential only.** Files run one at a time (`--test-concurrency=1`). The
  daily-counter restore and the anonymous-event snapshot assume no other
  writer while a file runs. Don't enable parallel database tests without
  first making these concurrency-safe.
- `runComplianceJobs` uploads every stored X id to the mocked X (a read; the
  mocked answer only ever names test ids).
- The foreign-work check runs once per file, at its start; tests never
  create non-test rows, so the state can't change during the file.
