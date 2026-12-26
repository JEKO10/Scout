// Day 76 security QA. Every exported server action, and every route handler
// that isn't public on purpose, is run for real (only Next's request APIs and
// the sign-in service's answer are replaced): signed out and, where a session
// counts, without an invitation, with a revoked one and while the account is
// being deleted. What takes a row id also runs as another user. A new action or route fails the first test until it's listed
// here. Also: per-person limits, headers, pages and the secret scan. X,
// OpenAI and Slack are mocked.
import "./setup/env";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";

import db from "@/db";
import * as s from "@/db/schema";
import { sameSitePath } from "@/lib/auth/redirect";
import { encryptToken } from "@/lib/crypto/tokens";
import { contentSecurityPolicy, securityHeaders } from "@/lib/security/headers";
import nextConfig from "@/next.config";
import { secretsInHistory, sensitiveFiles } from "@/scripts/scan-secrets";
import { keyedHash } from "@/services/beta/requestAccess";
import { TOO_MANY, USER_LIMITS, type UserLimit, withinUserLimit } from "@/services/security/userLimits";

import { cleanup, getProfile, newProfile, rememberXUsage, trackXUser } from "./helpers/db";
import { automation, autopilotPlan, draft, lead, onPlan, opportunity, peer, PRIVATE_MARKER, trend, watchSomeone, xConnection } from "./helpers/fixtures";
import { ai, installMocks, nextId, slack, x } from "./helpers/mocks";
import { outcomeOf, sentVerifications, signInAs, userOf } from "./helpers/session";

const HOUR = 3_600_000;
const tomorrow = () => new Date(Date.now() + 24 * HOUR).toISOString().slice(0, 10);

const FLAGS = ["INBOX_SPEED_ENABLED", "CONTENT_QUALITY_GATE_ENABLED", "CONTENT_QUALITY_AI_CHECK_ENABLED", "X_PUBLISHING_ENABLED", "PEER_REFRESH_ENABLED", "HOOK_GENERATOR_ENABLED", "CONTENT_REPURPOSING_ENABLED", "VIDEO_SCRIPT_ENABLED"];

before(async () => {
  installMocks();
  await rememberXUsage();
  // Everything on: a switched-off feature refuses everyone and would prove nothing
  for (const flag of FLAGS) process.env[flag] = "true";
});
after(async () => {
  for (const flag of FLAGS) delete process.env[flag];
  await cleanup();
});
beforeEach(() => {
  signInAs(null);
  for (const calls of [ai.calls, ai.requests, x.calls, slack.calls, sentVerifications]) calls.length = 0;
});

// ---- One user's rows, one of everything an action can point at ----------------------------

const secret = `${PRIVATE_MARKER} words of the owner`;

async function seed() {
  const profile = await newProfile();
  const id = profile.id;
  await onPlan(id, "pro");
  const one = async <T>(rows: Promise<T[]>) => (await rows)[0];

  const watch = await watchSomeone(id);
  const opp = await opportunity(id, { content: secret });
  const reply = await one(db.insert(s.repliesTable).values({ opportunityId: opp.id, variant: "natural", originalContent: secret, content: secret }).returning());
  const opened = await opportunity(id, { content: secret });
  await db.update(s.opportunitiesTable).set({ status: "reply_opened" }).where(eq(s.opportunitiesTable.id, opened.id));
  await db.insert(s.replyIntentsTable).values({ profileId: id, opportunityId: opened.id, platformPostId: opened.platformPostId, text: secret, source: "clipboard", previousStatus: "new" });
  const notification = await one(db.insert(s.notificationsTable).values({ profileId: id, opportunityId: opp.id }).returning());
  const candidate = await one(
    db
      .insert(s.scoutCandidatesTable)
      .values({ runId: opp.scoutRunId, profileId: id, platform: "x", platformPostId: nextId(), authorHandle: "someone", content: secret, url: "https://x.com/someone/status/1", kind: "post", postedAt: new Date(), source: "x_api", score: 50, scoredAt: new Date() })
      .returning(),
  );

  const evalCase = await one(db.insert(s.evalCasesTable).values({ profileId: id, authorHandle: "someone", content: secret, category: "irrelevant" }).returning());
  const evalRun = await one(db.insert(s.evalRunsTable).values({ profileId: id, brainAnalyzedAt: new Date(), model: "test-model" }).returning());
  const evalResult = await one(db.insert(s.evalResultsTable).values({ runId: evalRun.id, caseId: evalCase.id, decision: {} as never, reply: secret, contextPostIds: [] }).returning());
  const opinion = await one(db.insert(s.voiceSamplesTable).values({ profileId: id, source: "opinion", promptPost: "Take", userReply: secret }).returning());

  const topic = await one(db.insert(s.discoveryTopicsTable).values({ profileId: id, name: secret, keywords: ["founders"] }).returning());
  const crmLead = await lead(id);
  await db.update(s.leadsTable).set({ saved: true, followUpAt: new Date() }).where(eq(s.leadsTable.id, crmLead.id));
  const note = await one(db.insert(s.leadNotesTable).values({ leadId: crmLead.id, profileId: id, body: secret }).returning());
  const aTrend = await trend(id, `${PRIVATE_MARKER} trend`);

  // `post` waits on Home, `declined` was just declined there, the others go to X
  const text = async (row: s.ContentDraft) => {
    await db.update(s.contentDraftsTable).set({ title: secret, posts: [secret], topic: secret }).where(eq(s.contentDraftsTable.id, row.id));
    return row;
  };
  const post = await text(await draft(id));
  const declined = await text(await draft(id));
  await db.update(s.contentDraftsTable).set({ archivedAt: new Date() }).where(eq(s.contentDraftsTable.id, declined.id));
  await db.insert(s.inboxDecisionsTable).values({ profileId: id, itemKey: `draft:${declined.id}`, itemType: "post", decision: "declined", meta: { before: { at: new Date().toISOString(), status: "draft", archivedAt: null } } });
  const planned = await text(await draft(id, { origin: "studio", plannedAt: new Date(Date.now() + 24 * HOUR) }));
  const revision = await one(db.insert(s.inboxRevisionsTable).values({ profileId: id, itemKey: `draft:${post.id}`, kind: "ai_edit", text: secret, outcome: "pending" }).returning());

  const connection = await xConnection(id);
  await db.update(s.xConnectionsTable).set({ scopes: "tweet.read users.read tweet.write offline.access" }).where(eq(s.xConnectionsTable.id, connection.id));
  const publication = async (values: Partial<s.XPublication> & Pick<s.XPublication, "status">) => {
    const source = await text(await draft(id, { origin: "studio" }));
    return one(db.insert(s.xPublicationsTable).values({ profileId: id, draftId: source.id, xUserId: connection.xUserId, text: secret, ...values }).returning());
  };
  const approved = await publication({ status: "approved" });
  const scheduled = await publication({ status: "scheduled", scheduledAt: new Date(Date.now() + 24 * HOUR), timeZone: "UTC" });
  const published = await publication({ status: "published", publishedAt: new Date(), xPostId: nextId() });

  const today = new Date().toISOString().slice(0, 10);
  const strategy = await one(
    db
      .insert(s.growthStrategiesTable)
      .values({ profileId: id, status: "active", mode: "starter", objective: "grow_audience", weeklyMinutes: 60, weekStart: today, evidence: { items: [], missing: [], mode: "starter", snapshot: {} as never, changes: [] }, evidenceKey: "k" })
      .returning(),
  );
  const task = await one(
    db.insert(s.growthPlanTasksTable).values({ strategyId: strategy.id, profileId: id, day: today, position: 1, title: secret, objective: "o", activity: "a", reason: "r", effortMinutes: 20, module: "studio" }).returning(),
  );
  const experiment = await one(
    db.insert(s.growthExperimentsTable).values({ profileId: id, title: secret, hypothesis: "h", dimension: "length", variantA: "a", variantB: "b", metric: "likes", durationDays: 14, minPerVariant: 3 }).returning(),
  );
  const aPeer = await peer(id);
  // The owner's refreshPeerAction puts the peer in the shared cache, which outlives the profile
  trackXUser(aPeer.platformUserId);

  const rule = await automation(id);
  const run = await one(db.insert(s.automationRunsTable).values({ automationId: rule.id, profileId: id, eventKey: `opportunity:${opp.id}`, entityId: opp.id, status: "succeeded" }).returning());
  const itemOf = (kind: "review" | "notification") =>
    one(db.insert(s.automationItemsTable).values({ profileId: id, automationId: rule.id, runId: run.id, kind, eventKey: run.eventKey, sourceModule: "opportunities", entityType: "opportunity", entityId: opp.id, title: secret, href: "/opportunities" }).returning());
  const item = await itemOf("review");
  const itemNotice = await itemOf("notification");
  const plan = await autopilotPlan(id);
  const [{ steps }] = await db.select({ steps: s.autopilotPlansTable.steps }).from(s.autopilotPlansTable).where(eq(s.autopilotPlansTable.id, plan));

  const ids = {
    watch: watch.id,
    opportunity: opp.id,
    reply: reply.id,
    opened: opened.id,
    notification: notification.id,
    candidate: candidate.id,
    evalCase: evalCase.id,
    evalResult: evalResult.id,
    opinion: opinion.id,
    topic: topic.id,
    lead: crmLead.id,
    note: note.id,
    trend: aTrend.id,
    post: post.id,
    declined: declined.id,
    planned: planned.id,
    revision: revision.id,
    approved: approved.id,
    scheduled: scheduled.id,
    published: published.id,
    task: task.id,
    experiment: experiment.id,
    peer: aPeer.id,
    automation: rule.id,
    item: item.id,
    itemNotice: itemNotice.id,
    plan,
  };
  return { profile: await getProfile(id), ids, step: steps[0].id, today };
}

