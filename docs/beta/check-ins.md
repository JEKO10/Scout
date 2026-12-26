# Check-in messages

Look at `/dev/runs` first, then send the one message that fits. One question per message: people answer one.

## Day 1

**Hasn't finished setup:**

> Hey [NAME], did you get into Scout? If something stopped you, tell me where and I'll sort it out. If you just haven't had time, no rush: it remembers where you left off.

**Finished setup, but the scan found nothing:**

> Hey [NAME], I can see your first scan came back empty. Often the accounts were just quiet. Could you swap in two or three that posted today and press Run Scout? If it's empty again, tell me and I'll look into it.

**Finished setup, but never scanned:**

> Hey [NAME], you're set up, and one step is left: press Run Scout on the Watchlist page. If it doesn't let you, what does it say?

**The scan failed** (`/dev/runs` shows that it failed, not why; the reason is in the server log, or on the tester's screen):

> Hey [NAME], your last scan failed, sorry about that. What did Scout say on the screen? I'll look into it and write when it's worth trying again.

**Has matches:**

> Hey [NAME], Scout found you some conversations. Was the top one something you'd really reply to? A yes or no is enough, but a "no, because…" helps me most.

## Day 3

**Hasn't used a draft:**

> Hey [NAME], quick question: what's keeping you from using the drafts? Wrong conversations, wrong tone, or just no time?

**Has approved, copied or opened a reply:**

> Hey [NAME], how much are you changing the drafts before you post? If you can, send me one that was off and what you wrote instead.

**Hasn't been back:**

> Hey [NAME], I noticed you haven't been back to Scout. That's useful to know, honestly. What was missing?

**Used up the allowance** ("Reached the monthly allowance"; on any day):

> Hey [NAME], you've hit a limit in Scout. That's a good sign, and nothing is charged. What were you in the middle of when it stopped you?

## Day 7

**Everyone who used it:**

> Hey [NAME], it's been a week. Could you answer seven short questions? It takes about five minutes and decides what I build next. Your Weekly review page in Scout shows what you did, if you want a reminder.
>
> [Paste the questions from feedback-form.md]

**Stopped using it:**

> Hey [NAME], it looks like Scout didn't stick, and that's fine. One question, and I won't push: what would it have had to do for you to open it on day two?

## For the owner

- `/dev/runs` shows only the start of a tester's profile ID, so keep your own note of who is who, outside this repository.
- "Hasn't been back" is certain only after three days without a visit ("Gone quiet"). On day 3, check "Last seen" before you send that one.
- These messages show that you can see scans and counts. The invitation says so; don't cut that line. Don't claim that you can't see what they write: the overview doesn't show it, but it is in your database.
- Don't promise a date for a fix. "I've written it down" is enough.
