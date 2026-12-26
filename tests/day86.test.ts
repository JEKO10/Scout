// Day 86: what the busiest reads and writes cost on a database with some
// history, and what the pages load. The app's own statements are recorded as
// they reach the driver and explained as they are, not copied here (only a
// foreign key's lookup, which Postgres sends itself, is written out). Rows
// and statements are checked, never milliseconds.
import "./setup/env";

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { Client } from "pg";

import db from "@/db";
import { deleteOldRejectedCandidates } from "@/db/queries/cleanup";
import { getOverviewData, getWorkspaceData } from "@/db/queries/opportunities";
import { saveCandidateScores } from "@/db/queries/scoutCandidates";
import * as s from "@/db/schema";
import { getUsageBudget } from "@/services/billing/budget";
import { loadDailyBriefing } from "@/services/briefing/dailyBriefing";
import { loadInbox } from "@/services/inbox/inbox";
import { rankCandidates } from "@/services/opportunities/rankCandidates";

import { cleanup, getProfile, newProfile, rememberXUsage } from "./helpers/db";
import { daysBackToEpoch } from "./helpers/fixtures";
import { ai, installMocks } from "./helpers/mocks";

type Statement = { text: string; values: unknown[] };
type PlanNode = { "Node Type": string; "Relation Name"?: string; "Index Name"?: string; "Actual Rows": number; "Actual Loops": number; "Rows Removed by Filter"?: number; Plans?: PlanNode[] };

let recording: Statement[] | null = null;
const send = Client.prototype.query as (this: Client, ...args: unknown[]) => unknown;
(Client.prototype as { query: unknown }).query = function (this: Client, ...args: unknown[]) {
  const [first, second] = args;
  const config = typeof first === "string" ? { text: first, values: second } : (first as { text?: string; values?: unknown });
  if (recording && config?.text) recording.push({ text: config.text, values: Array.isArray(second) ? second : Array.isArray(config.values) ? config.values : [] });
  return send.apply(this, args);
};

/** The statements `run` sends */
async function statementsOf(run: () => Promise<unknown>): Promise<Statement[]> {
  const mine: Statement[] = [];
  recording = mine;
  try {
    await run();
  } finally {
    recording = null;
  }
  return mine;
}

