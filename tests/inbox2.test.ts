// Day 44 Approval Inbox 2.0: readiness-aware order that's stable across
// refreshes, "why" facts from stored data only, decisions that hold across
// tabs (an approved text never changes afterwards), no paid AI for a card
// that's decided or whose post was removed, and a phone-width layout.
// OpenAI and X are mocked; the database is the isolated test branch.
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { getDraft } from "@/db/queries/content";
import * as s from "@/db/schema";
import { assembleInbox, compareItems, conversationSignals, type InboxSources } from "@/lib/inbox/assemble";
import { AI_ACTIONS, cardSpec } from "@/lib/inbox/cards";
import { actOnItem, DECIDED_MESSAGE, loadInbox, reviseText, saveText } from "@/services/inbox/inbox";

import { cleanup, newProfile, rememberXUsage } from "./helpers/db";
import { ai, installMocks, nextId, x } from "./helpers/mocks";

const HOUR = 3_600_000;

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  ai.calls.length = 0;
  ai.failFormats.length = 0;
  ai.incompleteFormats.length = 0;
  delete process.env.X_PUBLISHING_ENABLED;
  delete process.env.INBOX_AUTO_PREPARE_ENABLED;
});

const ago = (h: number) => new Date(Date.now() - h * HOUR);

function sources(partial: Partial<InboxSources>): InboxSources {
  return { conversations: [], leads: [], posts: [], reminders: [], recommendations: [], ...partial };
}

const conv = (id: string, score: number | null, { ageHours = 20, reply = null as string | null, topic = "saas" as string | null, reason = "You've built onboarding flows." } = {}) => ({
  id,
  authorHandle: "a",
  content: `post ${id}`,
  postUrl: null,
  platformPostId: `p-${id}`,
  score,
  topic,
  reason,
  postedAt: ago(ageHours),
  createdAt: ago(ageHours),
  reply: reply ? { id: `r-${id}`, content: reply } : null,
});

// ---- Ordering (pure) -------------------------------------------------------------------

test("ordering: a ready reply and a ready post come before a stronger conversation that still needs preparing", () => {
  const items = assembleInbox(
    sources({
      conversations: [conv("strong", 79), conv("ready", 60, { reply: "a reply" })],
      posts: [{ id: "d1", text: "draft", why: "From today's growth plan.", topic: null, createdAt: ago(3) }],
    }),
    new Set(),
    { avoidTopics: [] },
    new Date(),
  );
  assert.deepEqual(items.map((i) => i.key), ["opportunity:ready", "draft:d1", "opportunity:strong"]);
});

test("ordering: the same on every refresh, whatever order the rows came in; missing scores sink, not crash", () => {
  const rows = [conv("b", 70), conv("a", 70), conv("c", null), conv("d", 70, { ageHours: 10 })];
  const build = (list: typeof rows) => assembleInbox(sources({ conversations: list }), new Set(), { avoidTopics: [] }, new Date()).map((i) => i.key);
  const first = build(rows);
  assert.deepEqual(build([...rows].reverse()), first);
  assert.deepEqual(first, ["opportunity:d", "opportunity:a", "opportunity:b"], "newer first at equal score, then by id; capped at 3");

  const same = { rank: 3, score: 50, at: "2026-11-24T10:00:00.000Z" };
  assert.ok(compareItems({ ...same, key: "a" }, { ...same, key: "b" }) < 0);
});

// ---- Explanations (pure) ---------------------------------------------------------------

test("why: the scoring's stored reason, plus facts Scout has stored; nothing invented", () => {
  const core = new Set(["saas onboarding"]);
  assert.deepEqual(conversationSignals({ topic: "SaaS onboarding", score: 85 }, core, false), ["One of your core topics: SaaS onboarding", "Strong match for your Scout Brain"]);
  assert.deepEqual(conversationSignals({ topic: "Crypto", score: 85 }, core, true), ["Shown lower: you declined this topic before"]);
  assert.deepEqual(conversationSignals({ topic: null, score: null }, core, false), [], "no data, no claim");

  const [reply] = assembleInbox(sources({ conversations: [conv("r", 70, { reply: "text", reason: "They ask about onboarding, which you've written about." })] }), new Set(), { avoidTopics: [] }, new Date(), new Set(), core);
  assert.equal(reply.why, "They ask about onboarding, which you've written about.");
  for (const item of [reply]) {
    const words = `${item.why} ${(item.signals ?? []).join(" ")}`;
    assert.doesNotMatch(words, /impression|engagement rate|likely to|predict|%/i);
  }
});

