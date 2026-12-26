// Day 47.2 pre-deployment configuration check. Reads an env file (e.g. one
// pulled with `vercel env pull <file> --environment=production`, kept OUTSIDE
// the repository and deleted afterwards) or, without --from, the current
// environment. Prints names, yes/no and numbers only: never a value.
//
//   npx tsx scripts/ops/check-deploy-config.ts --from "D:/secure/prod.env"
//
// Exit code 1 when anything would make production unsafe or broken.
import { readFileSync } from "node:fs";

import { parse } from "dotenv";

import { MODEL_PRICING, pricingFor } from "@/lib/ai/pricing";

const fileArg = process.argv.indexOf("--from");
const env: Record<string, string | undefined> =
  fileArg > 0 ? parse(readFileSync(process.argv[fileArg + 1])) : { ...process.env };

const problems: string[] = [];
const line = (ok: boolean, text: string) => {
  console.log(`${ok ? "ok  " : "FAIL"}  ${text}`);
  if (!ok) problems.push(text);
};

// 1. Spending caps
const daily = Number(env.OPENAI_DAILY_USD_LIMIT);
line(Number.isFinite(daily) && daily > 0, `OPENAI_DAILY_USD_LIMIT set to a positive number${Number.isFinite(daily) ? ` ($${daily}/day)` : ""}; without it every OpenAI call is refused`);
if (daily > 5) console.log(`note  OPENAI_DAILY_USD_LIMIT is above the recommended $5`);
const reads = Number(env.SCOUT_X_DAILY_POST_READ_LIMIT);
line(Number.isFinite(reads) && reads > 0, `SCOUT_X_DAILY_POST_READ_LIMIT set explicitly${Number.isFinite(reads) ? ` (${reads} posts/day ≈ $${(reads * 0.005).toFixed(2)})` : ""}`);

// 2. Every model Scout may call has a price (an unpriced model is refused: fail closed)
const fallback = env.OPENAI_MODEL ?? "gpt-5.5";
for (const name of ["OPENAI_SCORING_MODEL", "OPENAI_REPLY_MODEL", "OPENAI_BRAIN_MODEL", "OPENAI_SCORING_CHEAP_MODEL", "OPENAI_MODEL"]) {
  const model = name === "OPENAI_MODEL" ? fallback : (env[name] ?? (name === "OPENAI_SCORING_CHEAP_MODEL" ? null : fallback));
  if (model === null) {
    console.log(`ok    ${name} not set (not used)`);
    continue;
  }
  if (model === "") {
    // Vercel "Sensitive" variables come back empty from env pull: check them in the dashboard
    line(false, `${name} is set but unreadable here (Sensitive): confirm in Vercel it is one of ${Object.keys(MODEL_PRICING).join(", ")}`);
    continue;
  }
  line(pricingFor(model) !== null, `${name}${env[name] ? "" : " (default)"} is in the pricing registry`);
}

// Day 72: the small model for low-risk steps, only when it's switched on
if (env.LIGHT_MODEL_ENABLED === "true") {
  line(pricingFor(env.OPENAI_LIGHT_MODEL || "gpt-5.4-mini") !== null, `OPENAI_LIGHT_MODEL${env.OPENAI_LIGHT_MODEL ? "" : " (default)"} is in the pricing registry`);
}

// Day 81: two settings that change what every scan costs
const effort = env.OPENAI_SCORING_REASONING_EFFORT;
if (effort && effort !== "low") console.log('note  OPENAI_SCORING_REASONING_EFFORT is set and not "low": "default" costs about 70% more per scored post (docs/cost-model.md)');
if (env.SCOUT_SCORING_STRATEGY && env.SCOUT_SCORING_STRATEGY !== "baseline") console.log('note  SCOUT_SCORING_STRATEGY is set and not "baseline": the others find fewer good posts (docs/cost-model.md)');

// 3. Things that must stay off before launch
// Day 77: open registration is a fault unless this is the public launch (gate G7), said out loud
const publicLaunch = process.argv.includes("--public-launch");
if (publicLaunch) {
  console.log("note  --public-launch: open registration is allowed; docs/launch-checklist.md must be done first");
  if (env.NEXT_PUBLIC_REGISTRATION_OPEN !== "true") console.log("note  NEXT_PUBLIC_REGISTRATION_OPEN is still off: nobody new can sign up");
} else {
  line(env.NEXT_PUBLIC_REGISTRATION_OPEN !== "true", 'NEXT_PUBLIC_REGISTRATION_OPEN is not "true" (at the public launch, add --public-launch)');
}
const MUST_BE_OFF = ["X_PUBLISHING_ENABLED", "INBOX_AUTO_PREPARE_ENABLED", "PEER_REFRESH_ENABLED", "COMPETITOR_INTELLIGENCE_ENABLED", "TREND_HISTORY_ENABLED", "PADDLE_LIVE_ENABLED", "FOUNDING_PLAN_ENABLED", "CONTENT_QUALITY_AI_CHECK_ENABLED", "LEAD_SCOUT_ENABLED"];
for (const name of MUST_BE_OFF) {
  line(env[name] !== "true", `${name} is not "true"`);
}

