# Founder FAQ

Answers to what people will ask in replies and DMs. Written on Day 89 from the code, `docs/flags.md`, the legal pages and `docs/beta/`.

Every answer is a draft in your voice. Change anything you wouldn't say, but not the facts.

## Before you use it

- **Scout isn't open yet.** The answers describe the version testers will get. Until the beta opens, begin your first answer to someone with: "It isn't open yet, but here's how it will work:"
- **The short answer** is for a public reply and is under 280 characters. **More** is for a DM, or for when they ask again.
- **Send them by hand.** Never ask for an email address, or anything about someone's account, in a public reply.
- **No numbers about users, results or time saved.** There are none.
- **Security:** say only what question 21 says. Nothing about sign-in, redirects or fixes that aren't deployed (see `episodes.md`).
- **If you don't know, say so.** "I'll check and get back to you" is better than a guess, most of all about X's rules, privacy and money.

**These need something from you first**

| Question | What's missing |
|---|---|
| 6 | The founding price (C6 in `docs/owner-decisions.md`). Until then use only the first version |
| 11 | Read X's current automation rules and developer policy yourself. They weren't checked online for this document |
| 16 | Whether X can tell Scout about deleted posts (AP10) |
| 17, 18 | What your OpenAI account says about keeping and training on data (A11), and the missing sentence in the Privacy Policy (A15) |
| 20 | How long backups are kept (A9) |
| Any link to `/privacy` or `/terms` | The pages still have empty brackets (Day 66c). Don't send people there before they're finished |

**Under each answer** is what it rests on. Placeholders in brackets: `[SIGNUP LINK]`, `[SCOUT URL]`, `[FOUNDING PRICE]`, `[CONTACT]`.

---

## What it is

### 1. What does Scout do?

> It finds the X conversations worth joining and drafts replies in your voice, which you edit and post yourself.

**More:** You pick accounts and topics. Scout reads their new posts, shortlists the ones that fit what you do, and says why. Choose one and it drafts a reply. It can also draft posts of your own.

**Rests on:** Opportunities, Home, Content Studio · `HERO` and `FAQ` in `lib/site/landing.ts`

### 2. Who is it for?

> People who use X for their work: founders, consultants, freelancers, creators. It fits best if you already reply to people and want to do it more regularly.

**Rests on:** `FAQ` in `lib/site/landing.ts`

### 3. Why not just use a chatbot?

> If you already have the post in front of you, a chatbot can draft a reply too. Scout starts earlier: it looks for the post, tells you why it fits you, and already has your past posts and answers to write from.

**Rests on:** `services/opportunities/`, `services/replies/buildReplyContext.ts`. Don't say the drafts are better: nobody has compared them

### 4. Can I try it?

**Before the beta opens:**

> Not yet. I'm getting it ready for a small private beta. I'll post here when you can ask for a spot.

**Once it's open:**

> You can ask for a spot here: [SIGNUP LINK]. I read the requests myself and let people in a few at a time, so I can't promise one.

**Rests on:** the request form on the home page · `NEXT_PUBLIC_REGISTRATION_OPEN` off

---

## Price

### 5. What does it cost?

> The beta is free, with no card. An invitation includes the Starter plan until a set date. Nothing is charged when it ends.

**More:** There are planned prices for later: Starter at $12 a month and Pro at $24. Nothing is on sale now, and they can still change. When your invitation ends, Scout stops working for your account. Your data stays until you delete it.

**Rests on:** `/pricing` · `monthlyPriceUsd` in `lib/billing/plans.ts`, the Terms, section 8

### 6. Is there a deal for early users?

**Until you've set a price:**

> I'd like to do something for the first people, but I haven't decided what, so I won't promise anything. The beta itself is free.

**Once the founding plan is really on sale. Don't use it before:**

> Yes. Founding members get everything in Starter, with the same limits, for [FOUNDING PRICE] a month.

**Rests on:** `lib/billing/founding.ts`, where the price is empty · `FOUNDING_SECTION_ENABLED` and `FOUNDING_PLAN_ENABLED` off. Don't add "for life" or "only 50 spots": neither is built or decided

### 7. What happens when I hit the limit?

