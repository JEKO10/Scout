# Multi-agent coordination: design

P4 from the roadmap, 2026-12-26. A design document only: no code, no migration, no flag was added. Building any of it needs the owner's approval.

Facts about Scout were read from the repo. Costs per call come from `docs/cost-model.md`; prices were not re-checked there or here. Everything marked **assumed** is a guess to be replaced by measurement.

## 1. Recommendation

**Don't build AI agents that talk to each other.** Keep coordination in code, as it is today, and let AI write only where writing is needed.

1. **Scout already has the useful part.** One plan, six roles, dependencies between them and one next step for the user, for $0 (section 2). AI in that place would cost money to decide what rules already decide, and would be harder to test.
2. **It doesn't fit the price.** A free-form team would cost about $0.34 a run (assumed), so Starter's $0.80 writing budget would cover two runs a month. The same money writes about 57 drafts.
3. **More agents mean more risk.** Each handoff can carry an invented claim, or an instruction hidden in someone else's post, one step further.

**What to do instead**, in order, each on its own approval:

| Step | What | AI cost | Needs |
|---|---|---:|---|
| A | Turn a research brief's suggested next step into a button that opens the draft preview with that topic chosen | $0 | Nothing new in the database |
| B | Tie each AI call to the task that made it, so a task's real cost is known, and store what the free checks found | $0 | Additive migration |
| C | A fixed chain: write, check, fix once if needed | $0.014 to $0.028 a draft | A and B, G3 for a real-model evaluation, a migration |

Stop after A and B unless the numbers in section 8 say that drafts need a second pass.

## 2. What exists today

| Part | Where | What it does |
|---|---|---|
| Plan | `lib/autopilot/plan.ts`, table `autopilot_plans` | Up to 8 steps from stored data. A step's status is read from its source, never stored |
| Team | `lib/autopilot/team.ts` | Six roles as a view of the plan. `DEPENDS_ON` says who builds on whom; the Chief of Staff picks one next step by rules |
| Tasks | `services/autopilot/tasks.ts`, table `agent_tasks` | One task per user approval: write a draft (paid), research brief ($0), lead brief ($0) |
| Goal and priorities | `lib/fusion/fusion.ts` | Orders Home's cards by the user's goal, with no combined score |
| Work without a click | `services/scheduler/tick.ts` | Scans, automations and Inbox preparation (off by default) run in a fixed order |

"Specialists" are names for existing tools, not separate AIs. The page doesn't claim otherwise.

What already protects a paid task, and must stay:

- The user confirms the task and, separately, its cost. A request ID makes a double click one run.
- One paid task at a time per user, a lease per generation, and a draft saved only while the lease is held.
- The worst case is reserved against the monthly cap and Scout's daily cap before a request goes out.
- An unknown outcome is never repeated by itself; the user checks Content Studio first.
- Nothing posts, replies, messages or starts another task.

**Gaps found while reading:**

1. A research brief ends with "Prepare a draft about X" as plain text. The user has to find the writing task and pick X again.
2. `ai_usage` doesn't record which task made a call, so Scout can't say what a task cost.
3. Automations and Inbox preparation don't know about the plan's steps. Leases stop two of them writing the same reply at once, and existing drafts are checked first, so this is a missing link, not a known bug.

## 3. Three ways to coordinate

| | Rules in code (today) | Fixed chain | Free-form agents |
|---|---|---|---|
| Who decides the next step | Code | Code | An AI, on every turn |
| AI calls per run | 0 or 1 | Fixed in advance: 1 or 2 in the chain proposed here | Unknown, needs a cap |
| Same input, same path | Yes | Yes | No |
| Testable with mocks | Yes | Yes | Only in part |
| Failure | One step | Stops, keeps the finished draft | Can loop or drift |
| Good for | Order, status, next step | Improving one text | Open-ended research Scout doesn't offer |

A free-form team pays off when the path can't be known in advance. Scout's paths are known: the four plan templates list them.

## 4. Cost impact

### Per run

Expected costs are from `docs/cost-model.md`, section 2. "Reserved" is the sum over all steps; the steps run one after another, so about $0.07 is held at once in the first five rows. That is without retries: each attempt reserves again, and one with an unknown outcome stays reserved.