type Ids = Awaited<ReturnType<typeof seed>>["ids"];
type Target = { ids: Ids; step: string; today: string };

const ID_NAMES: (keyof Ids)[] = [
  "watch", "opportunity", "reply", "opened", "notification", "candidate", "evalCase", "evalResult", "opinion", "topic", "lead", "note", "trend", "post", "declined",
  "planned", "revision", "approved", "scheduled", "published", "task", "experiment", "peer", "automation", "item", "itemNotice", "plan",
];
/** Ids of nothing, for the checks that never get as far as a row */
const nothing = (): Target => ({ ids: Object.fromEntries(ID_NAMES.map((name) => [name, randomUUID()])) as Ids, step: "s1", today: new Date().toISOString().slice(0, 10) });

// ---- Every action, with arguments that pass its validation --------------------------------

const form = (fields: Record<string, string | File>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};
const idle = { status: "idle" };
const csv = () => new File(["ID,Text\n1,hello"], "posts.csv", { type: "text/csv" });
const answers = () => form({ displayName: "Test", occupation: "Founder", targetAudience: "Founders", primaryGoal: "Grow", topics: "SaaS", voiceDescription: "Direct" });
const rule = { name: "My rule", trigger: "new_opportunity", actions: ["notify"] };
const topicInput = { name: "Founders", keywords: ["first customers"] };
const write = { goal: "build_authority", format: "post", tone: "conversational", length: "short", topic: "Pricing" };
const icp = { product: "A tool for SaaS founders", audience: "Founders", problems: ["No customers"], industries: [], buyingSignals: [], excluded: [] };
const plannedFor = () => ({ date: tomorrow(), time: "10:00", timeZone: "UTC" });
const taskRequest = () => ({ requestId: randomUUID(), confirm: true });

/** `own`: each call points at a row, so it's also made with someone else's ids */
type Action = { calls: (t: Target) => unknown[][]; own?: true };
const plain = (...args: unknown[]): Action => ({ calls: () => [args] });
const own = (calls: Action["calls"]): Action => ({ calls, own: true });

