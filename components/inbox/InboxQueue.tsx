"use client";

import { type KeyboardEvent, useEffect, useRef, useState, useTransition } from "react";

import { inboxBatchAction, inboxUndoAction } from "@/actions/inbox";
import { type BatchAction, batchNote, dropReturned, type Held, holdCard, isDraftCard, MAX_BATCH, reopenCard, shortcutFor, SHORTCUTS, withHeld } from "@/lib/inbox/speed";
import type { InboxItem } from "@/lib/inbox/types";

import { InboxCard } from "./InboxCard";
import { type CardHandle, type InboxSpeed, InboxSpeedContext } from "./speedContext";

/** A card and where the briefing links to it */
export type QueueSlot = { item: InboxItem; anchor: string; priority?: string };

const NONE: ReadonlySet<string> = new Set();
const without = (set: ReadonlySet<string>, key: string) => (set.has(key) ? new Set([...set].filter((k) => k !== key)) : set);
const slotOf = (node: EventTarget | null) => (node instanceof Element ? node.closest<HTMLElement>("[data-card]") : null);

/**
 * Day 71: Home's list with shortcuts, batch decisions and undo. A shortcut
 * works only while a card has focus (clicked, or reached with Tab), so a
 * stray key elsewhere on the page never decides anything. Nothing here posts
 * to X: an approved draft is opened in X's own composer by the user.
 */
