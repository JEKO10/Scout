// Day 66b1: Lead Scout is off unless LEAD_SCOUT_ENABLED is exactly "true"
// (off in the private beta while X's rule on individual profiling is
// unclear). Off: no post is checked for buying intent and no customer profile
// is drafted (no AI call), and no stored lead reaches Home, the Convert lane,
// Autopilot, the Scout Team, automations, growth plans, the Radar, content
// ideas or a reply prompt. Deleting a lead still works. Synthetic data only;
// X and OpenAI are mocked.
import "./setup/env";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { getLeadForBrief, leadIntentTotals } from "@/db/queries/agentTasks";
import { getRecentLeadProblems } from "@/db/queries/content";
import { getCrmLead } from "@/db/queries/crm";
import { dueAutomationItems, dueFollowUps, freshLeads } from "@/db/queries/inbox";
import { getLead, getLeadByOpportunity, getLeads } from "@/db/queries/leads";
import { getRadarContext } from "@/db/queries/opportunities";
import { getActiveStrategy, getPlanTasks, getStrategyModuleCounts } from "@/db/queries/strategy";
import * as s from "@/db/schema";
import { LEAD_TRIGGERS } from "@/lib/automations/types";
import { type AgentBrief, visibleBrief } from "@/lib/autopilot/tasks";
import { LEAD_SCOUT_OFF, leadScoutEnabled } from "@/lib/features";
import { moduleLink } from "@/lib/strategy/types";
import { eventsFor } from "@/services/automations/engine";
import { createAutomation, editAutomation, removeAutomation, toggleAutomation } from "@/services/automations/manage";
import { buildPlan, loadAutopilot } from "@/services/autopilot/autopilot";
import { runTask } from "@/services/autopilot/tasks";
import { loadDailyBriefing } from "@/services/briefing/dailyBriefing";
import { actOnItem, loadInbox } from "@/services/inbox/inbox";
import { classifyLeads } from "@/services/leads/classify";
import { addNote, changeLeadStatus, removeLead, saveLeadToCrm, scheduleFollowUp } from "@/services/leads/crm";
import { saveIcp, suggestIcp } from "@/services/leads/icp";
import { generateReplies } from "@/services/replies/generateReply";
import { runScout } from "@/services/scout/runScout";
import { generateStrategy } from "@/services/strategy/strategist";

import { cleanup, getProfile, newProfile, rememberXUsage, watch } from "./helpers/db";
import { automation, customerDiscoveryUser, draft, lead, opportunity, PRIVATE_MARKER } from "./helpers/fixtures";
import { addTweets, ai, installMocks, x } from "./helpers/mocks";

const leads = (on: boolean) => void (process.env.LEAD_SCOUT_ENABLED = on ? "true" : "false");
const leadCalls = () => ai.calls.filter((call) => call === "lead_judgments" || call === "lead_profile").length;

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  ai.calls.length = 0;
  ai.requests.length = 0;
  x.calls.length = 0;
  leads(true);
});
afterEach(() => {
  leads(true);
  ai.strategy = null;
});

const icp = {
  product: "An AI tool that helps SaaS founders find their first customers on X.",
  audience: "Early-stage SaaS founders",
  problems: ["finding first customers"],
  industries: ["SaaS"],
  buyingSignals: ["asking for customer acquisition advice"],
  excluded: [],
};

/** A lead saved in the CRM whose follow-up is due */
async function dueFollowUpLead(profileId: string) {
  const row = await lead(profileId, { author: "followme" });
  await db.update(s.leadsTable).set({ saved: true, followUpAt: new Date(Date.now() - 3_600_000) }).where(eq(s.leadsTable.id, row.id));
  return row;
}

// ---- The switch ----------------------------------------------------------------------------

test("off unless the value is exactly \"true\"", () => {
  for (const value of [undefined, "", "false", "TRUE", "1", "yes", " true"]) {
    if (value === undefined) delete process.env.LEAD_SCOUT_ENABLED;
    else process.env.LEAD_SCOUT_ENABLED = value;
    assert.equal(leadScoutEnabled(), false, `LEAD_SCOUT_ENABLED=${value}`);
  }
  leads(true);
  assert.equal(leadScoutEnabled(), true);
});

