// Day 66b3: text being edited is kept in this browser's localStorage until it
// is saved (Content Studio drafts, Approval Inbox edits, reply drafts), so a
// session that expires mid-edit loses nothing. A backup is offered back only
// while the server still holds the text it was based on, expires after 7 days
// and is wiped when another profile signs in on the browser. Draft text never
// reaches analytics or server logs: failed queries are logged without their
// values. Home briefing cards wrap long words. Synthetic data only.
import "./setup/env";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { sql } from "drizzle-orm";
import { DrizzleQueryError } from "drizzle-orm/errors";

import db from "@/db";
import {
  BACKUP_MAX_AGE_MS,
  BACKUP_MAX_CHARS,
  backupKey,
  type BackupStore,
  OWNER_KEY,
  parseDraft,
  parseTexts,
  readBackup,
  removeBackup,
  serializeDraft,
  serializeTexts,
  sweepBackups,
  writeBackup,
} from "@/lib/drafts/localBackup";
import { safeErrorMessage } from "@/lib/logging/safeError";

/** A localStorage stand-in */
class MemoryStore implements BackupStore {
  data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

/** Private mode, quota, storage disabled: every call throws */
class BrokenStore implements BackupStore {
  get length(): number {
    throw new Error("denied");
  }
  key(): string | null {
    throw new Error("denied");
  }
  getItem(): string | null {
    throw new Error("denied");
  }
  setItem(): void {
    throw new Error("QuotaExceededError");
  }
  removeItem(): void {
    throw new Error("denied");
  }
}

const NOW = Date.UTC(2026, 11, 25, 12);
const DRAFT_ID = "6f1d2c3b-0000-4000-8000-000000000001";

test("unsaved text is kept and offered back while the server still holds its base", () => {
  const store = new MemoryStore();
  writeBackup(store, "studio", DRAFT_ID, "saved text", "saved text plus my edit", NOW);
  assert.equal(readBackup(store, "studio", DRAFT_ID, "saved text", NOW + 60_000), "saved text plus my edit");
  // Read doesn't consume it: a second visit still finds it until it is saved or discarded
  assert.equal(readBackup(store, "studio", DRAFT_ID, "saved text", NOW + 120_000), "saved text plus my edit");
  // Scoped by kind and record
  assert.equal(readBackup(store, "inbox", DRAFT_ID, "saved text", NOW), null);
  assert.equal(readBackup(store, "studio", "another-id", "saved text", NOW), null);
});

test("nothing unsaved removes the backup: equal text, spaces only at the ends, or an empty editor", () => {
  const store = new MemoryStore();
  const key = backupKey("inbox", "reply:abc");
  writeBackup(store, "inbox", "reply:abc", "base", "edited", NOW);
  assert.ok(store.getItem(key));
  writeBackup(store, "inbox", "reply:abc", "base", "base", NOW);
  assert.equal(store.getItem(key), null);

  writeBackup(store, "inbox", "reply:abc", "base", "edited", NOW);
  writeBackup(store, "inbox", "reply:abc", "base", "  base \n", NOW);
  assert.equal(store.getItem(key), null);

  writeBackup(store, "inbox", "reply:abc", "base", "edited", NOW);
  writeBackup(store, "inbox", "reply:abc", "base", "   ", NOW);
  assert.equal(store.getItem(key), null);
});

test("a backup of text the server no longer holds is dropped, never offered over newer work", () => {
  const store = new MemoryStore();
  writeBackup(store, "studio", DRAFT_ID, "version 1", "version 1 + local edit", NOW);
  // Saved from another tab or device since
  assert.equal(readBackup(store, "studio", DRAFT_ID, "version 2", NOW), null);
  assert.equal(store.getItem(backupKey("studio", DRAFT_ID)), null);
});

test("a backup older than 7 days is dropped", () => {
  const store = new MemoryStore();
  writeBackup(store, "reply", DRAFT_ID, "base", "edit", NOW);
  assert.equal(readBackup(store, "reply", DRAFT_ID, "base", NOW + BACKUP_MAX_AGE_MS), "edit");
  assert.equal(readBackup(store, "reply", DRAFT_ID, "base", NOW + BACKUP_MAX_AGE_MS + 1), null);
  assert.equal(store.getItem(backupKey("reply", DRAFT_ID)), null);
});

test("broken or foreign values are dropped, never thrown", () => {
  const store = new MemoryStore();
  const key = backupKey("studio", DRAFT_ID);
  for (const raw of ["not json", "null", "[]", '{"v":2,"base":"b","value":"x","savedAt":1}', '{"v":1,"base":1,"value":"x","savedAt":1}']) {
    store.setItem(key, raw);
    assert.equal(readBackup(store, "studio", DRAFT_ID, "b", NOW), null, raw);
    assert.equal(store.getItem(key), null, raw);
  }
});

test("oversized text isn't stored", () => {
  const store = new MemoryStore();
  writeBackup(store, "studio", DRAFT_ID, "base", "x".repeat(BACKUP_MAX_CHARS), NOW);
  assert.equal(store.length, 0);
});

test("storage that throws (private mode, full quota) never breaks the editor", () => {
  const store = new BrokenStore();
  assert.doesNotThrow(() => writeBackup(store, "studio", DRAFT_ID, "base", "edit", NOW));
  assert.equal(readBackup(store, "studio", DRAFT_ID, "base", NOW), null);
  assert.doesNotThrow(() => removeBackup(store, "studio", DRAFT_ID));
  assert.doesNotThrow(() => sweepBackups(store, "profile-a", NOW));
});

test("another profile signing in on the browser wipes every backup; the same profile keeps fresh ones", () => {
  const store = new MemoryStore();
  store.setItem("unrelated", "kept");
  sweepBackups(store, "profile-a", NOW);
  assert.equal(store.getItem(OWNER_KEY), "profile-a");

  writeBackup(store, "studio", "d1", "b", "fresh edit", NOW);
  writeBackup(store, "inbox", "i1", "b", "old edit", NOW - BACKUP_MAX_AGE_MS - 1);
  store.setItem(backupKey("reply", "r1"), "garbage");

  sweepBackups(store, "profile-a", NOW);
  assert.ok(store.getItem(backupKey("studio", "d1")), "fresh backup kept for the same profile");
  assert.equal(store.getItem(backupKey("inbox", "i1")), null, "expired removed");
  assert.equal(store.getItem(backupKey("reply", "r1")), null, "broken removed");

  sweepBackups(store, "profile-b", NOW);
  assert.equal(store.getItem(backupKey("studio", "d1")), null, "another profile: everything removed");
  assert.equal(store.getItem(OWNER_KEY), "profile-b");
  assert.equal(store.getItem("unrelated"), "kept", "other sites' keys untouched");
});

test("a Content Studio draft round-trips; malformed values are ignored", () => {
  const value = serializeDraft("My thread", ["first", "second"]);
  assert.deepEqual(parseDraft(value), { title: "My thread", posts: ["first", "second"] });
  assert.equal(parseDraft(null), null);
  assert.equal(parseDraft("{}"), null);
  assert.equal(parseDraft(JSON.stringify({ title: "t", posts: [] })), null);
  assert.equal(parseDraft(JSON.stringify({ title: "t", posts: ["ok", 3] })), null);
  assert.equal(parseDraft("nope"), null);
});

test("reply drafts round-trip together; ids that aren't on the page are ignored", () => {
  const ids = ["r1", "r2"];
  const value = serializeTexts(ids, { r1: "first edit", r2: "second edit" });
  assert.deepEqual(parseTexts(value, ids), { r1: "first edit", r2: "second edit" });
  assert.deepEqual(parseTexts(value, ["r2", "r3"]), { r2: "second edit" });
  assert.equal(parseTexts(value, ["r9"]), null);
  assert.equal(parseTexts('[["r1"]]', ids), null);
  assert.equal(parseTexts("{}", ids), null);
  // Same texts, same order: equal values, so nothing is backed up after a save
  assert.equal(serializeTexts(ids, { r2: "b", r1: "a" }), serializeTexts(ids, { r1: "a", r2: "b" }));
});

const SECRET = "my unpublished draft about pricing 7f3a";

test("a failed query is logged without its values: neither Drizzle's params nor Postgres' quote", async () => {
  // A real failure from the test database: Postgres quotes the bad value in its message
  const error = await db.execute(sql`select ${SECRET}::int`).then(
    () => null,
    (caught: unknown) => caught,
  );
  assert.ok(error instanceof DrizzleQueryError, "expected a Drizzle query error");
  assert.ok(error.message.includes(SECRET), "Drizzle's own message carries the value (the reason for this helper)");

  const line = safeErrorMessage(error);
  assert.ok(!line.includes(SECRET), line);
  assert.match(line, /Failed query \(values hidden\): select \$1::int/);
  assert.match(line, /code=22P02/);
});

test("other errors are logged by message, shortened; non-errors safely", () => {
  assert.equal(safeErrorMessage(new Error("X API timeout")), "X API timeout");
  assert.equal(safeErrorMessage(new Error("e".repeat(2000))).length, 500);
  assert.equal(safeErrorMessage({ text: SECRET }), "unknown error");
  assert.equal(safeErrorMessage(undefined), "unknown error");
  const constructed = new DrizzleQueryError("update drafts set posts = $1", [SECRET], new Error(`bad value "${SECRET}"`));
  assert.ok(!safeErrorMessage(constructed).includes(SECRET));
});

const source = (path: string) => readFileSync(path, "utf8");

test("draft-saving actions and services log through safeErrorMessage, never the raw error", () => {
  for (const path of [
    "actions/content.ts",
    "actions/inbox.ts",
    "actions/replies.ts",
    "actions/replyIntents.ts",
    "actions/publishing.ts",
    "services/inbox/inbox.ts",
    // Review round 1: paths that create drafts and replies in the background
    "services/autopilot/tasks.ts",
    "services/automations/engine.ts",
  ]) {
    const code = source(path);
    assert.match(code, /safeErrorMessage\(error\)/, path);
    assert.doesNotMatch(code, /console\.error\([^)]*error instanceof Error \? error\.message/, path);
    assert.doesNotMatch(code, /console\.error\("[^"]*", error\);/, path);
  }
  assert.match(source("services/scheduler/tick.ts"), /console\.error\(`Scheduler step failed: \$\{step\}`, safeErrorMessage\(caught\)\)/);
  // The draft saves are caught, so Next.js never logs a failed one in full
  assert.match(source("actions/content.ts"), /safely\(\(\) => saveDraftEdits\(/);
  assert.match(source("actions/inbox.ts"), /safely\(\(\) => saveText\(/);
  assert.match(source("actions/replies.ts"), /try \{\s*const reply = await updateReplyContent/);
  assert.match(source("actions/replyIntents.ts"), /try \{\s*result = await recordReplyIntent/);
});

test("the local backup never leaves the browser: no network, analytics, logging or server action", () => {
  for (const path of [
    "lib/drafts/localBackup.ts",
    "components/drafts/useLocalBackup.ts",
    "components/drafts/LocalBackupOwner.tsx",
    "components/drafts/RestoreBackupNotice.tsx",
  ]) {
    const code = source(path);
    for (const forbidden of ["fetch(", "sendBeacon", "console.", "track(", "@/actions/", "@/services/", "XMLHttpRequest"]) {
      assert.ok(!code.includes(forbidden), `${path} contains ${forbidden}`);
    }
  }
});

test("all three editors keep a local backup and offer it back; the header sweeps other profiles' backups", () => {
  assert.match(source("components/content/DraftEditor.tsx"), /useLocalBackup\("studio", draftId,/);
  assert.match(source("components/inbox/InboxEditor.tsx"), /useLocalBackup\("inbox", itemKey,/);
  assert.match(source("components/opportunities/ReplyDrafts.tsx"), /useLocalBackup\("reply", opportunityId,/);
  for (const path of ["components/content/DraftEditor.tsx", "components/inbox/InboxEditor.tsx", "components/opportunities/ReplyDrafts.tsx"]) {
    assert.match(source(path), /<RestoreBackupNotice/, path);
  }
  assert.match(source("components/AppHeader.tsx"), /<LocalBackupOwner profileId=\{profile\.id\} \/>/);
  // Review fix: a post rewritten by Scout must not overwrite what was typed meanwhile
  assert.match(source("components/content/DraftEditor.tsx"), /setPosts\(\(current\) => current\.map\(\(post, i\) => \(i === index \? result\.text : post\)\)\)/);
  // Reply drafts are compared as saved: an untouched draft is never "unsaved"
  assert.match(source("components/opportunities/ReplyDrafts.tsx"), /\[draft\.id, normalizeReplyText\(draft\.content\)\]/);
  // Backups are written at once (nothing pending to lose) and an unanswered one is never deleted
  const hook = source("components/drafts/useLocalBackup.ts");
  assert.doesNotMatch(hook, /setTimeout/);
  assert.match(hook, /if \(lookup\(scope, id, base\) === null\) removeBackup\(store, scope, id\);/);
});

test("Home cards wrap long words: the inbox cards and the whole daily briefing", () => {
  const css = source("app/globals.css");
  const rule = css.match(/\.brain-column dd,[^{]*\{\s*overflow-wrap: anywhere;\s*\}/);
  assert.ok(rule, "the Day 66 wrapping rule exists");
  for (const selector of [".inbox-card", ".brief", ".restore-backup"]) {
    assert.match(rule[0], new RegExp(`${selector.replace(".", "\\.")}[,\\s]`), selector);
  }
  // Phones: one column that may shrink below its content
  assert.match(css, /\.inbox-card\[data-mode="edit"\] \{\s*grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(css, /\.brief-item \{\s*display: grid;\s*grid-template-columns: 40px minmax\(0, 1fr\) auto;/);
});
