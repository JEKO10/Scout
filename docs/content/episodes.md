# Build-in-public episodes: Day 66 to 86

Short vertical videos about building Scout, 26 in all. Written on Day 87 from the reports in `docs/reports/`, the git log and `docs/flags.md`.

Every script is a draft in your voice. Change anything you wouldn't say.

## Before you record

**What must stay true**

- Scout hasn't launched. The private beta isn't open, nothing is on sale, and the work in these episodes isn't deployed. "Now" in a script means "in the new version".
- No user numbers, revenue, results or quotes from people. There are none.
- "Day 72" is a unit of work, not a calendar day. Day 66b to 86 took from 24 to 27 December 2026. Don't say "day 72 of building".
- The code from Day 66b on was written by Claude Code, run by the autopilot. The scripts say "the autopilot" or "I had it checked" where that matters. Don't change those to "I coded".

**Check these first: only you know them**

| Episode | Check |
|---|---|
| 1 | "22 modules" is your count. The repo doesn't define a module; the app menu has 18 pages plus Settings, some hidden by switches. Also confirm that nobody outside has been invited |
| 4 | The point about X's rules comes from our Day 66 notes. Read X's current developer policy before you quote it |
| 16 | You accepted the smaller headline (A1), but the code may still show the old one. Beat 3 quotes the new line: check it matches what goes live |
| 18 | The Instagram facts were never checked against Meta's pages. Keep "as far as we can tell" |

**What to film**

- **Demo screens** need the setup in `docs/qa-session.md`, steps 1 and 2. It hasn't been run yet. `active`, `new`, `expired` and `internal` below are the demo accounts from `scripts/qa/seed-demo.ts`: `active` is the command without `--as`, the others are `--as new` and so on.
- Keep **"Demo data"** on screen whenever a demo account is visible. Its people, posts, numbers and replies are invented. The replies weren't written by Scout's AI, so don't present them as its output.
- AI calls are off on the demo server. Don't film a click on Run Scout, Generate Reply or any other AI button: it shows an error.
- **Terminal and document shots** work today, without the demo setup. The reports and `docs/flags.md` are in Serbian: film them as texture, and put the point in the on-screen text.

**Never film**

- Any `.env` file, or a terminal where a database address or key was printed.
- `docs/owner-decisions.md`, `docs/autopilot/STATE.md`, `docs/merge-plan.md`, `docs/security.md` and `docs/reports/day-76.md`. They list security work that isn't finished.
- `docs/roadmap.md` outside the Track D part, and any report outside the part an episode names. The last sections of several reports list open checks.
- This file: it names some of the above.
- The account menu at the top right of the app. The demo profile is invented, but the sign-in is a real one, and the menu can show its name and email. Create that sign-in with an invented name and an address that isn't yours, and still crop or blur the menu.
- The list of test names while tests run. Some names describe security fixes that aren't deployed. For every test command below, film only the totals at the end, with the list out of the frame. Speeding the video up isn't enough: people can pause it.
- Plain `git log`: it shows your email address. Use `git log --oneline -20`, no further back.

**Length:** the hook and script together are about 85 to 105 words, so 30 to 40 seconds at a lively pace (160 words a minute). If you speak slower, cut a sentence from beat 2. The hook is the first line you say.

**Tester status** in each episode is the recommendation in `docs/flags.md`, not something already switched on.

**Where to start:** 1, 2 and 4 explain who you are and how you work. Then mix product episodes (9, 10, 12) with building ones (13, 22, 26).

---

## Honest lessons

### 1. Too many modules

**Covers:** everything up to Day 66 · **Tester status:** not a feature

**Hook:** I built 22 modules before one tester.

**Script:**

1. Scout has one job. It finds conversations on X worth joining, and drafts the reply for you to edit and post.
2. But I kept building. Trends, a CRM, automations, competitor tracking, growth plans. Twenty-two modules by my count, before inviting a single tester. Each one felt like progress. None of them told me whether the first one works.
3. So the menu starts with the four pages a tester needs, and several modules are switched off. The next thing I need isn't a feature. It's two or three people who'll show me where it fails.

**On-screen text:** 22 modules → 0 testers invited → 4 pages first

