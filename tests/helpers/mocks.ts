// Mocked X API, OpenAI and Slack, installed on global fetch. Everything else
// (the Neon database) goes to the real fetch.

type Tweet = {
  id: string;
  text: string;
  created_at: string;
  referenced_tweets?: { type: "quoted" | "replied_to" | "retweeted"; id: string }[];
  /** Day 33: returned as-is when set */
  public_metrics?: { like_count: number; reply_count: number; retweet_count: number; quote_count: number; impression_count?: number; bookmark_count?: number };
};

export const x = {
  timelines: new Map<string, Tweet[]>(),
  /** Quoted posts X can expand, by ID */
  quoted: new Map<string, Tweet>(),
  /** Paths of every X request */
  calls: [] as string[],
  /** Per user ID: queued failures for the next requests, e.g. ["500", "500"] */
  failures: new Map<string, string[]>(),
  /** Milliseconds each X request takes, to overlap concurrent workers */
  delayMs: 0,
  /** Accounts the user lookup finds, by lowercase handle → X user ID */
  users: new Map<string, string>(),
  /** Day 33: follower counts the lookup returns, by lowercase handle */
  followers: new Map<string, number>(),
  /** Day 26: what X's recent search returns (any query), and the queries asked */
  search: [] as (Tweet & { author_id: string })[],
  searchQueries: [] as string[],
  /**
   * Day 40 publishing: queued outcomes for the next POST /2/tweets ("ok",
   * "lost" = created but X answered 503, "network" = created, no answer,
   * "500", "429", "dup", "401"), what was asked and what was created.
   */
  /** Day 40.1 Batch Compliance jobs: per job, its uploaded IDs and what X answers about them */
  compliance: {
    jobs: new Map<string, { type: "tweets" | "users"; status: string; ids: string[]; results: (ids: string[]) => string }>(),
    results: (() => "") as (ids: string[]) => string,
    uploadFails: false,
    /** Job names by id, and what the file URLs were sent (Day 66) */
    names: new Map<string, string>(),
    cancelled: [] as string[],
    fileAuth: [] as (string | null)[],
    /** X refuses to create jobs with this status */
    createStatus: 0,
  },
  publish: {
    outcomes: [] as string[],
    requests: [] as { userId: string; text: string }[],
    created: [] as { id: string; userId: string; text: string }[],
    deleted: [] as string[],
  },
};

/** Posts X's recent search will find, by an author ID; returns their IDs */
export function addSearchResults(authorId: string, count: number): string[] {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = nextId();
    ids.push(id);
    x.search.push({
      id,
      author_id: authorId,
      text: `Struggling to find our first customers for a SaaS product, any advice? (${id})`,
      created_at: new Date(Date.now() - 1800_000).toISOString(),
    });
  }
  return ids;
}

/**
 * X OAuth 2.0 (mocked): codes look like "user:<X user ID>" (all scopes) or
 * "user:<id>:noscope" (users.read withheld). Refresh tokens rotate: each
 * works once. Access tokens map to the X user they belong to.
 */
export const xOAuth = {
  accessTokens: new Map<string, { userId: string; expiresAt: number; scope?: string }>(),
  refreshTokens: new Map<string, string>(),
  /** Day 40: the scopes each refresh token carries (a refresh keeps them, like X) */
  refreshScopes: new Map<string, string>(),
  /** Every token endpoint call: grant type and form body */
  tokenCalls: [] as { grant: string; body: Record<string, string>; auth: string | null }[],
  revoked: [] as string[],
  /** Authorization header of every user-token request to /2 (not the token endpoint) */
  userTokenCalls: [] as string[],
  /** Seconds a new access token lives */
  expiresIn: 7200,
  /** Private metrics X returns per post ID; default: impressions 500, 5 profile clicks, 3 link clicks, 40 engagements */
  privateMetrics: new Map<string, { impression_count: number; user_profile_clicks: number; url_link_clicks: number; engagements: number }>(),
  /** Day 37: posts X returns without private metrics (a partial response) */
  noPrivate: new Set<string>(),
  /** Authorization codes already exchanged (code + verifier): X codes are single-use */
  usedCodes: new Set<string>(),
  /** Any non-GET request to the X API other than the OAuth token endpoints (posting, liking…) */
  writeCalls: [] as string[],
  /** Day 40.1: X's revoke endpoint fails (503) while true */
  revokeFails: false,
};

let tokenSeq = 1;

function issueTokens(userId: string, scope = "tweet.read users.read offline.access") {
  const access = `ua-${tokenSeq}`;
  const refresh = `ur-${tokenSeq++}`;
  xOAuth.accessTokens.set(access, { userId, expiresAt: Date.now() + xOAuth.expiresIn * 1000, scope });
  xOAuth.refreshTokens.set(refresh, userId);
  xOAuth.refreshScopes.set(refresh, scope);
  return Response.json({ token_type: "bearer", access_token: access, refresh_token: refresh, expires_in: xOAuth.expiresIn, scope });
}

