// Day 65 release controls: comparing accounts and the trend history are off
// unless their flag is exactly "true". Off, nothing new is collected, nothing
// stored reaches a page, a plan or an AI prompt, and cleanup, removal and
// deletion work as before. Private beta access: nobody gets in, runs or
// spends without a valid grant (migration 54). X and OpenAI are mocked.
import "./setup/env";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { and, eq } from "drizzle-orm";

import db from "@/db";
import { deleteProfileData } from "@/db/queries/accountDeletions";
import { getSpendPlan, userSpendMicros } from "@/db/queries/apiSpend";
import { nextAutomations } from "@/db/queries/automations";
import { deleteEndedGrants, profilesWithoutOpenGrant } from "@/db/queries/betaGrants";
import { competitorPostRows } from "@/db/queries/competitors";
import { removeXContent, storedXIds } from "@/db/queries/compliance";
import { profilesToPrepare } from "@/db/queries/inbox";
import { deletePeer, ingestPeerStats, listPeers } from "@/db/queries/peers";
import { getProfileById, getProfileByUserId, getStoredProfileById, getStoredProfileByUserId } from "@/db/queries/profiles";
import { getActiveStrategy, getExperiments, getPlanTask, getPlanTasks } from "@/db/queries/strategy";
import { deleteExpiredTrendSnapshots } from "@/db/queries/trends";
import { getDueXConnections } from "@/db/queries/xConnections";
import * as s from "@/db/schema";
import { visibleBrief } from "@/lib/autopilot/tasks";
import { type BetaGrant, canClaim, grantState, resolveAccess } from "@/lib/beta/access";
import { monthKey, reserveSpend, spendAs, SpendCapError } from "@/lib/billing/spend";
import { competitorIntelligenceEnabled, COMPETITORS_OFF, trendHistoryEnabled } from "@/lib/features";
import { buildPlan, loadAutopilot } from "@/services/autopilot/autopilot";
import { runTask } from "@/services/autopilot/tasks";
import { enterScout } from "@/services/beta/access";
import { extendGrant, grantAccess, revokeAccess } from "@/services/beta/grants";
import { getBillingOverview } from "@/services/billing/account";
import { loadCompetitorIntelligence } from "@/services/competitors/intelligence";
import { generateIdeas } from "@/services/content/studio";
import { trendSnapshotCutoff } from "@/services/scheduler/cleanup";
import { runSchedulerTick } from "@/services/scheduler/tick";
import { addPeer, isPeerRefreshEnabled, loadPeers, refreshPeer } from "@/services/strategy/peers";
import { generateStrategy, loadStrategyView } from "@/services/strategy/strategist";
import { computeTrends } from "@/services/trends/compute";
import { loadTrendHistory } from "@/services/trends/history";

import { cleanup, getProfile, newProfile, rememberXUsage, trackProfile, trackXUser } from "./helpers/db";
import { automation, onPlan, xConnection } from "./helpers/fixtures";
import { ai, installMocks, nextId, x } from "./helpers/mocks";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const competitors = (on: boolean) => void (process.env.COMPETITOR_INTELLIGENCE_ENABLED = on ? "true" : "false");
const history = (on: boolean) => void (process.env.TREND_HISTORY_ENABLED = on ? "true" : "false");

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  ai.calls.length = 0;
  ai.requests.length = 0;
  ai.strategy = null;
  x.calls.length = 0;
  competitors(true);
  history(true);
});
afterEach(() => {
  competitors(true);
  history(true);
  delete process.env.PEER_REFRESH_ENABLED;
});

const HANDLES = ["rivalone", "rivaltwo"];
const RIVAL = /rivalone|rivaltwo/;

/** Two tracked accounts with 14 posts each in the shared cache, read 3 days after posting (a reading that can be compared) */
async function competitorUser() {
  const me = await newProfile();
  const brain = me.interestBrain as unknown as { data: { topics: { name: string }[] } };
  await db
    .update(s.profilesTable)
    .set({ interestBrain: { ...brain, data: { ...brain.data, topics: ["onboarding", "pricing"].map((name) => ({ ...brain.data.topics[0], name })) } } as never })
    .where(eq(s.profilesTable.id, me.id));
  const authors: string[] = [];
  for (const handle of HANDLES) {
    const userId = nextId();
    authors.push(userId);
    trackXUser(userId);
    await db.insert(s.xAccountsTable).values({ platformUserId: userId, handle }).onConflictDoNothing();
    await db.insert(s.xPostsTable).values(
      Array.from({ length: 14 }, (_, i) => ({
        platformPostId: nextId(),
        authorPlatformUserId: userId,
        authorHandle: handle,
        content: i % 2 ? "Pricing is hard for founders." : "Why do onboarding flows lose people?",
        url: `https://x.com/${handle}/status/${i}`,
        kind: "post" as const,
        metrics: { likes: 10, replies: i % 2 ? 2 : 9, reposts: 1, impressions: 1000 },
        postedAt: new Date(Date.now() - (4 + i * 3) * DAY),
        fetchedAt: new Date(Date.now() - (1 + i * 3) * DAY),
        metricsFetchedAt: new Date(Date.now() - (1 + i * 3) * DAY),
      })),
    );
    await db.insert(s.growthPeersTable).values({ profileId: me.id, platformUserId: userId, handle, bio: "SaaS founder", followers: 5000, source: "manual", lookedUpAt: new Date() });
  }
  return { profile: await getProfile(me.id), authors };
}