test("pages refuse on the server before any read, and the menu hides them", () => {
  for (const [file, load] of [
    ["app/leads/page.tsx", "getLeads("],
    ["app/crm/page.tsx", "getCrmLeads("],
  ] as const) {
    const page = readFileSync(file, "utf8");
    const gate = page.indexOf("if (!leadScoutEnabled()) notFound();");
    assert.ok(gate > 0 && gate < page.indexOf(load), `${file}: 404 before any load`);
  }
  // A lead's page 404s when its one read (getCrmLead, null while off: tested below) finds nothing
  assert.match(readFileSync("app/crm/[id]/page.tsx", "utf8"), /const data = await getCrmLead\(profile\.id, id\);\s*if \(!data\) notFound\(\);/);
  assert.match(readFileSync("components/AppHeader.tsx", "utf8"), /showLeads=\{leadScoutEnabled\(\)\}/);
  const nav = readFileSync("components/AppNav.tsx", "utf8");
  assert.match(nav, /href: "\/leads".*leads: true/);
  assert.match(nav, /href: "\/crm".*leads: true/);
});

test("the deploy check treats it as something that must stay off", () => {
  assert.match(readFileSync("scripts/ops/check-deploy-config.ts", "utf8"), /"LEAD_SCOUT_ENABLED"\]/);
});

// ---- Nothing new is judged -----------------------------------------------------------------

test("off: a scan checks no post for buying intent, with no AI call; on again, it does", async () => {
  const p = await newProfile({ maxLeadChecksPerRun: 3 });
  await saveIcp(p, icp);
  const user = `l66b1${Date.now()}`;
  addTweets(user, 3);
  await watch(p.id, [user]);

  leads(false);
  const result = await runScout(p.id);
  assert.equal(result.status, "completed");
  if (result.status === "completed") assert.equal(result.stats.leads?.skippedReason, "Lead Scout is off");
  assert.equal(leadCalls(), 0, "no lead AI call");
  assert.deepEqual(await getLeads(p.id, {}), []);
  const candidates = await db.select().from(s.scoutCandidatesTable).where(eq(s.scoutCandidatesTable.profileId, p.id));
  assert.ok(candidates.length > 0 && candidates.every((c) => c.leadCheckedAt === null), "nothing marked as checked");

  leads(true);
  assert.ok(result.status === "completed");
  const stats = await classifyLeads(await getProfile(p.id), result.run.id);
  assert.ok(stats.checked > 0, "checked once it's on");
});

test("off: no customer profile is drafted or saved (before the AI call)", async () => {
  const p = await newProfile();
  leads(false);
  assert.deepEqual(await suggestIcp(p), { ok: false, message: LEAD_SCOUT_OFF });
  assert.deepEqual(await saveIcp(p, icp), { ok: false, message: LEAD_SCOUT_OFF });
  assert.equal(leadCalls(), 0);
  assert.equal((await getProfile(p.id)).leadProfile, null);
});

// ---- Stored leads reach nothing ------------------------------------------------------------

test("off: the CRM can't be worked on, but a lead can still be deleted", async () => {
  const me = await newProfile();
  const l = await lead(me.id);
  const profile = await getProfile(me.id);
  leads(false);
  for (const result of [
    await saveLeadToCrm(profile, l.id, true),
    await changeLeadStatus(profile, l.id, "contacted"),
    await addNote(profile, l.id, "Call them"),
    await scheduleFollowUp(profile, l.id, { date: "2030-01-01" }),
  ]) {
    assert.deepEqual(result, { ok: false, message: LEAD_SCOUT_OFF });
  }
  const unchanged = await getLead(me.id, l.id);
  assert.equal(unchanged?.saved, false);
  assert.equal(unchanged?.status, "new");
  assert.equal(await getCrmLead(me.id, l.id), null, "the lead's page reads nothing (404)");
  assert.equal((await removeLead(profile, l.id)).ok, true, "deleting still works");
  assert.equal(await getLead(me.id, l.id), undefined);
});

