// Day 66b3: a copy of text being edited, kept only in this browser's
// localStorage, so a session that expires mid-edit (or a failed save, a closed
// tab, a crash) doesn't lose what was typed. Never sent anywhere: no server
// call, no analytics, no logging. Pure: the caller passes the storage, so tests
// use a fake one.
//
// A backup is only offered back when the server still holds the exact text it
// was based on. If the text changed since (saved from another tab or device),
// the backup is stale and is dropped instead of overwriting newer work.

export type BackupStore = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

/** What is being edited: a Content Studio draft, an Approval Inbox item, a reply draft */
export type BackupScope = "studio" | "inbox" | "reply";

const PREFIX = "scout:draft:";
/** Which profile the stored backups belong to (an opaque id, no text) */
export const OWNER_KEY = "scout:draft-owner";
/** Long enough for a weekend away; short enough that a shared browser forgets */
export const BACKUP_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** A thread is at most a few thousand characters; anything larger isn't ours */
export const BACKUP_MAX_CHARS = 20_000;

type Backup = { v: 1; base: string; value: string; savedAt: number };

/** The saves trim, so spaces at the ends alone are nothing unsaved */
export function sameText(a: string, b: string): boolean {
  return a.trim() === b.trim();
}

export function backupKey(scope: BackupScope, id: string): string {
  return `${PREFIX}${scope}:${id}`;
}

function parse(raw: string | null): Backup | null {
  if (!raw) return null;
  try {
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return null;
    const { v, base, value, savedAt } = data as Record<string, unknown>;
    if (v !== 1 || typeof base !== "string" || typeof value !== "string" || typeof savedAt !== "number") return null;
    return { v, base, value, savedAt };
  } catch {
    return null;
  }
}

/** Storage can throw (private mode, quota, disabled): a backup is best effort */
function attempt(run: () => void): void {
  try {
    run();
  } catch {}
}

/**
 * Keeps `value` as the unsaved version of what the server holds as `base`.
 * Nothing unsaved (value equals base, or empty) removes the backup.
 */
export function writeBackup(store: BackupStore, scope: BackupScope, id: string, base: string, value: string, now = Date.now()): void {
  const key = backupKey(scope, id);
  if (sameText(value, base) || !value.trim()) return attempt(() => store.removeItem(key));
  if (value.length + base.length > BACKUP_MAX_CHARS) return;
  const backup: Backup = { v: 1, base, value, savedAt: now };
  attempt(() => store.setItem(key, JSON.stringify(backup)));
}

/**
 * The unsaved text to offer back, or null. A backup that is expired, broken or
 * based on text the server no longer holds is removed.
 */
export function readBackup(store: BackupStore, scope: BackupScope, id: string, base: string, now = Date.now()): string | null {
  const key = backupKey(scope, id);
  let raw: string | null = null;
  attempt(() => {
    raw = store.getItem(key);
  });
  if (raw === null) return null;
  const backup = parse(raw);
  if (!backup || backup.base !== base || sameText(backup.value, base) || now - backup.savedAt > BACKUP_MAX_AGE_MS) {
    attempt(() => store.removeItem(key));
    return null;
  }
  return backup.value;
}

/**
 * Day 79: while an earlier backup is still on offer and the editor is back at
 * the saved text, what's stored is that backup again, not a version typed and
 * undone in between. Untouched (its age too) when it's still the stored one.
 */
export function keepOffered(store: BackupStore, scope: BackupScope, id: string, base: string, offered: string, now = Date.now()): void {
  if (readBackup(store, scope, id, base, now) !== offered) writeBackup(store, scope, id, base, offered, now);
}

export function removeBackup(store: BackupStore, scope: BackupScope, id: string): void {
  attempt(() => store.removeItem(backupKey(scope, id)));
}

/** A Content Studio draft as one backup value */
export function serializeDraft(title: string, posts: string[]): string {
  return JSON.stringify({ title, posts });
}

/** Back from a backup value; anything malformed is ignored */
export function parseDraft(value: string | null): { title: string; posts: string[] } | null {
  if (value === null) return null;
  try {
    const data: unknown = JSON.parse(value);
    if (typeof data !== "object" || data === null) return null;
    const { title, posts } = data as Record<string, unknown>;
    if (typeof title !== "string" || !Array.isArray(posts) || posts.length === 0) return null;
    if (!posts.every((post): post is string => typeof post === "string")) return null;
    return { title, posts };
  } catch {
    return null;
  }
}

/** Several drafts' texts (an opportunity's reply drafts) as one value, in the given order */
export function serializeTexts(ids: string[], texts: Record<string, string>): string {
  return JSON.stringify(ids.map((id) => [id, texts[id] ?? ""]));
}

/** Back from a backup value: only the given ids, anything malformed ignored */
export function parseTexts(value: string | null, ids: string[]): Record<string, string> | null {
  if (value === null) return null;
  try {
    const data: unknown = JSON.parse(value);
    if (!Array.isArray(data)) return null;
    const texts: Record<string, string> = {};
    for (const entry of data) {
      if (!Array.isArray(entry) || entry.length !== 2) return null;
      const [id, text] = entry as unknown[];
      if (typeof id !== "string" || typeof text !== "string") return null;
      if (ids.includes(id)) texts[id] = text;
    }
    return Object.keys(texts).length > 0 ? texts : null;
  } catch {
    return null;
  }
}

/**
 * Run on every signed-in page load: when another profile signs in on this
 * browser, every backup is removed; otherwise only expired or broken ones.
 */
export function sweepBackups(store: BackupStore, ownerId: string, now = Date.now()): void {
  attempt(() => {
    const changedOwner = store.getItem(OWNER_KEY) !== ownerId;
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
    for (const key of keys) {
      const backup = changedOwner ? null : parse(store.getItem(key));
      if (!backup || now - backup.savedAt > BACKUP_MAX_AGE_MS) store.removeItem(key);
    }
    if (changedOwner) store.setItem(OWNER_KEY, ownerId);
  });
}
