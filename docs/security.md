# Security: what protects what

Written on Day 76 from the code and `tests/day76.test.ts`. Nothing here was checked against production.

## Who may do what

- Every server action and route decides from the session, never from an id the browser sent. The gates are in `lib/auth/session.ts`: `requireUser`, `requireProfile`, `requireBillingProfile`, and two that answer instead of redirecting: `getProfileReadOnly` (task polling) and `getOptionalUser` (checkout status, public pages).
- An id from the browser is always looked up together with the caller's profile id. Someone else's row looks like one that doesn't exist.
- `proxy.ts` only looks for the session cookie. It saves a page load; it isn't the protection.
- Machine endpoints (`/api/scheduler`, `/api/webhooks/paddle`) need their own secret and are closed (503) while it isn't set.

`tests/day76.test.ts` runs every exported action signed out, not invited, with access revoked and while the account is being deleted; those that take a row id also as a stranger holding another user's ids, and as the owner. Every route handler that isn't public on purpose runs signed out, and those that use a session in the other states too; the two that take a row id also run as a stranger. **A new action or route fails the first tests until it is added to `ACTIONS` or `ROUTES` there.** If it takes a row id, use `own(...)`, so it is also called with a stranger's ids.

## Limits

| What | Limit | Where |
|---|---|---|
| AI and X calls | the plan's budgets and the spending caps | `lib/billing/plans.ts`, docs/cost-model.md |
| Public forms and events | per hashed address, and in total | `services/beta/requestAccess.ts`, `app/api/events/route.ts` |
| Verification email | 5 an hour per person | `services/security/userLimits.ts` |
| Slack channel list, channel change, test message | 40 an hour | same |
| Checkout, plan change | 30 an hour | same |
| CSV import | 20 an hour | same |
| Copied drafts, opinions, test posts, lead notes and logged contacts, experiment observations | 120 an hour | same |
| Draft checks | 120 a minute | same |

Cancelling or keeping a subscription and opening the billing portal have no such limit, on purpose: someone must always be able to stop paying. Sign-in attempts are limited by Neon Auth, not by Scout; its settings weren't checked.

If the counters can't be read, or `TOKEN_ENCRYPTION_KEY` is missing, the limited action refuses.

## Headers

`lib/security/headers.ts`, on every response:

- Always enforced: no framing, no foreign `<base>`, no plugins, HTTPS for two years (this host only), `nosniff`, a short referrer, no camera, microphone or location.
- The full Content-Security-Policy is **Report-Only**: the browser writes what it would block to its console and blocks nothing.

To enforce it:

1. Open sign-in, a Paddle **Sandbox** checkout, Settings (with an X picture) and Studio with the browser console open.
2. No "Content Security Policy" lines: set `CSP_ENFORCED=true` and redeploy. The value is read at build time.
3. A line about a host Scout really needs: add that host to `lib/security/headers.ts` first. The Paddle hosts there were not checked against Paddle's documentation.

The policy allows inline scripts, because Scout's pages have a prerendered part and can't carry a per-request nonce. So it limits where code is loaded from and where data is sent; it does not stop an injected inline script.

## Secrets in the repository

`npx tsx scripts/scan-secrets.ts` reads the tracked files and the whole git history and prints file, kind and first commit, never the value. It changes nothing. A real find means: replace that key first, then think about the history.

## Direct dependencies

Installed versions on 2026-12-25, read from `node_modules`. `npm audit` needs the network, so the owner runs it. Look at production packages first: `npm audit --omit=dev`.

| Production | Version | | Development | Version |
|---|---|---|---|---|
| @neondatabase/auth | 0.6.0-beta | | @eslint/eslintrc | 3.3.7 |
| @neondatabase/auth-ui | 0.4.0-beta | | @eslint/js | 9.39.5 |
| @neondatabase/serverless | 1.2.0 | | @tailwindcss/turbopack | 4.3.3 |
| @paddle/paddle-js | 1.6.6 | | @types/node | 20.19.43 |
| dotenv | 18.0.8 | | @types/pg | 8.23.1 |
| drizzle-orm | 1.0.0-rc.4 | | @types/react | 19.3.0 |
| next | 16.4.6 | | @types/react-dom | 19.3.0 |
| openai | 7.41.0 | | drizzle-kit | 1.0.0-rc.4 |
| pg | 8.23.1 | | eslint | 9.39.5 |
| react | 19.3.0 | | eslint-config-next | 16.4.6 |
| react-dom | 19.3.0 | | eslint-plugin-simple-import-sort | 12.1.1 |
| server-only | 0.0.1 | | prettier | 3.9.10 |
| zod | 4.6.7 | | prettier-eslint | 16.4.2 |
| | | | tailwindcss | 4.3.3 |
| | | | tsx | 4.23.15 |
| | | | typescript | 5.9.3 |

`better-auth` is pinned to 1.7.12 through `overrides`. Three production packages are pre-releases: both Neon Auth packages and `drizzle-orm`.

## Redirects after sign-in

`?redirectTo=` is written by whoever made the link. The sign-in library follows it unchecked, so `app/providers.tsx` passes the library's own page changes through `sameSitePath` (`lib/auth/redirect.ts`): only a path on this site is followed. Use it for any new redirect taken from a URL.

**Not covered:** the return address the library puts in emails and sends to Google or similar sign-in (`callbackURL`) is also built from `?redirectTo=`, and only Neon Auth's list of trusted domains guards it. Check that list in the Neon console before registration opens.

**Known gap:** `safeRedirect` in `app/auth/[path]/page.tsx`, used when the visitor is **already signed in**, still has its own weaker check: it accepts a path with a tab in it (`/<tab>/evil.example`), and URL parsers drop the tab. The fix is in docs/reports/day-76.md; the autopilot can't commit files with brackets in their path.
