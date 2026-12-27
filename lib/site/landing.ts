// The public pages' words, in one place so tests can hold them to what Scout
// actually does in the private beta (Day 48, rewritten around one outcome on
// Day 75). Nothing here is a metric, a customer or a result: Scout has none
// to show yet, so it shows none.
//
// Day 77: the few answers that depend on whether anyone can create an account
// take `open` (NEXT_PUBLIC_REGISTRATION_OPEN, read when the site is built).
import { betaStage, registrationOpen } from "@/lib/auth/registration";
import { FOUNDING_PLAN } from "@/lib/billing/founding";
import { PLANS } from "@/lib/billing/plans";

/** In-page sections the navigation links to */
export const NAV_LINKS = [
  { href: "#how-it-works", label: "How It Works" },
  { href: "#product", label: "Product" },
  { href: "#pricing", label: "Pricing" },
  { href: "#faq", label: "FAQ" },
] as const;

/** Browser tab, search results and shared links */
export const SITE_TITLE = "Scout — The X conversations worth joining, with replies in your voice";

export const SITE_DESCRIPTION = `Scout reads the X accounts and topics you choose, picks the conversations worth joining and drafts replies in your voice. You review every draft and post it yourself. Now in ${betaStage()}.`;

/**
 * The title is the owner's line (docs/owner-decisions.md, A1; it replaced the
 * Day 75 one on Day 87b). While automatic preparation is off
 * (INBOX_AUTO_PREPARE_ENABLED), a reply is written when the user asks for it,
 * so the title and the line under it say exactly that. Scans run at a fixed
 * interval from when they were turned on, not at a set hour: the FAQ says so,
 * and no headline says "morning".
 */
export const HERO = {
  title: "The X conversations worth joining, with replies in your voice one tap away.",
  lede: "Scout scans the accounts and topics you choose and shortlists the posts worth your time. In the beta, you tap once and Scout writes the reply. You edit it and post it yourself.",
  brand: "Scout does the work. You make the decisions.",
} as const;

export const PROBLEMS = [
  {
    icon: "clock",
    title: "The good conversations are buried",
    body: "The posts worth replying to are scattered across dozens of accounts, and most of the feed isn't for you.",
  },
  {
    icon: "inbox",
    title: "You find them too late",
    body: "By the time you see a question you could have answered, the conversation has moved on.",
  },
  {
    icon: "pen",
    title: "The blank reply box",
    body: "You know the subject, but saying it well in a few lines takes longer than it should.",
  },
  {
    icon: "layers",
    title: "So it doesn't become a habit",
    body: "Replying every day is the first thing to go when the work of running your business gets busy.",
  },
] as const;

export const STEPS = [
  {
    title: "Scout reads.",
    body: "Pick the accounts and topics that matter to you and turn on automatic scans. Scout reads the new public posts at least once a day, so you don't have to scroll for them.",
  },
  {
    title: "Scout shortlists and drafts.",
    body: "Each conversation comes with why it fits you. Choose one and Scout drafts the reply in your voice, from your Scout Brain.",
  },
  {
    title: "You decide.",
    body: "Approve, edit, regenerate or skip. Scout never posts on its own: you copy the draft or open it in X's composer, and nothing goes out unless you post it.",
  },
] as const;

/**
 * Only what works in the private beta: no feature that is switched off is
 * advertised (Lead Scout left this list on Day 75; it's off since Day 66b1).
 */
export const FEATURES = [
  {
    icon: "search",
    title: "Opportunity Scout",
    body: "Scans the accounts you choose and ranks the posts worth replying to, with why each one fits you and a suggested angle.",
  },
  {
    icon: "layers",
    title: "Topic Discovery",
    body: "Searches X for the topics you pick, so good conversations outside your list of accounts reach you too.",
  },
  {
    icon: "brain",
    title: "Scout Brain",
    body: "Learns your voice, expertise, audience and goals from your answers and your past posts. You can review and edit it any time.",
  },
  {
    icon: "inbox",
    title: "Home Approval Inbox",
    body: "Your shortlist and your drafts in one place: approve, edit, regenerate or decline. Nothing is sent without you.",
  },
  {
    icon: "pen",
    title: "Content Studio",
    body: "Turns your ideas into post and thread drafts in your voice. You edit, copy and post them yourself.",
  },
  {
    icon: "chart",
    title: "Growth Intelligence",
    body: "Shows how your recent posts perform from their public X metrics, and points out patterns once there's enough data to trust them.",
  },
] as const;

