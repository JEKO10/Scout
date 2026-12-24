// Day 22 onboarding: where a user is, derived from what they have actually
// saved (answers, Scout Brain, watchlist). Nothing to keep in sync, nothing in
// localStorage: refresh, another device or a week later all resume at the
// same step. Pure: no I/O.

export type OnboardingStep = "welcome" | "connect" | "answers" | "voice" | "brain" | "accounts" | "scan";
export type OnboardingMode = "posts" | "scratch";

export const ONBOARDING_STEPS: Record<OnboardingMode, OnboardingStep[]> = {
  posts: ["welcome", "connect", "answers", "brain", "accounts", "scan"],
  scratch: ["welcome", "connect", "answers", "voice", "brain", "accounts", "scan"],
};

/** The stages the progress bar shows (Day 42: one per screen the user sees, voice counted with the Brain) */
export const ONBOARDING_STAGES = ["Connect X", "Your goals", "Scout Brain", "Accounts", "First results"] as const;

export function stageOf(step: OnboardingStep): number | null {
  switch (step) {
    case "welcome":
      return null;
    case "connect":
      return 0;
    case "answers":
      return 1;
    case "voice":
    case "brain":
      return 2;
    case "accounts":
      return 3;
    case "scan":
      return 4;
  }
}

/** The answer fields that feed the Scout Brain */
const BRAIN_ANSWER_FIELDS = ["occupation", "targetAudience", "primaryGoal", "knownFor", "topics", "avoidTopics", "voiceDescription", "bio"] as const;
type BrainAnswers = Record<(typeof BRAIN_ANSWER_FIELDS)[number], string | null>;

/** Whether saving these answers changes what a Brain built from them would see (whitespace aside) */
export function answersChanged(before: BrainAnswers, after: BrainAnswers): boolean {
  const norm = (value: string | null) => (value ?? "").trim().replace(/\s+/g, " ");
  return BRAIN_ANSWER_FIELDS.some((field) => norm(before[field]) !== norm(after[field]));
}

/**
 * Where "About you" goes next. With a Brain already built from the same
 * answers there's nothing to rebuild: the Brain step then offers Continue,
 * not another AI call. `changed` marks that a rebuild would see new answers.
 */
export function afterAnswersHref(mode: OnboardingMode, { changed, hasBrain }: { changed: boolean; hasBrain: boolean }): string {
  const next = mode === "posts" ? "brain" : "voice";
  return `/onboarding?step=${next}&mode=${mode}${changed && hasBrain ? "&changed=1" : ""}`;
}

type HighlightItem = { label: string };

/** What the user sees of their Brain in onboarding: a few real items, never padded */
export function brainHighlights(brain: {
  basis: "posts" | "onboarding";
  interests: { topics: HighlightItem[] };
  goals: { primaryGoal: string; targetAudience: HighlightItem[] };
  voice: { tone: HighlightItem[] };
}): { basis: "posts" | "onboarding"; goal: string | null; topics: string[]; audience: string[]; tone: string[] } {
  const labels = (items: HighlightItem[], max: number) => {
    const seen = new Set<string>();
    return items
      .map((item) => item.label.trim())
      .filter((label) => label && !seen.has(label.toLowerCase()) && seen.add(label.toLowerCase()))
      .slice(0, max);
  };
  return {
    basis: brain.basis,
    goal: brain.goals.primaryGoal.trim() || null,
    topics: labels(brain.interests.topics, 6),
    audience: labels(brain.goals.targetAudience, 3),
    tone: labels(brain.voice.tone, 3),
  };
}

/** The one thing to do after the first scan, from what it actually found */
export function firstNextAction(scan: {
  kind: "ready" | "blocked" | "running" | "completed" | "failed";
  opportunities?: number;
}): { title: string; detail: string } {
  switch (scan.kind) {
    case "completed":
      return (scan.opportunities ?? 0) > 0
        ? { title: "Reply to your best match", detail: "Pick a draft below, edit it and post it on X yourself." }
        : { title: "Let Scout keep watching", detail: "New matches and prepared work appear on Home. Adding a few more accounts helps." };
    case "running":
      return { title: "Wait for the scan", detail: "Matches appear here and on Home when it finishes." };
    case "failed":
    case "blocked":
      return { title: "Go to Home", detail: "Scout can scan again later; Home shows what's ready." };
    case "ready":
      return { title: "Run your first scan", detail: "Scout reads your accounts' recent posts and scores them for you." };
  }
}

export type OnboardingFacts = {
  completed: boolean;
  /** Anything entered yet: a handle or an answer */
  started: boolean;
  /** The required answers are saved */
  answered: boolean;
  /** Enough of the user's own posts to learn from (then no voice step) */
  mode: OnboardingMode;
  voiceSamples: number;
  hasBrain: boolean;
  activeAccounts: number;
};

