// Day 83: the words of the demo accounts. Everything here is invented: no
// real person, account or post. Handles are longer than X allows (15
// characters), so none can belong to anyone, now or later.
import type { DraftStatus } from "@/lib/content/types";
import type { ReplyStyle } from "@/lib/replies/styles";

export const TOPICS = { pricing: "SaaS pricing", onboarding: "Customer onboarding", first: "First customers" } as const;
type Topic = keyof typeof TOPICS;

/** Watched accounts, in order; the last is paused. Starter allows 8 active */
export const WATCHED = [
  { handle: "demo_pricing_notes", name: "Pricing Notes (demo)", note: "Writes about pricing pages" },
  { handle: "demo_onboarding_lab", name: "Onboarding Lab (demo)", note: "Onboarding teardowns" },
  { handle: "demo_first_ten_buyers", name: "First Ten Buyers (demo)", note: null },
  { handle: "demo_churn_diary_log", name: "Churn Diary (demo)", note: null },
  { handle: "demo_solo_founder_log", name: "Solo Founder Log (demo)", note: "Same stage as me" },
  { handle: "demo_saas_metrics_desk", name: "SaaS Metrics Desk (demo)", note: null },
  { handle: "demo_support_inbox_ted", name: "Support Inbox (demo)", note: null },
  { handle: "demo_quiet_growth_ana", name: "Quiet Growth (demo)", note: null },
] as const;
/** Found by the Smart Discovery topic, not watched */
export const DISCOVERED = "demo_discovered_maker";

/**
 * What became of a conversation:
 * - replies: new, two replies written · new: no reply yet
 * - replied: approved and confirmed by the user · copied: the same, by copying
 * - opened: X's composer was opened, not confirmed
 * - below: scored under the threshold, never surfaced
 */
export type Outcome = "replies" | "new" | "saved" | "dismissed" | "replied" | "copied" | "opened" | "below";

export type Conversation = {
  key: string;
  topic: Topic;
  /** Index in WATCHED, or null: found by the discovery topic */
  by: number | null;
  hoursAgo: number;
  text: string;
  /** relevance /25, goals /20, expertise /20, audience /10, novelty /10 */
  parts: [number, number, number, number, number];
  outcome: Outcome;
  reason: string;
  angle: string;
  replies?: [ReplyStyle, string][];
};

