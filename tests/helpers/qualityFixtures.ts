// Day 69: invented drafts and what the Content Quality Gate must say about
// each. No real post, person or product. Facts are the same for all of them.
import type { QualityCode, QualityContext } from "@/lib/quality/checks";

export const CONTEXT: QualityContext = {
  facts: [
    "Founder. Known for pricing. Audience: SaaS founders.",
    "I launched a pricing calculator for small SaaS teams last spring.",
    "We went from 12 to 40% trial conversion after rewriting onboarding.",
    "Our newsletter has 10,000 subscribers.",
    "Wrote it all down here: https://t.co/a7q3x and https://t.co/b 9 clients read it.",
  ].join("\n"),
  // The post being answered: someone else's story and numbers
  source: "I launched a pricing calculator for dentists last spring. We cut churn by 37% with one email.",
  ownWriting: "Honestly, leverage is the only word for it.",
  recent: [
    { label: "Pricing pages", text: "Your pricing page should answer one question first: who is this plan for?" },
    { label: null, text: "Ask them what they paid for last month, then listen." },
    { label: null, text: "Thanks!" },
    { label: null, text: "価格は製品の決定です。" },
  ],
};

export const QUALITY_CASES: { name: string; texts: string[]; expect: QualityCode[] }[] = [
  // Fine as they are
  { name: "a plain post", texts: ["Most pricing pages explain features. Buyers want to know which plan is theirs."], expect: [] },
  { name: "nothing written yet", texts: ["", "  "], expect: [] },
  { name: "advice with a small number", texts: ["Talk to your first 10 customers before you write a line of code."], expect: [] },
  { name: "a thought, not a claim", texts: ["If I built this again, onboarding would come first."], expect: [] },
  { name: "a placeholder for what only the user knows", texts: ["Pricing took me a while. [your example: we earned $500 in week one]"], expect: [] },
  { name: "another language", texts: ["Cena nije broj. Cena je odgovor na pitanje kome je proizvod namenjen."], expect: [] },
  { name: "a word the user really uses", texts: ["Small teams have more leverage than they think."], expect: [] },
  { name: "a claim from their own posts", texts: ["I launched a pricing calculator for small teams. Simple tools win."], expect: [] },
  { name: "numbers from their own posts", texts: ["40% trial conversion came from onboarding, not ads."], expect: [] },
  { name: "the same number written shorter", texts: ["What 10k subscribers taught me about subject lines."], expect: [] },
  { name: "exactly 280 characters", texts: ["x".repeat(280)], expect: [] },
  { name: "a long link counts as 23", texts: [`Worth reading: https://example.com/${"a".repeat(400)}`], expect: [] },
  { name: "a year isn't a count of people", texts: ["In 2025 founders will care about distribution. In 2024, companies stopped hiring."], expect: [] },
  { name: "no promise made", texts: ["There's no guarantee this works. Results aren't guaranteed either."], expect: [] },
  { name: "a number from the post it answers", texts: ["37% from one email says the old one was the problem."], expect: [] },
  { name: "a short thanks, sent before", texts: ["Thanks!"], expect: [] },

  // Length
  { name: "281 characters", texts: ["x".repeat(281)], expect: ["too_long"] },
  { name: "emoji count double", texts: ["🔥".repeat(141)], expect: ["too_long"] },

  // AI phrasing
  { name: "a cliché", texts: ["Good onboarding is a game-changer for retention."], expect: ["ai_phrase"] },
  { name: "a curly apostrophe", texts: ["Here’s the thing: nobody reads your pricing page."], expect: ["ai_phrase"] },
  { name: "a stock opener", texts: ["Absolutely. Pricing is a product decision."], expect: ["ai_phrase"] },

  // Repetition
  { name: "the same sentence twice", texts: ["Talk to your buyers. Pricing is a product decision. Really. Pricing is a product decision."], expect: ["repetition"] },
  { name: "the same run of words", texts: ["Know who the plan is for. Once you know who the plan is for, the page writes itself."], expect: ["repetition"] },
  {
    name: "two posts of a thread say the same",
    texts: ["Start with the buyer and their biggest problem.", "Then the price.", "Start with the buyer, and their biggest problem!"],
    expect: ["repetition"],
  },

  // Duplicates
  { name: "a recent draft, reworded a little", texts: ["Your pricing page should answer one question first: who is this plan really for?"], expect: ["duplicate"] },
  { name: "a recent reply, word for word", texts: ["Ask them what they paid for last month, then listen!"], expect: ["duplicate"] },
  { name: "the same text in a language without spaces", texts: ["価格は製品の決定です"], expect: ["duplicate"] },

  // Claims
  { name: "the author's experience told as the user's", texts: ["I launched a pricing calculator for dentists last spring too."], expect: ["unsupported_claim"] },
  { name: "the author's number told as the user's", texts: ["We cut churn by 37% with one email too."], expect: ["unsupported_claim"] },
  { name: "digits inside a link's slug support nothing", texts: ["Worth 3x the effort."], expect: ["unsupported_claim"] },
  { name: "a count of subscribers isn't money", texts: ["That list is worth $10k."], expect: ["unsupported_claim"] },
  { name: "an invented percentage", texts: ["Better onboarding lifts retention by 73%."], expect: ["unsupported_claim"] },
  { name: "a percentage isn't the plain number", texts: ["Churn fell 12% with one email."], expect: ["unsupported_claim"] },
  { name: "invented revenue", texts: ["That one change was worth $25k."], expect: ["unsupported_claim"] },
  { name: "invented customers", texts: ["Over 3,500 happy customers can't be wrong."], expect: ["unsupported_claim"] },
  { name: "a round number that could be a year", texts: ["Over 2000 customers trust this."], expect: ["unsupported_claim"] },
  { name: "an invented experience", texts: ["I interviewed dentists across Portugal about invoices."], expect: ["unsupported_claim"] },
  { name: "unnamed research", texts: ["Studies show people skip long pricing pages."], expect: ["unsupported_claim"] },
  { name: "a promise", texts: ["Guaranteed growth for any newsletter."], expect: ["unsupported_claim"] },

  // More than one: what blocks comes first
  {
    name: "several at once",
    texts: [`Let's dive in. Studies show 90% of teams fail. ${"y".repeat(260)}`],
    expect: ["too_long", "unsupported_claim", "unsupported_claim", "ai_phrase"],
  },
];
