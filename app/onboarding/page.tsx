import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { saveOnboardingAnswersAction } from "@/actions/onboarding";
import { Logo } from "@/components/Logo";
import { AboutForm } from "@/components/onboarding/AboutForm";
import { BuildBrainStep } from "@/components/onboarding/BuildBrainStep";
import { CompleteSetupButton } from "@/components/onboarding/CompleteSetupButton";
import { ConnectXStep } from "@/components/onboarding/ConnectXStep";
import { FirstScan, type FirstScanState } from "@/components/onboarding/FirstScan";
import { SampleMission } from "@/components/onboarding/SampleMission";
import { SuggestedWatchlist } from "@/components/onboarding/SuggestedWatchlist";
import { VoiceCalibration } from "@/components/onboarding/VoiceCalibration";
import { OpportunityCard } from "@/components/opportunities/OpportunityCard";
import { toDrafts } from "@/components/opportunities/toDrafts";
import { AddWatchlistAccountForm } from "@/components/watchlist/AddWatchlistAccountForm";
import { WatchlistList } from "@/components/watchlist/WatchlistList";
import { getOpportunities } from "@/db/queries/opportunities";
import { getCurrentReplies, getLastReplyStyles } from "@/db/queries/replies";
import { getActiveScoutRun, getRecentScoutRuns, getRunGate } from "@/db/queries/scoutRuns";
import { getVoiceSamples } from "@/db/queries/voiceSamples";
import { getWatchlist } from "@/db/queries/watchlist";
import type { Profile } from "@/db/schema";
import { requireProfile } from "@/lib/auth/session";
import { formatRelative } from "@/lib/format";
import { pickCalibrationPosts } from "@/lib/onboarding/calibrationPosts";
import {
  brainHighlights,
  explainScore,
  firstNextAction,
  ONBOARDING_STAGES,
  ONBOARDING_STEPS,
  onboardingEntry,
  type OnboardingMode,
  type OnboardingStep,
  stageOf,
} from "@/lib/onboarding/progress";
import { suggestAccounts } from "@/lib/onboarding/suggestedAccounts";
import { getScoutLimits } from "@/lib/scout/testLimits";
import { BUDGET_MESSAGES, getUsageBudget, maxActiveWatchlist } from "@/services/billing/budget";
import { ENOUGH_POSTS, getOnboardingFacts } from "@/services/onboarding/facts";
import { showSampleMission } from "@/services/onboarding/firstRun";
import { scanBlockedNow } from "@/services/opportunities/scoringBudget";
import { autoScanInterval } from "@/services/scheduler/tick";
import { resolveScoutBrain } from "@/services/scout-brain/resolveBrain";
import { isUnverified, WATCHLIST_LIMIT } from "@/services/watchlist/addAccount";
import { getXConnectionOverview } from "@/services/x/oauthConnection";

// Day 91: building the Brain may take two attempts of OPENAI_BRAIN_TIMEOUT_MS
// (lib/ai/client.ts). A literal, because Next reads it statically.
export const maxDuration = 300;

const headings: Record<OnboardingStep, { title: string; lede: string }> = {
  welcome: { title: "Scout does the work. You make the decisions.", lede: "" },
  connect: {
    title: "Connect X.",
    lede: "Scout learns your voice and topics from your posts. No posts yet? Start from scratch.",
  },
  answers: { title: "What are you growing toward?", lede: "Your niche, audience and goals shape every match. Mostly a few clicks." },
  voice: { title: "Show Scout how you write.", lede: "Three short replies teach Scout your voice. You can skip this." },
  brain: { title: "Your Scout Brain.", lede: "What Scout knows about you. It uses this for every match and draft." },
  accounts: {
    title: "Who should Scout watch?",
    lede: "Pick people whose conversations you want to join. You can change this anytime.",
  },
  scan: { title: "Your first results.", lede: "" },
};

export default function OnboardingPage(props: PageProps<"/onboarding">) {
  return (
    <main className="onboarding-page">
      <div className="onboarding-nav shell">
        <Logo />
        <span>Setup</span>
      </div>
      <div className="onboarding-shell enter-content">
        <Suspense fallback={<div className="skeleton skeleton-settings" />}>
          <Onboarding searchParams={props.searchParams} />
        </Suspense>
      </div>
    </main>
  );
}