export const CONVERSATIONS: Conversation[] = [
  // ---- The last 24 hours
  {
    key: "p1", topic: "pricing", by: 0, hoursAgo: 1, parts: [24, 18, 18, 9, 8], outcome: "replies",
    text: "Our pricing page has three plans and nearly everyone picks the cheapest one. Do you remove it, or make the middle plan clearer?",
    reason: "A direct question about plan choice, which you work on every week.",
    angle: "Ask what the cheapest plan lacks before removing it.",
    replies: [
      ["natural", "I'd keep it and look at what people do in week two. If the cheap plan already covers their job, the middle one has no reason to exist yet."],
      ["stronger_take", "Removing the cheap plan only works if the middle plan solves a different problem. Otherwise you just hid the honest price."],
    ],
  },
  {
    key: "p2", topic: "pricing", by: 5, hoursAgo: 3, parts: [22, 17, 17, 8, 7], outcome: "new",
    text: "Hot take: annual discounts on a pricing page mostly reward the customers who were going to stay anyway.",
    reason: "You have a clear view on discounts, and founders are answering.",
    angle: "Say when an annual plan helps the customer, not only cash flow.",
  },
  {
    key: "o1", topic: "onboarding", by: 1, hoursAgo: 4, parts: [22, 16, 18, 8, 7], outcome: "replies",
    text: "We cut our onboarding checklist from nine steps to four and nobody missed the other five. What would you cut first?",
    reason: "Onboarding is one of your core topics, and they ask for examples.",
    angle: "Cut whatever the product can fill in by itself.",
    replies: [
      // The one Home shows ("natural" comes first): the quality check flags its AI phrase
      ["natural", "The profile step. Dropping it is a game-changer: it asks for things the product can learn by itself."],
      ["question", "Which of the four do people still skip? That one is probably next."],
    ],
  },
  {
    key: "p3", topic: "pricing", by: null, hoursAgo: 6, parts: [20, 14, 15, 7, 6], outcome: "new",
    text: "Rewriting my pricing page this weekend. Is it better to show the price of every plan, or ask larger teams to get in touch?",
    reason: "Someone at an earlier stage asks what you answered for your own product.",
    angle: "Show every price you can stand behind.",
  },
  {
    key: "p4", topic: "pricing", by: 7, hoursAgo: 11, parts: [10, 8, 9, 4, 3], outcome: "below",
    text: "Pricing page screenshots are my favourite kind of design inspiration.",
    reason: "On topic, but there is little to add.",
    angle: "None worth writing.",
  },
  {
    key: "o2", topic: "onboarding", by: 6, hoursAgo: 15, parts: [19, 13, 15, 6, 6], outcome: "new",
    text: "Half of our support questions arrive in the first hour after signup. That's an onboarding problem, not a support problem.",
    reason: "Links support and onboarding, which you write about.",
    angle: "Name the one screen that causes most first-hour questions.",
  },
  {
    key: "p5", topic: "pricing", by: 3, hoursAgo: 20, parts: [21, 16, 17, 8, 6], outcome: "saved",
    text: "We raised prices for new customers only. The pricing page got simpler, because we could finally drop the oldest plan.",
    reason: "A first-hand pricing change your audience would ask about.",
    angle: "Ask how they told existing customers.",
  },
  {
    key: "f1", topic: "first", by: 2, hoursAgo: 22, parts: [18, 15, 14, 7, 5], outcome: "new",
    text: "Where did your very first paying customer come from? Not the channel you scaled later, the actual first one.",
    reason: "Your audience is founders looking for their first customers.",
    angle: "Tell the short version of a conversation, not a channel.",
  },
  // ---- 24 to 48 hours ago
  {
    key: "f2", topic: "first", by: 4, hoursAgo: 26, parts: [18, 14, 14, 7, 6], outcome: "new",
    text: "Cold email got me replies. Answering questions in public got me customers. Same hours, different result.",
    reason: "Matches how you say you want to grow.",
    angle: "Add what makes a public answer worth trusting.",
  },
  {
    key: "o3", topic: "onboarding", by: 7, hoursAgo: 29, parts: [11, 8, 8, 4, 4], outcome: "below",
    text: "Onboarding emails, day one: hello. Day two: hello again. Day three: are you there?",
    reason: "A joke, with no opening for a useful reply.",
    angle: "None worth writing.",
  },
  {
    key: "p6", topic: "pricing", by: 0, hoursAgo: 30, parts: [22, 17, 16, 8, 7], outcome: "replied",
    text: "How often do you change your pricing page? I touch ours twice a year and still feel late.",
    reason: "A question you can answer from your own habit.",
    angle: "Tie it to a customer question, not the calendar.",
    replies: [["natural", "Whenever the same pricing question shows up in support twice. The page usually explains it worse than I think it does."]],
  },
  {
    key: "f3", topic: "first", by: 7, hoursAgo: 35, parts: [17, 13, 13, 6, 5], outcome: "dismissed",
    text: "First customers are a numbers game. Send more messages.",
    reason: "On topic, though the point is broad.",
    angle: "Disagree politely: fewer, better conversations.",
  },
  {
    key: "p7", topic: "pricing", by: 5, hoursAgo: 40, parts: [20, 15, 16, 8, 6], outcome: "opened",
    text: "Usage-based pricing sounds fair until the first customer asks what next month will cost.",
    reason: "You help founders choose a pricing model.",
    angle: "Suggest a cap the customer sets.",
    replies: [["practical_tip", "Let them set their own monthly cap. The price stays fair, and nobody is afraid of the invoice."]],
  },
  {
    key: "o4", topic: "onboarding", by: 1, hoursAgo: 44, parts: [21, 16, 17, 8, 7], outcome: "replied",
    text: "What's the first thing a new user should see: an empty screen, sample data, or a tour?",
    reason: "A concrete onboarding choice, still open for answers.",
    angle: "Sample data that is clearly marked as sample.",
    replies: [["stronger_take", "Sample data, clearly marked as sample. A tour explains the product; an example lets people judge it."]],
  },
  {
    key: "f4", topic: "first", by: 2, hoursAgo: 46, parts: [20, 17, 16, 9, 6], outcome: "replied",
    text: "Did you charge your first customers from day one, or let them in for free?",
    reason: "Founders at your audience's stage are asking.",
    angle: "Charge a little, early, and say why.",
    replies: [["natural", "I'd charge from day one, even a small amount. Free users tell you what's nice; paying ones tell you what's missing."]],
  },
  // ---- Earlier this week
  {
    key: "p8", topic: "pricing", by: 3, hoursAgo: 70, parts: [18, 14, 14, 6, 5], outcome: "dismissed",
    text: "Just charge more. That's the whole pricing strategy.",
    reason: "Your topic, though there is not much to answer.",
    angle: "Ask: more, for whom?",
  },
  {
    key: "f5", topic: "first", by: 4, hoursAgo: 80, parts: [19, 16, 15, 8, 6], outcome: "copied",
    text: "I have two trial users and both went quiet. Do I write to them, or is that pushy?",
    reason: "A founder asks for help you can give in one line.",
    angle: "Write, with one specific question.",
    replies: [["practical_tip", "Write to them, with one question they can answer in a line: what were you hoping it would do? Silence is usually confusion, not rejection."]],
  },
  {
    key: "o5", topic: "onboarding", by: 6, hoursAgo: 100, parts: [20, 15, 16, 7, 6], outcome: "replied",
    text: "We call every new customer in their first week. It doesn't scale, and it's the best onboarding we have.",
    reason: "Hands-on onboarding is something you argue for.",
    angle: "Say what to write down during those calls.",
    replies: [["natural", "Write down the words they use on those calls. They're better than anything I ever wrote for the setup screens."]],
  },
  {
    key: "p9", topic: "pricing", by: 0, hoursAgo: 120, parts: [21, 16, 16, 7, 6], outcome: "replied",
    text: "Should a pricing page have an FAQ, or does that mean the page itself isn't clear enough?",
    reason: "A specific pricing page question.",
    angle: "Both can be true: use the FAQ to find what's unclear.",
    replies: [["natural", "I use the FAQ as a to-do list. Once a question moves up into the plan description, I delete it from the bottom."]],
  },
  // ---- The week before
  {
    key: "w1", topic: "onboarding", by: 1, hoursAgo: 190, parts: [21, 15, 17, 8, 6], outcome: "replied",
    text: "Is a progress bar in onboarding helpful, or does it just show people how much is left?",
    reason: "An onboarding detail you have a view on.",
    angle: "Depends on whether each step gives something back.",
    replies: [["question", "Does each step give them something back? If only the last one does, the bar just counts the waiting."]],
  },
  {
    key: "w2", topic: "pricing", by: 5, hoursAgo: 215, parts: [20, 16, 16, 7, 6], outcome: "opened",
    text: "We removed the most popular badge from our pricing page. Nothing changed.",
    reason: "A small pricing experiment your audience would like.",
    angle: "Badges can't fix an unclear plan.",
    replies: [["one_liner", "A badge can't explain a plan that the plan doesn't explain."]],
  },
  {
    key: "w3", topic: "first", by: 2, hoursAgo: 240, parts: [22, 17, 16, 9, 6], outcome: "replied",
    text: "What did you say in the first sales conversation that actually worked?",
    reason: "Founders are trading first-sale stories.",
    angle: "Listening beat the pitch.",
    replies: [["natural", "Very little. I asked how they do it today and stayed quiet. The pitch I had prepared answered a question nobody asked."]],
  },
  {
    key: "w4", topic: "pricing", by: 3, hoursAgo: 262, parts: [20, 15, 17, 7, 7], outcome: "copied",
    text: "A customer asked for a discount and I gave it in ten seconds. Regretted it for a month.",
    reason: "An honest pricing story you can add to.",
    angle: "Trade the discount for something.",
    replies: [["practical_tip", "Next time ask for something back: a year up front, or a call where they tell you why they nearly left."]],
  },
  {
    key: "w5", topic: "onboarding", by: 7, hoursAgo: 290, parts: [18, 13, 14, 6, 5], outcome: "dismissed",
    text: "Every app should have the same onboarding. Change my mind.",
    reason: "Your topic, but it invites arguing.",
    angle: "Skip, or ask for an example.",
  },
];

