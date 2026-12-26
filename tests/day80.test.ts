// Day 80 test hardening. The switches that find fragile tests (reversed rows,
// another moment) do what they say; and actions so far only covered through
// their services run for real: Lead Scout's two card buttons, the actions
// behind a feature switch while it's off (the founding plan's: day67 and day75),
// and the two feed actions that record the first useful recommendation. X and
// OpenAI are mocked.
import "./setup/env";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { and, eq, inArray } from "drizzle-orm";

import db from "@/db";
import * as s from "@/db/schema";
import { COMPETITORS_OFF, LEAD_SCOUT_OFF } from "@/lib/features";

import { cleanup, getProfile, newProfile, rememberXUsage } from "./helpers/db";
import { automation, draft, lead, opportunity, peer, PRIVATE_MARKER, xConnection } from "./helpers/fixtures";
import { ai, installMocks, slack, x } from "./helpers/mocks";
import { rowsOf } from "./helpers/rows";
import { outcomeOf, signInAs, userOf } from "./helpers/session";
import { withMovedNow } from "./setup/clock";
import { hasNoRowOrder } from "./setup/rowOrder";

const SWITCHES = ["LEAD_SCOUT_ENABLED", "COMPETITOR_INTELLIGENCE_ENABLED"];
const on = (flag: string, value: boolean) => void (process.env[flag] = value ? "true" : "false");
/** Off by default, but the developer's .env may have them on */
const OFF_BY_DEFAULT = ["X_PUBLISHING_ENABLED", "HOOK_GENERATOR_ENABLED", "CONTENT_REPURPOSING_ENABLED", "VIDEO_SCRIPT_ENABLED", "INBOX_SPEED_ENABLED", "CONTENT_QUALITY_GATE_ENABLED", "CONTENT_QUALITY_AI_CHECK_ENABLED"];

before(async () => {
  for (const flag of OFF_BY_DEFAULT) on(flag, false);
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  signInAs(null);
  for (const calls of [ai.calls, x.calls, slack.calls]) calls.length = 0;
});
// env.ts has these two on for every test
afterEach(() => {
  SWITCHES.forEach((flag) => on(flag, true));
  delete process.env.PEER_REFRESH_ENABLED;
});

const noPaidCalls = () => assert.deepEqual([ai.calls, x.calls, slack.calls], [[], [], []]);

/** A signed-in user whose visit today is already recorded, so it isn't taken for a change */
async function signedIn() {
  const { requireProfile } = await import("@/lib/auth/session");
  const profile = await newProfile();
  signInAs(userOf(profile));
  await requireProfile();
  return getProfile(profile.id);
}

const eventsOf = (profileId: string, ...names: string[]) =>
  db.select({ name: s.analyticsEventsTable.name, props: s.analyticsEventsTable.props }).from(s.analyticsEventsTable).where(and(eq(s.analyticsEventsTable.profileId, profileId), inArray(s.analyticsEventsTable.name, names))).orderBy(s.analyticsEventsTable.name);
const activitiesOf = async (leadId: string) =>
  (await db.select({ kind: s.leadActivitiesTable.kind }).from(s.leadActivitiesTable).where(eq(s.leadActivitiesTable.leadId, leadId))).map((row) => row.kind);

// ---- The switches themselves ---------------------------------------------------------------

test("row order: only a statement whose own rows have no order counts", () => {
  for (const text of [
    `select "id" from "posts"`,
    `select * from (select "id" from "posts" order by "id") as t`,
    `select 'order by' as "order by" from "posts"`,
    `update "posts" set "content" = $1 returning "id"`,
    `with t as (select 1 order by 1) select * from t`,
  ]) assert.equal(hasNoRowOrder(text), true, text);
  for (const text of [`select "id" from "posts" ORDER\n BY "id"`, `insert into "posts" ("id") values ($1), ($2) returning "id"`, "begin"]) assert.equal(hasNoRowOrder(text), false, text);
});

