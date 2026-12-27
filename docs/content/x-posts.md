# X post bank and beta thread

20 standalone posts, one thread for the day the private beta opens, and replies for people who ask to join. Written on Day 88 from the code, `docs/flags.md` and `docs/beta/`.

Every post is a draft in your voice. Change anything you wouldn't say.

## Before you post

**What must stay true**

- Scout hasn't launched and the work described here isn't deployed. Each post that names Scout says you're building it. Keep that part, also when you shorten a post. Posts 2, 11, 17 and 18 also say "not launched yet": cut that once the beta opens. Until then, put "Not launched yet" in your profile or pinned post too, because people see single posts without the others.
- No user numbers, revenue, results or quotes from people. There are none.
- The posts describe what Scout is built to do. Don't add "it works great" or "it saves me an hour": nobody has measured that.
- Don't mention sign-in, redirects or other security fixes until they're deployed (see `episodes.md`).
- The code from Day 66b on was written by Claude Code. The posts say "I'm building", which is true. Don't change that to "I coded this".
- **Post them by hand.** Nothing here is meant for an automatic poster, and the same goes for the replies at the end.

**Screenshots:** only demo accounts, with "Demo data" visible, following "What to film" and "Never film" in `episodes.md`. The demo replies weren't written by Scout's AI.

**Under each post** is what it rests on: the screen, the file in the code, and the switch. "No switch" means it's part of the version testers get. A named switch is recommended on for testers in `docs/flags.md`; if you leave it off, skip the post.

**Order:** 1 first, then mix. Posts 1 to 6 are about finding conversations, 7 to 9 about your voice, 10 to 14 about control, 15 to 20 about the rest. Posts 10, 12 and 18 share a subject with episodes 12, 10 and 6: leave a few days between them.

**Length:** every post is under 280 characters.

---

## 20 posts

### 1. Finding, not replying

> Replying on X isn't the hard part. Finding where to reply is.
>
> The posts you could add something to are spread over dozens of accounts, and most of the feed isn't for you.
>
> I'm building Scout to do the finding. It drafts a reply too. You edit it and post it.

**Rests on:** Opportunities and Home · `services/opportunities/` · no switch

### 2. A reason for every pick

> A list of posts to reply to is no use without a reason.
>
> So Scout, the tool I'm building, has to say why each one fits you: your topic, what you know, who's in the conversation.
>
> If the reason is wrong, you skip the post and move on. Not launched yet.

**Rests on:** "Why you should join" on every opportunity · `lib/ai/schemas/opportunity.ts` · no switch

### 3. Popular isn't a reason

> A big post isn't automatically worth your reply.
>
> In Scout, which I'm building, the AI that scores posts is told that popularity earns nothing by itself.
>
> What counts: your topics, your goals, what you know, how fresh the post is, and whether you'd add anything new.

**Rests on:** the score on every opportunity · `services/opportunities/scoreOpportunity.ts`, `score.ts` · no switch

### 4. Three days late

> A good reply three days late is a diary entry.
>
> In Scout, the tool I'm building, a post gets full points for freshness for two hours. Then they drop, down to zero after three days.
>
> So a decent match from this morning can beat a better one from Tuesday.

**Rests on:** the order in Opportunities, "Fresh" and "Aging" labels · `services/opportunities/score.ts`, `lib/opportunities/radar.ts` · no switch. Don't post it on a Tuesday or a Wednesday

### 5. Nothing today

> "Nothing worth replying to today" is a fair answer.
>
> Scout, which I'm building, says so when no post scores high enough. It doesn't fill the list with weak matches to look busy.
>
> Want more anyway? You can lower the bar in settings.

**Rests on:** "No strong opportunities right now." · `lib/opportunities/feedEmpty.ts`, `lib/scout/sensitivity.ts` · no switch

### 6. Three at a time

> The home page of the tool I'm building shows three conversations at a time. Not thirty.
>
> Three you answer are worth more than thirty you feel guilty about.
>
> The rest are on another page, if you want them. It's called Scout, and it's for replying on X.

**Rests on:** Home · `INBOX_CAPS` in `lib/inbox/types.ts` · no switch. Home can also show other cards, such as a draft post or a reminder

### 7. Two drafts

> One AI draft makes you say yes or no. Two make you choose.
>
> In Scout, which I'm building, you can pick two styles first, like "stronger take" and "question", and get a draft in each.
>
> Then you take the better one and change it until it's yours.

**Rests on:** "Pick 2 styles" in Opportunities · `lib/replies/styles.ts` · no switch. Home writes one draft, which is why it says "can"

### 8. Learned from what?

> If a tool says it writes in your voice, ask what it learned your voice from.
>
> Scout, which I'm building, uses your past posts. Too few of those? You write three short replies during setup and it starts there.
>
> Three replies is a rough start. You'll edit more at first.

**Rests on:** onboarding, "Learn from my posts" and "Start from scratch" · `components/onboarding/VoiceCalibration.tsx` · no switch