/** The user's own posts, newest first */
export const OWN_POSTS = [
  "Most pricing questions I get are really questions about what the plan is for.",
  "Rewrote one onboarding screen today. Removed two fields and a paragraph. It says more now.",
  "If a customer has to compare plans in a spreadsheet, the pricing page isn't done.",
  "Small habit that helps: read the last ten support messages before changing anything.",
  "First customers rarely come from a channel. They come from a conversation.",
  "Asked a customer why they stayed. The answer wasn't on our landing page.",
  "A free trial without a first result is just a countdown.",
  "I keep a list of words customers use. It writes better copy than I do.",
  "Pricing is a promise about who you are for.",
  "Shipping something small on a Friday, because it's easy to undo.",
  "The best onboarding question: what were you using before this?",
  "Deleted a feature nobody asked about. Nobody asked about that either.",
  "You can't fix a confusing plan with a longer FAQ.",
  "Talked to three founders this week. All three were undercharging out of politeness.",
  "Setup screens should ask for less than you want to know.",
  "If the first email a user gets is about you, rewrite it.",
  "A refund handled well is a better ad than an ad.",
  "Writing the pricing page before the feature is a good test of the feature.",
  "Every empty screen is a question: what now?",
  "Say the price out loud. If you add a sentence after it, fix the sentence.",
  "Learned more from one cancelled account than from a month of charts.",
  "Good onboarding ends sooner than you think.",
] as const;