test("another moment: now() moves, also where an INSERT leaves the column to its default", () => {
  const moved = "(now() + interval '5 milliseconds')";
  const at = (text: string) => withMovedNow(text, 5, new Map([["runs", new Set(["createdAt"])]]));
  assert.equal(at(`select * from "runs" where "createdAt" > now()`), `select * from "runs" where "createdAt" > ${moved}`);
  assert.equal(
    at(`insert into "runs" ("id", "createdAt") values (default, default), ($1, $2) returning "id"`),
    `insert into "runs" ("id", "createdAt") values (default, ${moved}), ($1, $2) returning "id"`,
    "only the now() default, and only where it was left out",
  );
  assert.equal(at(`insert into "runs" ("id") values (coalesce($1, $2)) on conflict do nothing`), `insert into "runs" ("createdAt", "id") values (${moved}, coalesce($1, $2)) on conflict do nothing`);
  assert.equal(at(`insert into "runs" ("id")\n  select $1::uuid where true`), `insert into "runs" ("createdAt", "id") select ${moved}, $1::uuid where true`);
  assert.equal(at(`insert into "runs" ("id") select distinct "id" from "posts"`), `insert into "runs" ("createdAt", "id") select distinct ${moved}, "id" from "posts"`);
  assert.equal(at(`insert into "other" ("id") values (default)`), `insert into "other" ("id") values (default)`);
});

// ---- Lead Scout's two card buttons ---------------------------------------------------------

/** A lead found by a scan, as the classifier leaves it: with the post it came from */
async function scannedLead(profileId: string) {
  const [run] = await db.insert(s.scoutRunsTable).values({ profileId, status: "completed" }).returning();
  const row = await lead(profileId);
  const [candidate] = await db
    .insert(s.scoutCandidatesTable)
    .values({ runId: run.id, profileId, platform: "x", platformPostId: row.platformPostId, authorHandle: row.authorHandle, content: row.content, url: "https://x.com/buyer/status/1", kind: "post", postedAt: row.postedAt, source: "x_api", topic: "SaaS", score: 77, scoredAt: new Date() })
    .returning();
  await db.update(s.leadsTable).set({ candidateId: candidate.id }).where(eq(s.leadsTable.id, row.id));
  return { ...row, candidateId: candidate.id, runId: run.id };
}

test("\"Generate reply\" on a lead: opens one conversation for its post, notes the start, pays nothing", async () => {
  const { startLeadReplyAction } = await import("@/actions/leads");
  const me = await signedIn();
  const found = await scannedLead(me.id);

  const first = await startLeadReplyAction(found.id);
  const [created, ...more] = await db.select().from(s.opportunitiesTable).where(eq(s.opportunitiesTable.profileId, me.id));
  assert.equal(more.length, 0);
  assert.deepEqual(first, { ok: true, href: `/opportunities/${created.id}` });
  assert.deepEqual([created.platformPostId, created.scoutRunId, created.status, created.score], [found.platformPostId, found.runId, "saved", 77]);
  assert.deepEqual(await activitiesOf(found.id), ["reply_started"], "started, not contacted");
  assert.deepEqual(await eventsOf(me.id, "lead_reply_started"), [{ name: "lead_reply_started", props: null }]);

  // Again: the same conversation
  assert.deepEqual(await startLeadReplyAction(found.id), first);
  assert.equal((await db.select().from(s.opportunitiesTable).where(eq(s.opportunitiesTable.profileId, me.id))).length, 1);
  noPaidCalls();
});

