"use client";

import { createContext, useContext } from "react";

import type { BatchAction, Shortcut } from "@/lib/inbox/speed";
import type { ActOutcome, InboxResult } from "@/services/inbox/inbox";

/** What the list can ask of one card (Day 71). The card keeps its own state; the list never changes it directly. */
export type CardHandle = {
  /** A shortcut on this card; false when it means nothing right now */
  press: (shortcut: Shortcut) => boolean;
  /** Still an untouched draft on screen: not being edited, rewritten or decided */
  selectable: () => boolean;
  /** The result of a decision or an undo the list made for it */
  decided: (action: BatchAction, result: InboxResult<ActOutcome>) => void;
  undone: (result: InboxResult<ActOutcome>) => void;
};

export type InboxSpeed = {
  /** Two or more drafts wait: selecting makes sense */
  batching: boolean;
  selected: ReadonlySet<string>;
  /** Being decided or undone by the list */
  busy: ReadonlySet<string>;
  register: (key: string, handle: CardHandle) => () => void;
  toggle: (key: string) => void;
  /** No longer a plain draft on screen: leaves the selection */
  deselect: (key: string) => void;
  /** Decided: stays on screen until the user closes it, whatever refreshes the page */
  hold: (key: string) => void;
  /** Undone: open for a decision again, still on screen until the page has it back */
  reopen: (key: string) => void;
  release: (key: string) => void;
  /** Copied or opened on X: "Undo" for the whole batch leaves it alone */
  used: (key: string) => void;
  /** The card's content changed: keeps keyboard focus on the card if its button went away */
  settle: (key: string) => void;
};

/** null outside the Day 71 list (the flag is off): cards work as before */
export const InboxSpeedContext = createContext<InboxSpeed | null>(null);
export const useInboxSpeed = () => useContext(InboxSpeedContext);
