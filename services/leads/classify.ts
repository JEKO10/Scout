import "server-only";

import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";

import { addLeadActivity, findSavedLeadByAuthor } from "@/db/queries/crm";
import { getLeadCandidates, insertLeads, markCandidatesLeadChecked, type NewLead } from "@/db/queries/leads";
import type { Profile, ScoutCandidate } from "@/db/schema";
import { AI_MODELS, getOpenAI } from "@/lib/ai/client";
import { MAX_OUTPUT_TOKENS, outputOrNull } from "@/lib/ai/limits";
import { withUntrustedRule } from "@/lib/ai/untrusted";
import { effectiveLimits } from "@/lib/billing/plans";
import { leadScoutEnabled } from "@/lib/features";
import { APPROACH_DETAIL, assessJudgment, ENGAGEMENT_APPROACHES, LEAD_SIGNALS, type LeadJudgment, SPEAKERS, type StoredBreakdown } from "@/lib/leads/intent";
import { type LeadProfile, leadScore, recencyPoints } from "@/lib/leads/types";
import { recordAiUsage } from "@/services/ai/usage";
import { getUsageBudget } from "@/services/billing/budget";
import { MAX_POST_AGE_DAYS } from "@/services/scout/filters";

/** Only posts the opportunity scoring found at least this relevant are checked */
export const LEAD_MIN_RELEVANCE = 40;
/**
 * A planning estimate per checked post, used only to decide how many posts
 * a scan checks within the scoring budget. Not a guaranteed maximum: the
 * hard limit is the request's worst case, reserved before it is sent
 * (lib/ai/client). Day 62.1 (approved): 0.006 → 0.015 for the larger Day 62
 * judgment (≈ $0.007–0.019 per post on gpt-5.5, estimated, reasoning tokens
 * unknown). Recalibrate from actual lead_classification usage in beta.
 */
export const LEAD_CHECK_USD = 0.015;

const judgmentSchema = z.object({
  judgments: z.array(
    z.object({
      candidateId: z.string(),
      intent: z.enum(["high", "medium", "low", "not_a_lead"]),
      icpFit: z.number().describe("0-30: how well the author fits the ideal customer, from the post only"),
      intentStrength: z.number().describe("0-35: how clearly they signal a need or are looking for a solution"),
      problemFit: z.number().describe("0-20: how closely their problem matches what the product solves"),
      evidence: z.number().describe("0-10: how explicit the post is; 0 if you'd be guessing"),
      evidenceQuote: z.string().describe("Exact words copied from the post that show the need; empty for not_a_lead"),
      // Day 62: what kind of signal, whose need, and whether it's still open
      signal: z.enum(LEAD_SIGNALS),
      speaker: z.enum(SPEAKERS),
      sarcastic: z.boolean(),
      resolved: z.boolean().describe("They say it's solved, fixed or already bought"),
      declinesHelp: z.boolean().describe("They say they don't want recommendations or pitches"),
      problemQuote: z.string().describe("The problem, copied exactly from the post; empty if none"),
      requestQuote: z.string().describe("What they ask for, copied exactly; empty if they ask for nothing"),
      currentSolution: z.string().describe("A tool or provider they say they use now, copied exactly; empty if none"),
      constraintQuotes: z.array(z.string()).describe("Up to 3 constraints they state (team size, price, timeline), copied exactly"),
      approach: z.enum(ENGAGEMENT_APPROACHES),
      reason: z.string().describe("One sentence: why this is (or isn't) a lead"),
      suggestedAction: z.string().describe("One sentence: how the user could help in a reply"),
    }),
  ),
});

