// Day 71 Approval Inbox speed: shortcuts (never while typing, never a paid
// action), several drafts decided at once through the same path as one, undo
// that puts everything back and teaches nothing, refused once the reply or
// post was used, and nothing of it while the flag is off. OpenAI and X are
// mocked. How it looks and feels in a browser isn't covered here.
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import db from "@/db";
import { getDraft, updateDraft } from "@/db/queries/content";
import { getDecision, learningSignals } from "@/db/queries/inbox";
import { recordReplyIntent } from "@/db/queries/replyIntents";
import * as s from "@/db/schema";
import { inboxSpeedEnabled } from "@/lib/features";
import { AI_ACTIONS } from "@/lib/inbox/cards";
import { batchNote, decidedStatus, dropReturned, type Held, holdCard, isUndoable, reopenCard, shortcutFor, SHORTCUTS, UNDO_MINUTES, type UndoAction, withHeld } from "@/lib/inbox/speed";
import { actOnItem, actOnItems, loadInbox, saveText, undoDecisions } from "@/services/inbox/inbox";

import { cleanup, getProfile, newProfile, rememberXUsage } from "./helpers/db";
import { draft, opportunity } from "./helpers/fixtures";
import { ai, installMocks, x } from "./helpers/mocks";

before(async () => {
  installMocks();
  await rememberXUsage();
});
after(cleanup);
beforeEach(() => {
  process.env.INBOX_SPEED_ENABLED = "true";
  delete process.env.X_PUBLISHING_ENABLED;
  ai.calls.length = 0;
  x.calls.length = 0;
});
afterEach(() => {
  delete process.env.INBOX_SPEED_ENABLED;
  delete process.env.X_PUBLISHING_ENABLED;
  delete process.env.CONTENT_QUALITY_GATE_ENABLED;
});

const source = (path: string) => readFileSync(join(__dirname, "..", path), "utf8");
const press = (key: string, extra = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, repeat: false, isComposing: false, ...extra });

async function me() {
  const { id } = await newProfile();
  return getProfile(id);
}
async function readyReply(profileId: string, content = "Start with the one job they hired you for.") {
  const row = await opportunity(profileId);
  const [reply] = await db.insert(s.repliesTable).values({ opportunityId: row.id, variant: "natural", originalContent: content, content }).returning();
  return { id: row.id, key: `opportunity:${row.id}`, reply };
}
const statusOf = async (id: string) => (await db.select().from(s.opportunitiesTable).where(eq(s.opportunitiesTable.id, id)))[0].status;
const repliesOf = async (id: string) => (await db.select().from(s.repliesTable).where(eq(s.repliesTable.opportunityId, id))).map((r) => r.status);
const undo = async (profile: s.Profile, key: string, action: UndoAction = "approve", now?: Date) => (await undoDecisions(profile, [key], action, now))[0].result;

// ---- Shortcuts and the list (pure) ----------------------------------------------------

test("shortcuts: one key each, not while typing, with a modifier or from a held key", () => {
  assert.equal(new Set(SHORTCUTS.map((k) => k.key)).size, SHORTCUTS.length);
  assert.equal(shortcutFor(press("a"), false), "approve");
  assert.equal(shortcutFor(press("A"), false), "approve");
  assert.equal(shortcutFor(press("a"), true), null);
  for (const extra of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { repeat: true }, { isComposing: true }]) assert.equal(shortcutFor(press("d", extra), false), null);
  for (const key of ["Enter", " ", "Tab", "Escape", "z"]) assert.equal(shortcutFor(press(key), false), null, key);
});

test("shortcuts: none makes a paid AI call", () => {
  const actions = new Set<string>(SHORTCUTS.map((k) => k.action));
  for (const paid of AI_ACTIONS) assert.ok(!actions.has(paid), paid);
});

const slot = (key: string) => ({ item: { key } });
const keysOf = (slots: { item: { key: string } }[]) => slots.map((x) => x.item.key).join("");

test("a decided card keeps its place until it's closed, and is never shown twice", () => {
  const all = [slot("a"), slot("b"), slot("c")];
  const held = holdCard(holdCard([], all, "c"), all, "a");
  assert.equal(keysOf(withHeld([slot("b")], held)), "abc");
  assert.equal(keysOf(withHeld([], held)), "ac");
  assert.equal(keysOf(withHeld(all, held)), "abc");
  assert.equal(holdCard(held, all, "a").length, 2);
  assert.equal(holdCard(held, all, "unknown"), held);
});

