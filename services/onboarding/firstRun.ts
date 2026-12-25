import "server-only";

import { getFirstRunFacts } from "@/db/queries/firstRun";
import { countOpportunitiesByFilter } from "@/db/queries/opportunities";
import type { Profile } from "@/db/schema";
import { firstRunGuideEnabled } from "@/lib/features";
import type { InboxItem } from "@/lib/inbox/types";
import { type FirstRunStep, firstRunSteps, replyTarget } from "@/lib/onboarding/firstRun";
import { unscoredReason } from "@/lib/opportunities/feedEmpty";
import { resolveScoutBrain } from "@/services/scout-brain/resolveBrain";

export type FirstRun = {
  steps: FirstRunStep[];
  /** Until the first scan completes, the page shows what a mission looks like */
  showSample: boolean;
};

/** Day 68: Home's first-run checklist; null when the guide is off or the user is past it. Database reads only. */
export async function loadFirstRun(profile: Profile, items: InboxItem[], now = new Date()): Promise<FirstRun | null> {
  if (!firstRunGuideEnabled()) return null;
  const { scoring, ...stored } = await getFirstRunFacts(profile.id);
  const facts = { ...stored, hasBrain: resolveScoutBrain(profile) !== null, notScored: unscoredReason(scoring) };
  if (facts.approvedReply) return null;
  // Home shows only the freshest few; the feed may still hold a match
  const inFeed = async () => facts.scanned && (await countOpportunitiesByFilter(profile.id, now)).new > 0;
  const target = replyTarget(items) ?? ((await inFeed()) ? { kind: "feed" as const } : null);
  const steps = firstRunSteps(facts, target);
  return steps && { steps, showSample: !facts.scanned };
}

/** Onboarding's last screen: the sample, until a scan has completed */
export async function showSampleMission(profileId: string): Promise<boolean> {
  return firstRunGuideEnabled() && !(await getFirstRunFacts(profileId)).scanned;
}