test("off: Home shows no lead or follow-up, and a lead card left open can't be acted on", async () => {
  const me = await newProfile();
  const fresh = await lead(me.id, { score: 95 });
  await dueFollowUpLead(me.id);
  await draft(me.id);
  const now = new Date();
  assert.equal((await freshLeads(me.id, now, 72)).length, 1, "the fixture is a Home lead while on");

  leads(false);
  assert.deepEqual(await freshLeads(me.id, now, 72), []);
  assert.deepEqual(await dueFollowUps(me.id, now, 72), []);
  const profile = await getProfile(me.id);
  const inbox = await loadInbox(profile, now);
  assert.ok(inbox.items.length > 0, "other cards stay");
  assert.ok(inbox.items.every((i) => i.type !== "lead" && !i.key.startsWith("followup:")), "no lead or follow-up card");
  assert.doesNotMatch(JSON.stringify(inbox), new RegExp(`${PRIVATE_MARKER}|/crm/`));
  assert.deepEqual(await actOnItem(profile, `lead:${fresh.id}`, "save"), { ok: false, message: LEAD_SCOUT_OFF });
  assert.deepEqual(await actOnItem(profile, `lead:${fresh.id}`, "dismiss"), { ok: false, message: LEAD_SCOUT_OFF });
  assert.equal((await getLead(me.id, fresh.id))?.saved, false);
});

test("off: the Daily Mission has no Convert lane pointing to Lead Scout", async () => {
  const me = await newProfile();
  await draft(me.id);
  await lead(me.id, { score: 95 });
  const now = new Date();
  const profile = await getProfile(me.id);

  leads(false);
  const inbox = await loadInbox(profile, now);
  const mission = await loadDailyBriefing(profile, inbox, now);
  assert.equal(mission.state, "plan");
  assert.ok(!mission.lanes.some((l) => l.lane === "convert"), "no empty Convert lane");
  assert.ok(mission.priorities.every((p) => !p.key.startsWith("lead:")));
  assert.doesNotMatch(JSON.stringify(mission), /\/leads|\/crm/);
});

test("off: Autopilot plans no lead step, and a stored one says nothing about the lead", async () => {
  const { profile, lead: l } = await customerDiscoveryUser();
  const before = (await loadAutopilot(profile)).plan!;
  assert.ok(before.steps.some((s) => s.kind === "lead"), "a lead step while on");

  leads(false);
  const kept = (await loadAutopilot(profile)).plan!;
  for (const step of kept.steps.filter((s) => s.kind === "lead" || s.kind === "setup_leads")) {
    assert.equal(step.status, "unavailable");
    assert.equal(step.href, null);
    assert.equal(step.reason, LEAD_SCOUT_OFF);
  }
  const view = await loadAutopilot(profile);
  // The plan, its Scout Team and the task options: no author, no link to Lead Scout or the CRM
  assert.doesNotMatch(JSON.stringify(view), new RegExp(`/crm/|/leads|${l.authorHandle}`));

  // A new plan for finding customers is built without Lead Scout
  const other = await newProfile();
  await lead(other.id);
  const built = await buildPlan(await getProfile(other.id), { goal: "find_customers" });
  assert.ok(built.ok);
  const plan = (await loadAutopilot(await getProfile(other.id))).plan!;
  assert.ok(plan.steps.every((s) => s.kind !== "lead" && s.kind !== "setup_leads"));
});

test("off: the Scout Team can't brief on a lead, and research sees no lead counts", async () => {
  const { profile, planId, lead: l } = await customerDiscoveryUser();
  leads(false);
  assert.equal(await getLeadForBrief(profile.id, l.id), undefined);
  assert.deepEqual(await leadIntentTotals(profile.id, new Date()), { total: 0, high: 0 });
  const result = await runTask(profile, { type: "lead_brief", source: `lead:${l.id}`, planId, requestId: randomUUID(), confirm: true });
  assert.equal(result.ok, false);
  assert.equal(ai.calls.length, 0);
});