const INSTRUCTIONS = `You check public X posts for buying intent for one user's product or service, given their ideal customer profile.
Judge each post only from its own words. Never infer private or sensitive traits (health, finances, politics, religion, identity) and never assume intent the post doesn't show.
Intent:
- high: explicitly asks for a tool/service/recommendation, wants alternatives to software they use, or states an immediate need the product meets.
- medium: describes a problem the product solves, complains about their current solution, or is exploring approaches.
- low: general discussion or educational questions in the space, without a clear need.
- not_a_lead: unrelated, spam, promotional (selling their own thing), job ads unrelated to the product, or not enough evidence.
signal (the kind of need):
- buying: explicitly seeks a product, service or provider. recommendation: asks others to recommend one. switching: unhappy with what they use and open to replacing it. evaluation: compares options, asks about pricing or implementation.
- problem: describes a concrete problem the product could address, without asking for a solution. general: discusses the subject, no need shown. not_a_lead: none of these.
speaker (whose need): self (the author's own); on_behalf (for someone else); quoting (repeats or quotes another person's request); vendor (promotes their own or a competitor's offer); commentator (news, explains how a tool works, industry commentary); job_post (a job ad).
A keyword alone is never intent; popularity is never intent. When unsure, choose the weaker signal. sarcastic: a joke or irony, not a real request.
Customer fit (icpFit, problemFit) comes from the need they express: missing company, role or budget is unknown, not a poor fit. Don't guess them.
Quotes (evidenceQuote, problemQuote, requestQuote, currentSolution, constraintQuotes) must be copied exactly from the post, or left empty. Never paraphrase into a quote.
approach: helpful_answer (they asked a question you can answer), clarify (the need is unclear), practical_suggestion (share a technique or resource), product_intro (only if they ask for exactly what the product does), monitor (weak or uncertain), do_not_engage (solved, or they don't want suggestions).
suggestedAction: genuinely helpful first, mention the product only if it truly fits; never a hard sell, never a DM script.
Be brief: reason and suggestedAction at most 20 words each; each quote the shortest exact span that shows the point. For not_a_lead, or a speaker other than self/on_behalf: every quote empty, reason at most 8 words, suggestedAction empty.
Return one judgment per post, with its candidateId.`;

export type LeadCheckStats = { checked: number; leads: number; high: number; skippedReason?: string };

/**
 * Day 27 Lead Scout, after a scan's opportunity scoring: the most relevant
 * new candidates (from the watchlist and Smart Discovery alike) are checked
 * for buying intent in one AI call. Each post is checked once, ever; checks
 * are paid from the scoring budget and capped per scan by the plan.
 */
export async function classifyLeads(profile: Profile, scoutRunId: string): Promise<LeadCheckStats> {
  // Day 66b1: off, no post is read for buying intent and no AI call is made
  if (!leadScoutEnabled()) return { checked: 0, leads: 0, high: 0, skippedReason: "Lead Scout is off" };
  const icp = profile.leadProfile;
  if (!icp) return { checked: 0, leads: 0, high: 0, skippedReason: "No customer profile yet" };

  const budget = await getUsageBudget(profile);
  const affordable = Math.floor(budget.remaining.scoringUsd / LEAD_CHECK_USD);
  const cap = Math.min(effectiveLimits(profile.plan, profile.usageLimitOverrides).maxLeadChecksPerRun, affordable);
  if (cap <= 0) return { checked: 0, leads: 0, high: 0, skippedReason: "No scoring budget left today" };

  const candidates = await getLeadCandidates(profile.id, {
    minScore: LEAD_MIN_RELEVANCE,
    postedAfter: new Date(Date.now() - MAX_POST_AGE_DAYS * 86_400_000),
    limit: cap,
  });
  if (candidates.length === 0) return { checked: 0, leads: 0, high: 0 };

  const response = await getOpenAI(profile.id).responses.parse({
    model: AI_MODELS.scoring,
    instructions: withUntrustedRule(INSTRUCTIONS),
    input: buildInput(icp, candidates),
    reasoning: { effort: "low" },
    max_output_tokens: MAX_OUTPUT_TOKENS.leadClassify,
    text: { format: zodTextFormat(judgmentSchema, "lead_judgments") },
  });
  await recordAiUsage({ profileId: profile.id, operation: "lead_classification", scoutRunId }, response);
  // Cut off: no judgments, so no lead is saved from half an answer
  const judgments = outputOrNull(response, "lead_classification")?.judgments ?? [];

  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  const checked: string[] = [];
  const leads: NewLead[] = [];
  const now = new Date();
  for (const judgment of judgments) {
    const candidate = byId.get(judgment.candidateId);
    if (!candidate || checked.includes(candidate.id)) continue;
    checked.push(candidate.id);
    const lead = toLead(profile.id, candidate, judgment, now, icp);
    if (!lead) continue;
    // Day 28: a new signal from someone already in the CRM joins their lead;
    // their status, notes and follow-ups are never touched by a scan
    const existing = lead.authorPlatformUserId ? await findSavedLeadByAuthor(profile.id, lead.authorPlatformUserId) : undefined;
    if (existing) {
      await addLeadActivity(profile.id, existing.id, "new_signal", {
        detail: {
          postUrl: lead.postUrl,
          evidence: lead.evidence,
          intent: lead.intent,
          score: lead.score,
          signal: (lead.scoreBreakdown as StoredBreakdown).assessment?.signal ?? null,
        },
      });
      continue;
    }
    leads.push(lead);
  }
  // Checked once, lead or not; posts the model skipped are checked next scan
  await markCandidatesLeadChecked(profile.id, checked);
  await insertLeads(leads);
  return { checked: checked.length, leads: leads.length, high: leads.filter((lead) => lead.intent === "high").length };
}

