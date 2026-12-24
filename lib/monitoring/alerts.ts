/**
 * Day 66 operational alerts: every kind Scout can raise, what it means and
 * what to do about it. The text is fixed here; an occurrence only adds codes
 * and counts, so an alert can't carry a token, an email, a post or a draft.
 */
export const OPS_ALERTS = {
  scheduler_failed: { title: "A scheduler run failed", action: "Scans, reminders and cleanup didn't finish. Check the Vercel logs for /api/scheduler.", cooldownHours: 1 },
  scheduler_step_failed: { title: "Part of a scheduler run failed", action: "The other steps ran; this one is tried again on the next run. Check the logs at this time.", cooldownHours: 1 },
  scheduler_gap: { title: "Scheduler runs were missed", action: "Scout is running again. Check Vercel Cron for the missing runs.", cooldownHours: 1 },
  scans_failed: { title: "Scans are failing", action: "Open Run analytics for the errors. Automatic scans retry by themselves.", cooldownHours: 3 },
  stuck_work: { title: "Work stopped half way", action: "A scan, task or AI request never finished. Nothing is repeated by itself; check the logs at this time.", cooldownHours: 3 },
  preparation_failed: { title: "Content preparation failed", action: "Some posts or replies weren't prepared. Check the AI provider's status and the logs.", cooldownHours: 6 },
  delivery_failed: { title: "Slack notifications failed", action: "Users' alerts weren't delivered. Check the affected Slack connections.", cooldownHours: 6 },
  outcome_unknown: { title: "An X post's outcome is unknown", action: "Scout couldn't confirm whether X published it. Check the account on X; never publish it again before that.", cooldownHours: 1 },
  compliance_failed: { title: "X compliance checks failed", action: "Content deleted on X may still be stored. Check the compliance jobs today and use the removal tool if X asked for a removal.", cooldownHours: 6 },
  compliance_late: { title: "X compliance checks are late", action: "No check was applied in the last two days. Check X's job status and the logs.", cooldownHours: 24 },
  deletion_stuck: { title: "An account deletion needs attention", action: "Some data or a login wasn't removed. Finish it by hand: see the release runbook.", cooldownHours: 6 },
  auth_unavailable: { title: "Sign-in service problem", action: "Users may not be able to sign in. Check Neon Auth's status.", cooldownHours: 1 },
  x_auth: { title: "X refused Scout's access", action: "The app token or its permissions are wrong. Check the X Developer Console.", cooldownHours: 3 },
  x_credits: { title: "X API credits are used up", action: "No scans until credits are added. Check the balance and spending limit in the X Developer Console.", cooldownHours: 6 },
  x_rate_limited: { title: "X is rate limiting Scout", action: "Scans continue after the limit resets. Repeated alerts mean too many accounts per scan.", cooldownHours: 3 },
  x_unavailable: { title: "X's API isn't answering", action: "Usually temporary. Scans retry by themselves.", cooldownHours: 3 },
  x_daily_limit: { title: "Scout's daily X limit is reached", action: "Scans stop until tomorrow (UTC). Raise the limit only after checking the spend.", cooldownHours: 12 },
  openai_auth: { title: "OpenAI refused Scout's key", action: "No AI works until the key or project access is fixed.", cooldownHours: 3 },
  openai_quota: { title: "OpenAI credits or project budget are used up", action: "No AI works until the OpenAI project has budget.", cooldownHours: 6 },
  openai_rate_limited: { title: "OpenAI is rate limiting Scout", action: "Requests fail until the limit resets.", cooldownHours: 3 },
  openai_unavailable: { title: "OpenAI isn't answering", action: "Usually temporary. These requests may still be billed and stay counted.", cooldownHours: 3 },
  openai_daily_limit: { title: "Scout's daily AI budget is used up", action: "AI requests are refused until tomorrow (UTC). Check who used it in Run analytics.", cooldownHours: 12 },
  openai_daily_near: { title: "Scout's daily AI budget is almost used up", action: "More than 80% is spent today.", cooldownHours: 12 },
  user_budget: { title: "A user reached their monthly allowance", action: "Their scans and AI requests are refused until the 1st (UTC). Nothing to fix unless it's a beta tester you want to talk to.", cooldownHours: 24 },
  spend_unsafe: { title: "A paid request was refused for safety", action: "Scout couldn't confirm a spending limit, or the account has no access. Check the database and OPENAI_DAILY_USD_LIMIT.", cooldownHours: 1 },
  billing_webhook: { title: "A Paddle webhook failed", action: "Paddle retries it. If it keeps failing, a paying user may be on the wrong plan.", cooldownHours: 1 },
  server_error: { title: "A page or action crashed", action: "Find the error in the Vercel logs by its digest.", cooldownHours: 1 },
} as const satisfies Record<string, { title: string; action: string; cooldownHours: number }>;

export type OpsAlertKind = keyof typeof OPS_ALERTS;
export type AlertFacts = Record<string, number | string | null | undefined>;

/** Codes, counts and route patterns only: anything else becomes "?" */
const SAFE = /^[\w./[\]()-]{1,80}$/;
/** An id-looking or token-looking value is never a code */
const LOOKS_PRIVATE = /[0-9a-f]{8}-[0-9a-f]{4}|[A-Za-z0-9_-]{33,}/;

export function alertFacts(facts: AlertFacts): string {
  return Object.entries(facts)
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([key, value]) => {
      const text = String(value);
      return `${key} ${typeof value === "number" || (SAFE.test(text) && !LOOKS_PRIVATE.test(text)) ? text : "?"}`;
    })
    .join(" · ");
}

/** The scheduler runs every 5 minutes; later than this, something is wrong */
export const SCHEDULER_LATE_MINUTES = 20;