async function Onboarding({ searchParams }: { searchParams: PageProps<"/onboarding">["searchParams"] }) {
  const { user, profile } = await requireProfile();
  const params = await searchParams;
  const requestedMode = params.mode === "posts" || params.mode === "scratch" ? params.mode : undefined;
  const facts = await getOnboardingFacts(profile, { mode: requestedMode });
  // Progress comes from what is saved: finished users go to the dashboard,
  // everyone else resumes where they left off and can't skip ahead
  const entry = onboardingEntry(facts, typeof params.step === "string" ? params.step : null);
  if ("redirect" in entry) redirect(entry.redirect);

  const step = entry.step;
  const mode: OnboardingMode = facts.mode;
  const steps = ONBOARDING_STEPS[mode];
  const href = (next: OnboardingStep) => `/onboarding?step=${next}&mode=${mode}`;
  const previous = steps[steps.indexOf(step) - 1];
  // Set by the step before when saved answers or replies differ from what the Brain was built from
  const changed = params.changed === "1";
  const heading = headings[step];
  const stage = stageOf(step);

  return (
    <>
      {stage !== null && (
        <nav className="onboarding-progress" aria-label="Setup progress">
          <p className="onboarding-progress-count" aria-hidden="true">
            Step {stage + 1} of {ONBOARDING_STAGES.length} · {ONBOARDING_STAGES[stage]}
          </p>
          <ol>
            {ONBOARDING_STAGES.map((label, index) => (
              <li
                key={label}
                data-state={index < stage ? "done" : index === stage ? "current" : undefined}
                aria-current={index === stage ? "step" : undefined}
              >
                <span aria-hidden="true">{index < stage ? "✓" : index + 1}</span>
                {label}
              </li>
            ))}
          </ol>
        </nav>
      )}

      {step === "welcome" ? (
        <Welcome nextHref={href("connect")} />
      ) : (
        <>
          <div className="onboarding-heading">
            <h1>{heading.title}</h1>
            {heading.lede && <p>{heading.lede}</p>}
          </div>
          {step === "connect" && (
            <ConnectStep
              profile={profile}
              postCount={facts.usablePosts}
              returned={typeof params.x === "string" ? params.x : null}
            />
          )}
          {step === "answers" && (
            <AboutForm
              profile={profile}
              suggestedName={user.name?.trim() || null}
              action={saveOnboardingAnswersAction.bind(null, mode)}
            />
          )}
          {step === "voice" && (
            <VoiceStep
              profile={profile}
              nextHref={href("brain") + (changed ? "&changed=1" : "")}
              changedHref={href("brain") + (facts.hasBrain ? "&changed=1" : "")}
            />
          )}
          {step === "brain" && (
            <BrainStep profile={profile} mode={mode} stale={changed} nextHref={href("accounts")} />
          )}
          {step === "accounts" && <AccountsStep profile={profile} />}
          {step === "scan" && <ScanStep profile={profile} />}
          {previous && previous !== "welcome" && step !== "scan" && (
            <Link href={href(previous)} className="text-link onboarding-back">
              <span aria-hidden="true">←</span> Back
            </Link>
          )}
        </>
      )}
    </>
  );
}

function Welcome({ nextHref }: { nextHref: string }) {
  return (
    <section className="onboarding-welcome">
      <p className="eyebrow">Welcome to Scout</p>
      <h1>Scout does the work. You make the decisions.</h1>
      <p className="lede">
        Scout watches the conversations that matter to you, picks the ones worth joining and drafts replies in
        your voice. Nothing is posted without you.
      </p>
      <ol className="welcome-benefits">
        <li>
          <strong>Finds conversations</strong>
          <span>From accounts you choose, scored for your goals.</span>
        </li>
        <li>
          <strong>Drafts in your voice</strong>
          <span>Replies and posts that sound like you.</span>
        </li>
        <li>
          <strong>You decide</strong>
          <span>Edit, copy or skip. You post on X yourself.</span>
        </li>
      </ol>
      <Link href={nextHref} className="primary-button">
        Set up my Scout
      </Link>
      <p className="memory-note">About 3 minutes. Stop anytime: Scout picks up where you left off.</p>
    </section>
  );
}

async function VoiceStep({
  profile,
  nextHref,
  changedHref,
}: {
  profile: Profile;
  nextHref: string;
  changedHref: string;
}) {
  const profileText = [profile.topics, profile.knownFor, profile.occupation, profile.targetAudience, profile.primaryGoal].join(" ");
  const posts = pickCalibrationPosts(profileText);
  const existing = await getVoiceSamples(profile.id);
  const initialReplies = posts.map(
    (post) => existing.find((sample) => sample.promptPost === post.text)?.userReply ?? "",
  );
  return (
    <VoiceCalibration posts={posts} initialReplies={initialReplies} nextHref={nextHref} changedHref={changedHref} />
  );
}