> It stops and tells you. No extra charge.

**More:** Every AI call and every post read from X costs me money, so each account has a monthly allowance. In the beta that's roughly 140 posts scored and 28 rounds of reply drafts. Some of the scanning allowance opens up day by day, so a scan can be refused today and work tomorrow. All testers also share one daily limit.

**Rests on:** Settings, the plan's usage · `lib/billing/plans.ts`, `monthlyCapacity` in `lib/billing/pricing.ts`

---

## Posting

### 8. Does it post for me?

> No. It drafts. You edit the reply, a button opens X with your text in it, and you press post there.

**More:** It doesn't like, follow or send messages either. It can't even see whether you posted, so it says "unconfirmed" until you mark it.

**Rests on:** "Reply on X" and "Open reply on X" · `lib/replies/xIntent.ts` · `X_PUBLISHING_ENABLED` off. If someone asks "will it ever?": publishing your own approved posts exists in the code, switched off. Replies to other people aren't part of it

### 9. So what is automatic?

> The reading, if you turn it on: Scout checks your accounts and topics once or twice a day. Drafts are written when you ask for one.

**More:** The one exception is an automation you set up yourself to prepare drafts. It only prepares them. It never posts.

**Rests on:** Automatic Scout in Settings, Automations · `autoScan` in `lib/billing/plans.ts`, `lib/automations/types.ts` · `INBOX_AUTO_PREPARE_ENABLED` off. "Once or twice" is the Starter plan

### 10. Won't the replies sound like AI?

> Some will. They're drafts, written from your own posts and answers, and you should change them until you'd say them yourself. Don't post one you haven't read.

**More:** You can read what Scout thinks your tone and topics are, and correct it. You can also give it standing rules, like "no emoji". If you've barely posted on X, you write three short replies during setup and it starts from those. That's a rough start, so expect to edit more. It can also get facts wrong.

**Rests on:** Scout Brain in Settings, onboarding · `services/replies/generateReply.ts`, `components/onboarding/VoiceCalibration.tsx`

---

## X rules and your account

### 11. Is this allowed? Can X ban me for it?

> Scout reads through X's official API and doesn't post, like or follow for you. You send every reply yourself. But X makes the rules and decides about accounts, so I can't promise anything on its behalf.

**More:** What you post is still yours to answer for. Sending lots of near-identical replies can get an account in trouble however they were written, and Scout's terms don't allow it either. Scout isn't connected to X as a company, and X could limit its access.

**Rests on:** `lib/x/client.ts`, `lib/replies/xIntent.ts`, the Terms, sections 4, 6 and 7. **Never write "X-approved", "100% safe" or "you can't get banned".** Point them to X's own rules rather than quoting them from memory

### 12. Do I have to give you my X password?

> No, Scout never asks for it. If you connect your account, you sign in on X's own page, and the access is read-only.

**More:** Connecting lets Scout read your profile and your posts with their numbers, including ones only you can see, like profile clicks. You can disconnect in Settings or on X at any time. You can also skip it and start from a few questions and three short replies.

**Rests on:** `X_READ_SCOPES` in `lib/x/permissions.ts`, `components/onboarding/ConnectXStep.tsx` · `X_OAUTH_ENABLED`. If that switch is off, there's no Connect X button: people only type their handle, and Scout reads their public posts

### 13. Can it read my DMs?

> No. It never asks X for access to messages.

**Rests on:** `lib/x/permissions.ts`: no permission for messages in either list

---

## Data

### 14. What do you keep about me?

> Your email, what you tell Scout during setup, your own X posts and their numbers, the profile it builds of how you write, and your drafts and decisions.

**More:** Also the accounts and topics you follow in Scout, your settings, the feedback you send, and counts of what you use, so I can keep limits and see where people get stuck. Those counts hold no post or draft text. No ad trackers, and I don't sell personal data.

**Rests on:** the Privacy Policy, "What we collect" · `db/schema.ts`. It's a summary: for the full list, link to the policy once it's finished

### 15. How long do you keep it?

> Your own data: until you delete it or your account. Other people's posts: Scout deletes their text about 30 days after they were posted.