const handleOf = (userId: string) => [...x.users.entries()].find(([, id]) => id === userId)?.[0] ?? `u${userId}`;

export const ai = {
  /** Format name of every OpenAI call */
  calls: [] as string[],
  /** Request body of every OpenAI call */
  requests: [] as Record<string, unknown>[],
  /**
   * Queued outcomes for the next scoring calls: "error" (HTTP 400, not retried),
   * "malformed" (output that isn't the schema), "drop" (one judgment missing).
   */
  failures: [] as ("error" | "malformed" | "drop")[],
  /** Score every candidate this high (all factors maxed = 100 minus freshness) */
  shouldEngage: true,
  /** Day 27: the intent every lead check returns, and an optional fixed quote */
  leadIntent: "high" as "high" | "medium" | "low" | "not_a_lead",
  leadQuote: undefined as string | undefined,
  /** Day 62: fields merged into every lead judgment (signal, speaker, flags, quotes, approach) */
  leadJudgment: {} as Record<string, unknown>,
  /** Day 34: replaces the default strategy answer (gets the parsed input) */
  strategy: null as null | ((input: Record<string, unknown>) => unknown),
  /** Day 38: replaces the default Inbox revision (gets the current text and the instructions) */
  revision: null as null | ((current: string, instructions: string) => string),
  /** Day 69: what the draft self-check answers (default: nothing found) */
  selfCheck: [] as { quote: string; note: string }[],
  /** Day 78: what the Hook Generator answers */
  hooks: [
    { style: "question", hook: "Where did you find your first ten customers?", angle: "Ask, then share where to look.", format: "post" },
    { style: "problem", hook: "Your pricing page answers questions nobody asked.", angle: "What a visitor wants to know first.", format: "thread" },
  ] as { style: string; hook: string; angle: string; format: string }[],
  /** P2: what reworking the user's own writing answers */
  pieces: [
    { title: "Pricing page", point: "Show the price first.", posts: ["Put the price at the top of the pricing page."] },
    { title: "First calls", point: "Call people who left.", posts: ["Call the people who left. They know what was missing."] },
  ] as { title: string; point: string; posts: string[] }[],
  caption: "Put the price first.\n\nPeople look for it anyway.",
  /** P3: the video script it answers */
  video: {
    title: "Price first",
    scenes: [
      { say: "Your pricing page hides the one thing people came for.", show: "Close to the camera.", onScreen: "Where is the price?" },
      { say: "Put the price at the top. Then explain what it buys.", show: "A step back, page printed in hand.", onScreen: "" },
    ],
  } as { title: string; scenes: { say: string; show: string; onScreen: string }[] },
  /** Day 38: formats whose next call fails with HTTP 500 */
  failFormats: [] as string[],
  /** Day 43: formats whose next call stops at its output cap ("incomplete", half-written JSON) */
  incompleteFormats: [] as string[],
  /** Day 64: formats whose next call answers with complete JSON that isn't the schema */
  malformedFormats: [] as string[],
  /** Day 64: formats whose next call never gets an answer (a dropped connection) */
  lostFormats: [] as string[],
};

/**
 * Day 34 default strategy: cites the first evidence IDs, plus things Scout
 * must reject: an unknown evidence ID, a "do less" without strong evidence,
 * more tasks than fit, and an unmeasurable variant. (Modules and dimensions
 * are enums in the JSON schema, which OpenAI enforces.)
 */
