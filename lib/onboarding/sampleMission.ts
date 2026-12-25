// Day 68: what a Daily Mission looks like, shown before the first real scan.
// Invented for this purpose: no real person, post, handle, link or number. It
// is never stored, counted, sent to AI or offered for approval.

export type SampleMissionItem = {
  lane: string;
  title: string;
  /** The invented post it's about */
  post?: { author: string; text: string };
  why: string;
  draft: string;
};

export const SAMPLE_MISSION_LABEL = "Sample";
export const SAMPLE_MISSION_NOTE = "An invented example. These people and posts aren't real, and nothing here can be approved or posted.";

export const SAMPLE_MISSION: SampleMissionItem[] = [
  {
    lane: "Engage",
    title: "Reply to an example founder",
    post: {
      author: "Example founder",
      text: "We rewrote our onboarding three times and people still leave on day two. What am I missing?",
    },
    why: "It's about a topic you know, and the question is still open.",
    draft: "Day two is usually about the first win, not the tour. What does someone have to finish on day one to feel it worked? I'd cut everything before that.",
  },
  {
    lane: "Create",
    title: "Review a post draft",
    why: "It picks up a topic from your Scout Brain.",
    draft: "Most onboarding problems are really promise problems. The landing page sells one outcome, then the product opens with settings.",
  },
];