test("\"Generate reply\": a conversation Scout already has is used; a post that's gone is refused, with nothing recorded", async () => {
  const { startLeadReplyAction } = await import("@/actions/leads");
  const me = await signedIn();
  const known = await lead(me.id);
  const there = await opportunity(me.id);
  await db.update(s.opportunitiesTable).set({ platformPostId: known.platformPostId }).where(eq(s.opportunitiesTable.id, there.id));
  assert.deepEqual(await startLeadReplyAction(known.id), { ok: true, href: `/opportunities/${there.id}` });

  const removed = await scannedLead(me.id);
  await db.update(s.leadsTable).set({ contentRemovedAt: new Date() }).where(eq(s.leadsTable.id, removed.id));
  // Its scan result was deleted by retention, so there's nothing to build a conversation from
  const orphan = await lead(me.id);
  const rows = await rowsOf(me.id);
  for (const id of [removed.id, orphan.id]) assert.deepEqual(await startLeadReplyAction(id), { ok: false, message: "This post is no longer available for replies." });
  for (const id of [randomUUID(), "not-an-id"]) assert.deepEqual(await startLeadReplyAction(id), { ok: false, message: "Lead not found." });
  assert.deepEqual(await rowsOf(me.id), rows);
});

test("\"Open on X\" on a lead: noted as opened, the lead's status stays; nothing for an id that isn't there", async () => {
  const { leadOpenedAction } = await import("@/actions/leads");
  const me = await signedIn();
  const mine = await lead(me.id);
  assert.equal(await leadOpenedAction(mine.id), undefined);
  assert.deepEqual(await activitiesOf(mine.id), ["x_opened"]);
  const [after] = await db.select().from(s.leadsTable).where(eq(s.leadsTable.id, mine.id));
  assert.deepEqual([after.status, after.saved], [mine.status, mine.saved], "opened isn't contacted");
  assert.ok(after.lastActivityAt);
  assert.deepEqual(await eventsOf(me.id, "lead_opened_on_x"), [{ name: "lead_opened_on_x", props: null }]);

  const rows = await rowsOf(me.id);
  for (const id of [randomUUID(), "not-an-id"]) assert.equal(await leadOpenedAction(id), undefined);
  assert.deepEqual(await rowsOf(me.id), rows);
  noPaidCalls();
});

// ---- Behind a switch: off, the action itself refuses -----------------------------------------