const driver = (db as unknown as { $client: { query: (text: string, values: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> } }).$client;

/** Runs a statement again, with its plan: every step that read a table or an index */
async function planOf({ text, values }: Statement) {
  const { rows } = await driver.query(`explain (analyze, format json) ${text}`, values);
  const [{ Plan }] = rows[0]["QUERY PLAN"] as { Plan: PlanNode }[];
  const nodes: PlanNode[] = [];
  const walk = (node: PlanNode) => {
    nodes.push(node);
    node.Plans?.forEach(walk);
  };
  walk(Plan);
  return {
    indexes: nodes.flatMap((n) => n["Index Name"] ?? []),
    /** Rows read from a table, the ones thrown away included */
    read: (table: string) => nodes.filter((n) => n["Relation Name"] === table && n["Node Type"] !== "ModifyTable").reduce((sum, n) => sum + (n["Actual Rows"] + (n["Rows Removed by Filter"] ?? 0)) * n["Actual Loops"], 0),
  };
}

const PROFILES = 8;
const CANDIDATES = 2_000;
let me: s.Profile;
let other: s.Profile;

before(async () => {
  installMocks();
  await rememberXUsage();
  const ids: string[] = [];
  for (let i = 0; i < PROFILES; i++) ids.push((await newProfile()).id);
  me = await getProfile(ids[0]);
  other = await getProfile(ids[1]);
  const owners = sql`unnest(array[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::uuid[]) as p(id)`;

  // 100 finished runs a profile, 20 posts scored in each by 6 calls; everyone else's calls cost ten times mine
  await db.execute(sql`insert into scout_runs ("profileId", status, stats, "createdAt", "completedAt")
    select p.id, 'completed', '{"scoring":{"scored":20,"unscored":0,"surfaced":2}}'::jsonb, now() - n * interval '6 hours', now() - n * interval '6 hours'
    from ${owners}, generate_series(1, 100) n`);
  await db.execute(sql`insert into ai_usage ("profileId", "scoutRunId", operation, model, "inputTokens", "cachedInputTokens", "outputTokens", "reasoningTokens", "costUsd", "costMicros", "createdAt")
    select r."profileId", r.id, 'opportunity_scoring', 'synthetic', 100, 0, 100, 0, case when p.id = ${me.id}::uuid then 0.001 else 0.01 end, 1000, r."createdAt"
    from scout_runs r join ${owners} on p.id = r."profileId", generate_series(1, 6) n`);
  // One in three turned down by the filters; the rest scored
  await db.execute(sql`insert into scout_candidates ("runId", "profileId", platform, "platformPostId", "authorHandle", content, url, kind, "postedAt", source, "rejectedReason", score, "shouldEngage", topic, "scoredAt")
    select (select r.id from scout_runs r where r."profileId" = p.id order by r."createdAt" desc limit 1), p.id, 'x', 'day86-' || n, 'synthetic', 'Synthetic post text.', 'https://x.com/synthetic/status/1', 'post',
      now() - n * interval '12 minutes', 'x_api', case when n % 3 = 0 then 'reply' end, case when n % 3 <> 0 then n % 100 end, n % 3 <> 0, case when n % 3 <> 0 then 'Topic ' || n % 9 end, case when n % 3 <> 0 then now() end
    from ${owners}, generate_series(1, ${CANDIDATES}::int) n`);
  await db.execute(sql`insert into opportunities ("scoutRunId", "profileId", platform, "platformPostId", "authorHandle", content, score, status, "postedAt")
    select "runId", "profileId", platform, "platformPostId", "authorHandle", content, score, 'new', "postedAt" from scout_candidates c join ${owners} on p.id = c."profileId"
    where c.score is not null and substr(c."platformPostId", 7)::int <= 150`);
  await db.execute(sql`insert into leads ("profileId", "candidateId", platform, "platformPostId", "authorHandle", "postUrl", content, "postedAt", intent, score, "scoreBreakdown", evidence, reason, "suggestedAction")
    select c."profileId", c.id, 'x', c."platformPostId", 'synthetic', 'https://x.com/synthetic/status/1', 'Synthetic', c."postedAt", 'low', 10, '{"icpFit":1,"intentStrength":1,"problemFit":1,"evidence":1,"recency":1}'::jsonb, 'Synthetic', 'Synthetic', 'Synthetic'
    from scout_candidates c join ${owners} on p.id = c."profileId" where c.score is not null and substr(c."platformPostId", 7)::int <= 450`);
  // 20 posts of mine wait to be scored
  await db.execute(sql`update scout_candidates set "scoredAt" = null, score = null where "profileId" = ${me.id}::uuid and "rejectedReason" is null and substr("platformPostId", 7)::int <= 30`);
  await db.execute(sql`analyze scout_runs, ai_usage, scout_candidates, opportunities, leads`);
});
after(cleanup);

test("the usage budget reads this user's AI calls only, and the average is unchanged", async () => {
  let perCandidate = 0;
  const sent = await statementsOf(async () => {
    perCandidate = (await getUsageBudget(me)).scoringUsdPerCandidate;
  });
  assert.ok(Math.abs(perCandidate - (6 * 0.001) / 20) < 1e-9, `${perCandidate}`);
  assert.ok(Math.abs((await getUsageBudget(other)).scoringUsdPerCandidate - (6 * 0.01) / 20) < 1e-9);
  const cost = sent.filter((st) => /-> 'scoring'/.test(st.text));
  assert.equal(cost.length, 1);
  assert.ok((await planOf(cost[0])).read("ai_usage") <= 600, "not the other users' rows");
});

test("the cleanup of filtered-out posts reads its index, not every stored post", async () => {
  const [cleanupStatement] = await statementsOf(() => deleteOldRejectedCandidates(daysBackToEpoch(), 1_000));
  const plan = await planOf(cleanupStatement);
  assert.ok(plan.indexes.includes("scout_candidates_rejected_posted_at_index"), plan.indexes.join());
  assert.equal(plan.read("scout_candidates"), 0, "nothing is old enough, so nothing is read");
});

test("deleting a candidate finds its lead by index (the foreign key's own lookup)", async () => {
  const [candidate] = await db.select().from(s.leadsTable).where(eq(s.leadsTable.profileId, me.id)).limit(1);
  const plan = await planOf({ text: `select 1 from only leads where "candidateId" = $1`, values: [candidate.candidateId] });
  assert.ok(plan.indexes.includes("leads_candidateId_index"), plan.indexes.join());
  assert.equal(plan.read("leads"), 1);
});

test("Home sends the same number of statements however much is stored", async () => {
  const home = () =>
    statementsOf(async () => {
      const inbox = await loadInbox(me);
      await loadDailyBriefing(me, inbox);
    });
  // The first view of the day stores the day's priorities
  await home();
  const before = await home();
  await db.execute(sql`insert into opportunities ("scoutRunId", "profileId", platform, "platformPostId", "authorHandle", content, score, status, "postedAt")
    select "scoutRunId", "profileId", platform, 'more-' || "platformPostId", "authorHandle" || n, content, score, status, "postedAt" from opportunities, generate_series(1, 3) n
    where "profileId" = ${me.id}::uuid and n = 1`);
  assert.equal((await home()).length, before.length);
});

test("the Overview gets the same content from a fraction of the rows", async () => {
  const [overview, everything] = [await getOverviewData(me.id), await getWorkspaceData(me.id)];
  const open = everything.opportunities.filter((o) => o.status === "new");
  assert.ok(open.length > 5);
  assert.equal(overview.newOpportunities, open.length);
  // Equal scores have no fixed order between them
  assert.deepEqual(overview.topOpportunities.map((o) => o.score), open.slice(0, 5).map((o) => o.score));
  assert.equal(overview.latestRun?.id, everything.scoutRuns[0].id);
  assert.deepEqual([overview.posts, overview.watchlist], [everything.posts, everything.watchlist]);
  const nobody = await getOverviewData((await newProfile()).id);
  assert.deepEqual(nobody, { posts: [], watchlist: [], latestRun: undefined, topOpportunities: [], newOpportunities: 0 });
});

test("a scan's scores are saved in one statement, each on its own post", async () => {
  const c = s.scoutCandidatesTable;
  const waiting = await db.select().from(c).where(and(eq(c.profileId, me.id), isNull(c.scoredAt), isNull(c.rejectedReason)));
  assert.equal(waiting.length, 20);
  const [run] = await db.insert(s.scoutRunsTable).values({ profileId: me.id, status: "completed" }).returning();
  const sent = await statementsOf(async () => {
    assert.equal((await rankCandidates(me.id, run.id)).scored, 20);
  });
  assert.equal(sent.filter((st) => /^\s*update "scout_candidates"/.test(st.text)).length, 1);
  const saved = await db.select().from(c).where(inArray(c.id, waiting.map((row) => row.id)));
  for (const row of saved) {
    const was = waiting.find((w) => w.id === row.id)!;
    assert.ok(row.scoredAt && row.score !== null && row.reason && row.scoreBreakdown && row.updatedAt > was.updatedAt);
    assert.deepEqual([row.content, row.platformPostId, row.rejectedReason], [was.content, was.platformPostId, null]);
  }
  assert.ok(ai.requests.length > 0, "scored by the mocked model");
});

test("one answer with characters Postgres can't store doesn't lose the run's scores", async () => {
  const [run] = await db.insert(s.scoutRunsTable).values({ profileId: other.id, status: "completed" }).returning();
  const waiting = await db
    .insert(s.scoutCandidatesTable)
    .values(["a", "b", "c"].map((id) => ({ runId: run.id, profileId: other.id, platform: "x" as const, platformPostId: `day86-bad-${id}`, authorHandle: "synthetic", content: `How do you price an AI product? ${id}`, url: "https://x.com/synthetic/status/1", kind: "post" as const, postedAt: new Date(), source: "x_api" })))
    .returning();
  const mocked = globalThis.fetch;
  // Escaped twice: the answer is JSON inside JSON. Only the first judgment is bad
  globalThis.fetch = async (...args) => {
    const response = await mocked(...args);
    const body = await response.text();
    return new Response(body.replace("You've written about this.", "Bad\\\\u0000 \\\\ud83d end"), { status: response.status, headers: response.headers });
  };
  try {
    assert.equal((await rankCandidates(other.id, run.id)).scored, 3);
  } finally {
    globalThis.fetch = mocked;
  }
  const reasons = (await db.select().from(s.scoutCandidatesTable).where(inArray(s.scoutCandidatesTable.id, waiting.map((row) => row.id)))).map((row) => row.reason);
  assert.equal(reasons.filter((reason) => reason === "Bad \uFFFD end").length, 1, reasons.join(" | "));
  assert.equal(reasons.filter((reason) => reason === "You've written about this.").length, 2);
});

test("scores: quotes and missing values arrive as they are, and never on another user's post", async () => {
  const c = s.scoutCandidatesTable;
  const [mine, second] = await db.select().from(c).where(and(eq(c.profileId, me.id), isNull(c.rejectedReason))).limit(2);
  const breakdown = { ...mine.scoreBreakdown!, learningNotes: [`it's "quoted" \\ 100% 🙂`] };
  const score = { id: mine.id, score: 77, scoreBreakdown: breakdown, shouldEngage: false, reason: `line one\nit's "two" \\ 🙂`, suggestedAngle: null, topic: null };
  await saveCandidateScores(other.id, [score]);
  assert.deepEqual((await db.select().from(c).where(eq(c.id, mine.id)))[0], mine, "another user's save changes nothing");
  await saveCandidateScores(me.id, [score, { ...score, id: second.id, score: 0, topic: "Pricing" }]);
  const [a] = await db.select().from(c).where(eq(c.id, mine.id));
  const [b] = await db.select().from(c).where(eq(c.id, second.id));
  assert.deepEqual([a.score, a.scoreBreakdown, a.shouldEngage, a.reason, a.suggestedAngle, a.topic], [77, breakdown, false, score.reason, null, null]);
  assert.deepEqual([b.score, b.topic], [0, "Pricing"]);
  assert.deepEqual(await statementsOf(() => saveCandidateScores(me.id, [])), [], "nothing to save, nothing sent");
});

// ---- What the browser loads ----------------------------------------------------------

const sources = ["app", "components"].flatMap((dir) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => ({ file: join(dir, file).replace(/\\/g, "/"), text: readFileSync(join(dir, file), "utf8") })),
);

