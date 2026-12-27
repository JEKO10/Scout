// Day 43: an explicit output cap on every OpenAI call, so no single response
// can run away (output tokens, reasoning included, are the expensive part:
// $30 per 1M on gpt-5.5, lib/ai/pricing.ts).
//
// These are runaway guards, not tuned budgets. Measured values are from
// production ai_usage (2026-11-24, small samples); where nothing was
// measured the cap is deliberately generous and says so. A response that
// hits its cap comes back "incomplete": the SDK then returns no parsed
// output (nothing half-written is saved) and outputOrNull() logs it.

export const MAX_OUTPUT_TOKENS = {
  /**
   * Scout Brain from posts: the largest schema, default reasoning.
   * Day 47.1 audit (no paid calls): the largest stored production Brain is
   * 8.9 KB of JSON for 31 posts (≈2,500 output tokens); 100 posts and
   * reasoning (scoring reasons up to 1,728 tokens on a 5.9k-token prompt)
   * stay well under 10,000. Was 16,000 ($0.48 worst case); now $0.30.
   * A cut-off build saves nothing (the previous Brain stays).
   */
  brain: 10_000,
  /**
   * Day 47.1: Scout Brain from onboarding answers (no posts, no post IDs):
   * the stored production one is 5.2 KB (≈1,500 tokens). Worst case $0.18.
   */
  coldStartBrain: 6_000,
  /**
   * Scoring a batch of 10: measured p95 2,917 / max 2,953 (n=37).
   * Day 87b (approved, docs/cost-model.md): was 8,000. A longer answer is cut
   * off, paid for and scored again in the next scan.
   */
  scoring: 5_000,
  /** Two reply drafts, default reasoning: measured max 551 (n=2) */
  reply: 4_000,
  /** Lead ICP: measured 232 (n=1) */
  leadIcp: 2_000,
  /**
   * Lead checks, up to 20 per scan (Pro), low reasoning: not measured.
   * Day 62 (approved): the judgment gained the signal, speaker, open/solved
   * flags, quotes and an approach (~70–100 more tokens per post), so 20
   * posts could reach 4,000 and a cut-off answer saves nothing and is paid
   * again next scan. Worst case per call $0.18 on gpt-5.5 (was $0.12).
   */
  leadClassify: 6_000,
  /** Discovery keyword suggestions, low reasoning: not measured; a short list */
  discovery: 2_000,
  /** Trend insight, low reasoning: not measured; a few short fields */
  trendInsight: 4_000,
  /** Brain eval (/eval), one decision per test post: not measured; a short verdict */
  evalDecision: 1_000,
  /** Brain eval test reply: one short reply (Day 47: tightened with the eval allowance) */
  evalReply: 1_000,
} as const;

type MaybeIncomplete<T> = {
  status?: string | null;
  incomplete_details?: { reason?: string | null } | null;
  output_parsed: T | null;
};

/** Whether the response stopped early (output cap or content filter) */
export function isIncomplete(response: Pick<MaybeIncomplete<unknown>, "status">): boolean {
  return response.status === "incomplete";
}

/**
 * The parsed output, or null when the model stopped early. The SDK already
 * returns no parsed output for an incomplete response; this makes the cause
 * visible in the logs instead of a silent "no output".
 */
export function outputOrNull<T>(response: MaybeIncomplete<T>, operation: string): T | null {
  if (isIncomplete(response)) {
    console.warn(`OpenAI ${operation}: incomplete response (${response.incomplete_details?.reason ?? "unknown reason"}); nothing saved`);
    return null;
  }
  return response.output_parsed;
}