test("off: the actions behind a feature switch refuse for that reason, change nothing and pay nothing", async () => {
  const me = await signedIn();
  const crmLead = await lead(me.id);
  await db.update(s.leadsTable).set({ saved: true, followUpAt: new Date(Date.now() - 3_600_000) }).where(eq(s.leadsTable.id, crmLead.id));
  const [note] = await db.insert(s.leadNotesTable).values({ leadId: crmLead.id, profileId: me.id, body: "Mine" }).returning();
  const aPeer = await peer(me.id);
  const post = await draft(me.id);
  const declined = await draft(me.id);
  await db.update(s.contentDraftsTable).set({ archivedAt: new Date() }).where(eq(s.contentDraftsTable.id, declined.id));
  await db.insert(s.inboxDecisionsTable).values({ profileId: me.id, itemKey: `draft:${declined.id}`, itemType: "post", decision: "declined", meta: { before: { at: new Date().toISOString(), status: "draft", archivedAt: null } } });
  const connection = await xConnection(me.id);
  const own = await draft(me.id, { origin: "studio" });
  const [approved] = await db.insert(s.xPublicationsTable).values({ profileId: me.id, draftId: own.id, xUserId: connection.xUserId, text: own.posts[0], status: "approved" }).returning();

  const leads = await import("@/actions/leads");
  const strategy = await import("@/actions/strategy");
  const content = await import("@/actions/content");
  const inbox = await import("@/actions/inbox");
  const publishing = await import("@/actions/publishing");
  const automations = await import("@/actions/automations");
  const onLeads = await automation(me.id, { trigger: "high_intent_lead", enabled: false });
  const leadRule = { name: "Leads", trigger: "high_intent_lead", actions: ["notify"] };
  const { runTaskAction } = await import("@/actions/agentTasks");
  const { selfCheckDraftAction } = await import("@/actions/quality");

  const icp = { product: "A tool for SaaS founders", audience: "Founders", problems: ["No customers"], industries: [], buyingSignals: [], excluded: [] };
  const inTwoDays = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const NO_PUBLISHING = "Publishing from Scout isn't available yet.";
  const refusals: [name: string, run: () => Promise<unknown>, message: string][] = [
    ["saveIcp", () => leads.saveIcpAction(icp), LEAD_SCOUT_OFF],
    ["suggestIcp", () => leads.suggestIcpAction(), LEAD_SCOUT_OFF],
    ["setLeadSaved", () => leads.setLeadSavedAction(crmLead.id, false), LEAD_SCOUT_OFF],
    ["startLeadReply", () => leads.startLeadReplyAction(crmLead.id), LEAD_SCOUT_OFF],
    ["setLeadStatus", () => leads.setLeadStatusAction(crmLead.id, "won"), LEAD_SCOUT_OFF],
    ["addLeadNote", () => leads.addLeadNoteAction(crmLead.id, "Another"), LEAD_SCOUT_OFF],
    ["editLeadNote", () => leads.editLeadNoteAction(note.id, "Changed"), LEAD_SCOUT_OFF],
    ["setFollowUp", () => leads.setFollowUpAction(crmLead.id, null), LEAD_SCOUT_OFF],
    ["completeFollowUp", () => leads.completeFollowUpAction(crmLead.id), LEAD_SCOUT_OFF],
    ["logLeadInteraction", () => leads.logLeadInteractionAction(crmLead.id, "contact"), LEAD_SCOUT_OFF],
    ["Home: save a lead", () => inbox.inboxActAction(`lead:${crmLead.id}`, "save"), LEAD_SCOUT_OFF],
    ["Home: follow-up done", () => inbox.inboxActAction(`followup:${crmLead.id}:1`, "done"), LEAD_SCOUT_OFF],
    ["create a lead automation", () => automations.createAutomationAction(leadRule as never), LEAD_SCOUT_OFF],
    ["edit a lead automation", () => automations.editAutomationAction(onLeads.id, leadRule), LEAD_SCOUT_OFF],
    ["turn on a lead automation", () => automations.toggleAutomationAction(onLeads.id, true), LEAD_SCOUT_OFF],
    ["lead brief", () => runTaskAction({ requestId: randomUUID(), confirm: true, type: "lead_brief", source: `lead:${crmLead.id}` } as never), "That lead isn't available."],
    ["addPeer", () => strategy.addPeerAction("someone"), COMPETITORS_OFF],
    ["setPeerSelected", () => strategy.setPeerSelectedAction(aPeer.id, true), COMPETITORS_OFF],
    // Its own switch is on below: comparing accounts being off is enough
    ["refreshPeer", () => strategy.refreshPeerAction(aPeer.id), "Live peer refreshes aren't enabled yet. Scout uses posts it already read in your scans."],
    ["generateHooks", () => content.generateHooksAction({ goal: "educate", topic: "Pricing" } as never), "Opening lines aren't available right now."],
    ["repurpose", () => content.repurposeAction({ target: "posts", goal: "educate", draftId: post.id } as never), "Reusing your writing isn't available right now."],
    ["videoScript", () => content.videoScriptAction({ seconds: 30, setup: "camera", goal: "educate", draftId: post.id } as never), "Video scripts aren't available right now."],
    ["selfCheckDraft", () => selfCheckDraftAction(`draft:${post.id}`, ["Some text"]), "The AI check isn't available right now."],
    ["approveForPublishing", () => publishing.approveForPublishingAction(post.id), NO_PUBLISHING],
    ["publishNow", () => publishing.publishNowAction(approved.id), NO_PUBLISHING],
    ["schedulePublication", () => publishing.schedulePublicationAction(approved.id, { date: inTwoDays, time: "10:00", timeZone: "UTC" }), NO_PUBLISHING],
  ];

  SWITCHES.forEach((flag) => on(flag, false));
  on("PEER_REFRESH_ENABLED", true);
  const rows = await rowsOf(me.id);
  for (const [name, run, message] of refusals) {
    const { value } = (await outcomeOf(run)) as { value: { ok: boolean; message: string } };
    assert.deepEqual([value?.ok, value?.message], [false, message], name);
    assert.deepEqual(await rowsOf(me.id), rows, name);
  }
  // These two answer per card, and "Open on X" answers nothing
  for (const [name, run, message] of [
    ["inboxBatch", () => inbox.inboxBatchAction([`draft:${post.id}`], "approve"), "That action isn't available here."],
    ["inboxUndo", () => inbox.inboxUndoAction([`draft:${declined.id}`], "decline"), "This can't be undone here."],
  ] as const) {
    const answer = await run();
    assert.ok(answer.ok && answer.results.length === 1, name);
    const { result } = answer.results[0];
    assert.deepEqual([result.ok, "message" in result && result.message], [false, message], name);
  }
  assert.equal(await leads.leadOpenedAction(crmLead.id), undefined);
  assert.deepEqual(await rowsOf(me.id), rows);
  noPaidCalls();
  assert.deepEqual(x.publish.requests, []);

  // Deleting still works, whatever the switch says
  assert.ok((await leads.deleteLeadNoteAction(note.id)).ok);
  assert.ok((await leads.deleteLeadAction(crmLead.id)).ok);
  assert.ok((await strategy.removePeerAction(aPeer.id)).ok);
});