export function InboxQueue({ slots }: { slots: QueueSlot[] }) {
  const [stored, setHeld] = useState<Held<QueueSlot>[]>([]);
  const held = dropReturned(stored, slots);
  if (held !== stored) setHeld(held);
  const [selected, setSelected] = useState(NONE);
  const [busy, setBusy] = useState(NONE);
  const [note, setNote] = useState<{ text: string; action: BatchAction; undo: string[]; error?: boolean } | null>(null);
  const [pending, startTransition] = useTransition();
  const handles = useRef(new Map<string, CardHandle>());
  const list = useRef<HTMLDivElement>(null);
  /** The card that last had focus */
  const current = useRef<string | null>(null);

  const shown = withHeld(slots, held);
  const decidedKeys = new Set(held.filter((h) => h.decided).map((h) => h.slot.item.key));
  const drafts = shown.filter((s) => isDraftCard(s.item.type) && !decidedKeys.has(s.item.key)).map((s) => s.item.key);
  const picked = drafts.filter((key) => selected.has(key));
  const batching = drafts.length > 1;
  const allPicked = picked.length === drafts.length;

  /** Slots with a card in them, in order */
  const cards = () => [...(list.current?.querySelectorAll<HTMLElement>("[data-card]:not(:empty)") ?? [])];

  function focusCard(slot: HTMLElement | undefined) {
    if (!slot) return false;
    slot.focus({ preventScroll: true });
    slot.scrollIntoView({ block: "nearest" });
    return true;
  }

  // A batch ended and its button is gone: focus continues on its first card (or the first left), whatever the result was
  useEffect(() => {
    if (!note || document.activeElement !== document.body) return;
    const onScreen = cards();
    (onScreen.find((slot) => slot.dataset.card === current.current) ?? onScreen[0])?.focus({ preventScroll: true });
  }, [note]);

  const speed: InboxSpeed = {
    batching,
    selected,
    busy,
    register(key, handle) {
      handles.current.set(key, handle);
      return () => void handles.current.delete(key);
    },
    toggle: (key) => setSelected((set) => (set.has(key) ? without(set, key) : new Set([...set, key]))),
    deselect: (key) => setSelected((set) => without(set, key)),
    hold: (key) => setHeld((all) => holdCard(all, shown, key)),
    reopen: (key) => setHeld((all) => reopenCard(all, key)),
    release(key) {
      // The card is leaving: focus moves to the next one, not to the top of the page
      const onScreen = cards();
      const at = onScreen.findIndex((slot) => slot.dataset.card === key);
      if (at >= 0 && onScreen[at].contains(document.activeElement)) focusCard(onScreen[at + 1] ?? onScreen[at - 1]);
      setHeld((all) => all.filter((h) => h.slot.item.key !== key));
    },
    used: (key) => setNote((n) => n && { ...n, undo: n.undo.filter((k) => k !== key) }),
    settle(key) {
      if (document.activeElement !== document.body || current.current !== key) return;
      cards()
        .find((slot) => slot.dataset.card === key)
        ?.focus({ preventScroll: true });
    },
  };

  /** Not the ones being edited or rewritten right now */
  function selectAll() {
    setSelected(new Set(drafts.filter((key) => handles.current.get(key)?.selectable())));
  }

  function decide(action: BatchAction) {
    const keys = picked.filter((key) => handles.current.get(key)?.selectable()).slice(0, MAX_BATCH);
    if (keys.length === 0) return setSelected(NONE);
    setNote(null);
    setBusy(new Set(keys));
    startTransition(async () => {
      const answer = await inboxBatchAction(keys, action).catch(() => ({ ok: false as const, message: "Something went wrong. Refresh to see what was saved." }));
      setBusy(NONE);
      // Also after a failure: the bar shows what happened instead of the selection
      setSelected(NONE);
      current.current = keys[0];
      if (!answer.ok) return setNote({ text: answer.message, action, undo: [], error: true });
      for (const { key, result } of answer.results) handles.current.get(key)?.decided(action, result);
      const done = answer.results.filter((r) => r.result.ok && !r.result.already).map((r) => r.key);
      // Approved for publishing: it continues on its "Ready to publish" card, where it's edited or cancelled
      const undo = answer.results.flatMap(({ key, result }) => (result.ok && !result.already && !result.publicationId ? [key] : []));
      setNote({ text: batchNote(action, done.length, answer.results.filter((r) => !r.result.ok).length), action, undo });
    });
  }

  function undoBatch(keys: string[], action: BatchAction) {
    setNote(null);
    setBusy(new Set(keys));
    startTransition(async () => {
      const answer = await inboxUndoAction(keys, action).catch(() => ({ ok: false as const, message: "Something went wrong. Try again." }));
      setBusy(NONE);
      current.current = keys[0];
      if (!answer.ok) return setNote({ text: answer.message, action, undo: keys, error: true });
      for (const { key, result } of answer.results) handles.current.get(key)?.undone(result);
      const failed = answer.results.flatMap(({ result }) => (result.ok ? [] : [result.message]));
      // A card already closed can't show why it couldn't come back: say it here
      setNote({ text: [batchNote("undo", answer.results.length - failed.length, failed.length), failed[0]].filter(Boolean).join(" "), action, undo: [] });
    });
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as Element;
    if (event.defaultPrevented || target.closest("dialog, [role='dialog']")) return;
    const typing = Boolean(target.closest("input:not([type='checkbox']), textarea, select, [contenteditable='true']"));
    const shortcut = shortcutFor({ ...pick(event), isComposing: event.nativeEvent.isComposing }, typing);
    const slot = slotOf(target);
    if (!shortcut || !slot) return;
    const key = slot.dataset.card!;
    const all = cards();
    let done: boolean;
    if (shortcut === "next") done = focusCard(all[all.indexOf(slot) + 1]);
    else if (shortcut === "previous") done = focusCard(all[all.indexOf(slot) - 1]);
    else if (shortcut === "select") {
      done = batching && Boolean(handles.current.get(key)?.selectable());
      if (done) speed.toggle(key);
    } else done = handles.current.get(key)?.press(shortcut) ?? false;
    // Also keeps "e" from being typed into the editor it just opened
    if (done) event.preventDefault();
  }

  if (shown.length === 0 && !note) return null;

  return (
    <InboxSpeedContext.Provider value={speed}>
      <section className="inbox-list" aria-labelledby="inbox-list-title">
        <div className="inbox-list-head">
          <h2 id="inbox-list-title" className="inbox-list-title">
            Ready for your decision
          </h2>
          {batching && (
            <button type="button" className="inbox-ghost" disabled={pending} onClick={() => (allPicked ? setSelected(NONE) : selectAll())}>
              {allPicked ? "Clear selection" : "Select all drafts"}
            </button>
          )}
          {shown.length > 0 && (
            <details className="inbox-keys">
              <summary>Keyboard shortcuts</summary>
              <p>
                They work while a card is highlighted: click one, or{" "}
                <button type="button" className="inbox-more" onClick={() => focusCard(cards()[0])}>
                  start with the first
                </button>
                .
              </p>
              <dl>
                {SHORTCUTS.map(({ key, label }) => (
                  <div key={key}>
                    <dt>
                      <kbd>{key}</kbd>
                    </dt>
                    <dd>{label}</dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
        </div>

        <div
          ref={list}
          className="inbox-slots"
          onKeyDown={onKeyDown}
          onFocus={(event) => {
            current.current = slotOf(event.target)?.dataset.card ?? null;
          }}
        >
          {shown.map(({ item, anchor, priority }) => (
            // The briefing's links land here; an empty slot (a card that left) takes no space
            <div
              key={`${item.key}:${item.type}`}
              id={anchor}
              className="inbox-slot"
              data-card={item.key}
              data-priority={priority === undefined ? undefined : `Today's mission · ${priority}`}
              role="group"
              aria-label={item.label}
              tabIndex={-1}
            >
              <InboxCard item={item} />
            </div>
          ))}
        </div>

        {(picked.length > 0 || note) && (
          <div className="inbox-batch" role="group" aria-label="Selected drafts">
            {picked.length > 0 ? (
              <>
                <p className="inbox-batch-count">{picked.length} selected</p>
                <button type="button" className="primary-button" disabled={pending} onClick={() => decide("approve")}>
                  {pending ? "Working…" : `Approve ${picked.length}`}
                </button>
                <button type="button" className="secondary-button" disabled={pending} onClick={() => decide("decline")}>
                  Decline {picked.length}
                </button>
                <button type="button" className="inbox-ghost" disabled={pending} onClick={() => setSelected(NONE)}>
                  Clear
                </button>
              </>
            ) : (
              note && (
                <>
                  <p className="inbox-batch-count" data-status={note.error ? "error" : undefined}>
                    {note.text}
                  </p>
                  {note.undo.length > 0 && (
                    <button type="button" className="secondary-button" disabled={pending} onClick={() => undoBatch(note.undo, note.action)}>
                      Undo {note.undo.length > 1 ? `all ${note.undo.length}` : ""}
                    </button>
                  )}
                  <button type="button" className="inbox-ghost" onClick={() => setNote(null)}>
                    Close
                  </button>
                </>
              )
            )}
          </div>
        )}
        <p className="sr-only" role="status">
          {note?.text ?? (picked.length > 0 ? `${picked.length} selected` : "")}
        </p>
      </section>
    </InboxSpeedContext.Provider>
  );
}

const pick = ({ key, ctrlKey, metaKey, altKey, repeat }: KeyboardEvent) => ({ key, ctrlKey, metaKey, altKey, repeat });