### 9. What it thinks of you

> If an AI keeps a profile of you, you should be able to read it.
>
> Scout, the tool I'm building, shows you what it wrote about your tone, topics and audience.
>
> Remove a topic that's wrong, and Scout keeps that edit when it reads your posts again.

**Rests on:** Scout Brain in Settings · `components/ScoutBrainPanel.tsx`, `editableBrainLists` in `lib/ai/schemas/scoutBrain.ts` · no switch. Edits match the exact name: the same subject can come back under another one. Opinions and expertise can be read but not removed one by one, so don't add them to the list

### 10. You press post

> Scout, the tool I'm building, doesn't post replies for you. That's on purpose.
>
> It writes a draft and you edit it. A button opens X with your text in it, and you press post there.
>
> If a reply has your name on it, you should have read it first.

**Rests on:** "Reply on X" and "Open reply on X" · `lib/replies/xIntent.ts` · no switch. Keep the word "replies": publishing your own posts from Scout exists in the code, switched off

### 11. Unconfirmed

> My tool opens X with your reply in it. Did you post it? It can't see that.
>
> So Scout, which I'm building, says "unconfirmed" until you mark it as posted.
>
> Counting it as done would look better. It would also be a guess.
>
> (Not launched yet.)

**Rests on:** Activity · `app/activity/page.tsx` · no switch

### 12. Words I'd cut

> Words I'd cut from most AI replies: delve, leverage, seamless, game-changer.
>
> Scout, which I'm building, checks its own drafts for them. Plain rules, no AI. It points at the word, and you say it your way.
>
> It won't catch everything. You still read the draft.

**Rests on:** the notes under a draft, "Sounds like AI" · `lib/quality/checks.ts` · `CONTENT_QUALITY_GATE_ENABLED`

### 13. A number you never had

> The worst thing an AI draft can hand you is a number you never had.
>
> "We grew 40%." Did you?
>
> Scout, which I'm building, checks numbers about you against your profile and posts, and flags the ones it can't find. It can miss some, and only you know what's true.

**Rests on:** the notes under a draft, "isn't in your profile or posts" · `lib/quality/checks.ts` · `CONTENT_QUALITY_GATE_ENABLED`

### 14. Say it once

> You shouldn't have to correct a writing tool twice.
>
> In Scout, which I'm building, you say what to change, like "shorter", and tick "Always do this". It becomes a rule for every reply after that.
>
> Your own rules rank above anything Scout picked up by itself.

**Rests on:** Regenerate in Opportunities, "Always do this" · `components/opportunities/ReplyDrafts.tsx`, `services/replies/generateReply.ts` · no switch. The rule is an instruction to the AI, so don't promise that it's never broken

### 15. One "no" isn't a pattern

> You dismiss one post about crypto. Does that mean you never want crypto? No.
>
> In Scout, which I'm building, one "not relevant" changes nothing. Keep saying it about the same topic, and that topic ranks lower on your home page.
>
> You can see what it learned, and remove it.

**Rests on:** the reasons after Dismiss on Home, learned preferences in Settings · `lib/inbox/learning.ts` · no switch. If someone asks: two recent answers about one topic are enough, and what you remove is never learned again. This isn't the newer style learning, which is off for testers (`STYLE_LEARNING_ENABLED`)

### 16. People you don't follow

> Your next good conversation may be with someone you don't follow.
>
> Scout, the tool I'm building, also searches X for topics you choose. You give it words to look for and words to leave out, like "giveaway".
>
> What it finds is scored like everything else.

**Rests on:** Discovery · `lib/discovery/query.ts` · no switch. Testers can have 3 active topics

### 17. Not a notification

> The tool I'm building doesn't ping you when someone posts.
>
> Scout reads the accounts and topics you chose once or twice a day, if you turn that on, or when you press a button.
>
> Slower than a notification. But you decide when to look at X. Not launched yet.

**Rests on:** Automatic Scout in Settings, Run Scout · `autoScan` in `lib/billing/plans.ts` · no switch. "Once or twice" is the Starter plan. Scout can send alerts to Slack if someone connects it, so don't widen the first line to "never notifies you"

### 18. At the limit

> A question for any AI tool: what happens when I hit the limit?
>
> In Scout, which I'm building, it stops and says so. No extra charge.
>
> Every AI call costs me real money, so every account has a fixed monthly allowance. Not launched yet, but that part is decided.

**Rests on:** the plan's usage in Settings · `lib/billing/plans.ts`, `services/billing/budget.ts` · no switch

### 19. A gap, not a story

> I'd rather get a draft with a hole in it than one with a made-up story.
>
> In Scout, which I'm building, the AI is told to leave a gap, like [your example], when a post needs something only you know.
>
> You fill it in or cut it. Check anyway: AI doesn't always listen.

**Rests on:** Content Studio · the writing rules in `services/content/studio.ts` · no switch. `[your example]` is part of the post, not something to fill in