**Show:** `active`, `/dashboard`: open "Explore tools" in the menu, scroll the list, close it again.

**Caption:** I built 22 modules for Scout before inviting one tester. Each felt like progress. None of them answered the only question that matters: does the first one work? Not launched yet. Next step is people, not features.

### 2. How the autopilot works

**Covers:** autopilot setup, Day 66b onward · **Tester status:** not a feature

**Hook:** An AI builds my roadmap without me.

**Script:**

1. A script starts Claude Code with nobody watching. It takes one item from my roadmap, writes the code, runs the tests, asks a second AI to review it, commits, and writes a report. Then the next one starts.
2. The rules matter more than the prompt. It isn't allowed to deploy, spend money, read secrets or touch production. Commits go through a script that refuses every branch except its own.
3. Some things still need me: a browser, real accounts, real money, legal text. That list keeps growing, and right now the slow part is me.

**On-screen text:** 1 item per run · no deploys · no spending · no production

**Show:** terminal: `npx tsx scripts/autopilot/guard.ts preflight`, then `git log --oneline -20`. Then the Track D part of `docs/roadmap.md` with its ticked boxes, cropped: other parts name unfinished security work.

**Caption:** My roadmap gets built by an AI that runs without me. One item at a time: code, tests, a second AI as reviewer, a report. It isn't allowed to deploy, spend money or touch production. The slow part is now me.

### 3. What the autopilot caught

**Covers:** Day 66b3, Day 67 · **Tester status:** fixes, no switch

**Hook:** The autopilot found bugs I'd missed.

**Script:**

1. First, my server logs. When saving a draft failed, the database error carried the draft's text with it. So someone's unposted words could end up in a log. Nothing looked broken.
2. Second, billing. Two payment events arriving together could leave an account on the wrong plan, like Pro after cancelling. Now the plan is worked out from the stored subscriptions, one event at a time.
3. It makes mistakes too. Its reviewer, a second AI, has sent work back several times. And neither has opened the app in a browser. That's my part.

**On-screen text:** Draft text in the logs. Wrong plan after cancelling. Both fixed before launch.

**Show:** terminal: `npx tsx scripts/autopilot/guard.ts test-file tests/day66b3.test.ts`, then the same with `tests/day67.test.ts`.

**Caption:** Two bugs my autopilot caught before launch: draft text could end up in server logs, and two payment events at once could leave you on the wrong plan. Nothing is on sale yet, which is the right time to find that.

### 4. Why Lead Scout is off

**Covers:** Day 66b1 · **Tester status:** off, and must stay off

**Hook:** I switched off a feature I'd finished.

**Script:**

1. It's called Lead Scout. It reads posts and looks for people who might want to buy what you sell. It's built.
2. But X has rules against profiling individual people. Does scoring a stranger as a possible customer count as that? I don't know, and I'm not the one who gets to decide.
3. So in the version testers get, it's off. The page, the CRM behind it, and every side door: scans, automations, daily suggestions. If X says it's allowed, I'll turn it on. Until then I won't advertise it.

**On-screen text:** Built. Not sure it's allowed. Off.

**Show:** `active`, `/dashboard`: the menu without Lead Scout or CRM. Then `/leads`, which says the page doesn't exist.

**Caption:** I finished a feature that finds possible customers on X, then switched it off in the version testers get. I'm not sure X's rules on profiling people allow it. "Probably fine" isn't good enough when it's other people's posts.

---

## Getting ready for testers

### 5. Step one was broken

**Covers:** Day 66 · **Tester status:** fixes, no switch

**Hook:** New users couldn't get past step one.

**Script:**

1. Before inviting anyone, Scout went through a full check in the browser. New account, onboarding, first scan, first reply, with simulated services behind it.
2. The first onboarding step just says welcome. A new account couldn't get past it. Not a slow page, not a typo. The very first step was closed, and it would have stopped the whole beta.
3. The same check found pages running off the side of a phone. All fixed. The lesson is dull but useful: try the path of a new person, with an empty account, on a small screen.

**On-screen text:** Step 1 of onboarding: broken. Found before the first invitation.

**Show:** `new`, `/onboarding?step=welcome` at phone width (375px), then `/onboarding?step=scan`, the last step.