test("an undone card is the server's again once listed: decided elsewhere, it leaves", () => {
  const all = [slot("a"), slot("b")];
  type S = ReturnType<typeof slot>;
  let held: Held<S>[] = holdCard([], all, "a");
  assert.equal(dropReturned(held, all), held, "decided: kept even while a stale list still has it");
  held = reopenCard(held, "a");
  assert.equal(dropReturned(held, [slot("b")]), held, "not listed yet: still on screen");
  held = dropReturned(held, all);
  assert.equal(held.length, 0);
  assert.equal(keysOf(withHeld([slot("b")], held)), "b");
});

test("words and rules: counted plainly; leads, ideas and reminders can't be undone", () => {
  assert.equal(batchNote("approve", 2, 1), "Approved 2. 1 couldn't be approved.");
  assert.equal(batchNote("decline", 0, 0), "Nothing changed.");
  assert.deepEqual((["post", "reply", "conversation", "lead", "recommendation", "reminder", "publish"] as const).filter(isUndoable), ["post", "reply", "conversation"]);
  assert.equal(decidedStatus("approved", "new"), "saved");
  assert.equal(decidedStatus("declined", "new"), "dismissed");
});

// ---- Batch ------------------------------------------------------------------------------

test("batch approve: each draft like a single approval, with its own link to X; nothing is posted", async () => {
  const profile = await me();
  const post = await draft(profile.id);
  const reply = await readyReply(profile.id);
  const results = await actOnItems(profile, [`draft:${post.id}`, reply.key, reply.key], "approve");
  assert.equal(results.length, 2, "a repeated key counts once");
  for (const { result } of results) assert.ok(result.ok && result.openUrl?.startsWith("https://x.com/intent/"));
  const replied = results[1].result;
  assert.ok(replied.ok && replied.openUrl?.includes("in_reply_to="));
  assert.equal((await getDraft(profile.id, post.id))?.status, "ready");
  assert.deepEqual(await repliesOf(reply.id), ["approved"]);
  assert.equal((await getDecision(profile.id, reply.key))?.decision, "approved");
  assert.deepEqual([ai.calls, x.calls], [[], []]);
});

test("batch: one refused card doesn't stop the others", async () => {
  process.env.CONTENT_QUALITY_GATE_ENABLED = "true";
  const profile = await me();
  const other = await me();
  const long = await draft(profile.id);
  await updateDraft(profile.id, long.id, { posts: ["word ".repeat(80).trim()] });
  const theirs = await draft(other.id);
  const fine = await readyReply(profile.id);
  const results = await actOnItems(profile, [`draft:${long.id}`, `draft:${theirs.id}`, `lead:${long.id}`, "nonsense", fine.key], "approve");
  assert.deepEqual(results.map((r) => r.result.ok), [false, false, false, false, true]);
  assert.equal(await getDecision(profile.id, `draft:${long.id}`), undefined, "a refused draft stays undecided");
  assert.equal((await getDraft(other.id, theirs.id))?.status, "draft");
});

// ---- Undo --------------------------------------------------------------------------------

test("undo a post: approved or declined, it's back on Home as it was and can be edited", async () => {
  const profile = await me();
  const row = await draft(profile.id);
  const key = `draft:${row.id}`;
  for (const action of ["approve", "decline"] as const) {
    assert.ok((await actOnItem(profile, key, action)).ok);
    assert.ok(!(await loadInbox(profile)).items.some((i) => i.key === key));
    assert.ok((await undo(profile, key, action)).ok);
    const now =await getDraft(profile.id, row.id);
    assert.deepEqual([now?.status, now?.archivedAt, now?.posts], ["draft", null, row.posts], action);
    assert.ok((await loadInbox(profile)).items.some((i) => i.key === key && i.type === "post"));
  }
  assert.ok((await saveText(profile, key, "Edited after undo.")).ok);
  const again = await actOnItem(profile, key, "approve");
  assert.ok(again.ok && !again.already && again.copyText === "Edited after undo.");
});

