// Day 70: synthetic users for the style-learning eval (lib/evals/style).
// Every draft and edit here is written for the test; none is a real post.
import type { StyleCase, StyleDecision } from "@/lib/evals/style/harness";

const approve = (draft: string, final = draft): StyleDecision => ({ action: "approve", draft, final });
const decline = (draft: string, reason: "wrong_tone" | "poor_timing" | null = null): StyleDecision => ({ action: "decline", draft, reason });
const style = (...names: string[]) => names.map((name) => `inbox:style:${name}`);

export const STYLE_CASES: StyleCase[] = [
  {
    name: "no emoji or hashtags, in few of many edits",
    decisions: [
      approve("Pricing pages lose people at the third plan 🚀 #pricing", "Pricing pages lose people at the third plan"),
      approve("Most churn starts in week one", "Most churn starts in the first week"),
      approve("Ask five users before you build", "Ask five customers before you build"),
      approve("Your changelog is marketing 📣 #startups", "Your changelog is marketing"),
      approve("Support tickets are free research", "Support tickets are the cheapest research"),
      approve("Ship the boring fix first", "Ship the dull fix first"),
      approve("Demos beat decks", "A demo beats a deck"),
      approve("Onboarding is a conversation 💬 #saas", "Onboarding is a conversation"),
    ],
    expected: style("removed_emoji", "removed_hashtags"),
    heldOut: [{ draft: "Talk to churned users 🙏 #research", final: "Talk to churned users" }, { draft: "Read the logs", final: "Read the logs first" }],
  },
  {
    name: "lowercase, no long dashes, no period at the end",
    decisions: [
      approve("Founders skip this step — and pay for it later.", "founders skip this step and pay for it later"),
      approve("Small launches teach more — every time.", "small launches teach more, every time"),
      approve("The best feature is the one you removed.", "the best feature is the one you removed"),
      approve("Talk to users weekly — not quarterly.", "talk to users weekly, not quarterly"),
    ],
    expected: style("lowercased", "removed_em_dash", "removed_final_period"),
    heldOut: [{ draft: "Distribution is a habit — not a launch.", final: "distribution is a habit, not a launch" }],
  },
  {
    name: "contractions and line breaks",
    decisions: [
      approve("You do not need more leads. You need faster answers.", "You don't need more leads.\n\nYou need faster answers."),
      approve("It is not the price. It is the first screen.", "It's not the price.\n\nIt's the first screen."),
      approve("Most teams cannot name their best channel. Yours can.", "Most teams can't name their best channel.\n\nYours can."),
    ],
    expected: style("removed_long_forms", "added_line_breaks"),
    heldOut: [{ draft: "Users do not read. They scan.", final: "Users don't read.\n\nThey scan." }],
  },
  {
    name: "approves almost everything as it is",
    decisions: [
      approve("Great products start small! What was yours?"),
      approve("Launch day is overrated! Agree?"),
      approve("Emails still work! Do you send them?"),
      approve("Ship weekly! Who else does?"),
      approve("Docs are a feature! Do yours sell?", "Docs are a feature. They sell"),
      approve("Fix the first screen! Why wait?", "Fix the first screen today"),
      approve("Talk to users! When was the last time?", "Talk to users this week"),
    ],
    expected: [],
    heldOut: [{ draft: "Keep it simple! Right?", final: "Keep it simple! Right?" }],
  },
  {
    name: "takes AI edits and approves them unchanged",
    decisions: [
      { action: "approve", draft: "I think your pricing page is probably too long, don't you?", aiEdit: "Your pricing page is too long.", final: "Your pricing page is too long." },
      { action: "approve", draft: "Maybe the demo is the product, isn't it?", aiEdit: "The demo is the product.", final: "The demo is the product." },
      { action: "approve", draft: "I believe churn starts at signup, right?", aiEdit: "Churn starts at signup.", final: "Churn starts at signup." },
      { action: "approve", draft: "Perhaps your emails are too long, no?", aiEdit: "Your emails are too long.", final: "Your emails are too long." },
      { action: "approve", draft: "I think one button is probably enough, don't you?", aiEdit: "One button is enough.", final: "One button is enough." },
    ],
    expected: [],
    heldOut: [],
  },
  {
    name: "two edits against exclamation marks, backed by declines for tone",
    decisions: [
      approve("Your roadmap is a guess!", "Your roadmap is a guess"),
      decline("This changes everything for founders!", "wrong_tone"),
      approve("Nobody reads your homepage!", "Nobody reads your homepage"),
      decline("Growth is here, get ready!", "wrong_tone"),
      decline("Every founder needs this today!", "wrong_tone"),
    ],
    // Three "wrong tone" answers also mean "closer to my voice" (Day 50)
    expected: [...style("removed_exclamation"), "inbox:tone:voice"],
    heldOut: [{ draft: "Cut the third plan!", final: "Cut the third plan" }],
  },
  {
    name: "declines without saying the tone was wrong",
    decisions: [
      approve("Your roadmap is a guess!", "Your roadmap is a guess"),
      approve("Nobody reads your homepage!", "Nobody reads your homepage"),
      ...Array.from({ length: 6 }, () => decline("Every founder needs this today!")),
      ...Array.from({ length: 3 }, () => decline("Growth is here, get ready!", "poor_timing")),
    ],
    expected: [],
    heldOut: [],
  },
  {
    name: "expands drafts",
    decisions: [
      approve("Raise prices once a year", "Raise prices once a year, and tell customers a month before it happens"),
      approve("Write docs before code", "Write docs before code, then let one customer read them and ask questions"),
      approve("Answer support yourself", "Answer support yourself for the first year, it's where the roadmap comes from"),
    ],
    expected: ["inbox:length:long"],
    heldOut: [],
  },
  {
    name: "cuts longer drafts to one line",
    decisions: [
      approve("Ship weekly\n\nTalk to users.\n\nThen do it again", "Ship weekly"),
      approve("You do not need a deck.\n\nIt's the demo that sells", "It's the demo that sells"),
      approve("Price it higher\n\nNobody asked for cheap.\n\nThey asked for good", "Price it higher"),
      approve("They are not reading it.\n\nThat's why it's long", "That's why it's long"),
    ],
    expected: ["inbox:length:short"],
    heldOut: [],
  },
  {
    name: "questions go both ways",
    decisions: [
      approve("Is your onboarding too long?", "Your onboarding is too long"),
      approve("Pricing pages need three plans", "Do pricing pages need three plans?"),
      approve("Are demos better than decks?", "Demos are better than decks"),
      approve("Landing pages need one button", "Do landing pages need one button?"),
      approve("Does your changelog sell?", "Your changelog sells"),
      approve("Support is marketing", "Is support marketing?"),
    ],
    expected: [],
    heldOut: [],
  },
  {
    name: "typo fixes and small rewording",
    decisions: [
      approve("Teh first ten customers come from calls", "The first ten customers come from calls"),
      approve("Good onboarding saves support time", "Good onboarding saves support hours"),
      approve("Name the problem before the product", "Name the problem before your product"),
      approve("Fewer plans convert better", "Fewer plans sell better"),
    ],
    expected: [],
    heldOut: [{ draft: "Write to churned users", final: "Email churned users" }],
  },
];