| Shape | Calls | Expected | Reserved, summed | Against today |
|---|---:|---:|---:|---:|
| One draft (today) | 1 | $0.014 | $0.073 | 1× |
| Draft, free checks, nothing to fix | 1 | $0.014 | $0.073 | 1× |
| Draft, free checks, one rewrite | 2 | $0.028 | $0.146 | 2× |
| Draft, AI check, one rewrite | 3 | $0.045 | $0.220 | 3.2× |
| Ideas, draft, AI check, one rewrite | 4 | $0.071 | $0.294 | 5.1× |
| Free-form team, six roles | 13 | about $0.34 (assumed) | not bounded without a cap on turns | about 24× |

- A rewrite is priced as a draft. It also carries the first draft and the findings, so its real cost and its reservation are slightly higher.
- "Free checks" are the Day 69 rules in `lib/quality/checks.ts`: length, AI phrases, repetition, duplicates, unsupported claims.

**The free-form estimate (assumed, never measured):** a coordinator with 7 turns, whose input grows from 3,000 to 6,000 tokens because each turn carries the results before it, with 300 output tokens a turn: about $0.22. Six specialist calls at about $0.02 each: $0.12. Most of the money goes to coordinating, not writing.

### Per month

How many runs the writing budget covers if nothing else uses it. Replies share this budget ($0.034 for two drafts), so the real numbers are lower.

| Shape | Starter, $0.80 | Pro, $2 |
|---|---:|---:|
| One draft | 57 | 142 |
| Draft and one rewrite | 28 | 71 |
| Draft, AI check, one rewrite | 17 | 44 |
| Ideas to rewrite | 11 | 28 |
| Free-form team | 2 | 5 |

The monthly cap ($4 Starter, $10 Pro) holds in every case, because each call reserves its worst case first. What changes is how soon the user runs out: a chain used for every post could leave too little for replies, which are the core of the product. So a chain must not run by default (section 6).

**A cheaper model isn't a way around this.** The small model missed most good conversations in scoring, and writing was never evaluated on it (`docs/cost-model.md`, section 5).

## 5. Step A and B: better handoffs, no new AI

**A. From brief to draft**

- `researchBrief` already knows the strongest supported angle. It would also return a source key (`trend:<id>` or `topic:<label>`), not only a sentence.
- The result page shows a button that opens the existing preview of the writing task with that source chosen. The user still confirms, and still ticks the cost.
- Only when the angle is something `runTask` accepts: one of the user's trends, their topics, topics they said they want, or, with comparing accounts on, a competitor topic in the plan. That check stays. Any other angle keeps its sentence, without a button.
- Stored briefs without a source key keep working: no button.
- `visibleBrief` must learn to check the source key: if the trend is gone or a feature is off, the button and the sentence go too. Today it removes a deleted trend's facts but keeps a next step that names it.

**B. Cost per task**

- `ai_usage` gets an optional `agentTaskId` (additive; set to null when the task is deleted). `callAi` receives it from the task.
- A call whose outcome is uncertain leaves no usage row, so its cost stays "unknown", never $0. The wording in `taskCostNote` already works that way.
- When a task's draft is written, the codes of what the free checks found are stored with the task (section 8 needs them). Codes only, no text. This covers drafts written by a task, not those written directly in Content Studio, and calls `checkQuality` itself (section 6, rule 8).
- First for internal use: average cost and success per task type. Showing amounts to users is a separate decision.

## 6. Step C: the fixed chain

Only if section 8 supports it, behind its own flag, off by default.

```
user confirms (cost shown for up to 2 calls)
  1. write      createDraft, as today          paid, the draft is saved
  2. check      checkQuality                   $0
     nothing found → done
  3. fix once   rewrite with the findings      paid, optional
  4. check      checkQuality on the rewrite    $0
     the user sees both versions and picks one
```

Rules:

1. **At most two paid calls**, written in code. No loop until it's good enough.
2. **The first draft always survives.** If step 3 fails, runs out of budget or time, the result is the draft from step 1 with its warnings. This matches how an interrupted task finds its draft today.
3. **One confirmation covers the whole chain**, and shows its maximum: two requests, not one.
4. **The user chooses the chain.** A plain draft stays the default. The fix doesn't start when it would leave less than `reservedManualWritingUsd` in the writing budget.
5. **Unsupported claims aren't rewritten into something that sounds supported.** The fix may remove a claim or put a [placeholder] in its place. Step 4 checks this again.
6. **Learning must not mistake the rewrite for the user's edit.** The chain's drafts have origin "studio", which learning on Home never reads, so today there is no risk. If they are ever shown on Home, the rewrite has to be recorded as Scout's version first, as `keepAiVersion` does.
7. **An AI check instead of the free one** (Day 69, its own flag) is a later option, with its own limit of three paid calls. It raises the cost from $0.028 to $0.045 and needs proof that it finds what the rules miss.
8. **The chain calls `checkQuality` itself.** The page's `checkDraft` returns nothing while `CONTENT_QUALITY_GATE_ENABLED` is off, and it is off by default.