test("undo a reply or a conversation: its status, drafts and the reminder it closed come back", async () => {
  const profile = await me();
  const { id, key } = await readyReply(profile.id);
  const plain = await opportunity(profile.id);
  const reminder = (entityId: string, title: string, status: "open" | "reviewed" = "open") => ({ profileId: profile.id, kind: "review" as const, eventKey: `test:${title}`, sourceModule: "Scout", entityType: "opportunity", entityId, title, href: "/opportunities", status });
  await db.insert(s.automationItemsTable).values([reminder(id, "closed by it"), reminder(id, "handled before", "reviewed")]);
  const items = async () => Object.fromEntries((await db.select().from(s.automationItemsTable).where(eq(s.automationItemsTable.profileId, profile.id))).map((i) => [i.title, i.status]));

  for (const action of ["approve", "decline"] as const) {
    assert.ok((await actOnItem(profile, key, action)).ok);
    assert.notEqual((await items())["closed by it"], "open");
    assert.ok((await undo(profile, key, action)).ok);
    assert.equal(await statusOf(id), "new", action);
    assert.deepEqual(await repliesOf(id), ["draft"], action);
    assert.deepEqual(await items(), { "closed by it": "open", "handled before": "reviewed" });
    assert.ok((await loadInbox(profile)).items.some((i) => i.key === key && i.type === "reply"));
  }
  for (const action of ["save", "dismiss"] as const) {
    assert.ok((await actOnItem(profile, `opportunity:${plain.id}`, action)).ok);
    assert.ok((await undo(profile, `opportunity:${plain.id}`, action)).ok);
    assert.equal(await statusOf(plain.id), "new", action);
  }
});

test("an older discarded reply stays discarded when a decline is undone", async () => {
  const profile = await me();
  const { id, key } = await readyReply(profile.id);
  await db.insert(s.repliesTable).values({ opportunityId: id, variant: "natural", originalContent: "old", content: "old", status: "discarded", createdAt: new Date(Date.now() - 60_000) });
  assert.ok((await actOnItem(profile, key, "decline")).ok);
  assert.ok((await undo(profile, key, "decline")).ok);
  assert.deepEqual((await repliesOf(id)).sort(), ["discarded", "draft"]);
});

test("an undone decision teaches nothing; what's kept for undo is never text", async () => {
  const profile = await me();
  const { key } = await readyReply(profile.id, "SECRETWORD reply text");
  assert.ok((await actOnItem(profile, key, "approve")).ok);
  assert.ok(!JSON.stringify((await getDecision(profile.id, key))?.meta).includes("SECRETWORD"));
  assert.equal((await learningSignals(profile.id, null)).decisions.length, 1);
  assert.ok((await undo(profile, key)).ok);
  assert.equal((await learningSignals(profile.id, null)).decisions.length, 0);
});

test("undo is refused once the reply was opened on X or copied: it may be posted", async () => {
  const profile = await me();
  const { id, key, reply } = await readyReply(profile.id);
  assert.ok((await actOnItem(profile, key, "approve")).ok);
  assert.ok((await recordReplyIntent(profile.id, { opportunityId: id, replyId: reply.id, text: reply.content, source: "x_web_intent", isValidPostId: () => true })).ok);
  assert.equal((await undo(profile, key)).ok, false);
  assert.equal((await getDecision(profile.id, key))?.decision, "approved");
  assert.deepEqual([await statusOf(id), await repliesOf(id)], ["reply_opened", ["approved"]]);
});

test("undo is refused for a post marked as posted, approved for publishing, or changed in Content", async () => {
  const posted = await me();
  const a = await draft(posted.id);
  assert.ok((await actOnItem(posted, `draft:${a.id}`, "approve")).ok);
  await updateDraft(posted.id, a.id, { publishedConfirmedAt: new Date() });
  assert.equal((await undo(posted, `draft:${a.id}`)).ok, false);

  const b = await draft(posted.id);
  assert.ok((await actOnItem(posted, `draft:${b.id}`, "decline")).ok);
  await updateDraft(posted.id, b.id, { archivedAt: null });
  assert.equal((await undo(posted, `draft:${b.id}`, "decline")).ok, false, "already restored in Content");

  process.env.X_PUBLISHING_ENABLED = "true";
  const { id } = await newProfile({ maxPublishedPosts: 30 });
  const publisher = await getProfile(id);
  const c = await draft(id);
  const approved = await actOnItem(publisher, `draft:${c.id}`, "approve");
  assert.ok(approved.ok && approved.publicationId);
  assert.equal((await undo(publisher, `draft:${c.id}`)).ok, false);
  assert.equal((await getDraft(id, c.id))?.status, "ready");
});