async function BrainStep({
  profile,
  mode,
  stale,
  nextHref,
}: {
  profile: Profile;
  mode: OnboardingMode;
  stale: boolean;
  nextHref: string;
}) {
  const calibration =
    mode === "posts"
      ? 0
      : (await getVoiceSamples(profile.id)).filter((sample) => sample.source === "onboarding").length;
  const sources =
    mode === "posts"
      ? ["Your X posts: voice, topics, opinions", "Your answers: goals and audience"]
      : [
          "Your answers: topics, goals, audience, tone",
          calibration > 0
            ? `${calibration} ${calibration === 1 ? "reply" : "replies"} you wrote`
            : "No writing samples yet: your voice starts from how you described it",
        ];
  const brain = resolveScoutBrain(profile);
  return (
    <BuildBrainStep
      mode={mode}
      sources={sources}
      highlights={brain ? brainHighlights(brain) : null}
      stale={stale}
      nextHref={nextHref}
      scratchHref="/onboarding?step=answers&mode=scratch"
    />
  );
}

/** What X's sign-in returned to onboarding (?x=…), in onboarding's words */
const CONNECT_NOTICE: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: "X connected." },
  cancelled: { ok: false, text: "X sign-in was cancelled. Try again, enter your handle, or start from scratch." },
  invalid_state: { ok: false, text: "That X sign-in expired. Try connecting again." },
  missing_scope: { ok: false, text: "X didn't grant read access. Try again and allow it, or enter your handle." },
  in_use: { ok: false, text: "That X account is already connected to another Scout account." },
  handle_mismatch: {
    ok: false,
    text: "X signed you in as a different account than the handle you entered. Sign in to X as the right account, or start from scratch.",
  },
  budget: { ok: false, text: "X is busy right now. Enter your handle below, or try again later." },
  failed: { ok: false, text: "X sign-in failed. Enter your handle below, or try again." },
  not_configured: { ok: false, text: "Connecting with X isn't available yet. Enter your handle below." },
};

/** Connect X: X's own sign-in when configured (read-only), the handle and CSV paths otherwise */
async function ConnectStep({
  profile,
  postCount,
  returned,
}: {
  profile: Profile;
  postCount: number;
  returned: string | null;
}) {
  const x = await getXConnectionOverview(profile);
  const connected = x.connection?.status === "active" ? x.connection.handle : null;
  return (
    <ConnectXStep
      handle={profile.xHandle}
      postCount={postCount}
      enoughPosts={ENOUGH_POSTS}
      oauth={{ available: x.enabled, connectedHandle: connected }}
      notice={returned ? (CONNECT_NOTICE[returned] ?? null) : null}
    />
  );
}

async function AccountsStep({ profile }: { profile: Profile }) {
  const accounts = await getWatchlist(profile.id);
  const active = accounts.filter((account) => account.isActive).length;
  const maxActive = maxActiveWatchlist(profile);
  const brain = resolveScoutBrain(profile);
  const interestText = [
    profile.topics,
    profile.knownFor,
    profile.occupation,
    profile.targetAudience,
    ...(brain?.interests.topics.map((topic) => topic.label) ?? []),
    ...(brain?.goals.targetAudience.map((audience) => audience.label) ?? []),
  ].join(" ");
  const suggestions = suggestAccounts(interestText, {
    exclude: new Set(accounts.map((account) => account.handle.toLowerCase())),
    avoidText: profile.avoidTopics ?? "",
  });

  return (
    <div className="calibration onboarding-accounts">
      <p className="memory-note">
        Think of founders in your space, experts you learn from, creators your audience follows, and people
        who could become customers. Start with the ones whose conversations matter most to you.
      </p>
      <p className="eyebrow">
        {active} selected
        {maxActive !== null && ` · your plan scans up to ${maxActive}`} · {accounts.length}/{WATCHLIST_LIMIT} on
        your list
      </p>
      <WatchlistList accounts={accounts.map((account) => ({ ...account, unverified: isUnverified(account) }))} />
      {accounts.length < WATCHLIST_LIMIT && <AddWatchlistAccountForm />}
      <SuggestedWatchlist accounts={suggestions} />
      <CompleteSetupButton ready={active > 0} />
    </div>
  );
}