const statsOf = (profileId: string) =>
  db.select({ id: s.peerPostStatsTable.platformPostId }).from(s.peerPostStatsTable).innerJoin(s.growthPeersTable, eq(s.growthPeersTable.id, s.peerPostStatsTable.peerId)).where(eq(s.growthPeersTable.profileId, profileId));
const snapshotsOf = (profileId: string) => db.select().from(s.trendSnapshotsTable).where(eq(s.trendSnapshotsTable.profileId, profileId));

/** A completed scan whose posts make one trend */
async function scanWithPosts(profileId: string, at: Date) {
  const [run] = await db.insert(s.scoutRunsTable).values({ profileId, status: "completed", createdAt: at, startedAt: at, completedAt: at }).returning();
  for (const author of ["a", "b", "c"]) {
    const id = nextId();
    await db.insert(s.scoutCandidatesTable).values({
      runId: run.id, profileId, platform: "x", platformPostId: id, authorHandle: author, authorPlatformUserId: `${author}-id`, content: `Synthetic ${id}: pricing pages`,
      url: `https://x.com/${author}/status/${id}`, kind: "post", postedAt: new Date(at.getTime() - HOUR), source: "x_api", topic: "Pricing pages for SaaS", score: 80, scoredAt: at,
    });
  }
}

// ---- The switches --------------------------------------------------------------------------