test("undo takes back only the decision made here, not a different one from another tab", async () => {
  const profile = await me();
  const row = await draft(profile.id);
  const key = `draft:${row.id}`;
  assert.ok((await actOnItem(profile, key, "approve")).ok);
  const late = await actOnItem(profile, key, "decline");
  assert.ok(late.ok && late.already, "the card is told it wasn't its decision");
  assert.equal((await undo(profile, key, "decline")).ok, false);
  assert.equal((await getDecision(profile.id, key))?.decision, "approved");
  assert.equal((await getDraft(profile.id, row.id))?.status, "ready");
});

test("undo and opening the reply on X at the same moment never leave an undecided card for an opened reply", async () => {
  const profile = await me();
  for (let i = 0; i < 5; i++) {
    const { id, key, reply } = await readyReply(profile.id);
    assert.ok((await actOnItem(profile, key, "approve")).ok);
    await Promise.all([undo(profile, key), recordReplyIntent(profile.id, { opportunityId: id, replyId: reply.id, text: reply.content, source: "x_web_intent", isValidPostId: () => true })]);
    assert.equal(await statusOf(id), "reply_opened");
    assert.ok(!(await loadInbox(profile)).items.some((item) => item.key === key));
  }
});

test("undo: for a limited time, only the owner's, and once", async () => {
  const profile = await me();
  const other = await me();
  const { id, key } = await readyReply(profile.id);
  assert.ok((await actOnItem(profile, key, "approve")).ok);
  assert.equal((await undo(profile, key, "approve", new Date(Date.now() + (UNDO_MINUTES + 1) * 60_000))).ok, false);
  const theirs = await undo(other, key);
  assert.ok(theirs.ok && theirs.already, "another user finds no decision to undo");
  assert.equal(await statusOf(id), "saved", "and changes nothing");

  const both = await Promise.all([undo(profile, key), undo(profile, key)]);
  assert.deepEqual(both.map((r) => r.ok), [true, true]);
  assert.equal(both.filter((r) => r.ok && !r.already).length, 1);
  assert.equal(await statusOf(id), "new");
  for (const bad of ["nonsense", `lead:${id}`]) assert.equal((await undo(profile, bad)).ok, false);
});

test("flag off (the default): nothing is kept for undo, and batch and undo refuse", async () => {
  for (const value of [undefined, "false", "1"]) {
    if (value === undefined) delete process.env.INBOX_SPEED_ENABLED;
    else process.env.INBOX_SPEED_ENABLED = value;
    assert.equal(inboxSpeedEnabled(), false);
  }
  const profile = await me();
  const row = await draft(profile.id);
  const key = `draft:${row.id}`;
  assert.equal((await actOnItems(profile, [key], "approve"))[0].result.ok, false);
  assert.ok((await actOnItem(profile, key, "approve")).ok);
  assert.equal((await getDecision(profile.id, key))?.meta?.before, undefined);
  assert.equal((await undo(profile, key)).ok, false);
  assert.equal((await getDraft(profile.id, row.id))?.status, "ready");
});

// ---- Source checks ----------------------------------------------------------------------

test("Home: the Day 71 list only behind the flag; phone layout has no shortcuts panel and 44px targets", () => {
  assert.match(source("app/dashboard/page.tsx"), /const speed = inboxSpeedEnabled\(\);/);
  assert.match(source("app/dashboard/page.tsx"), /\{speed && <InboxQueue/);
  const css = source("app/globals.css");
  const day71 = css.slice(css.indexOf("/* ---- Day 71"), css.indexOf("/* Day 40: scheduling an approved post, inline */"));
  assert.match(day71, /\.inbox-select \{[^}]*width: 44px;[^}]*height: 44px;/);
  assert.match(day71, /@media \(max-width: 640px\) \{\s*\.inbox-keys \{\s*display: none;/);
  assert.match(day71, /\.inbox-batch \.secondary-button \{\s*min-height: 44px;/);
});