type Draft = {
  key: string;
  title: string;
  posts: string[];
  topic: Topic;
  origin: "scout" | "studio";
  status: DraftStatus;
  /** Hours from now: created always in the past; planned may be either */
  createdHoursAgo: number;
  plannedInHours?: number;
  postedHoursAgo?: number;
  archivedHoursAgo?: number;
  review?: { assessment: string; improvements: string[]; revised: null };
};

export const DRAFTS: Draft[] = [
  // Home shows this one; too long for X, so with the quality gate on it can't be approved as it is
  {
    key: "home", title: "What a plan is for", topic: "pricing", origin: "scout", status: "draft", createdHoursAgo: 2,
    posts: [
      "Before you change a price, write one sentence for each plan: who is it for, and what can they stop doing once they have it? If two plans get the same sentence, you don't have a pricing problem, you have one plan with two prices. Fix the sentence first. The number gets much easier after that, and so does every sales conversation.",
    ],
  },
  { key: "plain", title: "Setup screens", topic: "onboarding", origin: "studio", status: "draft", createdHoursAgo: 20, posts: ["Your setup screen asks five questions. How many of the answers do you use in the first ten minutes? Ask those. Ask the rest later, when the answer changes something."] },
  // Every note the quality gate can show without blocking
  {
    key: "flagged", title: "Draft with quality notes", topic: "pricing", origin: "studio", status: "draft", createdHoursAgo: 28,
    posts: ["Unlock seamless growth: 87% of founders leverage a better pricing page. We helped 4,000 customers do it, and it's a game-changer."],
    review: { assessment: "The claims have no source and the wording could be anyone's.", improvements: ["Use one example you can stand behind", "Say it in your own words"], revised: null },
  },
  { key: "ready", title: "Discounts", topic: "pricing", origin: "studio", status: "ready", createdHoursAgo: 50, posts: ["A discount answers the question \"is it too expensive?\" Most people were asking \"is it for me?\""] },
  { key: "planned", title: "First conversations", topic: "first", origin: "studio", status: "ready", createdHoursAgo: 54, plannedInHours: 22, posts: ["Your first customer conversation isn't a pitch. Ask how they do it today, and count how many tools they name."] },
  {
    key: "thread", title: "Onboarding in four steps", topic: "onboarding", origin: "studio", status: "draft", createdHoursAgo: 60, plannedInHours: 70,
    posts: [
      "Four things I check on every onboarding flow, in this order.",
      "One: what does a new user see before they type anything? If it's an empty screen, that's the first fix.",
      "Two: which question could the product answer by itself? Remove that field.",
      "Three: when does the first useful result appear? Everything before it is waiting.",
      "Four: what happens if they leave halfway? The way back should start where they stopped.",
    ],
  },
  { key: "missed", title: "Support as research", topic: "onboarding", origin: "studio", status: "ready", createdHoursAgo: 90, plannedInHours: -26, posts: ["Support messages are user research you already paid for. Read ten before you plan the next feature."] },
  { key: "posted", title: "Polite prices", topic: "pricing", origin: "scout", status: "ready", createdHoursAgo: 110, postedHoursAgo: 76, posts: ["Being polite about your price doesn't help anyone. Say it, then stop talking."] },
  { key: "older", title: "Leaving well", topic: "first", origin: "studio", status: "ready", createdHoursAgo: 250, postedHoursAgo: 212, posts: ["Make it easy to leave. People tell you the truth on the way out."] },
  { key: "archived", title: "An idea that didn't work", topic: "first", origin: "studio", status: "draft", createdHoursAgo: 270, archivedHoursAgo: 200, posts: ["Networking is mostly remembering what people told you last time."] },
];
