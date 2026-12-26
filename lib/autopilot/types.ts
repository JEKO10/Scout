// Day 52 Autopilot 1.0: approval-first growth plans. The shapes, words and
// limits shared by the planner, the service, the schema and the page. No
// server code here.
//
// A plan organizes what Scout already has. It never publishes, replies,
// messages, follows, searches X, calls OpenAI or schedules anything: every
// step opens an existing Scout workflow, where the user decides.

export const AUTOPILOT_GOALS = ["find_customers", "grow_audience", "build_authority", "improve_content", "custom"] as const;
export type AutopilotGoal = (typeof AUTOPILOT_GOALS)[number];

export const AUTOPILOT_TEMPLATES = ["customer_discovery", "audience_growth", "authority_building", "content_improvement"] as const;
export type AutopilotTemplate = (typeof AUTOPILOT_TEMPLATES)[number];

/** The predefined goals and the workflow each one uses (a custom goal picks one) */
export const GOAL_TEMPLATE: Record<Exclude<AutopilotGoal, "custom">, AutopilotTemplate> = {
  find_customers: "customer_discovery",
  grow_audience: "audience_growth",
  build_authority: "authority_building",
  improve_content: "content_improvement",
};

export const GOAL_LABEL: Record<AutopilotGoal, string> = {
  find_customers: "Find potential customers",
  grow_audience: "Grow my audience",
  build_authority: "Build authority in my niche",
  improve_content: "Improve my content strategy",
  custom: "Custom goal",
};

export const GOAL_DETAIL: Record<AutopilotGoal, string> = {
  find_customers: "Possible customers and conversations Scout already found.",
  grow_audience: "Conversations worth joining, your next post and a growth experiment.",
  build_authority: "Your strategic topics, useful posts and relevant discussions.",
  improve_content: "What to improve, your next post and your growth plan.",
  custom: "Your own objective, in a few words.",
};

export const TEMPLATE_LABEL: Record<AutopilotTemplate, string> = {
  customer_discovery: "Customer Discovery",
  audience_growth: "Audience Growth",
  authority_building: "Authority Building",
  content_improvement: "Content Improvement",
};

/** The template's shape, as the goal picker shows it (a starting point, not a task list) */
export const TEMPLATE_FLOW: Record<AutopilotTemplate, string[]> = {
  customer_discovery: ["Review potential customers", "Join relevant conversations", "Publish useful content", "Review results"],
  audience_growth: ["Join conversations", "Review your next post", "Try a growth experiment", "Review results"],
  authority_building: ["Review strategic topics", "Create educational content", "Join relevant discussions", "Review results"],
  content_improvement: ["Find what to improve", "Create a post", "Review your growth plan", "Review performance"],
};

/** Day 79: what the goal picker says while Lead Scout is off (LEAD_SCOUT_ENABLED) */
export const goalDetail = (goal: AutopilotGoal, leadsOn: boolean) =>
  goal === "find_customers" && !leadsOn ? "Conversations Scout already found with the people you want to reach." : GOAL_DETAIL[goal];
export const templateFlow = (template: AutopilotTemplate, leadsOn: boolean) =>
  template === "customer_discovery" && !leadsOn ? TEMPLATE_FLOW[template].slice(1) : TEMPLATE_FLOW[template];

export const PLAN_STATUSES = ["draft", "active", "paused", "completed", "archived"] as const;
export type AutopilotPlanStatus = (typeof PLAN_STATUSES)[number];
/** A plan the user is still working with (at most one per user) */
export const OPEN_STATUSES: readonly AutopilotPlanStatus[] = ["draft", "active", "paused"];

export const PLAN_STATUS_LABEL: Record<AutopilotPlanStatus, string> = {
  draft: "Not started",
  active: "Active",
  paused: "Paused",
  completed: "Completed",
  archived: "Archived",
};

/**
 * Record steps point at an existing record by its Home key; page steps open
 * a Scout page; setup steps ask for what's missing. Each has a real
 * destination, built by Scout (never from user input).
 */
export const STEP_KINDS = [
  // Records (ref: the Home key)
  "lead",
  "conversation",
  "post",
  "experiment",
  // Pages
  "studio",
  "competitor_topic",
  "strategy",
  "competitors",
  "growth",
  // Setup
  "setup_brain",
  "setup_x",
  "setup_watchlist",
  "setup_leads",
  "setup_peers",
] as const;
export type StepKind = (typeof STEP_KINDS)[number];

export const RECORD_KINDS: ReadonlySet<StepKind> = new Set(["lead", "conversation", "post", "experiment"]);
/** Only these can be marked done by hand: nothing records them elsewhere. Opening the page never does. */
export const MANUAL_DONE_KINDS: ReadonlySet<StepKind> = new Set(["studio", "competitor_topic", "strategy", "competitors", "growth"]);

/** One step, as stored: pointers and the user's own decisions on the plan, never post text */
export type AutopilotStep = {
  /** Unique within the plan ("s1", "s2"…) */
  id: string;
  kind: StepKind;
  /** Record steps: the Home key ("lead:<uuid>"); competitor_topic: the topic; otherwise null */
  ref: string | null;
  /** Why it's in the plan, from stored facts when it was added */
  reason: string;
  /** Up to two short stored facts behind it (scores, the user's own topics) */
  facts: string[];
  addedAt: string;
  /** The user said they did it (page steps only) */
  doneAt: string | null;
  /** The user skipped it: not counted as done */
  skippedAt: string | null;
};

export const STEP_STATUSES = ["pending", "ready", "completed", "skipped", "unavailable"] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

export const STEP_STATUS_LABEL: Record<StepStatus, string> = {
  pending: "To do",
  ready: "Ready for review",
  completed: "Completed",
  skipped: "Skipped",
  unavailable: "Unavailable",
};

/** A plan has at most this many steps (fewer when less real data exists) */
export const MAX_STEPS = 8;
/** Completed and archived plans shown in history */
export const HISTORY_LIMIT = 10;
/** Of the next steps, at most this many are highlighted */
export const NEXT_ACTIONS = 3;

export const CUSTOM_GOAL_MIN = 8;
export const CUSTOM_GOAL_MAX = 140;

/**
 * How many of each Home card kind a plan may draw from, in Home's own order
 * (Home itself always shows INBOX_CAPS). Wider than Home, so a goal can
 * reach a few more of the records Scout already found.
 */
export const PLAN_SOURCE_CAPS = { conversations: 6, replies: 6, posts: 2, leads: 4, reminders: 0, recommendations: 1 } as const;