**Caption:** The first screen of my onboarding didn't let new users through. It would have ended the beta before it began. Found by doing the boring thing: a new account, an empty app, a phone-sized screen.

### 6. Who pays for a failed call

**Covers:** Day 66b2 · **Tester status:** no switch

**Hook:** Did that failed AI call cost money?

**Script:**

1. Every Scout account has a monthly spending limit. Before each AI call, Scout sets aside the most it could cost. When the call fails, does that money go back?
2. If the request never got there, or OpenAI refused it, yes. If it timed out halfway, nobody knows. The work may have been done, and billed.
3. So when it's unclear, the money stays set aside. That's strict. A long outage could use up a tester's month for nothing. But the limit holds, and I'd rather explain that than a surprise bill.

**On-screen text:** Refused → released. Timed out → kept.

**Show:** `lib/ai/outcome.ts` in the editor, then terminal: `npx tsx scripts/autopilot/guard.ts test-file tests/day66b2.test.ts`.

**Caption:** When an AI call times out, you often can't tell whether you were billed. Scout assumes you were. That's strict, but it means a spending limit is a real limit.

### 7. Text you didn't save

**Covers:** Day 66b3 · **Tester status:** no switch

**Hook:** You press save. You've been signed out.

**Script:**

1. You were halfway through rewriting a reply. Until this change, that text could be lost.
2. Now Scout keeps what you type in your own browser until it's saved. Come back and it asks: restore it, or discard it? It never puts old text back by itself, and it won't write over something newer.
3. That copy never leaves your browser. It goes away once you save, or after seven days. One catch: signing out doesn't delete it. So testers will be told not to use a shared computer.

**On-screen text:** Restore them / Discard. Kept in your browser only.

**Show:** `active`, `/studio`: open "Setup screens", go offline in DevTools, edit, go online, reload, press "Restore them".

**Caption:** Small thing, big relief: if your session ends while you're writing in Scout, your text is still there when you come back. It's kept only in your own browser. Scout isn't launched yet, but this had to work first.

### 8. Locked out of checkout

**Covers:** Day 67 · **Tester status:** nothing is on sale

**Hook:** Invitation over? You couldn't pay either.

**Script:**

1. Nothing in Scout is on sale yet. I'm fixing billing early, because those bugs hurt the people who trusted you.
2. Take a tester whose free invitation has ended. The app closes, which is fair. But the way to checkout closed too. Someone ready to pay, and no door.
3. In the new version they can pay and keep the same account. And the cancel text says what really happens next, instead of always promising a free plan. So far that's only been tested against a simulated payment provider. A sandbox purchase comes next.

**On-screen text:** Access ended ≠ checkout closed. Nothing on sale yet.

**Show:** `expired`: `/dashboard` sends you to `/no-access`, then open `/pricing`. Don't press the delete button.

**Caption:** Found in my billing code: once a free invitation ended, the way to checkout closed as well. Nothing is on sale yet, so nobody ran into it. Billing is worth testing before there's anyone to bill.

### 9. An empty app

**Covers:** Day 68 · **Tester status:** on

**Hook:** A new app shows you nothing.

**Script:**

1. Before the first scan, Scout really is empty. That's a bad moment to ask someone to believe in it.
2. So a new account gets a short list: Scout Brain, accounts, first scan, first approved reply. And a sample mission, to show what you're working towards. Every item says Sample, and it tells you the people and posts are invented.
3. Empty pages now say why they're empty, too. No scan yet, the scan failed, or nothing was good enough. Before, a failed scan could look like a quiet day on X. That was simply wrong.

**On-screen text:** Sample. Invented people, labelled as invented.

**Show:** `new`, `/dashboard`: the first-steps list, then the sample mission with its label. Then `/opportunities`, empty.

**Caption:** Empty screens lie easily. In Scout, a failed scan used to look like "no new posts". Now it says what happened. New accounts also see a sample, clearly marked as one. Not launched yet, testers first.

---

## The daily loop

### 10. The draft check

**Covers:** Day 69 · **Tester status:** on (the optional AI check is off)

**Hook:** This draft sounds like a robot.

**Script:**