const ACTIONS: Record<string, Action> = {
  deleteAccountAction: plain("DELETE"),
  resendVerificationAction: plain(),
  runTaskAction: own(({ ids }) => [
    [{ ...taskRequest(), type: "lead_brief", source: `lead:${ids.lead}` }],
    [{ ...taskRequest(), type: "prepare_content", source: `trend:${ids.trend}`, acceptCost: true }],
    [{ ...taskRequest(), type: "research_brief", source: `plan:${ids.plan}`, planId: ids.plan }],
  ]),
  setAutoScoutAction: plain({ enabled: false, intervalMinutes: 60 }),
  createAutomationAction: plain(rule),
  editAutomationAction: own(({ ids }) => [[ids.automation, rule]]),
  toggleAutomationAction: own(({ ids }) => [[ids.automation, false]]),
  deleteAutomationAction: own(({ ids }) => [[ids.automation]]),
  setReviewItemAction: own(({ ids }) => [[ids.item, "done"]]),
  markAutomationNotificationsReadAction: own(({ ids }) => [[ids.itemNotice]]),
  enableGrowthPlanRemindersAction: plain(),
  buildPlanAction: plain({ goal: "grow_audience" }),
  planActionAction: own(({ ids }) => [[ids.plan, "pause"]]),
  stepActionAction: own(({ ids, step }) => [[ids.plan, step, "skip"]]),
  refreshPlanAction: own(({ ids }) => [[ids.plan]]),
  // The hidden field only bots fill in: answered, nothing stored
  requestBetaAccessAction: { calls: () => [[{ status: "idle" }, form({ email: "bot@example.test", website: "x" })]] },
  prepareCheckoutAction: plain("starter"),
  openBillingPortalAction: plain(),
  changePlanAction: plain("starter"),
  cancelSubscriptionAction: plain(),
  keepSubscriptionAction: plain(),
  checkoutStatusAction: plain(new Date().toISOString()),
  joinWaitlistAction: plain("starter"),
  analyzeBrainAction: plain(),
  editBrainAction: plain({ brain: "voice", list: "tone", op: "add", value: "calm" }),
  addOpinionAction: { calls: () => [[idle, form({ prompt: "", opinion: "Ship the smallest useful thing." })]] },
  removeOpinionAction: own(({ ids }) => [[ids.opinion]]),
  rebuildBrainAction: plain(),
  setCandidateLabelAction: own(({ ids }) => [[ids.candidate, "yes"]]),
  generateIdeasAction: own(({ ids }) => [[{ goal: "build_authority", trendId: ids.trend }]]),
  generateHooksAction: own(({ ids }) => [[{ goal: "build_authority", trendId: ids.trend }]]),
  repurposeAction: own(({ ids }) => [[{ target: "posts", goal: "educate", draftId: ids.post }], [{ target: "caption", goal: "educate", draftId: ids.post }]]),
  videoScriptAction: own(({ ids }) => [[{ seconds: 30, setup: "camera", goal: "educate", draftId: ids.post }]]),
  createDraftAction: own(({ ids }) => [[{ ...write, trendId: ids.trend }]]),
  regenerateDraftAction: own(({ ids }) => [[ids.post]]),
  rewritePostAction: own(({ ids }) => [[ids.post, 0, "shorten"]]),
  reviewDraftAction: own(({ ids }) => [[ids.post]]),
  saveDraftAction: own(({ ids }) => [[ids.post, { title: "Taken over", posts: ["Taken over"], status: "ready" }]]),
  duplicateDraftAction: own(({ ids }) => [[ids.post]]),
  deleteDraftAction: own(({ ids }) => [[ids.post]]),
  confirmPublishedAction: own(({ ids }) => [[ids.post]]),
  contentHandoffAction: own(({ ids }) => [[ids.post, "copied"]]),
  planDraftAction: own(({ ids }) => [[ids.post, plannedFor()]]),
  unplanDraftAction: own(({ ids }) => [[ids.planned]]),
  archiveDraftAction: own(({ ids }) => [[ids.post, true]]),
  savePublishedUrlAction: own(({ ids }) => [[ids.post, "https://x.com/someone/status/1234567890"]]),
  createTopicAction: plain(topicInput),
  updateTopicAction: own(({ ids }) => [[ids.topic, topicInput]]),
  setTopicActiveAction: own(({ ids }) => [[ids.topic, false]]),
  deleteTopicAction: own(({ ids }) => [[ids.topic]]),
  suggestKeywordsAction: plain({ name: "Founders", description: "Founders looking for customers" }),
  runEvalAction: plain(),
  addSampleCasesAction: plain(),
  addEvalCaseAction: { calls: () => [[idle, form({ authorHandle: "someone", content: "A post", category: "irrelevant" })]] },
  deleteEvalCaseAction: own(({ ids }) => [[ids.evalCase]]),
  rateEvalResultAction: own(({ ids }) => [[{ resultId: ids.evalResult, voiceScore: 1, wouldPost: false, tooGeneric: true, decisionCorrect: false, notes: "" }]]),
  submitFeedbackAction: plain({ category: "bug", message: "Hello" }),
  refreshGrowthAction: plain(),
  inboxActAction: own(({ ids, today }) => [
    [`draft:${ids.post}`, "approve"],
    [`draft:${ids.post}`, "decline"],
    [`opportunity:${ids.opportunity}`, "approve"],
    [`opportunity:${ids.opportunity}`, "save"],
    [`opportunity:${ids.opportunity}`, "dismiss"],
    [`opportunity:${ids.opened}`, "write_reply"],
    [`lead:${ids.lead}`, "save"],
    [`lead:${ids.lead}`, "dismiss"],
    [`experiment:${ids.experiment}`, "accept"],
    [`experiment:${ids.experiment}`, "dismiss"],
    [`item:${ids.item}`, "done"],
    [`followup:${ids.lead}:1`, "done"],
    [`task:${ids.task}:${today}`, "done"],
  ]),
  inboxBatchAction: own(({ ids }) => [[[`draft:${ids.post}`, `opportunity:${ids.opportunity}`], "approve"]]),
  inboxUndoAction: own(({ ids }) => [[[`draft:${ids.declined}`], "decline"]]),
  inboxDeclineReasonAction: own(({ ids }) => [[`draft:${ids.declined}`, "wrong_tone"]]),
  inboxSaveTextAction: own(({ ids }) => [[`draft:${ids.post}`, "Taken over"], [`opportunity:${ids.opportunity}`, "Taken over"]]),
  inboxReviseAction: own(({ ids }) => [[`draft:${ids.post}`, { type: "quick", edit: "shorter" }, "Some text to make shorter"]]),
  inboxDecideRevisionAction: own(({ ids }) => [[ids.revision, true]]),
  inboxWritePostAction: plain(),
  setAutoPrepareAction: plain(false),
  saveIcpAction: plain(icp),
  suggestIcpAction: plain(),
  setLeadSavedAction: own(({ ids }) => [[ids.lead, false]]),
  startLeadReplyAction: own(({ ids }) => [[ids.lead]]),
  leadOpenedAction: own(({ ids }) => [[ids.lead]]),
  setLeadStatusAction: own(({ ids }) => [[ids.lead, "won"]]),
  addLeadNoteAction: own(({ ids }) => [[ids.lead, "A note"]]),
  editLeadNoteAction: own(({ ids }) => [[ids.note, "Taken over"]]),
  deleteLeadNoteAction: own(({ ids }) => [[ids.note]]),
  setFollowUpAction: own(({ ids }) => [[ids.lead, tomorrow()]]),
  completeFollowUpAction: own(({ ids }) => [[ids.lead]]),
  logLeadInteractionAction: own(({ ids }) => [[ids.lead, "contact"]]),
  deleteLeadAction: own(({ ids }) => [[ids.lead]]),
  updateLearningAction: plain(),
  rejectLearnedItemAction: plain("topic:pricing"),
  rateMissedPostAction: own(({ ids }) => [[{ candidateId: ids.candidate, rating: "strong", sample: "near_threshold" }]]),
  saveNotificationSettingsAction: plain({ slackEnabled: false, minScore: 80, maxPerDay: 5, quietHoursStart: null, quietHoursEnd: null, timezone: "UTC" }),
  listSlackChannelsAction: plain(),
  chooseSlackChannelAction: plain("C0ALERTS01"),
  sendTestNotificationAction: plain(),
  disconnectSlackAction: plain(),
  markNotificationsReadAction: own(({ ids }) => [[ids.notification]]),
  connectXHandleAction: { calls: () => [[idle, form({ handle: "someone" })]] },
  importOwnPostsAction: { calls: () => [[idle, form({ file: csv() })]] },
  saveOnboardingAnswersAction: { calls: () => [["scratch", idle, answers()]] },
  saveVoiceSamplesAction: plain([{ promptPost: "A post", userReply: "A reply" }]),
  buildOnboardingBrainAction: plain("scratch"),
  addSuggestedAccountsAction: plain(["someone"]),
  completeOnboardingAction: plain(),
  setOpportunityStatusAction: own(({ ids }) => [[ids.opportunity, "saved"]]),
  setOpportunitySensitivityAction: plain("balanced"),
  setPersonalizationAction: plain(true),
  forgetLearnedAction: plain("topic:pricing"),
  correctLearnedAction: plain("topic:pricing", { type: "flip" }),
  resetLearningAction: plain(),
  updateProfile: { calls: () => [[idle, answers()]] },
  approveForPublishingAction: own(({ ids }) => [[ids.post]]),
  publishNowAction: own(({ ids }) => [[ids.approved]]),
  schedulePublicationAction: own(({ ids }) => [[ids.approved, plannedFor()]]),
  unschedulePublicationAction: own(({ ids }) => [[ids.scheduled]]),
  deletePublishedAction: own(({ ids }) => [[ids.published]]),
  selfCheckDraftAction: own(({ ids }) => [[`draft:${ids.post}`, ["Some text"]], [`opportunity:${ids.opportunity}`, ["Some text"]]]),
  generateRepliesAction: own(({ ids }) => [[ids.opportunity, { styles: ["natural", "question"] }]]),
  editReplyAction: own(({ ids }) => [[ids.reply, "Taken over"]]),
  addReplyRuleAction: { calls: () => [[idle, form({ rule: "Keep it short" })]] },
  removeReplyRuleAction: plain("Keep it short"),
  recordReplyIntentAction: own(({ ids }) => [[{ opportunityId: ids.opportunity, replyId: ids.reply, text: "Taken over", source: "clipboard" }]]),
  confirmReplyPostedAction: own(({ ids }) => [[ids.opened]]),
  returnToFeedAction: own(({ ids }) => [[ids.opened]]),
  saveReplyPreferencesAction: plain({ want: ["pricing"], avoid: [] }),
  generateStrategyAction: plain({ objective: "find_customers", weeklyMinutes: 60 }),
  updateTaskAction: own(({ ids }) => [[ids.task, { status: "done" }]]),
  startExperimentAction: own(({ ids }) => [[ids.experiment]]),
  startPresetExperimentAction: plain("length"),
  addObservationAction: own(({ ids }) => [[ids.experiment, "Shorter did better"]]),
  finishExperimentAction: own(({ ids }) => [[ids.experiment, { status: "stopped", conclusion: "Done" }]]),
  addPeerAction: plain("someone"),
  removePeerAction: own(({ ids }) => [[ids.peer]]),
  setPeerSelectedAction: own(({ ids }) => [[ids.peer, false]]),
  refreshPeerAction: own(({ ids }) => [[ids.peer]]),
  trendConversationOpenedAction: own(({ ids }) => [[ids.trend]]),
  setTrendSavedAction: own(({ ids }) => [[ids.trend, true]]),
  generateTrendInsightAction: own(({ ids }) => [[ids.trend]]),
  addWatchlistAccountAction: { calls: () => [[idle, form({ handle: "someone" })]] },
  setWatchlistAccountActiveAction: own(({ ids }) => [[ids.watch, false]]),
  removeWatchlistAccountAction: own(({ ids }) => [[ids.watch]]),
  runScoutAction: plain(),
  importPostsAction: { calls: () => [[idle, form({ file: csv() })]] },
  lookupXHandleAction: plain("someone"),
  syncXAccountAction: plain(),
  disconnectXAction: plain({ deleteHistory: true }),
  switchXHandleAction: plain("someone"),
  importXHistoryAction: plain(),
};