### 20. The best time to post

> The best time to post, according to whom?
>
> Scout, the tool I'm building, looks only at your own posts. With fewer than 30 that have view counts, it says there isn't enough data.
>
> With more, it may find a pattern, and calls it "worth testing, not a rule".

**Rests on:** Growth · `postingTimes` in `lib/growth/analyze.ts` · no switch. Only original posts count, not replies, and only in the period picked on the page (30 days at first). It also needs two times of day with at least 6 posts each

---

## Thread: the private beta opens

**Don't post it before all of this is true:**

1. The new version is deployed (G2), the legal pages are finished (G1), and you've tried a tester's first sign-in (BP4 in `docs/owner-decisions.md`).
2. The first testers you invited yourself (G4) got through setup. This thread is for the next few.
3. You sent a test request through the form on the live site and saw it on `/dev/runs`.
4. You have room for more people: each tester can cost up to $4 a month.
5. The switches are as recommended in `docs/flags.md`, sections 1 to 3.

**Check these lines on the day**

| Post | Check |
|---|---|
| 1 | "small": still true? |
| 6 | The Starter plan and its limits haven't changed (`docs/beta/known-limitations.md` has the same numbers) |
| 7 | "nobody to quote yet": true only while no tester has said something you may quote. Otherwise cut the first paragraph; don't put in a quote without their permission |
| 8 | Replace `[SIGNUP LINK]` with the address of the request form: your site's address with `/#request-access` at the end |

**1/8**

> I'm opening a small private beta of Scout.
>
> It finds the X conversations worth joining. Tap one, and it drafts a reply in your voice. You edit it and post it yourself.
>
> What it does, what it doesn't, and how to ask for a spot:

**2/8**

> The problem: you know replying on X is worth doing. Then you open the app, scroll past forty things that aren't for you, and close it.
>
> The good conversations were there. You just didn't find them, or found them two days late.

**3/8**

> How it works:
>
> 1. Tell Scout what you do. Pick accounts and topics.
> 2. It reads their new posts and shortlists the ones that fit you, with a reason.
> 3. Tap one. It drafts a reply.
> 4. Edit it, and post it on X.

**4/8**

> The drafts start from your own posts and answers. You can read what Scout thinks your tone, topics and audience are, and correct them.
>
> They're still AI drafts. Some will be flat and some will be wrong. Read each one before you post it.

**5/8**

> What it doesn't do:
>
> - post, like or follow for you
> - ask for your X password
> - promise you followers
> - work anywhere except X
>
> Some features are switched off in the beta. Testers get a list of the main ones before they start.

**6/8**

> It's free, with no card. An invitation includes the Starter plan until the date it ends.
>
> There's a monthly limit: roughly 140 posts scored and 28 rounds of reply drafts. When it's used up, Scout waits. You're not charged for reaching it.

**7/8**

> No testimonials here. There's nobody to quote yet.
>
> That's what this round is for. I want to hear what's bad about it: the wrong conversations, the wrong tone, the screen where you got lost.

**8/8**

> Best fit: you already reply on X for your work, and want to do it more regularly.
>
> Ask for a spot here: [SIGNUP LINK]
>
> I read every request myself and let people in a few at a time, so I can't promise a spot or a date.

---

## When people ask to join

Send these by hand. Never ask for an email address in a public reply. `[NAME]` is the person's name, `[SIGNUP LINK]` the same link as in the thread. Keep names and answers out of this repository.

**Public reply, once the beta is open**

> Thanks! You can ask for a spot here: [SIGNUP LINK]
>
> I read the requests myself and let people in a few at a time. If one opens up for you, you'll get an email.

**Public reply, before it's open**

> Thanks! It isn't open yet. I'll post here when it is, with a link to ask for a spot.

**DM, if they write to you first**

> Hey [NAME], thanks for asking. The form is here: [SIGNUP LINK]. Only the email is required, but tell me what you'd use Scout for. That's what I look at first.
>
> It's an early beta: free, no card, and some things will break. Scout drafts replies and you post them yourself.

**DM, when there's no room**

> Hey [NAME], I've got your request. I'm keeping this round small so I can actually help everyone in it, and it's full right now. If a spot opens up, I'll email you. You don't need to do anything.

When you do have a spot for someone, use `docs/beta/invitation.md`: it has the invitation, what to know before starting, and what you can see about their use.

---

## If a switch changes

| Change | What to do |
|---|---|
| `CONTENT_QUALITY_GATE_ENABLED` stays off | Skip posts 12 and 13 |
| `INBOX_AUTO_PREPARE_ENABLED` goes on | Replies can then be written before a tap: check the thread, posts 1 and 3 |
| `X_PUBLISHING_ENABLED` goes on | Check post 10 and the thread, post 5 |
| `NEXT_PUBLIC_REGISTRATION_OPEN` goes on (public launch) | Don't use the thread or the replies above: they're about invitations |
| The Starter plan changes | Check post 17 and the thread, post 6 |