1. Unlock seamless growth. 87 percent of founders. It's a game-changer. This is a bad example, made for the demo, and Scout's draft check flags it.
2. The check is plain rules, no AI. Too long for X. Phrases that sound like AI. The same sentence twice. And claims, like a number or a personal story that isn't in your profile or your posts.
3. Only length stops you approving on Home. The rest are notes, because rules get things wrong. It won't catch everything either. You still read each draft before you post it.

**On-screen text:** "Sounds like AI: … Say it your way." Demo data

**Show:** `active`, `/studio`: open "Draft with quality notes". Then `/dashboard`, the post that's too long to approve.

**Caption:** Scout drafts replies with AI, then checks them with plain rules: AI phrases, repeated lines, numbers you never gave it. It warns, you decide. It misses things, so read before you post. In testing, not launched.

### 11. Learning from edits

**Covers:** Day 70 · **Tester status:** off until tested with the real model

**Hook:** Your edits say more than your settings.

**Script:**

1. Say you take the long dashes out of a draft. Then again, and again. That's a habit, and a writing tool should notice.
2. The new version can learn from what you change, what you approve untouched, and what you decline for the wrong tone. What it notes down is only the habit's name, with no text from the draft.
3. This new part is switched off. It passed a test with eleven made-up users, but those examples were written alongside the rules, so that proves little. First I want to see it with the real model.

**On-screen text:** What it learned: removed_em_dash. No draft text in that note.

**Careful:** this is only about the learning note. Scout does store your drafts and replies, so don't say it doesn't.

**Show:** terminal: `npx tsx scripts/autopilot/guard.ts test-file tests/day70.test.ts`. Then `lib/inbox/style.ts`, the list of names.

**Caption:** If you delete the same thing from every draft, the tool should stop writing it. Built that for Scout: what it learns is noted as a habit's name, with no text in it. Still off: it hasn't been tried with the real model.

### 12. Faster decisions

**Covers:** Day 71 · **Tester status:** on

**Hook:** One key to approve, one to undo.

**Script:**

1. If going through your drafts is slow, you stop doing it. So Home gets keyboard shortcuts. J and K move, E edits, A approves, D declines, U undoes.
2. They work only when a card is selected, and never while you type. No shortcut starts a paid AI call. You can also select several drafts and approve them together.
3. Undo works for ten minutes. And no key posts to X. After you approve a reply, a button opens X with your text in it. You read it once more, and you press post.

**On-screen text:** J K move · E edit · A approve · D decline · U undo. Demo data

**Show:** `active`, `/dashboard`: "Keyboard shortcuts", then J, K, X on both replies, approve together, undo. If X opens, close it without posting.

**Caption:** Scout's inbox gets shortcuts: approve with A, decline with D, change your mind with U for ten minutes. There's no key for posting. That happens on X, by you. Not launched yet.

### 13. The cheaper model

**Covers:** Day 72 · **Tester status:** the smaller model is off, the lookup cache is on

**Hook:** The cheap AI missed most good posts.

**Script:**

1. Scoring posts is Scout's largest AI cost. The tempting fix is a smaller model, so I looked at what we'd measured on 160 posts.
2. Compared with posts a person had rated, the main model found 67 percent of the good ones. The small model found 16. It cost over ten times less in that test, and missed most of what you came for.
3. It's a small sample, but the gap is wide enough to decide. Scoring stays on the main model. Savings come from duller places, like not looking up one account twice.

**On-screen text:** Good posts found: 67% vs 16%. 160 posts scored, 67 rated by a person.

**Show:** `docs/cost-model.md`, the table in section 5.

**Caption:** Tried a cheaper AI model for scoring posts. Over 10x cheaper in our test, and it found 16% of the good posts instead of 67%. Small sample (67 posts rated by a person), but a clear enough answer.

### 14. A dash, not a zero

**Covers:** Day 73 · **Tester status:** on

**Hook:** A dash is more honest than zero.

**Script:**

1. Scout gets a weekly review. What you approved, which replies you opened on X or copied, and how your posts did. The hard part was the missing numbers.
2. If X didn't report a number, Scout doesn't know it. A zero would say nobody cared. So unknown is a dash. And opening a reply isn't counted as posting it, because Scout can't see if you did.
3. Then it suggests one or two things for next week, from fixed rules, with no AI. What you see here is demo data, not anyone's results.