// Day 81: allowed either way, so never a fault. Each prints its state next to what docs/flags.md
// recommends for the first testers; the owner decides
const OWNER_DECIDES: [name: string, firstTesters: string][] = [
  ["FIRST_RUN_GUIDE_ENABLED", "on, after a look in the browser; costs nothing"],
  ["CONTENT_QUALITY_GATE_ENABLED", "on, after a look in the browser; costs nothing"],
  ["INBOX_SPEED_ENABLED", "on, after a look in the browser; costs nothing"],
  ["WEEKLY_REVIEW_ENABLED", "on, after a look in the browser; costs nothing"],
  ["SHARED_HANDLE_CACHE_ENABLED", "on, once migration x_handle_cache is applied; saves X lookups"],
  ["STYLE_LEARNING_ENABLED", "off until checked with a real model; it changes the reply prompt"],
  ["LIGHT_MODEL_ENABLED", "off until the small model's price and quality are checked"],
  ["HOOK_GENERATOR_ENABLED", 'off until checked with a real model; each click on "Suggest openings" is a paid OpenAI call'],
  ["CONTENT_REPURPOSING_ENABLED", 'off until checked with a real model and in the Privacy Policy; each click on "Rework it" is a paid OpenAI call'],
  ["VIDEO_SCRIPT_ENABLED", 'off until checked with a real model and in the Privacy Policy; each click on "Write the script" is a paid OpenAI call'],
  ["FOUNDING_SECTION_ENABLED", "off until lib/billing/founding.ts has a price; the landing page shows a placeholder without one"],
  ["INSTAGRAM_WAITLIST_ENABLED", "off; the landing page only counts clicks, so on is harmless"],
  ["X_ANALYTICS_AUTO_ENABLED", "off; it spends X reads without a click (at most X_ANALYTICS_AUTO_MAX_PER_DAY collections a day, none when that is empty)"],
  ["AUTOMATIONS_KILL_SWITCH", "off; on stops every automation"],
  ["X_PUBLISHING_PAUSED", "off; it only matters once publishing is on"],
];
for (const [name, firstTesters] of OWNER_DECIDES) {
  console.log(`note  ${name} is ${env[name] === "true" ? "on" : "off"} (first testers: ${firstTesters})`);
}
const xOAuthReady = Boolean(env.X_CLIENT_ID && env.X_CLIENT_SECRET && env.TOKEN_ENCRYPTION_KEY);
console.log(
  env.X_OAUTH_ENABLED !== "true"
    ? "note  X_OAUTH_ENABLED is off: testers type their X handle, and Scout can't tell whether the account is theirs"
    : xOAuthReady
      ? "note  X_OAUTH_ENABLED is on: the X app's callback must be APP_URL followed by /api/x/oauth/callback"
      : "note  X_OAUTH_ENABLED is on but has no effect: X_CLIENT_ID, X_CLIENT_SECRET or TOKEN_ENCRYPTION_KEY is missing or unreadable here",
);

// Day 81: only "true" switches anything on, so "TRUE" or "1" is off and probably a mistake (the value isn't printed)
const SWITCHES = [...MUST_BE_OFF, ...OWNER_DECIDES.map(([name]) => name), "X_OAUTH_ENABLED", "X_COMPLIANCE_JOBS_ENABLED", "CSP_ENFORCED", "SCOUT_TEST_MODE", "NEXT_PUBLIC_REGISTRATION_OPEN"];
for (const name of SWITCHES) {
  if (env[name] && env[name] !== "true" && env[name] !== "false") console.log(`note  ${name} is neither "true" nor "false": Scout reads it as off`);
}

// Day 76: read when the site is built
console.log(
  env.CSP_ENFORCED === "true"
    ? "note  CSP_ENFORCED is on: sign-in and a sandbox checkout must have been looked at in a browser with it"
    : "note  CSP_ENFORCED is off: the full Content-Security-Policy only reports to the browser console",
);

// Day 64: a decision, not a fault. Off means Scout doesn't learn on its own that a stored post was
// deleted on X; on means a daily X job whose price X doesn't document. Either way someone must have decided
console.log(
  env.X_COMPLIANCE_JOBS_ENABLED === "true"
    ? "note  X_COMPLIANCE_JOBS_ENABLED is on: confirm access and price in the X Developer Console first"
    : "note  X_COMPLIANCE_JOBS_ENABLED is off: posts deleted on X stay stored until a removal request or retention",
);

// 4. Required secrets present (names only)
for (const name of ["DATABASE_URL", "OPENAI_API_KEY", "X_BEARER_TOKEN", "TOKEN_ENCRYPTION_KEY", "NEON_AUTH_BASE_URL", "NEON_AUTH_COOKIE_SECRET", "CRON_SECRET", "APP_URL"]) {
  line(Boolean(env[name]), `${name} present`);
}
if (env.DATABASE_URL && !env.DATABASE_URL.includes("ep-lingering-grass")) console.log("note  DATABASE_URL is not the production host");
// Day 64: db/guard.ts recognises the deployment by these; without them the deployed app refuses its database
console.log('note  confirm in Vercel: "Enable access to System Environment Variables" is on (VERCEL, VERCEL_DEPLOYMENT_ID)');
console.log("note  Day 65: before this code goes live, migration beta_grants must be applied and scripts/ops/beta-grants.ts missing must list only profiles you mean to keep out");
console.log(
  env.SCOUT_TEST_MODE === "true"
    ? "note  SCOUT_TEST_MODE is on (closed beta): one scan at a time and 100 X requests a day for all of Scout"
    : "note  SCOUT_TEST_MODE is off: only SCOUT_X_DAILY_POST_READ_LIMIT holds back X (first testers: on)",
);

console.log(problems.length ? `\n${problems.length} problem(s): do not deploy.` : "\nConfiguration OK.");
process.exit(problems.length ? 1 : 0);
