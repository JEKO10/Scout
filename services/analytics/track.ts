import "server-only";

import { insertAnalyticsEvent, insertDailyEvent } from "@/db/queries/analytics";
import { type AnalyticsEvent, ONCE_EVENTS } from "@/lib/analytics/events";
import { safeErrorMessage } from "@/lib/logging/safeError";

type Props = Record<string, string | number | boolean>;

/**
 * Records a product event. Best effort: analytics never breaks the action it
 * describes. Callers pass only non-sensitive properties (a plan, a step),
 * never text the user wrote or anything about their Scout Brain.
 */
export async function track(name: AnalyticsEvent, { profileId = null, props }: { profileId?: string | null; props?: Props } = {}) {
  try {
    await insertAnalyticsEvent({
      name,
      profileId,
      once: Boolean(profileId) && ONCE_EVENTS.has(name),
      props: props ?? null,
    });
  } catch (error) {
    console.error(`analytics: couldn't record ${name}`, safeErrorMessage(error));
  }
}

/** Records an event at most once per profile and UTC day: visits, not page loads. Best effort, like track. */
export async function trackDaily(name: "app_active" | "inbox_viewed" | "weekly_review_viewed", profileId: string, now = new Date()) {
  try {
    await insertDailyEvent(name, profileId, now);
  } catch (error) {
    console.error(`analytics: couldn't record ${name}`, safeErrorMessage(error));
  }
}