What it would touch:

- `agent_tasks`: a new task type. The type is a CHECK constraint, so it must be replaced in a migration, and the rollback has to deal with rows of the new type first. Also an optional `steps` column: name, status and time per step, never text.
- `guard()` in `services/content/studio.ts` refuses a second call within 4 seconds. The chain needs an explicit way through for its own second step, not a lower limit for everyone.
- Time: a task has 180 seconds, and so does its lease. Writing time was never measured. Scoring calls took 15 to 35 seconds, so two calls should fit, but the SDK's own retries might not. Step 3 should run without retries and start only if enough time is left.

## 7. Safety rules for any handoff

These hold for A and C, and for anything later.

1. **Pass data, not conversation.** A step gets a small object checked with Zod: ids, labels, findings from a closed list. Never another step's raw answer as instructions.
2. **Text that came from others stays marked as such.** A summary of someone's post is still their words. `UNTRUSTED_RULE` goes into every call that sees it, and `source` never becomes `facts` (Day 69).
3. **No step gets more rights than the user's click gave it.** No step posts, replies, sends, changes the CRM, approves, or starts another task.
4. **Every step checks for itself** that the record is the user's and still available, and that its feature is on.
5. **Features that are off stay off.** Lead Scout, comparing accounts and trend history can't come back through a handoff.
6. **Every paid call has an output cap and goes through `getOpenAI`,** so reservations and `store: false` apply.
7. **Say what happened.** The page names each step and whether it used AI. "Six agents worked on this" would be untrue.
8. **Work without a click stays separate.** Inbox preparation keeps its own switch, limits and budget; a chain never runs from the scheduler.

## 8. When to go further

Everything below is a proposal; the numbers are the owner's to change.

**Measure first.** Already stored:

- how many testers build or start a plan (`autopilot_plan_built`, `autopilot_plan_action`), and how many run a task a second time (`agent_tasks`)
- how much users change drafts on Home before approving them. `STYLE_LEARNING_ENABLED` makes this more exact

**Not stored yet:** how many Autopilot and Studio drafts the free checks flag. The checks keep no result, and an edit or rewrite replaces the first version. Step B should therefore also save the codes of the issues found when a task's draft is written, never its text. First versions exist only for what Scout prepares on Home, which gives a rough early answer.

| Decision | Condition |
|---|---|
| Build A | Testers build or start plans at all. If they don't, fix that or drop it instead |
| Build B | Before any second paid call exists |
| Build C | More than about a third of the drafts are flagged, **and** in an evaluation (G3) people prefer the fixed version clearly more often than the first one, without seeing which is which |
| Reconsider free-form agents | Users ask for work whose steps can't be known in advance, and a price that covers about $0.34 a run |

**Evaluation for C:** 30 drafts from synthetic profiles, each written and fixed once. At $0.028 a pair that is about $0.84 of expected spend, and about $4.40 by reservation, with retries off. It needs G3, a new runner and a way to rate pairs blind. The Day 70 harness (`lib/evals/style/harness.ts`) measures learning, not writing, so only its approach to synthetic data carries over.

**Stop C** if the fixed version isn't clearly preferred, if it adds claims, or if replies get refused for budget because of it.

## 9. Not proposed

- An agent framework or a new package: a fixed chain is a function with two calls.
- Agents that run on their own, watch each other or keep a shared memory: the Scout Brain and stored records are the memory, and the user can see them.
- Separate AI personas for the six roles. The names describe tools.
- A combined score of the roles' opinions (the Day 63 rule).

## 10. Questions for the owner

1. Agree with keeping coordination in code, and no free-form agents?
2. Build A (the button from brief to draft)? It is the smallest useful step and costs nothing to run.
3. Build B before the beta, so real task costs are known from the first tester? It needs a migration.
4. Leave C until the beta shows that drafts need it?
