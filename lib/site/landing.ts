// Day 48: the landing page's words, in one place so tests can hold them to
// what Scout actually does in the private beta. Nothing here is a metric, a
// customer or a result: Scout has none to show yet, so it shows none.

/** In-page sections the navigation links to */
export const NAV_LINKS = [
  { href: "#product", label: "Product" },
  { href: "#how-it-works", label: "How It Works" },
  { href: "#pricing", label: "Pricing" },
  { href: "#faq", label: "FAQ" },
] as const;

export const HERO = {
  title: "Grow on X without doing all the work.",
  lede: "Scout finds relevant conversations, discovers opportunities, and helps you create better content — so you can focus on building your business.",
  brand: "Scout does the work. You make the decisions.",
} as const;

export const SITE_DESCRIPTION =
  "Scout finds relevant conversations on X, discovers opportunities and drafts replies and posts in your voice. You review every draft and post it yourself. Now in private beta.";

export const PROBLEMS = [
  {
    icon: "clock",
    title: "Finding conversations takes hours",
    body: "The posts worth replying to are scattered across dozens of accounts, and most of the feed isn't for you.",
  },
  {
    icon: "pen",
    title: "Knowing what to post is hard",
    body: "Staying consistent means a steady stream of ideas that sound like you, not like everyone else.",
  },
  {
    icon: "inbox",
    title: "Opportunities slip away",
    body: "Someone asks for exactly what you offer. By the time you see it, the conversation has moved on.",
  },
  {
    icon: "layers",
    title: "Growth is several jobs at once",
    body: "Research, writing, replying and following up all compete with the work of actually building your business.",
  },
] as const;

export const STEPS = [
  {
    title: "Scout discovers.",
    body: "Tell Scout what you do and who you want to reach, and pick the accounts that matter. Scout reads their new public posts and finds the conversations, questions and potential customers worth your time.",
  },
  {
    title: "Scout prepares.",
    body: "For each opportunity it explains why it fits and drafts a reply in your voice, from your Scout Brain. It also suggests post ideas and drafts for you to review.",
  },
  {
    title: "You decide.",
    body: "Approve, edit, regenerate or skip. Scout never posts on its own: you copy the draft or open it in X's composer, and nothing goes out unless you post it.",
  },
] as const;

/** Only what works in the private beta: no feature that is switched off is advertised */
export const FEATURES = [
  {
    icon: "search",
    title: "Opportunity Scout",
    body: "Scans the accounts you choose and ranks the posts worth replying to, with why each one fits you and a suggested angle.",
  },
  {
    icon: "brain",
    title: "Scout Brain",
    body: "Learns your voice, expertise, audience and goals from your answers and your past posts. You can review and edit it any time.",
  },
  {
    icon: "pen",
    title: "Content Studio",
    body: "Turns your ideas into post and thread drafts in your voice. You edit, copy and post them yourself.",
  },
  {
    icon: "inbox",
    title: "Home Approval Inbox",
    body: "Everything Scout prepared, in one place: approve, edit, regenerate or decline. Nothing is sent without you.",
  },
  {
    icon: "users",
    title: "Lead Scout",
    body: "Spots people asking for what you offer and keeps them in a simple lead list with status and notes.",
  },
  {
    icon: "chart",
    title: "Growth Intelligence",
    body: "Shows how your recent posts perform from their public X metrics, and points out patterns once there's enough data to trust them.",
  },
] as const;

export const WHY = [
  { title: "Less manual research", body: "Scout reads the accounts you follow so you don't have to scroll through all of them." },
  { title: "More relevant opportunities", body: "Posts are ranked against your expertise and goals, not by what's loudest." },
  { title: "Organized workflows", body: "Opportunities, leads and drafts wait in one inbox until you've dealt with them." },
  { title: "Human control", body: "Scout drafts; you decide. Every word that goes out on X is one you chose to post." },
  { title: "One workspace", body: "Discovery, writing and performance in a single place, instead of a stack of tabs." },
] as const;

export const FAQ = [
  {
    q: "What is Scout?",
    a: "An AI assistant for growing on X. It watches the accounts you choose, finds the conversations and potential customers worth your time, and drafts replies and posts in your voice for you to review.",
  },
  {
    q: "Who is it for?",
    a: "Founders, consultants, freelancers and creators who use X to build their business and want to show up consistently without spending hours on the feed.",
  },
  {
    q: "Does Scout post automatically?",
    a: "No. Scout prepares drafts; it doesn't publish, reply, like or follow on its own. You copy a draft or open it in X's own composer, and nothing is posted unless you post it.",
  },
  {
    q: "Does Scout guarantee growth?",
    a: "No. Scout saves you research and writing time and helps you find better conversations, but results depend on what you post and how your audience responds. Suggestions are made by AI and can be wrong: read every draft before you use it.",
  },
  {
    q: "Can I edit what Scout writes?",
    a: "Yes. Every draft can be edited, regenerated within your plan's limits, or skipped. You can also review and change your Scout Brain, which shapes how Scout writes for you.",
  },
  {
    q: "Is Scout available now?",
    a: "Scout is in private beta. New accounts aren't open yet and paid plans aren't on sale. You can request access, and we'll email you if a spot opens up.",
  },
  {
    q: "How do I join the beta?",
    a: "Use the request form on this page. We review requests by hand; sending one doesn't create an account or sign you up for anything, and we'll only email you about access.",
  },
  {
    q: "What happens to my X data?",
    a: "Scout reads public posts through the official X API and never asks for your X password. Posts from other people are kept for a limited time, Scout doesn't train AI models on your data, and you can delete your account and its data in Settings. The Privacy Policy has the details.",
  },
] as const;

export const FINAL_CTA = {
  title: "Spend less time searching. More time growing.",
  note: "Scout is in private beta. Request access and we'll email you if a spot opens up.",
} as const;