export const WHY = [
  { title: "A shortlist, not a feed", body: "Posts are ranked against your expertise and goals, not by what's loudest." },
  { title: "A reason for every pick", body: "Scout says why a conversation fits you, so you can disagree and move on quickly." },
  { title: "Your voice, not a template", body: "Drafts start from your own answers and past posts, and you can change what Scout learned." },
  { title: "Nothing without you", body: "Scout drafts; you decide. Every word that goes out on X is one you chose to post." },
  { title: "A clear limit", body: "Every plan has a fixed monthly allowance. When it's used up, Scout waits instead of charging you more." },
] as const;

/**
 * The founding offer, only what is decided (lib/billing/founding.ts): whose
 * limits it buys, and the price once the owner sets one. Until then the page
 * shows a marked placeholder. No number of places, deadline or discount is
 * claimed: none is decided.
 */
export function foundingOffer(monthlyPriceUsd: number | null = FOUNDING_PLAN.monthlyPriceUsd, open = registrationOpen()) {
  const plan = PLANS[FOUNDING_PLAN.plan].label;
  return {
    title: "Join early, become a founding member",
    lede: "For the people who use Scout first and tell us what to fix.",
    price: monthlyPriceUsd === null ? null : `$${monthlyPriceUsd}`,
    pricePlaceholder: "Founding price: to be announced",
    points: [
      `Everything in ${plan}, with the same limits, at a founding price`,
      open ? "Start on the Free plan, with no card" : "Free while you test: your beta invitation includes Starter until it ends",
      "Your feedback goes straight to the people building Scout",
    ],
    note: `Nothing is sold here. ${open ? "Creating an account" : "Asking for beta access"} doesn't commit you to buying anything.`,
  };
}

type Question = { q: string; a: string };

/** How to get in and what it costs: the only answers open registration changes */
const joinQuestions = (open: boolean): Question[] =>
  open
    ? [
        {
          q: "Is Scout available now?",
          a: "Yes, as an open beta: anyone can create an account. Features may still change, and paid plans aren't on sale yet.",
        },
        {
          q: "How do I start?",
          a: "Create an account and confirm your email address. Then tell Scout what you do and choose the accounts and topics it should read.",
        },
        {
          q: "What does the beta cost?",
          a: "Nothing, and no card is needed. New accounts are on the Free plan, which has a monthly limit. When it's used up, Scout waits until the next month instead of charging you.",
        },
      ]
    : [
        {
          q: "Is Scout available now?",
          a: "Scout is in private beta. New accounts aren't open yet and paid plans aren't on sale. You can request access, and we'll email you if a spot opens up.",
        },
        {
          q: "How do I join the beta?",
          a: "Use the request form on this page. We review requests by hand; sending one doesn't create an account or sign you up for anything, and we'll only email you about access.",
        },
        {
          q: "What does the beta cost?",
          a: "Nothing, and no card is needed. A beta invitation includes the Starter plan for free until the date the invitation ends. Nothing is charged when it does.",
        },
      ];