test("both features are off unless the value is exactly \"true\"", () => {
  for (const value of [undefined, "", "false", "TRUE", "1", "yes", " true"]) {
    for (const [name, enabled] of [["COMPETITOR_INTELLIGENCE_ENABLED", competitorIntelligenceEnabled], ["TREND_HISTORY_ENABLED", trendHistoryEnabled]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
      assert.equal(enabled(), false, `${name}=${value}`);
    }
  }
});

test("one switch doesn't move the other", () => {
  competitors(false);
  assert.equal(trendHistoryEnabled(), true);
  competitors(true);
  history(false);
  assert.equal(competitorIntelligenceEnabled(), true);
});

test("the page and the actions check on the server, before they read or change anything", () => {
  const page = readFileSync("app/competitors/page.tsx", "utf8");
  const gate = page.indexOf("if (!competitorIntelligenceEnabled()) notFound();");
  assert.ok(gate > 0 && gate < page.indexOf("await loadCompetitorIntelligence("), "direct URL: 404 before any load");
  const actions = readFileSync("actions/strategy.ts", "utf8");
  const select = actions.slice(actions.indexOf("function setPeerSelectedAction"));
  assert.ok(select.indexOf("competitorIntelligenceEnabled()") < select.indexOf("await setPeerSelected("));
});

// ---- Competitor Intelligence off --------------------------------------------------------------

test("off: adding and refreshing accounts is refused before X, nothing is collected, removing still works", async () => {
  const { profile } = await competitorUser();
  competitors(false);
  process.env.PEER_REFRESH_ENABLED = "true";
  assert.deepEqual(await addPeer(profile, "someoneelse"), { ok: false, message: COMPETITORS_OFF });
  const [saved] = await listPeers(profile.id);
  assert.equal(isPeerRefreshEnabled(), false, "its own flag isn't enough");
  assert.equal((await refreshPeer(profile, saved.id)).ok, false);
  assert.equal(await ingestPeerStats(await listPeers(profile.id), ["pricing"]), 0);
  assert.deepEqual(await statsOf(profile.id), []);
  assert.deepEqual(x.calls, []);
  assert.deepEqual(ai.calls, []);
  assert.equal(await deletePeer(profile.id, saved.id), true);
  assert.equal((await listPeers(profile.id)).length, 1);
});

test("off: stored stats are read by nothing, and are back when it's on", async () => {
  const { profile } = await competitorUser();
  await loadCompetitorIntelligence(profile);
  const stored = await statsOf(profile.id);
  assert.equal(stored.length, 28);
  assert.ok((await competitorPostRows(profile.id)).length > 0);

  competitors(false);
  assert.deepEqual(await competitorPostRows(profile.id), []);
  assert.deepEqual(await loadPeers(profile, null), []);
  assert.doesNotMatch(JSON.stringify(await loadCompetitorIntelligence(profile)), RIVAL);
  assert.equal((await statsOf(profile.id)).length, 28, "the switch deletes nothing");

  competitors(true);
  assert.equal((await loadPeers(profile, null)).length, 2);
});

test("off: a new growth plan is written without other accounts", async () => {
  const { profile } = await competitorUser();
  await loadCompetitorIntelligence(profile);
  competitors(false);
  const result = await generateStrategy(profile, { objective: "find_customers", weeklyMinutes: 120, peerMode: "recommended" });
  assert.ok(result.ok, result.message);
  const request = JSON.stringify(ai.requests.at(-1));
  assert.doesNotMatch(request, RIVAL);
  const input = JSON.parse(String(ai.requests.at(-1)!.input));
  assert.ok(!input.evidence.some((e: { kind: string }) => e.kind === "peer"));
  const view = await loadStrategyView(profile, null);
  assert.equal(view.comparing, false);
  assert.deepEqual(view.peers, []);
  assert.deepEqual(x.calls, []);
});

test("off: a plan written earlier shows none of what rested on other accounts; the row is untouched", async () => {
  const { profile } = await competitorUser();
  // Every recommendation and task cites the first peer item
  ai.strategy = (input) => {
    const items = input.evidence as { id: string; kind: string }[];
    const peer = items.find((i) => i.kind === "peer")!.id;
    const own = items.find((i) => i.kind !== "peer")!.id;
    return {
      summary: "Accounts like yours open with questions.",
      priorities: [{ title: "Open with questions", why: "Peers do.", evidenceIds: [peer] }, { title: "Show your work", why: "Your profile says so.", evidenceIds: [own] }],
      doMore: [], toTest: [], doLess: [],
      tasks: [
        { day: 0, title: "Write a question post", objective: "Open better", activity: "Write one post that opens with a question.", reason: "As peers do.", effortMinutes: 20, module: "studio", evidenceIds: [peer] },
        { day: 1, title: "Write about your product", objective: "Be known for it", activity: "Write one post about your product.", reason: "From your profile.", effortMinutes: 20, module: "studio", evidenceIds: [own] },
      ],
      experiments: [{ title: "Question vs statement", hypothesis: "Questions get more replies.", dimension: "hook", variantA: "question", variantB: "statement", metric: "replies", durationDays: 7, actions: ["Post 5 of each"] }],
      experimentReviews: [], roadmap: [],
    };
  };
  const written = await generateStrategy(profile, { objective: "find_customers", weeklyMinutes: 120, peerMode: "recommended" });
  assert.ok(written.ok, written.message);
  const on = (await getActiveStrategy(profile.id))!;
  assert.ok(on.evidence.items.some((i) => i.kind === "peer"), "the fixture has peer evidence");
  const tasksOn = await getPlanTasks(profile.id, on.id);
  const peerIds = on.evidence.items.filter((i) => i.kind === "peer").map((i) => i.id);
  const fromPeers = tasksOn.filter((t) => t.evidenceIds.some((id) => peerIds.includes(id)));
  assert.ok(fromPeers.length > 0 && fromPeers.length < tasksOn.length);
  const proposedOn = (await getExperiments(profile.id)).filter((e) => e.status === "proposed");
  assert.equal(proposedOn.length, 1);
  const [rowBefore] = await db.select().from(s.growthStrategiesTable).where(eq(s.growthStrategiesTable.id, on.id));

  competitors(false);
  const off = (await getActiveStrategy(profile.id))!;
  assert.doesNotMatch(JSON.stringify([off.evidence, off.content]), RIVAL);
  assert.ok(!off.evidence.items.some((i) => i.kind === "peer"));
  assert.ok(!off.content!.summary.includes("Accounts like yours"));
  assert.deepEqual(off.content!.priorities.map((p) => p.title), ["Show your work"]);
  assert.deepEqual((await getPlanTasks(profile.id, on.id)).map((t) => t.id), tasksOn.filter((t) => !fromPeers.includes(t)).map((t) => t.id));
  assert.equal(await getPlanTask(profile.id, fromPeers[0].id), undefined, "nor by its id");
  assert.equal((await getExperiments(profile.id)).filter((e) => e.status === "proposed").length, 0);
  const [rowAfter] = await db.select().from(s.growthStrategiesTable).where(eq(s.growthStrategiesTable.id, on.id));
  assert.deepEqual(rowAfter, rowBefore);

  competitors(true);
  assert.equal((await getPlanTasks(profile.id, on.id)).length, tasksOn.length);
  assert.equal((await getExperiments(profile.id)).filter((e) => e.status === "proposed").length, proposedOn.length);
});

test("off: Autopilot plans no comparing step, and one planned earlier says only that it isn't available", async () => {
  const { profile } = await competitorUser();
  await loadCompetitorIntelligence(profile);
  const built = await buildPlan(profile, { goal: "improve_content" });
  assert.ok(built.ok);
  const before = (await loadAutopilot(profile)).plan!.steps.filter((step) => step.kind === "competitor_topic");
  assert.ok(before.length > 0);

  competitors(false);
  const steps = (await loadAutopilot(profile)).plan!.steps.filter((step) => step.kind === "competitor_topic");
  assert.equal(steps.length, before.length);
  for (const step of steps) {
    assert.deepEqual([step.status, step.href, step.title, step.reason, step.facts], ["unavailable", null, "Compare with other accounts", COMPETITORS_OFF, []]);
  }

  const { profile: other } = await competitorUser();
  assert.ok((await buildPlan(other, { goal: "improve_content" })).ok);
  const fresh = (await loadAutopilot(other)).plan!;
  assert.ok(!fresh.steps.some((step) => ["competitor_topic", "competitors", "setup_peers"].includes(step.kind)), fresh.steps.map((step) => step.kind).join());
  assert.deepEqual(ai.calls, []);
});

test("off: a Scout Team research brief neither uses nor asks for other accounts", async () => {
  const { profile } = await competitorUser();
  await loadCompetitorIntelligence(profile);
  competitors(false);
  const built = await buildPlan(profile, { goal: "improve_content" });
  assert.ok(built.ok);
  const result = await runTask(profile, { type: "research_brief", source: `plan:${built.planId}`, planId: built.planId, requestId: randomUUID(), confirm: true });
  assert.ok(result.ok, JSON.stringify(result));
  const [task] = await db.select().from(s.agentTasksTable).where(eq(s.agentTasksTable.profileId, profile.id));
  assert.ok(task.result);
  assert.doesNotMatch(JSON.stringify(task.result), /competitor|rivalone|rivaltwo/i);
});

test("off: a brief kept from before loses its competitor facts", () => {
  const brief = {
    kind: "research" as const,
    summary: "What Scout knows.",
    sections: [
      { title: "Topics", items: [{ text: "You write about onboarding." }, { text: "Pricing is rarely covered (Competitor Intelligence).", ref: { type: "competitor" as const } }] },
      { title: "Missing information", items: [{ text: "Competitor evidence: add accounts." }] },
    ],
    nextAction: "Write about pricing: it comes from Competitor Intelligence.",
  } as unknown as Parameters<typeof visibleBrief>[0];
  const gone = { trends: new Set<string>(), leadGone: false };
  assert.match(JSON.stringify(visibleBrief(brief, gone)), /Competitor Intelligence/);
  const off = JSON.stringify(visibleBrief(brief, { ...gone, competitors: true }));
  assert.doesNotMatch(off, /competitor/i);
  assert.match(off, /You write about onboarding/);
});

test("off: a structure sent with the request never reaches the AI", async () => {
  const me = await newProfile();
  const profile = await getProfile(me.id);
  assert.ok((await generateIdeas(profile, { goal: "educate", pattern: "hook:problem" })).ok);
  assert.match(String(ai.requests.at(-1)!.instructions), /other accounts' posts/);
  competitors(false);
  const other = await getProfile((await newProfile()).id);
  assert.ok((await generateIdeas(other, { goal: "educate", pattern: "hook:problem" })).ok, "Content Studio itself works");
  assert.doesNotMatch(JSON.stringify(ai.requests.at(-1)), /other accounts' posts/);
  assert.equal(JSON.parse(String(ai.requests.at(-1)!.input)).structure ?? null, null);
});

test("off: removal, stored ids for X compliance and account deletion still cover peer data", async () => {
  const { profile, authors } = await competitorUser();
  await loadCompetitorIntelligence(profile);
  competitors(false);
  // A post of the account that stays: rows come back in no fixed order, and one of authors[1]'s would be counted twice below
  const [first] = await db
    .select({ id: s.peerPostStatsTable.platformPostId })
    .from(s.peerPostStatsTable)
    .innerJoin(s.growthPeersTable, eq(s.growthPeersTable.id, s.peerPostStatsTable.peerId))
    .where(and(eq(s.growthPeersTable.profileId, profile.id), eq(s.growthPeersTable.platformUserId, authors[0])))
    .limit(1);
  assert.ok((await storedXIds("users", 100_000)).includes(authors[0]));
  assert.ok((await storedXIds("tweets", 100_000)).includes(first.id));
  await removeXContent({ postIds: [first.id] }, "deleted");
  assert.ok(!(await statsOf(profile.id)).some((row) => row.id === first.id));
  await removeXContent({ authorIds: [authors[1]] }, "suspended");
  assert.equal((await statsOf(profile.id)).length, 13, "only the other account's posts are left");
  assert.ok(await deleteProfileData(profile.id));
  assert.deepEqual(await statsOf(profile.id), []);
});

// ---- Trend history off ---------------------------------------------------------------------------

test("history off: trends are computed, no snapshot is recorded, no history is read; retention still runs", async () => {
  const me = await newProfile();
  // Far in the past, so retention can't touch any other row
  const old = new Date("2001-03-01T12:00:00.000Z");
  await scanWithPosts(me.id, new Date(old.getTime() - 2 * HOUR));
  history(false);
  await computeTrends(me.id, old);
  const trends = await db.select().from(s.trendsTable).where(eq(s.trendsTable.profileId, me.id));
  assert.equal(trends.length, 1, "Trend Scout works");
  assert.deepEqual(await snapshotsOf(me.id), []);
  assert.equal(await loadTrendHistory(me.id, trends[0], old), null);

  history(true);
  await computeTrends(me.id, old);
  assert.equal((await snapshotsOf(me.id)).length, 1);
  assert.notEqual(await loadTrendHistory(me.id, trends[0], old), null);

  history(false);
  assert.equal(await loadTrendHistory(me.id, trends[0], old), null, "a stored one isn't read either");
  assert.equal(await deleteExpiredTrendSnapshots(trendSnapshotCutoff(new Date(old.getTime() + 40 * DAY)), 100), 1);
  assert.deepEqual(await snapshotsOf(me.id), []);
});

// ---- Private beta access: the rules ------------------------------------------------------------------

const NOW = new Date("2026-12-19T12:00:00.000Z");
const at = (days: number) => new Date(NOW.getTime() + days * DAY);
const grant = (extra: Partial<BetaGrant> = {}): BetaGrant => ({ email: "guest@example.test", userId: "u1", plan: "starter", expiresAt: at(30), revokedAt: null, ...extra });
const guest = { email: "Guest@Example.test ", emailVerified: true };

test("claiming: only the invited address, only verified, only once, only while it's valid", () => {
  const open = grant({ userId: null });
  assert.equal(canClaim(open, guest, NOW), true);
  assert.equal(canClaim(open, { ...guest, emailVerified: false }, NOW), false);
  assert.equal(canClaim(open, { email: "other@example.test", emailVerified: true }, NOW), false);
  assert.equal(canClaim(grant(), guest, NOW), false, "already someone's");
  assert.equal(canClaim(grant({ userId: null, expiresAt: NOW }), guest, NOW), false);
  assert.equal(canClaim(grant({ userId: null, revokedAt: at(-1) }), guest, NOW), false);
});

test("a grant's state: revoked wins over expired; it ends the moment it expires", () => {
  assert.equal(grantState(grant(), NOW), "active");
  assert.equal(grantState(grant({ userId: null }), NOW), "unclaimed");
  assert.equal(grantState(grant({ expiresAt: NOW }), NOW), "expired");
  assert.equal(grantState(grant({ expiresAt: at(-1), revokedAt: at(-2) }), NOW), "revoked");
  assert.equal(grantState(grant({ plan: null, expiresAt: null }), NOW), "active");
});

test("access: no grant, someone else's or an unclaimed one gives nothing, whatever the stored plan", () => {
  for (const stored of ["free", "starter", "pro", "internal"] as const) {
    assert.deepEqual(resolveAccess(undefined, "u1", stored, NOW), { allowed: false, reason: "not_invited" });
    assert.deepEqual(resolveAccess(grant({ userId: "u2" }), "u1", stored, NOW), { allowed: false, reason: "not_invited" });
    assert.deepEqual(resolveAccess(grant({ userId: null }), "u1", stored, NOW), { allowed: false, reason: "not_invited" });
    assert.deepEqual(resolveAccess(grant({ revokedAt: NOW }), "u1", stored, NOW), { allowed: false, reason: "revoked" });
  }
});

test("plans: the free Starter lifts only Free; paid and Internal stay what they are; it never gives more", () => {
  const plan = (stored: "free" | "starter" | "pro" | "internal", g = grant()) => {
    const access = resolveAccess(g, "u1", stored, NOW);
    return access.allowed ? access.plan : access.reason;
  };
  assert.deepEqual(["free", "starter", "pro", "internal"].map((p) => plan(p as "free")), ["starter", "starter", "pro", "internal"]);
  const accessOnly = grant({ plan: null, expiresAt: null });
  assert.equal(plan("free", accessOnly), "free");
  assert.equal(plan("internal", accessOnly), "internal");
  const ended = grant({ expiresAt: at(-1) });
  assert.deepEqual(["free", "starter", "pro", "internal"].map((p) => plan(p as "free", ended)), ["expired", "starter", "pro", "expired"], "who pays keeps access");
});

// ---- Private beta access: stored grants --------------------------------------------------------------

const person = () => {
  const id = `test-${randomUUID()}`;
  return { id, email: `${id}@Example.test`, emailVerified: true };
};
const invite = async (email: string, days = 30) => {
  const result = await grantAccess({ email, starter: true, days, grantedBy: "tests" });
  assert.ok(result.ok);
  return result.grant;
};
/** Signed in and let in; the profile is cleaned up with the file */
async function enter(user: ReturnType<typeof person>, now = new Date()) {
  const entry = await enterScout(user, now);
  if (entry.ok) trackProfile(entry.profile.id);
  return entry;
}
const DENIED = { ok: false, reason: "no_access" };
const noProfile = async (userId: string) => assert.equal(await getStoredProfileByUserId(userId), undefined, "no profile was created");
const endGrant = (userId: string, set: Partial<s.BetaGrantRow>) => db.update(s.betaGrantsTable).set(set).where(eq(s.betaGrantsTable.userId, userId));

test("uninvited or unverified: no profile, no access", async () => {
  const stranger = person();
  assert.deepEqual(await enter(stranger), DENIED);
  await noProfile(stranger.id);

  const invited = person();
  await invite(invited.email);
  assert.deepEqual(await enter({ ...invited, emailVerified: false }), DENIED, "the invited address, not verified");
  await noProfile(invited.id);
  assert.deepEqual(await enter({ ...person(), email: stranger.email }), DENIED, "another address");
});

test("an invitation is claimed once, by the verified address, also by many requests at once", async () => {
  const user = person();
  await invite(user.email.toUpperCase());
  const entries = await Promise.all(Array.from({ length: 5 }, () => enter(user)));
  const again = await enter(user);
  assert.ok(again.ok);
  assert.equal(again.profile.plan, "starter");
  assert.deepEqual(entries.map((e) => e.ok && e.profile.id), entries.map(() => again.profile.id), "all let in, one profile");
  assert.equal((await getStoredProfileByUserId(user.id))!.plan, "free", "the stored plan isn't touched");
  const billing = await getBillingOverview(again.profile);
  assert.ok(billing.plan === "starter" && billing.freeStarterUntil && !billing.subscription, "shown as free, no subscription made up");

  const impostor = { ...person(), email: user.email };
  assert.deepEqual(await enter(impostor), DENIED, "another sign-in with the same address gets nothing");
  await noProfile(impostor.id);
});

test("a second open invitation for the same person is refused, by the service and by the database", async () => {
  const user = person();
  await invite(user.email);
  assert.equal((await grantAccess({ email: user.email, starter: true, days: 30, grantedBy: "tests" })).ok, false);
  await assert.rejects(db.insert(s.betaGrantsTable).values({ email: user.email.toLowerCase(), grantedBy: "tests" }));
  await assert.rejects(db.insert(s.betaGrantsTable).values({ email: "Mixed@Case.test", grantedBy: "tests" }), "stored lowercase only");
  await assert.rejects(db.insert(s.betaGrantsTable).values({ email: "a@example.test", plan: "pro", expiresAt: at(1), grantedBy: "tests" }), "never more than Starter");
  await assert.rejects(db.insert(s.betaGrantsTable).values({ email: "a@example.test", plan: "starter", grantedBy: "tests" }), "Starter always ends");
});

test("revoked: the open session, stored reads, paid requests and background work stop at once; others aren't affected", async () => {
  const user = person();
  const grantRow = await invite(user.email);
  const entry = await enter(user);
  assert.ok(entry.ok);
  const { profile } = entry;
  const other = await newProfile();
  for (const id of [profile.id, other.id]) {
    await db.update(s.profilesTable).set({ autoScanEnabled: true, onboardingCompleted: true, autoPrepareEnabled: true, nextScanAt: new Date(Date.now() - HOUR) }).where(eq(s.profilesTable.id, id));
    await automation(id);
  }
  await db.insert(s.scanJobsTable).values({ profileId: profile.id });
  assert.ok((await profilesToPrepare(new Date(), 0, 10_000)).some((p) => p.id === profile.id));

  assert.ok((await revokeAccess(grantRow.id, { reason: "test" })).ok);
  assert.deepEqual(await enter(user), DENIED, "the same signed-in user, the next request");
  assert.equal(await getProfileById(profile.id), undefined);
  assert.equal(await getProfileByUserId(user.id), undefined);
  for (const kind of ["openai", "x"] as const) {
    await assert.rejects(spendAs(profile.id, () => reserveSpend(kind, 0.001)), SpendCapError);
  }
  assert.ok(!(await profilesToPrepare(new Date(), 0, 10_000)).some((p) => p.id === profile.id));
  assert.deepEqual((await nextAutomations(new Date(), 100, [profile.id, other.id])).map((a) => a.profileId), [other.id]);

  // The job queued before the revocation, and a due scan that mustn't be queued again
  await db.update(s.profilesTable).set({ autoScanEnabled: false }).where(eq(s.profilesTable.id, other.id));
  x.calls.length = 0;
  const tick = await runSchedulerTick({ cleanup: false, automationProfileIds: [] });
  assert.deepEqual(tick.outcomes.filter((o) => o.profileId === profile.id).map((o) => [o.status, o.reason]), [["skipped", "no_access"]]);
  await runSchedulerTick({ cleanup: false, automationProfileIds: [] });
  assert.equal((await db.select().from(s.scanJobsTable).where(eq(s.scanJobsTable.profileId, profile.id))).length, 1, "never queued again");
  assert.deepEqual([x.calls.length, ai.calls.length], [0, 0]);
  assert.ok(await getProfileById(other.id), "someone else's access stays");
});

test("expired: the same stop, with nobody having to do anything; extending brings it back with the same data", async () => {
  const user = person();
  const grantRow = await invite(user.email, 1);
  const entry = await enter(user);
  assert.ok(entry.ok);
  assert.deepEqual(await enter(user, at(400)), DENIED);
  await endGrant(user.id, { expiresAt: new Date(Date.now() - 1000) });
  assert.equal(await getProfileById(entry.profile.id), undefined);
  await assert.rejects(spendAs(entry.profile.id, () => reserveSpend("x", 0.001)), SpendCapError);

  const extended = await extendGrant(grantRow.id, { days: 10, grantedBy: "tests" });
  assert.ok(extended.ok);
  const back = await enter(user);
  assert.ok(back.ok);
  assert.equal(back.profile.id, entry.profile.id);
  const rows = await db.select().from(s.betaGrantsTable).where(eq(s.betaGrantsTable.userId, user.id));
  assert.deepEqual(rows.map((r) => r.revokedReason).sort(), ["replaced", null].sort(), "the old one stays as history");
});

test("an invitation that ended before its first use creates nothing", async () => {
  const user = person();
  const grantRow = await invite(user.email);
  await db.update(s.betaGrantsTable).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(s.betaGrantsTable.id, grantRow.id));
  assert.deepEqual(await enter(user), DENIED);
  await noProfile(user.id);
});

test("budget: Starter's $4 cap applies to the same month's usage; nothing resets when the grant comes or goes", async () => {
  const me = await newProfile();
  await db.update(s.profilesTable).set({ usageLimitOverrides: null }).where(eq(s.profilesTable.id, me.id));
  const month = monthKey();
  const spend = (usd: number) => spendAs(me.id, () => reserveSpend("x", usd));
  await spend(0.4);
  await assert.rejects(spend(0.2), SpendCapError, "Free's own cap");

  await endGrant(me.userId, { plan: "starter", expiresAt: new Date(Date.now() + DAY) });
  assert.equal((await getProfileById(me.id))!.plan, "starter");
  assert.equal(await userSpendMicros(me.id, month), 400_000, "what was used stays counted");
  await spend(3.5);
  await assert.rejects(spend(0.2), SpendCapError, "$4 in all, not $4 more");

  await endGrant(me.userId, { plan: null, expiresAt: null });
  assert.equal((await getProfileById(me.id))!.plan, "free");
  await assert.rejects(spend(0.001), SpendCapError, "back on Free, over its cap");
  assert.equal(await userSpendMicros(me.id, month), 3_900_000);
});

test("paid wins over the free Starter, outlives its end, and not a revocation; Internal never comes from a grant", async () => {
  const me = await newProfile();
  await endGrant(me.userId, { plan: "starter", expiresAt: new Date(Date.now() + DAY) });
  await onPlan(me.id, "pro");
  assert.equal((await getProfileById(me.id))!.plan, "pro");
  assert.equal((await getSpendPlan(me.id))!.plan, "pro");
  await endGrant(me.userId, { expiresAt: new Date("2001-01-01T00:00:00.000Z") });
  assert.equal((await getProfileById(me.id))!.plan, "pro");
  await deleteEndedGrants(90, new Date("2001-06-01T00:00:00.000Z"), 100);
  assert.ok(await getProfileById(me.id), "the grant that still lets them in isn't cleaned up");
  await endGrant(me.userId, { revokedAt: new Date() });
  assert.equal(await getProfileById(me.id), undefined);
  assert.equal(await getSpendPlan(me.id), null);
  assert.equal((await getStoredProfileById(me.id))!.plan, "pro", "billing still sees what is stored");
});

test("automatic growth collection sees the plan in effect", async () => {
  const me = await newProfile();
  const connection = await xConnection(me.id);
  await db.update(s.xConnectionsTable).set({ nextCollectionAt: new Date(Date.now() - HOUR) }).where(eq(s.xConnectionsTable.id, connection.id));
  const due = async () => (await getDueXConnections(["starter", "pro"], new Date(), 100)).some((row) => row.connection.profileId === me.id);
  assert.equal(await due(), false, "Free");
  await endGrant(me.userId, { plan: "starter", expiresAt: new Date(Date.now() + DAY) });
  assert.equal(await due(), true);
  await endGrant(me.userId, { expiresAt: new Date(Date.now() - DAY) });
  assert.equal(await due(), false);
});

test("existing accounts: bound by profile id, the plan stays; the last internal account can't be revoked by accident", async () => {
  const me = await newProfile();
  await db.delete(s.betaGrantsTable).where(eq(s.betaGrantsTable.userId, me.userId));
  await onPlan(me.id, "internal");
  assert.ok((await profilesWithoutOpenGrant()).some((p) => p.id === me.id), "reported before the deploy");
  assert.equal(await getProfileById(me.id), undefined);
  const given = await grantAccess({ email: "owner@example.test", profileId: me.id, starter: false, days: null, grantedBy: "tests" });
  assert.ok(given.ok);
  assert.equal((await getProfileById(me.id))!.plan, "internal");
  assert.ok(!(await profilesWithoutOpenGrant()).some((p) => p.id === me.id));

  const refused = await revokeAccess(given.grant.id, { reason: "oops" });
  assert.match(refused.ok ? "" : refused.message, /last internal account/);
  assert.ok(await getProfileById(me.id), "still in");
  assert.ok((await revokeAccess(given.grant.id, { reason: "meant it", allowLastOwner: true })).ok);
  assert.equal(await getProfileById(me.id), undefined);
});

test("deleting an account deletes its grants; ended ones go after 90 days", async () => {
  const me = await newProfile();
  assert.ok(await deleteProfileData(me.id));
  assert.equal((await db.select().from(s.betaGrantsTable).where(eq(s.betaGrantsTable.userId, me.userId))).length, 0);

  // Far in the past, so no other row is old enough to be touched
  const old = new Date("2001-06-01T00:00:00.000Z");
  const ago = (days: number) => new Date(old.getTime() - days * DAY);
  const mail = (n: number) => `test-${randomUUID()}-${n}@example.test`;
  await db.insert(s.betaGrantsTable).values([
    { email: mail(1), grantedBy: "tests", revokedAt: ago(91) },
    { email: mail(2), grantedBy: "tests", plan: "starter", expiresAt: ago(91) },
    { email: mail(3), grantedBy: "tests", revokedAt: ago(89) },
  ]);
  assert.equal(await deleteEndedGrants(90, old, 100), 2);
});

test("every way in checks the grant on the server", () => {
  const session = readFileSync("lib/auth/session.ts", "utf8");
  const require = session.slice(session.indexOf("export const requireProfile"), session.indexOf("export async function getProfileReadOnly"));
  assert.ok(require.includes("await enterScout(user)"));
  // requireUser (signed in, not necessarily invited) only where no profile is made and nothing is spent
  const users: string[] = [];
  for (const dir of ["app", "actions", "services", "components"]) {
    for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
      if (/\.tsx?$/.test(file) && /\brequireUser\(\)/.test(readFileSync(`${dir}/${file}`, "utf8"))) users.push(`${dir}/${file.replaceAll("\\", "/")}`);
    }
  }
  assert.deepEqual(users.sort(), ["actions/account.ts", "app/no-access/page.tsx"]);
});
