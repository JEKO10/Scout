"use client";

import { useEffect, useSyncExternalStore } from "react";

import { backupKey, type BackupScope, keepOffered, readBackup, removeBackup, sameText, writeBackup } from "@/lib/drafts/localBackup";

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

// What each open editor found in storage when it first rendered, read once
// per record while it is open: later writes are its own and must not be
// offered back. Restore and Discard answer it (null) and re-render.
const found = new Map<string, string | null>();
/** The saved text each lookup was made against */
const foundWith = new Map<string, string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function lookup(scope: BackupScope, id: string, base: string): string | null {
  const key = backupKey(scope, id);
  if (!found.has(key)) {
    const store = storage();
    foundWith.set(key, base);
    found.set(key, store ? readBackup(store, scope, id, base) : null);
  }
  return found.get(key) ?? null;
}

function answer(key: string) {
  found.set(key, null);
  for (const listener of listeners) listener();
}

/** The server has no localStorage: nothing to offer while rendering there */
const onServer = () => null;

/**
 * Day 66b3: keeps unsaved text in this browser while it's being edited.
 * `base` is what the server holds now (update it after every successful
 * save), `value` what's in the editor. When the editor opens with a backup of
 * text that never reached the server, `restorable` holds it until the user
 * restores or discards it. Until then it is never deleted from storage, only
 * replaced by newer edits (the newest unsaved text is what's worth keeping).
 */
export function useLocalBackup(scope: BackupScope, id: string, base: string, value: string) {
  const key = backupKey(scope, id);
  const restorable = useSyncExternalStore(subscribe, () => lookup(scope, id, base), onServer);

  // Closing the editor forgets the lookup, so opening it again reads storage again
  useEffect(
    () => () => {
      found.delete(key);
      foundWith.delete(key);
    },
    [key],
  );

  // Written on every change, not after a pause: a pending write would be lost
  // when the editor closes or the tab goes away (a few KB, well under a millisecond)
  useEffect(() => {
    const store = storage();
    if (!store) return;
    if (sameText(value, base)) {
      // Nothing unsaved here; an unanswered backup stays until Restore or Discard.
      // Checked through lookup, not `restorable`: during hydration that is
      // still the server's null.
      if (lookup(scope, id, base) === null) removeBackup(store, scope, id);
      // Once a newer text was saved, the old offer isn't written back over it
      else if (foundWith.get(key) === base) keepOffered(store, scope, id, base, lookup(scope, id, base)!);
      return;
    }
    // New edits while the notice is open replace the older backup, which is
    // still offered from memory until answered
    writeBackup(store, scope, id, base, value);
  }, [restorable, key, scope, id, base, value]);

  return {
    restorable,
    /** Hands back the unsaved text; the caller puts it in the editor */
    restore(): string | null {
      answer(key);
      return restorable;
    },
    discard() {
      const store = storage();
      if (store) removeBackup(store, scope, id);
      answer(key);
    },
  };
}