function defaultStrategy(input: { evidence: { id: string }[]; runningExperiments: { id: string }[] }) {
  const first = input.evidence[0]?.id;
  const cited = first ? [first, "E99"] : ["E99"];
  return {
    summary: "You post rarely, so the first goal is a steady baseline.",
    priorities: [
      { title: "Post three times this week", why: "Consistency gives Scout something to learn from.", evidenceIds: cited },
      { title: "Join two conversations a day", why: "Replies reach people who don't follow you yet.", evidenceIds: cited },
      { title: "Test question hooks", why: "A cheap way to learn what gets replies.", evidenceIds: [] },
    ],
    doMore: [
      { text: "Keep writing about your product lessons.", evidenceIds: cited },
      { text: "Something with no evidence.", evidenceIds: [] },
    ],
    toTest: [],
    doLess: [{ text: "Stop posting threads.", evidenceIds: cited }],
    tasks: [
      ...Array.from({ length: 7 }, (_, day) => ({
        day,
        title: `Task for day ${day}`,
        objective: "Build a baseline",
        activity: "Write one short post about a lesson from your week.",
        reason: "Steady posting is the baseline.",
        effortMinutes: 30,
        module: "studio",
        evidenceIds: cited,
      })),
      { day: 0, title: "Second task", objective: "Join in", activity: "Reply to two conversations.", reason: "Reach.", effortMinutes: 20, module: "opportunities", evidenceIds: [] },
      { day: 0, title: "Third task the same day", objective: "x", activity: "x", reason: "x", effortMinutes: 10, module: "trends", evidenceIds: [] },
      { day: 1, title: "Over the daily cap", objective: "x", activity: "x", reason: "x", effortMinutes: 10, module: "growth", evidenceIds: [] },
      { day: 1, title: "Another over the cap", objective: "x", activity: "x", reason: "x", effortMinutes: 10, module: "growth", evidenceIds: [] },
    ],
    experiments: [
      { title: "Question vs statement", hypothesis: "Questions get more replies.", dimension: "hook", variantA: "question", variantB: "statement", metric: "replies", durationDays: 7, actions: ["Post 5 of each"] },
      { title: "Bad variant", hypothesis: "x", dimension: "length", variantA: "tiny", variantB: "long", metric: "impressions", durationDays: 14, actions: [] },
    ],
    experimentReviews: input.runningExperiments.map((e) => ({ experimentId: e.id, recommendation: "continue", reason: "Not enough posts yet." })),
    roadmap: [1, 2, 3, 4].map((week) => ({
      week,
      objective: `Week ${week} objective`,
      activities: ["Publish two posts about the problem you solve", "Reply to three relevant conversations"],
      milestone: week === 4 ? "Reach 1,000 followers" : "A first baseline",
      modules: ["studio", "opportunities"],
      measure: ["Replies per post"],
    })),
  };
}

/**
 * Day 56: every X compliance job id the mocked X issued in this process,
 * never reset: the jobs a test file created (cleanup deletes exactly these).
 */
export const issuedComplianceJobIds = new Set<string>();

let seq = BigInt("1900000000000000000");

export function nextId(): string {
  seq += BigInt(10);
  return seq.toString();
}

/**
 * Adds posts to a mocked timeline, newest last. `quoting`: they quote that
 * post; `replyTo`: they're replies. The mock ignores `exclude`, so replies
 * reach Scout and its own filters must catch them.
 */
export function addTweets(
  userId: string,
  count: number,
  { quoting, replyTo }: { quoting?: string; replyTo?: string } = {},
): string[] {
  const list = x.timelines.get(userId) ?? [];
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = nextId();
    ids.push(id);
    list.push({
      id,
      text: `Post ${id} about AI products and startup marketing`,
      created_at: new Date(Date.now() - 3600_000).toISOString(),
      ...(quoting && { referenced_tweets: [{ type: "quoted" as const, id: quoting }] }),
      ...(replyTo && { referenced_tweets: [{ type: "replied_to" as const, id: replyTo }] }),
    });
  }
  x.timelines.set(userId, list);
  return ids;
}

export function addQuotedPost(text: string): string {
  const id = nextId();
  x.quoted.set(id, { id, text, created_at: new Date(Date.now() - 7200_000).toISOString() });
  return id;
}