test("the sign-in library is loaded only where it is shown", () => {
  const using = (pattern: RegExp) => sources.filter(({ text }) => pattern.test(text)).map(({ file }) => file).sort();
  assert.deepEqual(using(/from "@neondatabase\/auth-ui"/), ["app/account/[path]/page.tsx", "app/auth/[path]/page.tsx", "app/providers.tsx", "components/account/AccountMenuButton.tsx"]);
  assert.deepEqual(using(/from "(@\/app|\.\.?)\/providers"/), ["app/account/layout.tsx", "app/auth/layout.tsx", "components/account/AccountMenuButton.tsx"]);
  // The menu's code arrives after the page, never with it
  assert.deepEqual(using(/from "[^"]*\/AccountMenuButton"/), []);
  const menu = sources.find(({ file }) => file === "components/account/AccountMenu.tsx")!.text;
  assert.match(menu, /dynamic\(\(\) => import\("\.\/AccountMenuButton"\)\.catch\(/);
  assert.match(menu, /ssr: false/);
});

test("the beta request form takes only types from the validation rules", () => {
  const form = readFileSync("components/marketing/BetaRequestForm.tsx", "utf8");
  assert.match(form, /import type \{ BetaRequestResult \} from "@\/lib\/beta\/request"/);
  assert.doesNotMatch(readFileSync("lib/beta/limits.ts", "utf8"), /^import/m);
});
