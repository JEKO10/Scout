"use client";

import { useState } from "react";

import { sendEvent } from "@/components/analytics/Track";
import { INSTAGRAM } from "@/lib/site/landing";

/** Counts one click per page view. `requestHref`: where to leave an email, while that form exists */
export function InstagramWaitlist({ requestHref }: { requestHref: string | null }) {
  const [joined, setJoined] = useState(false);

  return (
    <div className="mk-instagram-action" aria-live="polite">
      {joined ? (
        // The button that had the keyboard focus is gone: the answer takes it
        <p tabIndex={-1} ref={(p) => p?.focus()}>
          {INSTAGRAM.done} {requestHref && <a href={requestHref}>{INSTAGRAM.leaveEmail}</a>}
        </p>
      ) : (
        <button
          type="button"
          className="secondary-button mk-big"
          onClick={() => {
            sendEvent("instagram_waitlist_click");
            setJoined(true);
          }}
        >
          {INSTAGRAM.button}
        </button>
      )}
    </div>
  );
}