type AnyFunction = (...args: unknown[]) => unknown;
let actions: Map<string, AnyFunction>;
before(async () => {
  actions = new Map();
  for (const file of readdirSync("actions").filter((name) => name.endsWith(".ts"))) {
    const exported = (await import(`../actions/${file}`)) as Record<string, unknown>;
    for (const [name, value] of Object.entries(exported)) if (typeof value === "function") actions.set(name, value as AnyFunction);
  }
});

const call = (name: string, args: unknown[]) => outcomeOf(() => actions.get(name)!(...args));

/** Every row a profile owns, as text, by table */
let ownedBy: { table: string; where: string }[] | undefined;
async function rowsOf(profileId: string): Promise<Map<string, string[]>> {
  ownedBy ??= [
    ...(await db.execute<{ table: string }>(sql`select table_name as "table" from information_schema.columns where table_schema = 'public' and column_name = 'profileId' order by 1`)).rows.map(({ table }) => ({ table, where: `"profileId" = '%'` })),
    { table: "profiles", where: `"id" = '%'` },
    { table: "posts", where: `"socialAccountId" in (select "id" from "social_accounts" where "profileId" = '%')` },
    { table: "replies", where: `"opportunityId" in (select "id" from "opportunities" where "profileId" = '%')` },
    { table: "eval_results", where: `"runId" in (select "id" from "eval_runs" where "profileId" = '%')` },
    { table: "peer_post_stats", where: `"peerId" in (select "id" from "growth_peers" where "profileId" = '%')` },
  ];
  assert.match(profileId, /^[0-9a-f-]{36}$/);
  const union = ownedBy.map(({ table, where }) => `select '${table}' as "table", t::text as "row" from "${table}" t where ${where.replace("%", profileId)}`).join(" union all ");
  const found = new Map<string, string[]>();
  for (const { table, row } of (await db.execute<{ table: string; row: string }>(sql.raw(`${union} order by 1, 2`))).rows) found.set(table, [...(found.get(table) ?? []), row]);
  return found;
}