**More:** Some things go on their own: usage events after about 13 months, requests for beta access after 12 months, invitations 90 days after they end. If you stop editing a draft halfway, the unsaved text stays in your own browser for up to 7 days.

**Rests on:** `lib/compliance/retention.ts`, `lib/drafts/localBackup.ts`, the Privacy Policy, "Retention and deletion". **Keep "about":** the cleanup runs in steps, so it can take a little longer than 30 days. The post's ID and link stay, and so can encrypted backups (A9). With Lead Scout on, posts saved as leads are kept for 90 days. A short excerpt in an automation's notification goes 30 days after the notification, so it can outlast the post by a little

### 16. What if someone deletes a post on X?

> Scout may still show its copy for up to 30 days after it was posted. It doesn't find out about every deletion.

**More:** If the author or X asks me to, I can remove a post's text earlier.

**Rests on:** `docs/beta/known-limitations.md`, `scripts/ops/remove-x-content.ts` · `X_COMPLIANCE_JOBS_ENABLED` off until X confirms access and price (AP10)

### 17. What does the AI company see?

> Scout uses OpenAI. To do its work it sends your Scout profile, some of your posts, the post you might reply to with its author's handle, and drafts you want changed. Not your email, and not your access to X.

**More:** It sends the parts a task needs. Building your profile takes your answers and up to 100 of your posts. Scoring takes your interests, opinions, goals and a short summary of how you write from that profile, the posts Scout found, and a few related posts of yours (or your replies from setup). A reply draft also takes your own rules, a few of your recent edits, and earlier replies of yours on the same subject or to the same person. If you ask for a weekly plan, it also gets a summary of your account's numbers and the handles you watch, and, if you connected X, your profile and link clicks. Anything you type into a request goes along too, so don't put secrets in there.

**Rests on:** `services/opportunities/scoreOpportunity.ts` and `rankCandidates.ts`, `services/replies/generateReply.ts`, `services/memory/replyMemory.ts`, `services/scout-brain/prompt.ts`, `services/strategy/strategist.ts` with `buildEvidence` in `lib/strategy/plan.ts`. The Privacy Policy doesn't mention the weekly plan's numbers yet (A15). Don't leave that part out if someone asks

### 18. Do you train AI on my posts?

> Scout doesn't train or fine-tune any AI model on your data. It puts your posts in the request, so the draft can sound like you.