// ---- Actions (pure) --------------------------------------------------------------------

test("cards: every AI action is marked; publishing actions only on publishing cards", () => {
  assert.deepEqual([...AI_ACTIONS].sort(), ["prepare", "regenerate", "write_reply"]);
  for (const type of ["post", "reply", "conversation", "lead", "recommendation", "reminder"] as const) {
    const spec = cardSpec({ type, prepare: type === "reminder" ? ["post"] : undefined });
    const actions = [spec.primary, ...spec.secondary].map((a) => a.action);
    assert.ok(!actions.includes("publish_now") && !actions.includes("schedule"), `${type} offers no publishing`);
  }
});

// ---- Stored state ------------------------------------------------------------------------

async function opportunity(profileId: string, { ageHours = 1, removed = false, score = 85 } = {}) {
  const at = ago(ageHours);
  const [run] = await db.insert(s.scoutRunsTable).values({ profileId, status: "completed" }).returning();
  const [row] = await db
    .insert(s.opportunitiesTable)
    .values({
      scoutRunId: run.id,
      profileId,
      platform: "x",
      platformPostId: nextId(),
      postUrl: "https://x.com/a/status/1",
      authorHandle: "founder",
      content: "How do you onboard your first SaaS customers?",
      score,
      topic: "SaaS onboarding",
      reason: "You've built onboarding flows.",
      createdAt: at,
      postedAt: at,
      ...(removed ? { contentRemovedAt: new Date(), contentRemovedReason: "deleted" as const } : {}),
    })
    .returning();
  return row;
}

async function replyFor(opportunityId: string, text = "Start with the one job they hired you for.") {
  const [row] = await db.insert(s.repliesTable).values({ opportunityId, variant: "natural", originalContent: text, content: text }).returning();
  return row;
}

async function scoutDraft(profileId: string, text = "Most founders look for customers in the wrong place.") {
  const [row] = await db
    .insert(s.contentDraftsTable)
    .values({ profileId, title: "Prepared", goal: "build_authority", format: "post", tone: "conversational", length: "medium", posts: [text], topic: "first customers", origin: "scout" })
    .returning();
  return row;
}

test("Home never shows a removed or expired conversation, and a removed post can't be answered or approved", async () => {
  const me = await newProfile();
  const fresh = await opportunity(me.id);
  const removed = await opportunity(me.id, { removed: true });
  const old = await opportunity(me.id, { ageHours: 72 });
  const keys = (await loadInbox(me)).items.map((i) => i.key);
  assert.ok(keys.includes(`opportunity:${fresh.id}`));
  assert.ok(!keys.includes(`opportunity:${removed.id}`) && !keys.includes(`opportunity:${old.id}`));

  const write = await actOnItem(me, `opportunity:${removed.id}`, "write_reply");
  assert.equal(write.ok, false);
  await replyFor(removed.id);
  const approve = await actOnItem(me, `opportunity:${removed.id}`, "approve");
  assert.equal(approve.ok, false);
  assert.equal(ai.calls.length, 0, "no paid call for a removed post");
  assert.equal(x.calls.length, 0, "viewing and acting on Home reads nothing from X");
});

test("edit, then approve: the approved text is exactly what was saved, and it can't change afterwards", async () => {
  const me = await newProfile();
  const draft = await scoutDraft(me.id);
  const key = `draft:${draft.id}`;
  const edited = "Most founders look for customers in the wrong place. Start where they already talk.";
  assert.ok((await saveText(me, key, edited)).ok);
  const approved = await actOnItem(me, key, "approve");
  assert.ok(approved.ok && approved.copyText === edited, "Copy hands over the saved text exactly");

  // Another tab still has the editor open
  const late = await saveText(me, key, "Something else entirely.");
  assert.deepEqual(late, { ok: false, message: DECIDED_MESSAGE });
  assert.equal((await getDraft(me.id, draft.id))!.posts[0], edited);
  const regenerate = await reviseText(me, key, { type: "regenerate" }, edited);
  assert.equal(regenerate.ok, false);
  assert.equal(ai.calls.length, 0, "no paid regeneration of a decided card");
});