test("off: automations on lead triggers can't be created, changed or turned on, and find nothing", async () => {
  const me = await newProfile();
  const profile = await getProfile(me.id);
  // Automations first: "new lead" events are the leads that arrive after it
  const onLeads = await automation(me.id, { trigger: "high_intent_lead" });
  const onFollowUps = await automation(me.id, { trigger: "followup_due", enabled: false });
  await lead(me.id);
  await dueFollowUpLead(me.id);
  await db.insert(s.automationItemsTable).values({ profileId: me.id, automationId: onLeads.id, kind: "review", eventKey: "lead:x", sourceModule: "Lead Scout", entityType: "lead", entityId: randomUUID(), title: "Synthetic lead item", href: "/crm/x" });
  const now = new Date();
  assert.ok((await eventsFor(onLeads, now)).length > 0, "events while on");
  assert.ok((await dueAutomationItems(me.id, now, 72)).some((i) => i.entityType === "lead"), "a lead item on Home while on");

  leads(false);
  assert.deepEqual(LEAD_TRIGGERS, ["high_intent_lead", "followup_due"]);
  for (const a of [onLeads, onFollowUps]) assert.deepEqual(await eventsFor(a, now), [], `${a.trigger}: no events`);
  const input = { name: "Customers", description: "", trigger: "high_intent_lead", conditions: {}, actions: ["notify"], enabled: true };
  assert.deepEqual(await createAutomation(profile, input), { ok: false, message: LEAD_SCOUT_OFF });
  assert.deepEqual(await createAutomation(profile, { ...input, trigger: "followup_due" }), { ok: false, message: LEAD_SCOUT_OFF });
  assert.deepEqual(await editAutomation(profile, onLeads.id, { ...input, trigger: "new_opportunity" }), { ok: false, message: LEAD_SCOUT_OFF });
  assert.deepEqual(await toggleAutomation(profile, onFollowUps.id, true), { ok: false, message: LEAD_SCOUT_OFF });
  assert.equal((await toggleAutomation(profile, onLeads.id, false)).ok, true, "turning off works");
  assert.equal((await removeAutomation(profile, onLeads.id)).ok, true, "deleting works");
  assert.ok((await createAutomation(profile, { ...input, trigger: "new_opportunity" })).ok, "other triggers are unaffected");
  assert.ok((await dueAutomationItems(me.id, now, 72)).every((i) => i.entityType !== "lead"), "no lead item on Home");
});

test("off: plans, the Radar, content ideas and replies get nothing from Lead Scout", async () => {
  const me = await newProfile();
  await db.update(s.profilesTable).set({ leadProfile: icp }).where(eq(s.profilesTable.id, me.id));
  const o = await opportunity(me.id);
  const l = await lead(me.id);
  await db.update(s.leadsTable).set({ opportunityId: o.id, platformPostId: o.platformPostId }).where(eq(s.leadsTable.id, l.id));
  const now = new Date();
  assert.equal((await getStrategyModuleCounts(me.id, now)).leads.total, 1, "counted while on");
  assert.equal((await getRadarContext(me.id, [o])).leads.size, 1, "marked while on");

  leads(false);
  assert.deepEqual((await getStrategyModuleCounts(me.id, now)).leads, { highIntentNew: 0, total: 0 });
  assert.equal((await getRadarContext(me.id, [o])).leads.size, 0);
  assert.deepEqual(await getRecentLeadProblems(me.id), []);
  assert.equal(await getLeadByOpportunity(me.id, o.id), undefined);
  const result = await generateReplies(me.id, o.id, { styles: ["natural", "stronger_take"] });
  assert.equal(result.status, "generated");
  assert.doesNotMatch(String(ai.requests.at(-1)?.input ?? ""), /Possible customer \(Lead Scout\)/);

  // A growth-plan task about leads links to the plan, not the CRM
  assert.deepEqual(moduleLink("leads", false), { href: "/strategy", label: "Growth Strategy" });
  assert.equal(moduleLink("leads", true)?.href, "/crm");
  assert.equal(moduleLink("studio", false)?.href, "/studio");
});