/** The step a user resumes at when they open /onboarding without one. */
export function resumeStep(facts: OnboardingFacts): OnboardingStep {
  if (facts.completed) return "scan";
  if (!facts.answered) return facts.started ? "connect" : "welcome";
  if (!facts.hasBrain) return facts.mode === "scratch" && facts.voiceSamples === 0 ? "voice" : "brain";
  return "accounts";
}

/** Setup is complete only with a Scout Brain and at least one active account to watch. */
export function canComplete(facts: Pick<OnboardingFacts, "hasBrain" | "activeAccounts">): boolean {
  return facts.hasBrain && facts.activeAccounts > 0;
}

/**
 * The furthest step open with what is saved. Not the same as where a user
 * resumes: the welcome and connect screens save nothing a user has to give,
 * and the voice exercise can be skipped, so none of them may hold anyone back.
 */
function furthestStep(facts: OnboardingFacts): OnboardingStep {
  if (!facts.answered) return "answers";
  return facts.hasBrain ? "accounts" : "brain";
}

/**
 * What /onboarding shows. Finished users go to the dashboard unless they open
 * a step on purpose (from Settings); unfinished users can't skip ahead of
 * what they've saved.
 */
export function onboardingEntry(
  facts: OnboardingFacts,
  requested: string | null,
): { redirect: "/dashboard" } | { step: OnboardingStep } {
  const steps = ONBOARDING_STEPS[facts.mode];
  const valid = requested && (steps as string[]).includes(requested) ? (requested as OnboardingStep) : null;
  if (facts.completed) return valid ? { step: valid } : { redirect: "/dashboard" };
  // Never ahead of what the saved data allows (e.g. accounts before a Brain exists)
  const open = valid && steps.indexOf(valid) <= steps.indexOf(furthestStep(facts));
  return { step: open ? valid : resumeStep(facts) };
}

/** The required answers that make the "About you" step complete. */
export function hasRequiredAnswers(profile: {
  occupation: string | null;
  topics: string | null;
  primaryGoal: string | null;
  targetAudience: string | null;
  voiceDescription: string | null;
}): boolean {
  return [profile.occupation, profile.topics, profile.primaryGoal, profile.targetAudience, profile.voiceDescription].every(
    (value) => Boolean(value?.trim()),
  );
}

/** Choices offered in the About you step; stored in the existing text fields. */
export const GOAL_OPTIONS = [
  "Grow my audience",
  "Build authority",
  "Find potential customers",
  "Network with interesting people",
  "Drive traffic to my product",
  "Build in public",
] as const;

export const TOPIC_SUGGESTIONS = [
  "AI",
  "SaaS",
  "Startups",
  "Marketing",
  "Software engineering",
  "Design",
  "Entrepreneurship",
  "Product",
  "Growth",
] as const;

export const AVOID_SUGGESTIONS = ["Crypto speculation", "Political arguments", "Engagement bait"] as const;

export const TONE_OPTIONS = [
  "Direct and practical",
  "Friendly and casual",
  "Thoughtful and nuanced",
  "Witty",
  "Data-driven",
] as const;

/** "a, b, c" ↔ ["a", "b", "c"], trimmed and de-duplicated (case-insensitive). */
export function splitList(value: string | null | undefined): string[] {
  const seen = new Set<string>();
  return (value ?? "")
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter((item) => item && !seen.has(item.toLowerCase()) && seen.add(item.toLowerCase()));
}

export function joinList(items: string[]): string {
  return splitList(items.join(",")).join(", ");
}

// ---------------------------------------------------------------------------
// First opportunity: the score in plain English
// ---------------------------------------------------------------------------

const FACTORS = [
  { key: "relevance", max: 25, label: "it's about topics you know" },
  { key: "goalAlignment", max: 20, label: "replying serves your goal" },
  { key: "expertiseFit", max: 20, label: "your expertise gives you standing" },
  { key: "freshness", max: 15, label: "the conversation is fresh" },
  { key: "audienceValue", max: 10, label: "your audience is in it" },
  { key: "novelty", max: 10, label: "there's room for your own take" },
] as const;

/** e.g. "82/100: mostly because it's about topics you know and the conversation is fresh." */
export function explainScore(
  score: number,
  breakdown: Partial<Record<(typeof FACTORS)[number]["key"], number>> | null,
): string {
  const rounded = Math.round(score);
  if (!breakdown) return `${rounded}/100.`;
  const strongest = FACTORS.map((factor) => ({ ...factor, share: (breakdown[factor.key] ?? 0) / factor.max }))
    .filter((factor) => factor.share >= 0.6)
    .sort((a, b) => b.share - a.share)
    .slice(0, 2);
  if (strongest.length === 0) return `${rounded}/100: a moderate match on several factors.`;
  return `${rounded}/100: mostly because ${strongest.map((factor) => factor.label).join(" and ")}.`;
}