test("two tabs: approve and decline at once leave one decision; a repeat runs nothing", async () => {
  const me = await newProfile();
  const opp = await opportunity(me.id);
  await replyFor(opp.id);
  const key = `opportunity:${opp.id}`;
  const [a, b] = await Promise.all([actOnItem(me, key, "approve"), actOnItem(me, key, "decline")]);
  assert.ok(a.ok && b.ok);
  assert.equal([a, b].filter((r) => r.ok && r.already).length, 1, "exactly one of them ran");
  const decisions = await db.select().from(s.inboxDecisionsTable).where(eq(s.inboxDecisionsTable.itemKey, key));
  assert.equal(decisions.length, 1);
  const again = await actOnItem(me, key, "approve");
  assert.ok(again.ok && again.already);
});

test("a conversation dismissed in one tab isn't written for in another", async () => {
  const me = await newProfile();
  const opp = await opportunity(me.id);
  const key = `opportunity:${opp.id}`;
  assert.ok((await actOnItem(me, key, "dismiss")).ok);
  const write = await actOnItem(me, key, "write_reply");
  assert.ok(write.ok && write.already);
  assert.equal(ai.calls.length, 0);
});

test("a failed reply generation saves nothing and can be retried", async () => {
  const me = await newProfile();
  const opp = await opportunity(me.id);
  const key = `opportunity:${opp.id}`;
  // A cut-off answer (Day 43 output cap): the call fails, nothing half-written is saved
  ai.incompleteFormats.push("reply_draft");
  await assert.rejects(actOnItem(me, key, "write_reply"));
  assert.equal((await db.select().from(s.repliesTable).where(eq(s.repliesTable.opportunityId, opp.id))).length, 0);
  assert.ok((await loadInbox(me)).items.some((i) => i.key === key && i.type === "conversation"), "still a conversation to prepare");

  const retry = await actOnItem(me, key, "write_reply");
  assert.ok(retry.ok && !retry.already);
  const item = (await loadInbox(me)).items.find((i) => i.key === key)!;
  assert.equal(item.type, "reply", "after refresh: a reply to review");
});

test("decisions persist across a refresh; another user can't act on or edit my cards", async () => {
  const me = await newProfile();
  const other = await newProfile();
  const draft = await scoutDraft(me.id);
  const key = `draft:${draft.id}`;

  assert.equal((await actOnItem(other, key, "decline")).ok, false);
  assert.equal((await saveText(other, key, "hijacked")).ok, false);
  assert.equal((await getDraft(me.id, draft.id))!.posts[0], draft.posts[0]);

  assert.ok((await actOnItem(me, key, "decline")).ok);
  assert.ok(!(await loadInbox(me)).items.some((i) => i.key === key), "gone after a refresh");
});

test("publishing off: approving a post gives Copy / Post on X, never a publish card", async () => {
  const me = await newProfile({ maxPublishedPosts: 30 });
  const draft = await scoutDraft(me.id);
  const result = await actOnItem(me, `draft:${draft.id}`, "approve");
  assert.ok(result.ok);
  assert.equal(result.publicationId, undefined);
  assert.ok(result.openUrl?.startsWith("https://x.com/intent/"));
  assert.ok(!(await loadInbox(me)).items.some((i) => i.type === "publish"));
});

// ---- Mobile (source checks) ---------------------------------------------------------

test("phone layout: one column at 640px, full-width primary action, 44px touch targets, new classes styled", () => {
  const css = readFileSync(join(__dirname, "..", "app", "globals.css"), "utf8");
  const phone = css.slice(css.indexOf("/* Phone: one column, the work before the actions"));
  assert.match(phone, /\.inbox-card,\s*\.inbox-card\[data-mode="edit"\] \{\s*grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(phone, /\.inbox-primary \{\s*width: 100%;/);
  assert.match(css, /\.inbox-ghost \{[^}]*min-height: 44px;/);
  for (const name of ["inbox-signals", "inbox-ai-tag", "inbox-ai-note"]) assert.match(css, new RegExp(`\\.${name}\\b[^{]*\\{`), `${name} has CSS`);
  const card = readFileSync(join(__dirname, "..", "components", "inbox", "InboxCard.tsx"), "utf8");
  assert.doesNotMatch(card, /onMouseEnter|onMouseOver|:hover/, "nothing important only on hover");
});