async function ScanStep({ profile }: { profile: Profile }) {
  const [activeRun, runs, gate, budget, accounts, sample] = await Promise.all([
    getActiveScoutRun(profile.id),
    getRecentScoutRuns(profile.id, 1),
    getRunGate(profile.id, getScoutLimits(profile.plan)),
    getUsageBudget(profile),
    getWatchlist(profile.id),
    showSampleMission(profile.id),
  ]);
  const activeAccounts = accounts.filter((account) => account.isActive).length;
  const latest = runs[0];

  // Why a scan can't start right now, said plainly instead of a broken spinner
  const blockedBy = await scanBlockedNow(profile, budget);
  const limits = getScoutLimits(profile.plan);
  const blocked =
    activeAccounts === 0
      ? "Add at least one active account to watch first."
      : blockedBy
        ? BUDGET_MESSAGES[blockedBy]
        : gate.blockedBy === "daily_limit" || gate.blockedBy === "min_gap"
          ? `Your current limit allows ${limits.maxRunsPerDay ?? "a limited number of"} scans per 24 hours` +
            (limits.minMinutesBetweenRuns ? `, ${limits.minMinutesBetweenRuns} minutes apart` : "") +
            `. Next scan ${gate.nextEligibleAt ? formatRelative(gate.nextEligibleAt) : "soon"}.`
          : null;

  let state: FirstScanState;
  if (activeRun) {
    state = { kind: "running", startedLabel: formatRelative(activeRun.startedAt ?? activeRun.createdAt) };
  } else if (latest?.status === "completed") {
    state = {
      kind: "completed",
      analyzed: latest.stats?.scoring?.scored ?? 0,
      opportunities: latest.opportunitiesFound,
      whenLabel: formatRelative(latest.completedAt ?? latest.createdAt),
    };
  } else if (latest?.status === "failed") {
    state = {
      kind: "failed",
      error: latest.error ?? "unknown error",
      canRetry: !blocked,
      blockedMessage: blocked ?? undefined,
    };
  } else {
    state = blocked ? { kind: "blocked", message: blocked } : { kind: "ready" };
  }

  const automatic = profile.autoScanEnabled
    ? `Automatic Scout is on: it scans every ${autoScanInterval(profile) / 60} hours within your plan's limits.`
    : "Scout scans when you run it. Turn on Automatic Scout in Settings to have it keep checking on its own.";

  // The best open opportunity, with its reply tools, and the score in plain English
  let best = null;
  if (state.kind === "completed") {
    const [top] = await getOpportunities(profile.id, "new");
    if (top) {
      const [replies, lastStyles] = await Promise.all([
        getCurrentReplies(profile.id, [top.id]),
        getLastReplyStyles(profile.id),
      ]);
      best = (
        <div className="first-opportunity">
          <p className="eyebrow">Your best match so far</p>
          <p className="memory-note">
            {explainScore(top.score ?? 0, top.scoreBreakdown)} Pick a style and click Generate Reply for drafts
            in your voice, edit one, then Reply on X: you post it yourself.
          </p>
          <OpportunityCard
            opportunity={top}
            replies={toDrafts(replies.get(top.id))}
            defaultStyles={lastStyles ?? undefined}
          />
        </div>
      );
    }
  }

  const brain = resolveScoutBrain(profile);
  const learned = brain ? brainHighlights(brain) : null;
  const next = firstNextAction(state.kind === "completed" ? { kind: "completed", opportunities: best ? 1 : 0 } : state);

  return (
    <>
      <FirstScan state={state} activeAccounts={activeAccounts} automatic={automatic}>
        {best}
      </FirstScan>
      {/* First value: only what's saved and what the scan really did */}
      <section className="first-value" aria-label="What happens next">
        {learned && (learned.goal || learned.topics.length > 0) && (
          <div>
            <p className="eyebrow">Scout is working toward</p>
            <p>
              {learned.goal}
              {learned.goal && learned.topics.length > 0 && " · "}
              {learned.topics.slice(0, 3).join(", ")}
            </p>
          </div>
        )}
        <div>
          <p className="eyebrow">Next</p>
          <p>
            <strong>{next.title}.</strong> {next.detail}
          </p>
        </div>
        <div>
          <p className="eyebrow">Prepared work</p>
          <p>
            Matches and drafts wait on <Link href="/dashboard">Home</Link> for your decision.
          </p>
        </div>
      </section>
      {sample && <SampleMission />}
    </>
  );
}
