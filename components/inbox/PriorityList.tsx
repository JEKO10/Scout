"use client";

import { type ReactNode, useState } from "react";

/**
 * Day 49: the briefing's list. On phones only the first priority still
 * waiting shows until the user expands the rest (CSS decides by width; this
 * only holds the open state). Nothing here acts on an item: every priority
 * keeps its link to its Inbox card.
 */
export function PriorityList({ children, hidden }: { children: ReactNode; hidden: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ol id="brief-priorities" className="brief-list" data-collapsible={hidden > 0 || undefined} data-expanded={open || undefined} aria-label="Today's priorities">
        {children}
      </ol>
      {hidden > 0 && (
        <button type="button" className="brief-more" aria-expanded={open} aria-controls="brief-priorities" onClick={() => setOpen((value) => !value)}>
          {open ? "Show less" : `Show ${hidden} more ${hidden === 1 ? "priority" : "priorities"}`}
        </button>
      )}
    </>
  );
}