**More, only once A11 is answered:** [what OpenAI's settings and terms say about keeping and training on this data, word for word as in the Privacy Policy]

**If they ask about OpenAI before that:**

> Scout asks OpenAI not to store its answers for later use. OpenAI may still keep data for a limited time under its own terms. I'm confirming the exact details, and they'll be in the privacy policy.

**Rests on:** `OPENAI_STORE` in `lib/ai/client.ts`, the Privacy Policy, "AI processing"

### 19. Can you read my stuff?

> I run the database, so technically yes. What I look at during the beta is an overview: when you were last in, how many scans and drafts, where you got stuck, what it costs me. And I read the feedback you send.

**Rests on:** `docs/beta/invitation.md`, "Private beta" on `/dev/runs`. If you ever look at someone's drafts to fix a problem, ask them first, or this answer isn't true

### 20. How do I delete everything?

> In Settings: "Delete my account". It removes the data stored with your account and your login, and ends Scout's access to your X account. It can't be undone. A few records stay for a while; ask me and I'll list them.

**More:** What you've already posted on X stays on X. If you asked for access through the form with the same email, that request goes too. Scout keeps a short record for 30 days that the account was deleted, without any content. Usage events stay, with no link to you. Encrypted backups are kept for [BACKUP PERIOD] and then deleted. If your invitation has ended, you can still delete everything from the page you see when you sign in.

**Rests on:** `services/account/deleteAccount.ts`, `components/account/DeleteAccount.tsx`, the Privacy Policy. The request is found by the address on the invitation, and by the sign-in's address if it's verified. One sent from another address stays for up to 12 months, and so does one from someone who never had an account: delete those by hand if they ask. Leave the backup sentence out until A9 is answered, unless they ask about backups: then say the period isn't set yet

### 21. Is it secure?

> Your access to X is stored encrypted and never sent to the browser. Database backups are encrypted too. No system is perfectly secure, so if you find a problem, please tell me privately: [CONTACT]

**Rests on:** `lib/crypto/tokens.ts`, `scripts/ops/backup.ts`, the Privacy Policy, "Security". Stop there: no details in public, and no "bank-level security"

### 22. I don't use Scout. Do you have my posts?

> Possibly. If someone who uses Scout follows your account or your topic in it, Scout may have read some of your public posts. DM me and I'll remove the text of them.

**More:** Scout reads only public posts and doesn't contact anyone. Send me your handle, and links to any posts you care about most. The post's ID, its link and your handle can stay. If someone else quoted a post of yours, send me the link to your post, so I can remove your words there too.

**Rests on:** `scripts/ops/remove-x-content.ts`, which needs numeric post or author IDs. A comment in it says X expects a removal within 24 hours of the request, so do it the same day. With a post ID it also takes the post's words out of other people's quotes, and leaves theirs. With only an author ID it finds quotes of the posts Scout has read from them, but not of posts it never read, so ask for links to posts that were quoted. Posts imported from a CSV file are found by author only if Scout also knows the account from X; otherwise use post IDs. Quotes read before the Day 90 version was deployed are found only while the shared copy exists, usually 14 days. If Lead Scout was ever on, a CRM lead's history can keep a few words of a later post; those aren't removed yet (A19). It removes what's stored now: a post can be read again while someone still follows that account

---

## Not available yet

### 23. What's missing?

> In the beta: posting from Scout, anything outside X, finding customers, comparing yourself with other accounts, long trend history, emails with your results, and paid plans.

**More:** The full list, with reasons, is what testers get before they start. I'd rather you know now than go looking for it.

**Rests on:** `docs/beta/known-limitations.md` · `docs/flags.md`, section 3

### 24. Instagram? LinkedIn?

> Only X for now. I'm not building anything for other networks yet. First I want to know if this one is worth it to people.

**Rests on:** D1 in `docs/owner-decisions.md`. Don't quote reasons about Instagram's rules: they weren't checked

### 25. Can it find me customers?

> Not in the beta. I built something for it and switched it off, because I'm not sure X's rules allow judging people that way. It finds conversations, not leads.

**Rests on:** `LEAD_SCOUT_ENABLED` off, A4 in `docs/owner-decisions.md`

### 26. Is there an app?

> No app. It's a website that you open in your browser.

**Rests on:** there's no mobile app in the repository. Don't promise it's good on a phone until you've done the 375px review (AP9)

### 27. Does it work in my language?

> The screens are in English. Drafts are meant to follow the language of the post, if you write in it too. I haven't tested how well that works, so tell me which language and I'll be honest about it.

**Rests on:** the language rule in `services/replies/generateReply.ts`. Quality isn't checked with the real model (G3)

### 28. Will it grow my account?

> I can't promise that. It's meant to save you searching and writing. What happens after that depends on what you post and who reads it.

**Rests on:** `FAQ` in `lib/site/landing.ts`, the Terms, section 11

---

## If something changes

| Change | Check |
|---|---|
| `X_PUBLISHING_ENABLED` goes on | 8, 9, 11, 12, 23 |
| `INBOX_AUTO_PREPARE_ENABLED` goes on | 9 |
| `LEAD_SCOUT_ENABLED` goes on | 17, 23, 25 |
| `COMPETITOR_INTELLIGENCE_ENABLED` or `TREND_HISTORY_ENABLED` goes on | 14, 15, 23 |
| `CONTENT_REPURPOSING_ENABLED` or `VIDEO_SCRIPT_ENABLED` goes on | 17: the text people paste is sent too |
| `X_COMPLIANCE_JOBS_ENABLED` goes on | 16 |
| `NEXT_PUBLIC_REGISTRATION_OPEN` goes on | 4, 5 and 20: new accounts start on Free, and an ended invitation continues on it |
| Paddle goes live, or a price changes | 5, 6, 23 |
| The Starter plan changes | 5, 7, 9 |
| The legal pages change | 11 and 14 to 22 |
