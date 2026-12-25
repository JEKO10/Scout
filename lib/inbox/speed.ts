// Day 71: working through Home faster (INBOX_SPEED_ENABLED): keyboard
// shortcuts, several drafts at once, undo. The pure parts, shared by the
// client, the service and the tests.

import type { InboxDecision, InboxItemType } from "./types";

/** How long a decision can be taken back */
export const UNDO_MINUTES = 10;
/** Cards decided or undone in one request; Home shows far fewer */
export const MAX_BATCH = 10;

export const BATCH_ACTIONS = ["approve", "decline"] as const;
export type BatchAction = (typeof BATCH_ACTIONS)[number];

/** Drafts are what can be approved or declined together */
export const isDraftCard = (type: InboxItemType) => type === "post" || type === "reply";
/** Decisions on these can be undone. Leads, ideas and reminders change other pages (CRM, growth plan), so they can't. */
export const isUndoable = (type: InboxItemType) => isDraftCard(type) || type === "conversation";

// ---- Undo ---------------------------------------------------------------------------

/** What a decision changed, kept with it so undo puts back exactly that. States and ids only, never text. */
export type BeforeDecision = {
  /** When it was decided: the undo window, and which reminders it closed */
  at: string;
  /** The draft's or the conversation's status */
  status: string;
  /** Drafts: when it was archived, if it was */
  archivedAt?: string | null;
  /** Conversations: the reply drafts the decision approved or discarded */
  replyIds?: string[];
};

export const UNDO_ACTIONS = ["approve", "decline", "save", "dismiss"] as const;
export type UndoAction = (typeof UNDO_ACTIONS)[number];
/** The decision an undo expects to find: one made since, maybe in another tab, is left alone */
export const DECISION_OF: Record<UndoAction, InboxDecision> = { approve: "approved", decline: "declined", save: "saved", dismiss: "dismissed" };

/** The conversation's status right after the decision: anything else means it moved on since */
export function decidedStatus(decision: InboxDecision, before: string): string {
  if (decision === "approved") return before === "new" ? "saved" : before;
  return decision === "saved" ? "saved" : "dismissed";
}

// ---- Keyboard -----------------------------------------------------------------------

export type Shortcut = "next" | "previous" | "approve" | "edit" | "decline" | "undo" | "select" | "open" | "copy";

export const SHORTCUTS: { key: string; action: Shortcut; label: string }[] = [
  { key: "J", action: "next", label: "Next card" },
  { key: "K", action: "previous", label: "Previous card" },
  { key: "A", action: "approve", label: "Approve" },
  { key: "E", action: "edit", label: "Edit" },
  { key: "D", action: "decline", label: "Decline or dismiss" },
  { key: "U", action: "undo", label: "Undo" },
  { key: "X", action: "select", label: "Select" },
  { key: "O", action: "open", label: "Open on X (after approving)" },
  { key: "C", action: "copy", label: "Copy (after approving)" },
];

type KeyPress = { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; repeat: boolean; isComposing: boolean };

/**
 * The shortcut a key press means, if any. Never while typing, with a
 * modifier (the browser's own shortcuts) or from a held key. No shortcut
 * makes a paid AI call.
 */
export function shortcutFor(press: KeyPress, typing: boolean): Shortcut | null {
  if (typing || press.ctrlKey || press.metaKey || press.altKey || press.repeat || press.isComposing) return null;
  return SHORTCUTS.find((s) => s.key === press.key.toUpperCase())?.action ?? null;
}

// ---- The list ----------------------------------------------------------------------

// The cards from the server, plus the decided ones the user hasn't closed
// yet, at the place they had (withHeld). Without this, closing one card
// refreshes the page and takes the other approved cards (their link to X,
// their undo) away.
export type Held<T> = { slot: T; index: number; decided: boolean };
type Slot = { item: { key: string } };

/** A decision: the card stays where it is until closed */
export function holdCard<T extends Slot>(held: Held<T>[], shown: T[], key: string): Held<T>[] {
  const index = shown.findIndex((s) => s.item.key === key);
  return index < 0 ? held : [...held.filter((h) => h.slot.item.key !== key), { slot: shown[index], index, decided: true }];
}

/** Undone: open again. The entry only bridges the gap until the server lists the card (dropReturned). */
export const reopenCard = <T extends Slot>(held: Held<T>[], key: string) => held.map((h) => (h.slot.item.key === key ? { ...h, decided: false } : h));

/** Undone cards the server lists again are the server's: once decided elsewhere, they leave like any other. The same array when none is. */
export function dropReturned<T extends Slot>(held: Held<T>[], fromServer: T[]): Held<T>[] {
  const present = new Set(fromServer.map((s) => s.item.key));
  const next = held.filter((h) => h.decided || !present.has(h.slot.item.key));
  return next.length === held.length ? held : next;
}

export function withHeld<T extends Slot>(fromServer: T[], held: Held<T>[]): T[] {
  const shown = [...fromServer];
  const present = new Set(fromServer.map((s) => s.item.key));
  for (const { slot, index } of [...held].sort((a, b) => a.index - b.index)) {
    if (!present.has(slot.item.key)) shown.splice(Math.min(index, shown.length), 0, slot);
  }
  return shown;
}

/** "Approved 2.", "Approved 1. 1 couldn't be approved: see the card." */
export function batchNote(action: BatchAction | "undo", done: number, failed: number): string {
  const word = { approve: ["Approved", "approved"], decline: ["Declined", "declined"], undo: ["Undone:", "undone"] }[action];
  const parts = [];
  if (done > 0) parts.push(`${word[0]} ${done}.`);
  if (failed > 0) parts.push(`${failed} couldn't be ${word[1]}.`);
  return parts.join(" ") || "Nothing changed.";
}