**On-screen text:** — means "we don't know". 0 means zero. Demo data

**Show:** `active`, `/review`: last week, then this week. The demo account probably has every number, so put the dash in the on-screen text. Say or show that the numbers are invented.

**Caption:** In Scout's weekly review, a number X didn't report shows as a dash, not a zero. Zero says "nobody cared". A dash says "we don't know". Those are different things. Demo data, not launched yet.

### 15. Did they come back?

**Covers:** Day 74 · **Tester status:** internal page, testers don't see it

**Hook:** Signups won't tell me if Scout works.

**Script:**

1. A signup means someone was curious. I care about two other things. Did they get something useful, and did they come back?
2. One internal page answers that. Who returned one, three and seven days after joining, and at which step people stopped. Useful means they saved a conversation, or approved, copied or opened a reply.
3. No emails, no handles, no text. And no percentages below ten people, because one of two isn't fifty percent. It's one person. The testers you see here are invented. The real ones come next.

**On-screen text:** Day 1 · Day 3 · Day 7. Demo data

**Show:** `internal`, `/dev/runs`, the "Private beta" part.

**Caption:** Before inviting anyone to Scout, I decided what "it works" means: people get one useful conversation, and they come back on day 1, 3 and 7. No testers yet, so no numbers to show you yet.

### 16. The headline

**Covers:** Day 75 · **Tester status:** new pages, no switch

**Hook:** My headline promised too much.

**Script:**

1. It says: every morning, the X conversations worth joining, with replies already written in your voice. I liked it. Then it was checked against what the product does.
2. In the beta, a reply is written when you ask for it, not before. And automatic scans count from the moment you turn them on. There's no setting for morning.
3. So the line below it now explains that, and the FAQ covers both. And the headline is changing: the X conversations worth joining, with replies in your voice one tap away. It's a smaller promise, and a true one.

**On-screen text:** "already written" → "one tap away"

**Show:** the old headline as on-screen text. Then `/` on the demo server, signed out: the headline and the line under it, and the FAQ question "Are the replies already written when I open Scout?"

**Caption:** I checked my landing page against my own product. The headline said replies are "already written". In the beta they're written when you ask. So the headline changes. Read your own homepage like a stranger would.

---

## Under the hood

### 17. Someone else's ID

**Covers:** Day 76 · **Tester status:** no switch

**Hold back:** don't mention sign-in links, redirects, security headers or the new limits per person until they're deployed. The redirect fix is also only partly applied (AP5 in the owner decisions).

**Hook:** What if you ask for someone else's draft?

**Script:**

1. Many buttons in a web app call the server. So what happens when the wrong person calls it? Signed out, access removed, or signed in but using somebody else's ID.
2. A test now tries that on every server action in Scout. It checks that no one else's data comes back or changes. Add an action without listing it there, and the tests fail.
3. None of them gave away another person's data. It isn't a professional audit, and it doesn't prove there's nothing left to find. It's the least I owe people before they sign up.

**On-screen text:** Signed out. Access removed. Someone else's ID. Refused.

**Show:** you talking, with the on-screen text. If you want a terminal: only the final totals of `npx tsx scripts/autopilot/guard.ts test-file tests/day76.test.ts`. Its test names and the file itself mention what's held back above.

**Caption:** A test now calls every server action in Scout as the wrong person: signed out, access removed, or with someone else's ID. No one else's data came back. Not an audit, but the least I owe people before a beta.

### 18. Not on Instagram

**Covers:** Day 77, P1 · **Tester status:** off. Day 77 also prepared sign-up without an invitation; that's left out here because it stays closed until the public launch

**Hook:** Should Scout do Instagram? Not now.

**Script:**

1. It looks like the obvious next step, so I had it researched first.
2. As far as we can tell, an app can't comment on other people's posts there. You'd copy the reply, find the post, and paste it yourself. Scout would also see much less than on X. I still have to check that against Meta's own pages.
3. So I'm not building it. There's a button ready for the site that counts interest, and it says plainly that no Instagram version is being made. It's off too. First, X has to be worth it.