const noPaidCalls = (when: string) => assert.deepEqual([ai.calls, x.calls, slack.calls, sentVerifications], [[], [], [], []], when);

// ---- Actions ------------------------------------------------------------------------------

test("every exported server action is listed here, and every table is either owned by a profile or known", async () => {
  assert.deepEqual([...actions.keys()].sort(), Object.keys(ACTIONS).sort());
  const tables = (await db.execute<{ table: string }>(sql`select table_name as "table" from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`)).rows.map((r) => r.table);
  await rowsOf(randomUUID());
  // Shared caches, daily counters and what exists before a profile: no action returns their rows by id
  const shared = ["x_api_usage", "x_accounts", "x_posts", "x_handle_cache", "x_compliance_jobs", "ai_daily_spend", "beta_requests", "beta_grants", "public_rate_limits"];
  assert.deepEqual(tables.filter((table) => !shared.includes(table) && !ownedBy!.some((owned) => owned.table === table)), []);
});

test("signed out: every action sends the visitor to sign-in, before any paid call", async () => {
  const exceptions: Record<string, unknown> = {
    requestBetaAccessAction: "success",
    checkoutStatusAction: "signed_out",
  };
  for (const [name, { calls }] of Object.entries(ACTIONS)) {
    for (const args of calls(nothing())) {
      const result = await call(name, args);
      if (name in exceptions) assert.equal((result as { value: { status: string } }).value.status, exceptions[name], name);
      else assert.deepEqual(result, { redirect: "/auth/sign-in" }, name);
    }
  }
  noPaidCalls("signed out");
});

test("signed in without an invitation: nothing runs and no profile is created", async () => {
  const user = { id: `test-${randomUUID()}`, email: `${randomUUID()}@example.test`, emailVerified: true };
  signInAs(user);
  // What someone without access may still do: their own sign-in and account
  const allowed = ["requestBetaAccessAction", "checkoutStatusAction", "deleteAccountAction", "resendVerificationAction"];
  for (const [name, { calls }] of Object.entries(ACTIONS)) {
    const result = await call(name, calls(nothing())[0]);
    if (allowed.includes(name)) assert.ok("value" in result, name);
    else assert.deepEqual(result, { redirect: "/no-access" }, name);
  }
  assert.equal((await db.select().from(s.profilesTable).where(eq(s.profilesTable.userId, user.id))).length, 0);
  noPaidCalls("no invitation");
});

test("access revoked, or the account being deleted: nothing runs and nothing changes; billing only opens the portal", async () => {
  const revoked = await newProfile();
  await db.update(s.betaGrantsTable).set({ revokedAt: new Date() }).where(eq(s.betaGrantsTable.userId, revoked.userId));
  const leaving = await newProfile();
  await db.update(s.profilesTable).set({ deletionRequestedAt: new Date() }).where(eq(s.profilesTable.id, leaving.id));

  for (const { profile, to, allowed } of [
    { profile: revoked, to: "/no-access", allowed: ["openBillingPortalAction", "prepareCheckoutAction"] },
    { profile: leaving, to: "/account-deleted", allowed: [] as string[] },
  ]) {
    signInAs(userOf(profile));
    const rows = await rowsOf(profile.id);
    for (const [name, { calls }] of Object.entries(ACTIONS)) {
      // Theirs in every state (deleting one's account has its own tests: day62, compliance)
      if (["requestBetaAccessAction", "checkoutStatusAction", "deleteAccountAction", "resendVerificationAction"].includes(name)) continue;
      const result = await call(name, calls(nothing())[0]);
      if (allowed.includes(name)) assert.equal((result as { value: { ok: boolean } }).value.ok, false, `${name}: no subscription to manage, and no new one`);
      else assert.deepEqual(result, { redirect: to }, name);
    }
    assert.deepEqual(await rowsOf(profile.id), rows);
  }
  noPaidCalls("no access");
});

test("someone else's ids: no action reads, changes, copies or sends to AI another user's rows", async () => {
  const owner = await seed();
  const stranger = await newProfile();
  await onPlan(stranger.id, "pro");
  signInAs(userOf(stranger));
  const rows = await rowsOf(owner.profile.id);

  for (const [name, { calls, own: owned }] of Object.entries(ACTIONS)) {
    if (!owned) continue;
    for (const args of calls(owner)) {
      const result = await call(name, args);
      const label = `${name}(${JSON.stringify(args)})`;
      assert.ok("value" in result, `${label}: refused with an answer, not a crash: ${JSON.stringify(result)}`);
      assert.ok(!JSON.stringify(result).includes(PRIVATE_MARKER), `${label}: answered with the owner's text`);
      assert.deepEqual(await rowsOf(owner.profile.id), rows, `${label}: changed the owner's rows`);
    }
  }

  assert.ok(!JSON.stringify(ai.requests).includes(PRIVATE_MARKER), "the owner's text reached an AI prompt");
  const mine = await rowsOf(stranger.id);
  const ids = Object.values(owner.ids);
  for (const [table, list] of mine) {
    for (const row of list) {
      assert.ok(!row.includes(PRIVATE_MARKER), `the owner's text was copied into ${table}`);
      // A reminder key the browser sent is kept as the stranger's own decision; it's never followed to the row
      if (table !== "inbox_decisions") assert.ok(!ids.some((id) => row.includes(id)), `${table} points at the owner's row`);
    }
  }
});

test("the same calls by the owner work, so the refusals above are about whose rows they are", async () => {
  const { requireProfile } = await import("@/lib/auth/session");
  const stranger = await newProfile();
  await onPlan(stranger.id, "pro");
  /** Whether the signed-in owner got more than the stranger's refusal: another answer, or their rows changed */
  const worked = async (profileId: string, name: string, args: unknown[], refused: unknown) => {
    const before = await rowsOf(profileId);
    const result = await call(name, args);
    assert.ok("value" in result, `${name}(${JSON.stringify(args)}): ${JSON.stringify(result)}`);
    return JSON.stringify(result) !== JSON.stringify(refused) || JSON.stringify([...(await rowsOf(profileId))]) !== JSON.stringify([...before]);
  };
  const notWorking: string[] = [];
  const workedOnNothing: string[] = [];
  for (const [name, { calls, own: owned }] of Object.entries(ACTIONS)) {
    if (!owned) continue;
    const variants = calls(nothing()).length;
    for (let i = 0; i < variants; i++) {
      const owner = await seed();
      const [args, missing] = [calls(owner)[i], calls(nothing())[i]];
      signInAs(userOf(stranger));
      const [refused, refusedMissing] = [await call(name, args), await call(name, missing)];
      signInAs(userOf(owner.profile));
      // Every first request of the day records a visit: before the comparison, or it would count as a change
      await requireProfile();
      // The check itself must be able to fail: with ids of nothing the owner is refused like the stranger
      if (await worked(owner.profile.id, name, missing, refusedMissing)) workedOnNothing.push(`${name} #${i}`);
      if (!(await worked(owner.profile.id, name, args, refused))) notWorking.push(`${name}(${JSON.stringify(args)}): ${JSON.stringify(refused)}`);
      await db.delete(s.profilesTable).where(eq(s.profilesTable.id, owner.profile.id));
    }
  }
  assert.deepEqual(notWorking, [], "the owner got the stranger's answer");
  // Known: "done" on the reminders item: and task: is kept as the caller's own decision without looking the row up.
  // For these two the owner's call proves little; that the owner's rows stay untouched is proven above
  assert.deepEqual(workedOnNothing, ["inboxActAction #10", "inboxActAction #12"], "worked on a row that doesn't exist");
});