export const faq = (open: boolean): Question[] => [
  {
    q: "What is Scout?",
    a: "An AI assistant for replying on X. It reads the accounts and topics you choose, shortlists the conversations worth your time, and drafts replies and posts in your voice for you to review.",
  },
  {
    q: "Who is it for?",
    a: "Founders, consultants, freelancers and creators who use X to build their business and want to show up consistently without spending hours on the feed.",
  },
  {
    q: "Are the replies already written when I open Scout?",
    a: "Not yet in the beta. The shortlist is there after a scan; the reply is drafted when you tap the conversation you want to join. That way your monthly allowance goes to conversations you picked.",
  },
  {
    q: "When does Scout scan?",
    a: "Whenever you run it, and on its own once you turn on automatic scans: once or a few times a day, depending on your plan and its limits. Automatic scans count from the moment you turn them on, so turn them on in the morning if you want your shortlist then.",
  },
  {
    q: "Does Scout post automatically?",
    a: "No. Scout prepares drafts; it doesn't publish, reply, like or follow on its own. You copy a draft or open it in X's own composer, and nothing is posted unless you post it.",
  },
  {
    q: "Can I edit what Scout writes?",
    a: "Yes. Every draft can be edited, regenerated within your plan's limits, or skipped. You can also review and change your Scout Brain, which shapes how Scout writes for you.",
  },
  {
    q: "Does Scout guarantee growth?",
    a: "No. Scout saves you research and writing time and helps you find better conversations, but results depend on what you post and how your audience responds. Suggestions are made by AI and can be wrong: read every draft before you use it.",
  },
  ...joinQuestions(open),
  {
    q: "What happens to my X data?",
    a: "Scout reads public posts through the official X API and never asks for your X password. Posts from other people are kept for a limited time, Scout doesn't train AI models on your data, and you can delete your account and its data in Settings. The Privacy Policy has the details.",
  },
];

export const FAQ = faq(registrationOpen());

/** The pricing page's own questions; true whether or not paid plans are on sale */
export const pricingFaq = (open: boolean): Question[] => [
  {
    q: "What happens when I reach a limit?",
    a: "Scout stops that kind of work until your allowance allows it again, and tells you so. You're never charged more than your plan's price for using it. Reaching a limit doesn't remove anything Scout already found.",
  },
  {
    q: "Why are the limits approximate?",
    a: "The real limit is what your account may spend on AI and X reads in a month. A long post costs more to score than a short one, so the number of posts and replies varies a little.",
  },
  open
    ? {
        q: "Do I need a card to start?",
        a: "No. New accounts start on Free. If you were invited to the private beta, your free Starter runs until the date in Settings, and then you continue on Free.",
      }
    : {
        q: "What do beta testers pay?",
        a: "Nothing. An invitation includes Starter for free until it ends, with no card, and nothing is charged when it does.",
      },
  {
    q: "Can I cancel a paid plan?",
    a: "Yes, in Settings, under Plan & billing. You keep the plan until the end of the period you paid for.",
  },
];

export const PRICING_FAQ = pricingFaq(registrationOpen());

/** The page's last section: the private beta request form (the waitlist), or the way to an account */
export const finalCta = (open: boolean) =>
  open
    ? {
        title: "Start with the Free plan",
        note: "Create an account, tell Scout what you do, and choose who it should read for you.",
        points: ["No card needed", "You approve every word before it's posted", "Delete your account and its data any time"],
      }
    : {
        title: "Join the private beta waitlist",
        note: "Scout lets people in a few at a time. Request access and we'll email you if a spot opens up.",
        points: ["Requests are reviewed by hand", "No account or payment needed to ask", "One email about access, nothing else"],
      };

export const FINAL_CTA = finalCta(registrationOpen());

/**
 * Day 77, behind INSTAGRAM_WAITLIST_ENABLED: is there demand for Scout on
 * Instagram? Nothing is built or promised, and a click leaves no contact
 * details, so the words say both before the click. While the beta request form
 * is on the page, it's offered too, without promising an answer about Instagram.
 */
export const INSTAGRAM = {
  title: "Would you use Scout for Instagram?",
  body: "Scout works only with X today, and an Instagram version isn't being built. If enough people want one, we'll look into it. The button only counts your click: it doesn't ask for your email.",
  button: "Join the Instagram waitlist",
  done: "Thanks, you're counted. We only count clicks, so we don't know who you are.",
  leaveEmail: "Want to try Scout for X meanwhile? You can mention Instagram in your beta request.",
} as const;