**On-screen text:** Researched: yes. Building it: no.

**Show:** the demo server with `--flags public`, signed out, `/`: only the question "Would you use Scout for Instagram?". Keep the rest of the page out of the frame: in this mode it says "Start for free", as if Scout were open.

**Caption:** Looked into Scout for Instagram and decided not to build it now. As far as we can tell, apps can't comment on other people's posts there. A no on paper is cheaper than a no in code.

### 19. Three tools, all off

**Covers:** Day 78, P2, P3 · **Tester status:** off

**Hook:** Three new AI tools, all switched off.

**Script:**

1. They live in Content Studio. One suggests opening lines for a topic. One turns something you wrote into posts or a thread. One writes a short video script, scene by scene.
2. They have tests, but the tests use made-up AI answers. That shows the code works. It says nothing about whether the writing is any good.
3. Finding out takes real calls and a budget, and that hasn't happened yet. So the first testers won't see them. Finished code isn't a finished feature. If I can't tell you the writing is good, it stays off.

**On-screen text:** Code: done. Quality: unknown. Status: off.

**Show:** `active`, with `npx tsx scripts/qa/dev.ts --flags panels`, `/studio`: the three panels. Don't click their buttons.

**Caption:** Three AI writing tools are built into Scout, and testers won't get any of them yet. The tests prove the code runs. They don't prove the writing is good. Different question, needs real checks first.

### 20. No agent team

**Covers:** P4 · **Tester status:** a document, nothing built

**Hook:** I'm not building a team of agents.

**Script:**

1. It sounds great. One AI researches, one writes, one criticises, and they talk until it's done. So first I had the cost worked out.
2. One draft costs about 1.4 cents. A free-running team would be around 34 cents a run, and that's a guess. On the Starter plan's writing budget, that's two runs a month instead of about 57 drafts.
3. Scout already has a plan, roles and a next step, in plain code that costs nothing to run. If drafts turn out to need a second pass, I'd add one, with a limit.

**On-screen text:** 1 draft: ~$0.014. Agent team: ~$0.34 (assumed, not measured)

**Show:** `docs/research/multi-agent.md`, the cost table.

**Caption:** Did the maths on an AI agent team for Scout: roughly 34 cents a run (a guess) against 1.4 cents for one draft. Same monthly budget: 2 runs or about 57 drafts. Staying with plain code.

### 21. The leftovers

**Covers:** Day 79 · **Tester status:** fixes, mostly no switch

**Hook:** Every report ends with what's still wrong.

**Script:**

1. When the autopilot finishes something, it writes a report. One section is always risks and limits: what it didn't fix, and what it couldn't test.
2. Those lists grow. So one round of work was only that. Take each leftover, then fix it or write down why not. Nineteen are fixed, one of them earlier. Sixteen were skipped, each with a reason.
3. One example. You write "the 37 percent drop surprised me", and Scout warns you about an unsupported number. But it was the other person's number. Small, and just what a tester would notice.

**On-screen text:** 19 fixed · 16 skipped, each with a reason

**Show:** `docs/reports/day-79.md`, only the two tables. Then terminal: `git show --stat --oneline 3dc3a42`.

**Caption:** Every piece of work on Scout ends with a list of what's still wrong. So one round went only through those lists: 19 are fixed, 16 skipped with a written reason. Not exciting, and probably what testers will notice most.

### 22. Tests at midnight

**Covers:** Day 80 · **Tester status:** tests only

**Hook:** My tests think it's New Year.

**Script:**

1. Some tests pass by luck. The time of day is right, or the database happens to return rows in a friendly order.
2. So the whole suite ran in bad conditions on purpose. Rows in reverse. The clock at twenty past midnight on New Year's Day. Then the night the clocks go back.
3. One test failed on row order, and reading the code turned up a few more weak spots. After the fixes, 1,235 tests passed three times in a row. There may still be flaky ones. But I can take a red test more seriously.

**On-screen text:** 00:20, 1 January. Rows reversed. 1,235 tests.

**Show:** terminal: only the final totals of `npm test`, not the names scrolling past. The number is higher now (1,279 on Day 86); say "1,235 at the time" or use yours.