// ---- The first useful recommendation, through the actions (Day 68 read their source) ---------

test("the feed's Save records the first useful recommendation once; dismissing or a failed save doesn't", async () => {
  const { setOpportunityStatusAction } = await import("@/actions/opportunities");
  const me = await signedIn();
  const useful = () => eventsOf(me.id, "first_useful_recommendation");
  const [one, two] = [await opportunity(me.id), await opportunity(me.id)];
  assert.deepEqual(await setOpportunityStatusAction(one.id, "dismissed"), { ok: true });
  assert.deepEqual(await setOpportunityStatusAction(randomUUID(), "saved"), { ok: false });
  assert.deepEqual(await useful(), []);
  assert.deepEqual(await setOpportunityStatusAction(one.id, "saved"), { ok: true });
  assert.deepEqual(await setOpportunityStatusAction(two.id, "saved"), { ok: true });
  assert.deepEqual(await useful(), [{ name: "first_useful_recommendation", props: null }]);
});

test("\"Reply on X\" records it too, without the reply's text; a refused reply records nothing", async () => {
  const { recordReplyIntentAction } = await import("@/actions/replyIntents");
  const me = await signedIn();
  const names = ["first_reply_on_x", "first_useful_recommendation", "reply_on_x_clicked"];
  const target = await opportunity(me.id);
  const reply = (over: object = {}) => ({ opportunityId: target.id, replyId: null, text: `${PRIVATE_MARKER} my words`, source: "x_web_intent" as const, ...over });

  assert.equal((await recordReplyIntentAction(reply({ text: "   " }))).ok, false);
  assert.equal((await recordReplyIntentAction(reply({ opportunityId: randomUUID() }))).ok, false);
  assert.deepEqual(await eventsOf(me.id, ...names), []);

  assert.deepEqual(await recordReplyIntentAction(reply()), { ok: true });
  assert.deepEqual(await recordReplyIntentAction(reply({ source: "clipboard" })), { ok: true });
  assert.deepEqual((await eventsOf(me.id, ...names)).map((event) => event.name), ["first_reply_on_x", "first_useful_recommendation", "reply_on_x_clicked", "reply_on_x_clicked"], "the two firsts once, the clicks each time");
  const stored = (await rowsOf(me.id)).get("analytics_events") ?? [];
  assert.ok(stored.length > 0 && !stored.some((row) => row.includes(PRIVATE_MARKER)));
  noPaidCalls();
});