function aiResponse(payload: unknown, model = "gpt-5.5-2026-04-23", status: "completed" | "incomplete" = "completed") {
  return new Response(
    JSON.stringify({
      id: "resp_test",
      object: "response",
      created_at: 0,
      status,
      ...(status === "incomplete" ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
      model,
      output: [
        {
          type: "message",
          id: "msg_test",
          status: "completed",
          role: "assistant",
          content: [
            {
              type: "output_text",
              text: typeof payload === "string" ? payload : JSON.stringify(payload),
              annotations: [],
            },
          ],
        },
      ],
      // 1000 in + 100 out = $0.008 per call at gpt-5.5 list prices
      usage: {
        input_tokens: 1000,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: 100,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: 1100,
      },
      parallel_tool_calls: false,
      tools: [],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

type SlackReply = { status?: number; body?: Record<string, unknown>; retryAfter?: number };

export const slack = {
  /** Every Slack call: method, parsed body and the bearer token used */
  calls: [] as { method: string; body: Record<string, unknown>; token: string | null }[],
  /** Per method: queued replies for the next calls, e.g. a 429 or { ok: false } */
  replies: new Map<string, SlackReply[]>(),
  channels: [
    { id: "C0ALERTS01", name: "scout-alerts" },
    { id: "C0GENERAL1", name: "general" },
  ],
  messages: (channel?: string) =>
    slack.calls.filter(
      (call) => call.method === "chat.postMessage" && (!channel || call.body.channel === channel),
    ),
};

let slackTs = 1;

/**
 * OAuth codes look like "team:T123": the workspace the user installs into.
 * Each workspace gets its own bot token, "xoxb-T123".
 */
function slackDefault(method: string, body: Record<string, unknown>): Record<string, unknown> {
  switch (method) {
    case "oauth.v2.access": {
      const team = String(body.code ?? "").match(/^team:(\w+)$/)?.[1];
      if (!team) return { ok: false, error: "invalid_code" };
      return {
        ok: true,
        access_token: `xoxb-${team}`,
        token_type: "bot",
        scope: "chat:write,channels:read,channels:join",
        bot_user_id: `U${team}`,
        team: { id: team, name: `Workspace ${team}` },
      };
    }
    case "conversations.list":
      return { ok: true, channels: slack.channels.map((c) => ({ ...c, is_member: false })) };
    case "conversations.join": {
      const channel = slack.channels.find((c) => c.id === body.channel);
      return channel ? { ok: true, channel } : { ok: false, error: "channel_not_found" };
    }
    case "chat.postMessage":
      return { ok: true, channel: body.channel, ts: `1700000000.${String(slackTs++).padStart(6, "0")}` };
    case "auth.revoke":
      return { ok: true, revoked: true };
    default:
      return { ok: false, error: "unknown_method" };
  }
}

const realFetch = globalThis.fetch;

export function installMocks() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );

    if (url.hostname === "api.openai.com") {
      const body = JSON.parse(String(init?.body ?? "{}"));
      const format = body.text?.format?.name;
      ai.calls.push(format);
      ai.requests.push(body);
      // Day 38: a queued HTTP 500 for this format (an OpenAI outage mid-preparation)
      const forced = ai.failFormats.indexOf(format);
      if (forced >= 0) {
        ai.failFormats.splice(forced, 1);
        return new Response(JSON.stringify({ error: { message: "server error" } }), { status: 500 });
      }
      const lost = ai.lostFormats.indexOf(format);
      if (lost >= 0) {
        ai.lostFormats.splice(lost, 1);
        throw new TypeError("fetch failed");
      }
      const malformed = ai.malformedFormats.indexOf(format);
      if (malformed >= 0) {
        ai.malformedFormats.splice(malformed, 1);
        return aiResponse({ unexpected: true });
      }
      const cut = ai.incompleteFormats.indexOf(format);
      if (cut >= 0) {
        ai.incompleteFormats.splice(cut, 1);
        return aiResponse('{"first": "half a dra', undefined, "incomplete");
      }
      if (format === "candidate_judgments") {
        // The model echoes what was asked for, so pricing follows the request
        const model = String(body.model).startsWith("gpt-5.5") ? "gpt-5.5-2026-04-23" : String(body.model);
        const failure = ai.failures.shift();
        if (failure === "error") return new Response(JSON.stringify({ error: { message: "boom" } }), { status: 400 });
        if (failure === "malformed") return aiResponse("not json at all", model);
        // Pretty (prompt v1) and compact (v2) JSON both carry the ids
        let ids = [...String(body.input).matchAll(/"candidateId":\s*"([^"]+)"/g)].map((m) => m[1]);
        if (failure === "drop") ids = ids.slice(1);
        return aiResponse({
          judgments: ids.map((candidateId) => ({
            candidateId,
            relevance: 25,
            goalAlignment: 20,
            expertiseFit: 20,
            audienceValue: 10,
            novelty: 10,
            shouldEngage: ai.shouldEngage,
            reason: "You've written about this.",
            topic: "AI products",
            suggestedAngle: "Your angle.",
          })),
        }, model);
      }
      if (format === "reply_drafts") return aiResponse({ first: "First draft", second: "Second draft" });
      if (format === "reply_draft") return aiResponse({ first: "First draft" });
      // Day 47.1: a Scout Brain build (posts or cold start), schema-valid
      if (format === "scout_brain") return aiResponse(MOCK_BRAIN);
      // Day 27 Lead Scout: every post judged with ai.leadIntent, quoting its first words
      if (format === "lead_judgments") {
        const { posts } = JSON.parse(String(body.input)) as { posts: { candidateId: string; text: string }[] };
        return aiResponse({
          judgments: posts.map((post) => ({
            candidateId: post.candidateId,
            intent: ai.leadIntent,
            icpFit: 25,
            intentStrength: 30,
            problemFit: 18,
            evidence: 8,
            evidenceQuote: ai.leadQuote ?? post.text.slice(0, 24),
            reason: "They are asking how to find their first customers.",
            suggestedAction: "Share what worked for you; mention your product only if it fits.",
            signal: ai.leadIntent === "not_a_lead" ? "not_a_lead" : "buying",
            speaker: "self",
            sarcastic: false,
            resolved: false,
            declinesHelp: false,
            problemQuote: "",
            requestQuote: ai.leadQuote ?? post.text.slice(0, 24),
            currentSolution: "",
            constraintQuotes: [],
            approach: "helpful_answer",
            ...ai.leadJudgment,
          })),
        });
      }
      // Day 30: one insight, citing the first post and an ID that was never given
      if (format === "trend_insight") {
        const { posts } = JSON.parse(String(body.input)) as { posts: { id: string }[] };
        return aiResponse({
          summary: "Founders compare AI products for their first customers.",
          discussion: "Which AI tools actually help early SaaS teams.",
          drivers: "Not clear from these posts.",
          recurringQuestions: ["Which tool is worth paying for?"],
          sentiment: "mixed",
          whyItMatters: "Your audience is early SaaS founders.",
          angles: { educational: "Explain how to evaluate one", personal: "What you use", practical: "A checklist", contrarian: null },
          hooks: ["Most AI tools solve the wrong problem.", "How I would pick one.", "Third hook", "Fourth hook"],
          format: { type: "thread", why: "Several steps to explain." },
          recommendedAction: "Reply to the most active conversation with your checklist.",
          supportingPostIds: [posts[0]?.id, "00000000-0000-0000-0000-000000000000"],
        });
      }
      // Day 31 Content Studio
      if (format === "content_ideas") {
        return aiResponse({
          ideas: Array.from({ length: 6 }, (_, i) => ({
            hook: `Idea ${i + 1}: what nobody tells you about first customers`,
            description: "A practical take from your own work.",
            format: i % 2 ? "thread" : "post",
            audience: "Early SaaS founders",
            why: "It matches your expertise and goal.",
          })),
        });
      }
      // Day 78: opening lines
      if (format === "content_hooks") return aiResponse({ hooks: ai.hooks });
      // P2: the user's own writing reworked
      if (format === "content_repurpose") return aiResponse({ pieces: ai.pieces });
      if (format === "content_caption") return aiResponse({ caption: ai.caption });
      if (format === "content_video_script") return aiResponse(ai.video);
      if (format === "content_draft") {
        const { idea } = JSON.parse(String(body.input)) as { idea: { format?: string } | null };
        const thread = String(body.instructions).includes("an X thread") || idea?.format === "thread";
        return aiResponse({
          title: "First customers",
          posts: thread
            ? ["Most founders look for customers in the wrong place.", "[your example: where you found your first one]", "Start where they already talk."]
            : ["Most founders look for customers in the wrong place. Start where they already talk."],
        });
      }
      if (format === "content_section") return aiResponse({ text: "A sharper version of this post." });
      // Day 38 Inbox: an edit of the current text (or ai.revision decides)
      if (format === "inbox_revision") {
        const { current } = JSON.parse(String(body.input)) as { current: string };
        const instructions = String(body.instructions);
        if (ai.revision) return aiResponse({ text: ai.revision(current, instructions) });
        if (instructions.includes("noticeably shorter")) return aiResponse({ text: current.slice(0, Math.max(10, Math.floor(current.length / 2))) });
        if (instructions.includes("a different way in")) return aiResponse({ text: `Another way in: ${current}` });
        return aiResponse({ text: `${current} (edited)` });
      }
      if (format === "draft_self_check") return aiResponse({ findings: ai.selfCheck });
      if (format === "content_review") {
        return aiResponse({
          assessment: "Clear point, but the hook is generic.",
          improvements: ["Open with the specific mistake", "Cut the second sentence", "Add your example", "A fourth one"],
          revised: ["Founders: stop cold-emailing. Go where your customers already talk."],
        });
      }
      if (format === "growth_strategy") {
        const input = JSON.parse(String(body.input));
        return aiResponse(ai.strategy ? ai.strategy(input) : defaultStrategy(input));
      }
      // Day 72: search terms for a Smart Discovery topic
      if (format === "discovery_keywords") return aiResponse({ keywords: ["first customers", "early traction"], excludedKeywords: ["hiring"] }, String(body.model));
      if (format === "lead_profile") {
        return aiResponse({
          product: "An AI tool that helps SaaS founders find their first customers on X.",
          audience: "Early-stage SaaS founders",
          problems: ["Finding first customers", "Finding first customers", "No time for outreach"],
          industries: ["SaaS"],
          buyingSignals: ["asking for customer acquisition advice"],
          excluded: ["job posts"],
        });
      }
      return new Response("{}", { status: 400 });
    }

    if (url.hostname === "slack.com") {
      const method = url.pathname.replace("/api/", "");
      const raw = String(init?.body ?? "");
      const headers = new Headers(init?.headers);
      const body: Record<string, unknown> = headers.get("content-type")?.includes("json")
        ? JSON.parse(raw || "{}")
        : Object.fromEntries(new URLSearchParams(raw));
      const token = headers.get("authorization")?.replace("Bearer ", "") ?? null;
      slack.calls.push({ method, body, token });
      const reply = slack.replies.get(method)?.shift();
      if (reply?.status && reply.status !== 200) {
        return new Response("", {
          status: reply.status,
          headers: reply.retryAfter ? { "retry-after": String(reply.retryAfter) } : {},
        });
      }
      return Response.json(reply?.body ?? slackDefault(method, body));
    }

    // Day 40.1: X Batch Compliance upload and download URLs (signed storage URLs)
    if (url.hostname === "x-compliance.test" || (url.hostname === "api.x.com" && url.pathname.startsWith("/files/"))) {
      x.compliance.fileAuth.push(new Headers(init?.headers).get("authorization"));
      const id = url.pathname.split("/").pop()!;
      const job = x.compliance.jobs.get(id);
      if (!job) return new Response("", { status: 404 });
      if (url.pathname.includes("/upload/")) {
        if (x.compliance.uploadFails) return new Response("", { status: 500 });
        job.ids = String(init?.body ?? "").split(/\r?\n/).filter(Boolean);
        return new Response("", { status: 200 });
      }
      return new Response(job.results(job.ids), { status: 200 });
    }
    if (url.hostname !== "api.x.com") return realFetch(input, init);

    x.calls.push(url.pathname);
    if ((init?.method ?? "GET").toUpperCase() !== "GET" && !url.pathname.startsWith("/2/oauth2/")) xOAuth.writeCalls.push(`${init?.method} ${url.pathname}`);

    if (url.pathname === "/2/oauth2/token" || url.pathname === "/2/oauth2/revoke") {
      const body = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
      const auth = new Headers(init?.headers).get("authorization");
      if (url.pathname === "/2/oauth2/revoke") {
        if (xOAuth.revokeFails) return new Response("", { status: 503 });
        xOAuth.revoked.push(body.token);
        xOAuth.accessTokens.delete(body.token);
        xOAuth.refreshTokens.delete(body.token);
        return Response.json({ revoked: true });
      }
      xOAuth.tokenCalls.push({ grant: body.grant_type, body, auth });
      const bad = () => Response.json({ error: "invalid_grant", error_description: "Value passed for the token was invalid." }, { status: 400 });
      if (!auth?.startsWith("Basic ")) return Response.json({ error: "unauthorized_client" }, { status: 401 });
      if (body.grant_type === "authorization_code") {
        // "user:<id>:write": the user allowed publishing (tweet.write) on X's screen
        const match = /^user:(\d+)(:noscope|:write)?$/.exec(body.code ?? "");
        if (!match || !body.code_verifier) return bad();
        const used = `${body.code}|${body.code_verifier}`;
        if (xOAuth.usedCodes.has(used)) return bad();
        xOAuth.usedCodes.add(used);
        return issueTokens(match[1], match[2] === ":noscope" ? "tweet.read offline.access" : match[2] === ":write" ? "tweet.read users.read tweet.write offline.access" : undefined);
      }
      if (body.grant_type === "refresh_token") {
        const userId = xOAuth.refreshTokens.get(body.refresh_token);
        if (!userId) return bad();
        const scope = xOAuth.refreshScopes.get(body.refresh_token);
        xOAuth.refreshTokens.delete(body.refresh_token);
        return issueTokens(userId, scope);
      }
      return bad();
    }

    const bearer = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";
    const userToken = bearer.startsWith("ua-") ? xOAuth.accessTokens.get(bearer) : undefined;
    if (bearer.startsWith("ua-")) {
      xOAuth.userTokenCalls.push(`${url.pathname}`);
      if (!userToken || userToken.expiresAt < Date.now()) {
        return new Response(JSON.stringify({ title: "Unauthorized", status: 401 }), { status: 401 });
      }
    }
    // Day 40: publishing (POST /2/tweets) and deleting (DELETE /2/tweets/:id) as the user
    if (url.pathname === "/2/tweets" && init?.method === "POST") {
      if (!userToken?.scope?.includes("tweet.write")) return new Response(JSON.stringify({ title: "Forbidden", detail: "missing tweet.write" }), { status: 403 });
      const { text } = JSON.parse(String(init.body)) as { text: string };
      x.publish.requests.push({ userId: userToken.userId, text });
      const outcome = x.publish.outcomes.shift() ?? "ok";
      const create = () => {
        const id = nextId();
        const list = x.timelines.get(userToken.userId) ?? [];
        list.push({ id, text, created_at: new Date().toISOString() });
        x.timelines.set(userToken.userId, list);
        x.publish.created.push({ id, userId: userToken.userId, text });
        return id;
      };
      if (outcome === "ok") return Response.json({ data: { id: create(), text } }, { status: 201 });
      // Created on X, but the answer never arrived
      if (outcome === "lost") {
        create();
        return new Response(JSON.stringify({ title: "Service Unavailable" }), { status: 503 });
      }
      if (outcome === "network") {
        create();
        throw new TypeError("fetch failed");
      }
      // Day 45: X created it but the request timed out (AbortSignal.timeout)
      if (outcome === "timeout") {
        create();
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }
      if (outcome === "500") return new Response(JSON.stringify({ title: "Internal Error" }), { status: 500 });
      if (outcome === "429") return new Response(JSON.stringify({ title: "Too Many Requests" }), { status: 429, headers: { "x-rate-limit-reset": String(Math.floor(Date.now() / 1000) + 900) } });
      if (outcome === "dup") return new Response(JSON.stringify({ title: "Forbidden", detail: "You are not allowed to create a Tweet with duplicate content." }), { status: 403 });
      if (outcome === "401") return new Response(JSON.stringify({ title: "Unauthorized" }), { status: 401 });
    }
    if (url.pathname === "/2/compliance/jobs" && init?.method === "POST") {
      const { type, name } = JSON.parse(String(init.body)) as { type: "tweets" | "users"; name: string };
      if (x.compliance.createStatus) return Response.json({ title: "Refused" }, { status: x.compliance.createStatus });
      // One unfinished job per type, as X enforces it
      if ([...x.compliance.jobs.values()].some((j) => j.type === type && ["created", "in_progress"].includes(j.status))) return Response.json({ title: "Conflict" }, { status: 409 });
      const id = nextId();
      x.compliance.jobs.set(id, { type, status: "created", ids: [], results: x.compliance.results });
      x.compliance.names.set(id, name);
      issuedComplianceJobIds.add(id);
      return Response.json({ data: { id, type, status: "created", upload_url: `https://api.x.com/files/upload/${id}`, download_url: `https://x-compliance.test/download/${id}` } });
    }
    if (url.pathname === "/2/compliance/jobs") {
      const type = url.searchParams.get("type");
      return Response.json({ data: [...x.compliance.jobs.entries()].filter(([, j]) => j.type === type).map(([id, j]) => ({ id, name: x.compliance.names.get(id), status: j.status })) });
    }
    const jobMatch = url.pathname.match(/^\/2\/compliance\/jobs\/(\d+)$/);
    if (jobMatch) {
      const job = x.compliance.jobs.get(jobMatch[1]);
      if (!job) return new Response(JSON.stringify({ title: "Not Found" }), { status: 404 });
      if (init?.method === "DELETE") {
        x.compliance.cancelled.push(jobMatch[1]);
        job.status = "expired";
        return Response.json({ data: { deleted: true } });
      }
      return Response.json({ data: { id: jobMatch[1], type: job.type, status: job.status, download_url: `https://x-compliance.test/download/${jobMatch[1]}` } });
    }
    const del = url.pathname.match(/^\/2\/tweets\/(\d+)$/);
    if (del && init?.method === "DELETE") {
      if (!userToken?.scope?.includes("tweet.write")) return new Response(JSON.stringify({ title: "Forbidden" }), { status: 403 });
      x.publish.deleted.push(del[1]);
      return Response.json({ data: { deleted: true } });
    }
    if (url.pathname === "/2/users/me") {
      if (!userToken) return new Response(JSON.stringify({ title: "Unauthorized" }), { status: 403 });
      const handle = handleOf(userToken.userId);
      return Response.json({
        data: {
          id: userToken.userId,
          username: handle,
          name: `Name ${handle}`,
          profile_image_url: "https://pbs.twimg.com/a.jpg",
          public_metrics: { followers_count: x.followers.get(handle.toLowerCase()) ?? 1234, following_count: 10, tweet_count: 100 },
        },
      });
    }
    if (x.delayMs) await new Promise((resolve) => setTimeout(resolve, x.delayMs));
    const lookup = url.pathname.match(/^\/2\/users\/by\/username\/([^/]+)$/);
    if (lookup) {
      const handle = decodeURIComponent(lookup[1]);
      const id = x.users.get(handle.toLowerCase());
      // X answers 200 with errors and no data for unknown accounts
      return Response.json(
        id
          ? {
              data: {
                id,
                username: handle,
                name: `Name ${handle}`,
                profile_image_url: "https://pbs.twimg.com/a.jpg",
                ...(x.followers.has(handle.toLowerCase()) && {
                  public_metrics: { followers_count: x.followers.get(handle.toLowerCase()), following_count: 10, tweet_count: 100 },
                }),
              },
            }
          : { errors: [{ title: "Not Found Error" }] },
      );
    }
    if (url.pathname === "/2/tweets/search/recent") {
      const p = url.searchParams;
      x.searchQueries.push(p.get("query") ?? "");
      const since = p.get("since_id");
      const max = Number(p.get("max_results"));
      const all = [...x.search]
        .sort((a, b) => (BigInt(b.id) > BigInt(a.id) ? 1 : -1))
        .filter((t) => !since || BigInt(t.id) > BigInt(since));
      const page = all.slice(0, max);
      return Response.json({
        data: page.length ? page : undefined,
        includes: { users: [...new Set(page.map((t) => t.author_id))].map((id) => ({ id, username: `h${id}` })) },
        meta: { result_count: page.length, ...(page[0] && { newest_id: page[0].id }) },
      });
    }
    const match = url.pathname.match(/^\/2\/users\/([^/]+)\/tweets$/);
    if (!match) return new Response(JSON.stringify({ title: "unexpected" }), { status: 404 });
    const userId = match[1];
    const failure = x.failures.get(userId)?.shift();
    if (failure) return new Response(JSON.stringify({ title: "failure" }), { status: Number(failure) });

    const p = url.searchParams;
    const since = p.get("since_id");
    const until = p.get("until_id");
    const start = p.get("start_time");
    const max = Number(p.get("max_results"));
    const all = [...(x.timelines.get(userId) ?? [])]
      .sort((a, b) => (BigInt(b.id) > BigInt(a.id) ? 1 : -1))
      .filter((t) => !since || BigInt(t.id) > BigInt(since))
      .filter((t) => !until || BigInt(t.id) < BigInt(until))
      .filter((t) => !start || t.created_at >= start);
    const page = all.slice(0, max);
    // Private metrics: the token's own posts only, and like X only posts < 30 days old
    if (p.get("tweet.fields")?.includes("non_public_metrics")) {
      if (!userToken || userToken.userId !== userId) {
        return new Response(JSON.stringify({ title: "Forbidden" }), { status: 403 });
      }
      if (page.some((t) => Date.now() - Date.parse(t.created_at) > 30 * 86_400_000)) {
        return new Response(JSON.stringify({ title: "Invalid Request", detail: "non_public_metrics older than 30 days" }), { status: 400 });
      }
      const withPrivate = page.map((t) => {
        const priv = xOAuth.privateMetrics.get(t.id) ?? { impression_count: 500, user_profile_clicks: 5, url_link_clicks: 3, engagements: 40 };
        if (xOAuth.noPrivate.has(t.id)) return { ...t, public_metrics: t.public_metrics ?? { like_count: 1, reply_count: 0, retweet_count: 0, quote_count: 0, impression_count: 100 } };
        return {
          ...t,
          public_metrics: t.public_metrics ?? { like_count: 10, reply_count: 2, retweet_count: 1, quote_count: 0, impression_count: priv.impression_count },
          non_public_metrics: priv,
          organic_metrics: { impression_count: priv.impression_count, user_profile_clicks: priv.user_profile_clicks, url_link_clicks: priv.url_link_clicks },
        };
      });
      return Response.json({ data: withPrivate.length ? withPrivate : undefined, meta: { result_count: withPrivate.length } });
    }
    const expand = p.get("expansions") === "referenced_tweets.id";
    const includes = expand
      ? page
          .flatMap((t) => t.referenced_tweets ?? [])
          .map((ref) => x.quoted.get(ref.id))
          .filter((t): t is Tweet => Boolean(t))
      : [];
    return new Response(
      JSON.stringify({
        data: page.length ? page : undefined,
        ...(includes.length && { includes: { tweets: includes } }),
        meta: { result_count: page.length, ...(all.length > max && { next_token: "more" }) },
      }),
    );
  }) as typeof fetch;
}

/** Day 47.1: what the mocked model returns for a Scout Brain build */
export const MOCK_BRAIN = {
  voice: {
    summary: "Short, direct posts about building SaaS.",
    languages: ["English"],
    perspective: "personal",
    tone: ["direct", "practical"],
    sentenceLength: "short",
    directness: "high",
    humor: "None observed",
    vocabulary: "Plain, some product jargon.",
    formatting: ["single-line posts"],
    capitalization: "standard",
    emojiUsage: "none",
    postStyle: "One idea per post.",
    replyStyle: "Not enough replies to tell",
    signaturePhrases: [],
    promotionalPatterns: [],
    avoid: ["no hashtags"],
    examplePostIds: [],
    confidence: "low",
  },
  interests: {
    topics: [{ name: "SaaS pricing", tier: "core", evidence: "stated", confidence: "medium", postCount: 0, examplePostIds: [] }],
    expertise: [],
    recurringThemes: [],
    entities: [],
    opinions: [],
    lowConfidenceTopics: [],
  },
  goals: {
    primaryGoal: "Find first customers",
    occupation: "Founder",
    targetAudience: ["SaaS founders"],
    knownFor: ["pricing"],
    desiredPositioning: "A practical founder who knows pricing.",
    postingAlignment: "No posting history yet.",
  },
};