**Caption:** Ran my whole test suite as if it were 00:20 on New Year's Day, with database rows in reverse order. One test had been passing by luck. Better to learn that now than at midnight on New Year's.

### 23. 29 switches

**Covers:** Day 81, Day 82 · **Tester status:** documents and a test

**Hook:** My app has 29 switches.

**Script:**

1. Most new features in Scout sit behind a switch, and every switch starts off. That's safe. It also means nobody remembers what they all do.
2. So there's one table. What each switch does, whether a click costs money, and whether the first testers should have it. Add a switch without writing it down, and a test fails.
3. Decisions got the same treatment. Every question waiting for me is in one document, with a suggested answer and what happens if I say nothing. The code moves quickly. The checks only I can do take longer.

**On-screen text:** 29 switches. All off by default. One table.

**Show:** `docs/flags.md`, only the table in section 1, then terminal: `npx tsx scripts/autopilot/guard.ts test-file tests/day81.test.ts`. Not the owner decisions document.

**Caption:** Scout has 29 feature switches, all off by default. Each one is in a table: what it does, whether a click costs money, whether testers get it. Forget to add one and a test fails. Best documentation is the kind that nags.

### 24. Nobody here is real

**Covers:** Day 83, Day 84 · **Tester status:** demo data and texts for testers

**Hook:** Nobody in this demo is real.

**Script:**

1. To look at Scout properly I need an account with some history. And I won't pretend to have customers.
2. So a script makes one up. Nora, an invented founder, with two weeks of invented scans, replies and drafts. The handles are longer than X allows, so they can't belong to anyone. It refuses every database except one on my own machine.
3. There's a kit for real testers too. An invitation, a ten-minute guide, and a page on what Scout doesn't do. I'd rather you read the limits before you start.

**On-screen text:** Demo data. Invented people. Invented posts.

**Show:** terminal: `npx tsx scripts/qa/seed-demo.ts --reset`, then `npx tsx scripts/qa/seed-demo.ts --user-id <id>` with the id blurred. Then `active`, `/dashboard`.

**Caption:** Every person in my Scout demos is invented. Their handles are too long to exist on X, on purpose. When there are real users, I'll say so. Until then: made-up data, clearly labelled.

### 25. Without a mouse

**Covers:** Day 85 · **Tester status:** no switch

**Hook:** Can you use this without a mouse?

**Script:**

1. I had Scout's main screens checked for accessibility. Some grey text was too faint. The keyboard outline was hard to see. On a phone, the closed menu could still take the focus.
2. The worst one was in the fix itself. After you removed a post, focus moved to a button that starts a paid AI edit. One more Enter, and it ran. Review caught that.
3. All fixed, and a test now checks text contrast. But this was done by reading code. Nobody has tried a screen reader yet. So I won't call Scout accessible yet, just better.

**On-screen text:** Tab. Tab. Enter. Where are you now?

**Show:** `active`, `/dashboard`: no mouse, press Tab, "Skip to content" appears, then move through the cards.

**Caption:** Put the mouse away and try your own app. The first keyboard fix for Scout would have let one extra Enter start a paid AI edit. Caught in review. Still untested with a real screen reader.

### 26. 1.4 megabytes

**Covers:** Day 86 · **Tester status:** no switch

**Hook:** My home page loaded a sign-in library.

**Script:**

1. That's a page where nobody signs in. It loaded about 1.4 megabytes of JavaScript, and most of that was for signing in.
2. In the new version it goes from 1,393 kilobytes to 508. That's before compression, so the real download is smaller, and I haven't measured it. Inside the app the library still loads, just later.
3. One database query had the same problem. To work out one person's average cost, it read everyone's. On my test data that was 7,200 rows. Now it reads 600, and the answer is the same.

**On-screen text:** 1,393 KB → 508 KB (uncompressed). 7,200 rows → 600.

**Show:** only the two tables in `docs/reports/day-86.md` (don't scroll to the end), then `/` on the demo server.

**Caption:** My home page shipped 1,393 KB of JavaScript, mostly a sign-in library, on a page where nobody signs in. The new version: 508 KB, both before compression. Check what your landing page loads.