function buildInput(icp: LeadProfile, candidates: ScoutCandidate[]): string {
  return JSON.stringify({
    idealCustomerProfile: icp,
    posts: candidates.map((candidate) => ({
      candidateId: candidate.id,
      author: `@${candidate.authorHandle}`,
      postedAt: candidate.postedAt.toISOString(),
      text: candidate.content,
    })),
  });
}

/**
 * A lead only with evidence the post actually contains: the quote must be in
 * the post, word for word. Anything else (or "not a lead") stores nothing.
 * Day 62: the AI's judgment goes through the conservative rules of
 * lib/leads/intent (quotes, vendors, jokes, "no recommendations", the user's
 * exclusions are rejected; intent is capped by the kind of signal).
 */
export function toLead(
  profileId: string,
  candidate: ScoutCandidate,
  judgment: z.infer<typeof judgmentSchema>["judgments"][number],
  now = new Date(),
  icp: Pick<LeadProfile, "excluded"> = { excluded: [] },
): NewLead | null {
  if (judgment.intent === "not_a_lead") return null;
  const quote = judgment.evidenceQuote.trim();
  if (quote.length < 4 || !candidate.content.toLowerCase().includes(quote.toLowerCase())) return null;
  const assessed = assessJudgment(judgment as LeadJudgment, { text: candidate.content, handle: candidate.authorHandle }, icp);
  if (assessed.rejected) return null;
  const breakdown: StoredBreakdown = {
    icpFit: judgment.icpFit,
    intentStrength: assessed.intentStrength,
    problemFit: judgment.problemFit,
    evidence: judgment.evidence,
    recency: recencyPoints(candidate.postedAt, now),
    assessment: assessed.assessment,
  };
  return {
    profileId,
    candidateId: candidate.id,
    discoveryTopicId: candidate.discoveryTopicId,
    platform: candidate.platform,
    platformPostId: candidate.platformPostId,
    authorPlatformUserId: candidate.authorPlatformUserId,
    authorHandle: candidate.authorHandle,
    postUrl: candidate.url,
    content: candidate.content,
    postedAt: candidate.postedAt,
    intent: assessed.intent,
    score: leadScore(breakdown),
    scoreBreakdown: breakdown,
    evidence: quote,
    reason: judgment.reason.trim(),
    // Day 62.1: a brief answer may leave it empty; Lead Scout's approach says the same in general words
    suggestedAction: judgment.suggestedAction.trim() || APPROACH_DETAIL[assessed.assessment.approach],
  };
}