test("off: a Scout Team brief kept from before shows nothing from Lead Scout or the CRM", () => {
  const research: AgentBrief = {
    kind: "research",
    title: "Research",
    sections: [
      { title: "What Scout knows", items: [{ text: "Your topics: SaaS", ref: { type: "brain" } }, { text: "3 possible customers found by Lead Scout, 1 with high buying intent and still open", ref: { type: "crm" } }] },
    ],
    nextAction: null,
  };
  const lead: AgentBrief = { kind: "lead", title: "Lead", sections: [{ title: "Who", items: [{ text: "@buyer on X", ref: { type: "lead", id: "l1" } }] }], nextAction: null };
  const gone = { trends: new Set<string>(), leadGone: false };
  assert.equal(JSON.stringify(visibleBrief(research, gone)).includes("Lead Scout"), true, "shown while on");
  assert.doesNotMatch(JSON.stringify(visibleBrief(research, { ...gone, leads: true })), /Lead Scout|crm/);
  assert.equal(visibleBrief(research, { ...gone, leads: true })!.sections[0].items.length, 1, "other facts stay");
  assert.equal(visibleBrief(lead, { ...gone, leads: true }), null);
});

test("off: a new growth plan offers no Lead Scout module, and a lead task the model returns is dropped", async () => {
  const me = await newProfile();
  ai.strategy = (input) => {
    const own = (input.evidence as { id: string }[])[0].id;
    return {
      summary: "Build a baseline.",
      priorities: [{ title: "Show your work", why: "Your profile says so.", evidenceIds: [own] }],
      doMore: [], toTest: [], doLess: [],
      tasks: [
        { day: 0, title: "Write about your product", objective: "Be known for it", activity: "Write one post about your product.", reason: "From your profile.", effortMinutes: 20, module: "studio", evidenceIds: [own] },
        { day: 1, title: "Review leads in your CRM", objective: "Find customers", activity: "Open your CRM and contact one lead.", reason: "Customers.", effortMinutes: 20, module: "leads", evidenceIds: [own] },
      ],
      experiments: [], experimentReviews: [],
      roadmap: [1, 2, 3, 4].map((week) => ({ week, objective: `Week ${week}`, activities: ["Post twice", "Reply three times"], milestone: "A first baseline", modules: ["studio", "leads"], measure: ["replies per post"] })),
    };
  };
  leads(false);
  const result = await generateStrategy(await getProfile(me.id), { objective: "find_customers", weeklyMinutes: 120, peerMode: "recommended" });
  assert.ok(result.ok, result.message);
  const request = ai.requests.at(-1)!;
  assert.doesNotMatch(String(request.instructions), /review leads in CRM/);
  assert.equal("leads" in (JSON.parse(String(request.input)).modules as Record<string, string>), false);
  const plan = (await getActiveStrategy(me.id))!;
  const tasks = await getPlanTasks(me.id, plan.id);
  assert.ok(tasks.length > 0 && tasks.every((t) => t.module !== "leads"), "no task for Lead Scout");
  assert.ok(JSON.stringify(plan.content).includes("studio") && !/"leads"/.test(JSON.stringify(plan.content?.roadmap ?? [])), "no roadmap module for Lead Scout");
});

test("off deletes nothing: everything is back when it's on", async () => {
  const me = await newProfile();
  await lead(me.id, { score: 95 });
  leads(false);
  assert.deepEqual(await freshLeads(me.id, new Date(), 72), []);
  assert.equal((await getLeads(me.id, {})).length, 1, "stored leads stay (retention and deletion still see them)");
  leads(true);
  assert.equal((await freshLeads(me.id, new Date(), 72)).length, 1);
});