test("mixed ids: my conversation with someone else's reply keeps their reply out", async () => {
  const owner = await seed();
  const me = await newProfile();
  const mine = await opportunity(me.id);
  signInAs(userOf(me));
  const result = await call("recordReplyIntentAction", [{ opportunityId: mine.id, replyId: owner.ids.reply, text: "My own words", source: "clipboard" }]);
  assert.deepEqual(result, { value: { ok: true } });
  const [intent] = await db.select().from(s.replyIntentsTable).where(eq(s.replyIntentsTable.opportunityId, mine.id));
  assert.equal(intent.replyId, null);
  const [reply] = await db.select().from(s.repliesTable).where(eq(s.repliesTable.id, owner.ids.reply));
  assert.equal(reply.content, secret);
});

// ---- Routes -------------------------------------------------------------------------------

type Handler = (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
const URL_BASE = "https://scout.test";
const request = (path: string, init?: ConstructorParameters<typeof NextRequest>[1]) => new NextRequest(`${URL_BASE}${path}`, init);

/** Every route: its methods, and what a visitor without a session (or the caller's secret) gets */
const ROUTES: Record<string, { methods: string[]; visitor: number | string }> = {
  // Neon Auth's own endpoints: sign-in and sign-out have to be public
  "app/api/auth/[...path]/route.ts": { methods: ["GET", "POST"], visitor: "public" },
  "app/api/health/route.ts": { methods: ["GET"], visitor: "public" },
  "app/api/autopilot/tasks/[id]/route.ts": { methods: ["GET"], visitor: 401 },
  "app/api/draft-checks/route.ts": { methods: ["POST"], visitor: "/auth/sign-in" },
  "app/api/events/route.ts": { methods: ["POST"], visitor: 403 },
  "app/api/scheduler/route.ts": { methods: ["GET", "POST"], visitor: 401 },
  "app/api/slack/oauth/callback/route.ts": { methods: ["GET"], visitor: "/auth/sign-in" },
  "app/api/slack/oauth/start/route.ts": { methods: ["GET"], visitor: "/auth/sign-in" },
  "app/api/webhooks/paddle/route.ts": { methods: ["POST"], visitor: 401 },
  "app/api/x/oauth/callback/route.ts": { methods: ["GET"], visitor: "/auth/sign-in" },
  "app/api/x/oauth/start/route.ts": { methods: ["GET"], visitor: "/auth/sign-in" },
};
const filesUnder = (dir: string, name: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((file) => join(dir, file).replaceAll("\\", "/"))
    .filter((file) => file.endsWith(`/${name}`))
    .sort();
async function taskOf({ profile, ids }: Awaited<ReturnType<typeof seed>>) {
  const [task] = await db
    .insert(s.agentTasksTable)
    .values({ profileId: profile.id, type: "lead_brief", role: "leads" as never, sourceKey: `lead:${ids.lead}`, requestId: randomUUID(), status: "failed", finishedAt: new Date() })
    .returning();
  return task;
}
const routeOf = (file: string) => import(`../${file}`) as Promise<Record<string, Handler>>;

test("every route handler is listed, exports only its methods, and refuses a visitor", async () => {
  assert.deepEqual(filesUnder("app", "route.ts"), Object.keys(ROUTES).sort());
  const before = { cron: process.env.CRON_SECRET, paddle: process.env.PADDLE_WEBHOOK_SECRET };
  process.env.CRON_SECRET = "test-cron";
  process.env.PADDLE_WEBHOOK_SECRET = "pdl_ntfset_test";
  try {
    for (const [file, { methods, visitor }] of Object.entries(ROUTES)) {
      const route = await routeOf(file);
      assert.deepEqual(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].filter((method) => typeof route[method] === "function"), methods, file);
      if (visitor === "public") continue;
      for (const method of methods) {
        const result = await outcomeOf(() => route[method](request("/api", { method, ...(method === "POST" && { body: "{}" }) }), { params: Promise.resolve({ id: randomUUID() }) }));
        if (typeof visitor === "string") assert.deepEqual(result, { redirect: visitor }, `${method} ${file}`);
        else assert.equal((result as { value: Response }).value.status, visitor, `${method} ${file}`);
      }
    }
    const scheduler = await routeOf("app/api/scheduler/route.ts");
    const none = { params: Promise.resolve({}) };
    for (const authorization of ["Bearer wrong", "test-cron", "Bearer "]) assert.equal((await scheduler.GET(request("/api", { headers: { authorization } }), none)).status, 401, authorization);
    // Without its secret a machine endpoint is closed, not open
    delete process.env.CRON_SECRET;
    delete process.env.PADDLE_WEBHOOK_SECRET;
    assert.equal((await scheduler.GET(request("/api", { headers: { authorization: "Bearer undefined" } }), none)).status, 503);
    assert.equal((await (await routeOf("app/api/webhooks/paddle/route.ts")).POST(request("/api", { method: "POST", body: "{}" }), none)).status, 503);
  } finally {
    if (before.cron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = before.cron;
    if (before.paddle === undefined) delete process.env.PADDLE_WEBHOOK_SECRET;
    else process.env.PADDLE_WEBHOOK_SECRET = before.paddle;
  }
  noPaidCalls("visitor on the routes");
});

test("routes with a session: not invited, revoked or being deleted gets nothing, not even their own rows", async () => {
  const seeded = await seed();
  const task = await taskOf(seeded);
  const { profile } = seeded;
  const run = (file: string) => {
    const method = ROUTES[file].methods[0];
    const body = JSON.stringify({ key: `draft:${seeded.ids.post}`, texts: ["Some text"] });
    return outcomeOf(async () => (await routeOf(file))[method](request("/api", { method, ...(method === "POST" && { body }) }), { params: Promise.resolve({ id: task.id }) }));
  };
  const gated = Object.keys(ROUTES).filter((file) => ROUTES[file].visitor === "/auth/sign-in");
  assert.equal(gated.length, 5);
  const polling = "app/api/autopilot/tasks/[id]/route.ts";
  const refuses = async (state: string, to: string) => {
    const rows = await rowsOf(profile.id);
    for (const file of gated) assert.deepEqual(await run(file), { redirect: to }, `${state}: ${file}`);
    const { status } = ((await run(polling)) as { value: Response }).value;
    assert.ok([401, 404].includes(status), `${state}: ${polling} answered ${status}`);
    assert.deepEqual(await rowsOf(profile.id), rows, state);
  };

  signInAs({ id: `test-${randomUUID()}`, email: `${randomUUID()}@example.test`, emailVerified: true });
  await refuses("not invited", "/no-access");

  signInAs(userOf(profile));
  assert.equal(((await run(polling)) as { value: Response }).value.status, 200, "with access it answers");
  await db.update(s.betaGrantsTable).set({ revokedAt: new Date() }).where(eq(s.betaGrantsTable.userId, profile.userId));
  await refuses("revoked", "/no-access");
  await db.update(s.betaGrantsTable).set({ revokedAt: null }).where(eq(s.betaGrantsTable.userId, profile.userId));
  await db.update(s.profilesTable).set({ deletionRequestedAt: new Date() }).where(eq(s.profilesTable.id, profile.id));
  await refuses("being deleted", "/account-deleted");
  noPaidCalls("routes without access");
});

test("routes: someone else's task and draft look like ones that don't exist; the owner gets them", async () => {
  const owner = await seed();
  const task = await taskOf(owner);
  const tasks = await routeOf("app/api/autopilot/tasks/[id]/route.ts");
  const checks = await routeOf("app/api/draft-checks/route.ts");
  const status = async (id: string) => (await tasks.GET(request("/api"), { params: Promise.resolve({ id }) })).status;
  const check = async (key: string) => (await checks.POST(request("/api", { method: "POST", body: JSON.stringify({ key, texts: ["Some text"] }) }), { params: Promise.resolve({}) })).status;

  const stranger = await newProfile();
  signInAs(userOf(stranger));
  assert.deepEqual([await status(task.id), await status(randomUUID()), await status("x' or 1=1")], [404, 404, 404]);
  assert.deepEqual([await check(`draft:${owner.ids.post}`), await check(`opportunity:${owner.ids.opportunity}`)], [404, 404]);
  signInAs(userOf(owner.profile));
  assert.deepEqual([await status(task.id), await check(`draft:${owner.ids.post}`), await check(`opportunity:${owner.ids.opportunity}`)], [200, 200, 200]);
});

test("pages: each one is public on purpose or signs the user in itself, and the proxy covers the private ones", () => {
  const PUBLIC = ["", "pricing", "privacy", "terms", "refund-policy", "contact", "checkout", "checkout/success", "auth/[path]", "account-deleted"].map((path) => (path ? `app/${path}/page.tsx` : "app/page.tsx"));
  const proxy = readFileSync("proxy.ts", "utf8");
  const pages = filesUnder("app", "page.tsx");
  assert.deepEqual(PUBLIC.filter((page) => !pages.includes(page)), []);
  for (const page of pages.filter((file) => !PUBLIC.includes(file))) {
    // The proxy only looks at the cookie; the page checks the session, the grant and the profile
    assert.match(readFileSync(page, "utf8"), /await require(Profile|User)\(\)/, page);
    const segment = page.split("/")[1];
    if (segment !== "no-access") assert.ok(proxy.includes(`"/${segment}/:path*"`), `${page}: not in proxy.ts`);
  }
});

test("after sign-in only a path on this site is followed, whatever ?redirectTo= says", () => {
  for (const path of ["/dashboard", "/pricing?plan=pro", "/auth/sign-in?redirectTo=%2Fpricing", "/crm/1#notes"]) assert.equal(sameSitePath(path), path);
  const elsewhere = ["https://evil.example", "//evil.example", "/\\evil.example", "/\t/evil.example", "/\n/evil.example", "/.//evil.example", "/a/..//evil.example", "\t//evil.example", "javascript:alert(1)", "evil.example", "", undefined, null, ["/a"]];
  for (const value of elsewhere) assert.equal(sameSitePath(value), "/dashboard", JSON.stringify(value));
  // The sign-in library hands ?redirectTo= to these two without checking it
  const providers = readFileSync("app/providers.tsx", "utf8");
  assert.match(providers, /navigate=\{\(href\) => router\.push\(sameSitePath\(href\)\)\}/);
  assert.match(providers, /replace=\{\(href\) => router\.replace\(sameSitePath\(href\)\)\}/);
});

test("/dev/runs is only for internal accounts in production, testing mode or not", () => {
  const page = readFileSync("app/dev/runs/page.tsx", "utf8");
  assert.match(page, /if \(process\.env\.NODE_ENV === "production" && profile\.plan !== "internal"\) notFound\(\);/);
});

// ---- Limits -------------------------------------------------------------------------------

test("per-person limits: counted per person and window, by a keyed hash, and closed without the key", async () => {
  const [me, other] = [`test-${randomUUID()}`, `test-${randomUUID()}`];
  const now = new Date("2026-12-25T10:30:00Z");
  const { max, windowMs } = USER_LIMITS.verification_email;
  for (let i = 0; i < max; i++) assert.equal(await withinUserLimit("verification_email", me, now), true, `attempt ${i + 1}`);
  assert.equal(await withinUserLimit("verification_email", me, now), false);
  assert.equal(await withinUserLimit("verification_email", other, now), true, "someone else isn't affected");
  assert.equal(await withinUserLimit("slack", me, now), true, "nor is another limit");
  assert.equal(await withinUserLimit("verification_email", me, new Date(+now + windowMs)), true, "a new window");
  const keys = (await db.select({ key: s.publicRateLimitsTable.key }).from(s.publicRateLimitsTable)).map((row) => row.key);
  assert.ok(!keys.some((key) => key.includes(me) || key.includes(other)), "no id is stored");

  const secretKey = process.env.TOKEN_ENCRYPTION_KEY;
  delete process.env.TOKEN_ENCRYPTION_KEY;
  try {
    assert.equal(await withinUserLimit("slack", other, now), false);
  } finally {
    process.env.TOKEN_ENCRYPTION_KEY = secretKey;
  }
});

test("over the limit: the action refuses before it sends, calls or stores anything", async () => {
  const LIMITED: Record<string, UserLimit> = {
    resendVerificationAction: "verification_email",
    listSlackChannelsAction: "slack",
    chooseSlackChannelAction: "slack",
    sendTestNotificationAction: "slack",
    prepareCheckoutAction: "billing",
    changePlanAction: "billing",
    importOwnPostsAction: "csv_import",
    importPostsAction: "csv_import",
    duplicateDraftAction: "new_rows",
    addOpinionAction: "new_rows",
    addEvalCaseAction: "new_rows",
    addLeadNoteAction: "new_rows",
    logLeadInteractionAction: "new_rows",
    addObservationAction: "new_rows",
  };
  const owner = await seed();
  await db.insert(s.slackConnectionsTable).values({ profileId: owner.profile.id, teamId: "T1", teamName: "Team", scopes: "chat:write", encryptedBotToken: encryptToken("xoxb-T1"), channelId: "C0ALERTS01", channelName: "scout-alerts" });
  // Signed in with an unverified address, so there's an email to send
  const user = { ...userOf(owner.profile), emailVerified: false };
  signInAs(user);
  // Under the limit it works
  assert.deepEqual(await call("sendTestNotificationAction", []), { value: { ok: true, message: "Test sent to #scout-alerts. Check Slack." } });
  assert.match(String((await call("resendVerificationAction", []) as { value: string }).value), /^Sent\./);
  assert.deepEqual([slack.messages().length, sentVerifications.length], [1, 1]);

  for (const [limit, { windowMs, max }] of Object.entries(USER_LIMITS)) {
    // This window and the next, in case the hour turns while the test runs
    const start = Math.floor(Date.now() / windowMs) * windowMs;
    for (const id of [owner.profile.id, user.id]) {
      await db
        .insert(s.publicRateLimitsTable)
        .values([0, 1].map((n) => ({ key: `user:${limit}:${keyedHash("user", id)}`, windowStart: new Date(start + n * windowMs), hits: max })))
        .onConflictDoUpdate({ target: [s.publicRateLimitsTable.key, s.publicRateLimitsTable.windowStart], set: { hits: max } });
    }
  }
  const rows = await rowsOf(owner.profile.id);
  for (const name of Object.keys(LIMITED)) {
    const { value } = (await call(name, ACTIONS[name].calls(owner)[0])) as { value: string | { message: string } };
    assert.equal(typeof value === "string" ? value : value.message, TOO_MANY, name);
  }
  const checks = await routeOf("app/api/draft-checks/route.ts");
  const response = await checks.POST(request("/api", { method: "POST", body: JSON.stringify({ key: `draft:${owner.ids.post}`, texts: ["Text"] }) }), { params: Promise.resolve({}) });
  assert.equal(response.status, 429);
  assert.deepEqual([slack.messages().length, sentVerifications.length], [1, 1], "nothing more was sent");
  assert.deepEqual(await rowsOf(owner.profile.id), rows);
  // The ways to stop a subscription are never refused for being asked too often
  for (const name of ["cancelSubscriptionAction", "openBillingPortalAction"]) assert.notEqual(((await call(name, [])) as { value: { message: string } }).value.message, TOO_MANY, name);
});

// ---- Headers and the secret scan ----------------------------------------------------------

const headerMap = (env: Parameters<typeof securityHeaders>[0]) => new Map(securityHeaders(env).map(({ key, value }) => [key, value]));

test("headers: on every response; the full policy only reports until CSP_ENFORCED is exactly true", async () => {
  const [rule, ...others] = await nextConfig.headers!();
  assert.deepEqual([rule.source, others.length, nextConfig.poweredByHeader], ["/:path*", 0, false]);
  assert.deepEqual(rule.headers, securityHeaders());

  for (const value of [undefined, "false", "1", "TRUE"]) {
    const headers = headerMap({ NODE_ENV: "production", CSP_ENFORCED: value });
    assert.equal(headers.get("Content-Security-Policy"), "frame-ancestors 'none'; base-uri 'self'; object-src 'none'");
    assert.match(headers.get("Content-Security-Policy-Report-Only")!, /^default-src 'self'; /);
  }
  const enforced = headerMap({ NODE_ENV: "production", CSP_ENFORCED: "true" });
  assert.equal(enforced.get("Content-Security-Policy"), contentSecurityPolicy({ NODE_ENV: "production" }));
  assert.ok(!enforced.has("Content-Security-Policy-Report-Only"));
  assert.equal(enforced.get("X-Content-Type-Options"), "nosniff");
  assert.equal(enforced.get("X-Frame-Options"), "DENY");
  assert.equal(enforced.get("Strict-Transport-Security"), "max-age=63072000");
});

test("CSP: named hosts only, no eval outside development", () => {
  const policy = contentSecurityPolicy({ NODE_ENV: "production" });
  const directives = new Map(policy.split("; ").map((part) => [part.split(" ")[0], part.split(" ").slice(1)]));
  for (const [name, sources] of directives) {
    assert.ok(sources.length > 0, name);
    for (const source of sources) assert.match(source, /^('self'|'none'|'unsafe-inline'|data:|blob:|https:\/\/(\*\.paddle\.com|public\.profitwell\.com|pbs\.twimg\.com))$/, `${name} ${source}`);
  }
  for (const name of ["default-src", "script-src", "connect-src", "frame-src", "form-action", "frame-ancestors", "base-uri", "object-src"]) assert.ok(directives.has(name), name);
  assert.doesNotMatch(policy, /unsafe-eval|ws:/);
  assert.match(contentSecurityPolicy({ NODE_ENV: "development" }), /'unsafe-eval'.*ws:/);
});

test("secret scan: names the file, the kind and the first commit, never the value; .env.example is fine", () => {
  const fake = `npg_${"a1B2".repeat(4)}`;
  const diff = (file: string, line: string) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -0,0 +1 @@\n+${line}\n`;
  const log = `commit ${"b".repeat(40)}\n\n${diff("lib/a.ts", `const p = "${fake}"`)}commit ${"a".repeat(40)}\n\n${diff("lib/a.ts", `const p = "${fake}"`)}${diff("lib/b.ts", "const p = 1")}`;
  const found = secretsInHistory(log);
  assert.deepEqual([...found], [["lib/a.ts  Neon password", "aaaaaaa"]]);
  assert.deepEqual(sensitiveFiles([".env.example", ".env", "config/.env.local", "lib/env.ts", "keys/a.pem", ".env"]), [".env", "config/.env.local", "keys/a.pem"]);
});
