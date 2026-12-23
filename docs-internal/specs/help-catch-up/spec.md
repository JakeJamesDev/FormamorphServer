# Spec: Help Catch-up

Status: done
Status note: 2026-12-23, tickets 01-04, last landing 6bfeab6. The first close review found two gaps, and ticket 04 fixed both. Review: spec text corrected. Gates green on 2026-12-23: 6207 tests in 60.75 s. Not deployed.
Spec session: help-catch-up — spec

Server work only. Uses the Discord bot words of GLOSSARY.md: **Catch-up**, Bot core, Help thread, Solved thread, Saved answer, Staff post and `/forget-me`. Comes from the 2026-12-23 architecture review, candidate 1.

## Problem Statement

The privacy policy says: "If the bot is offline when you delete or edit a message, it catches up when it connects again." Today that is not always true.

| What happens while the bot is offline | What the bot does after it connects |
|---|---|
| The newest posts of #help are deleted | They stay in our log until someone posts again and the bot makes another fresh connect |
| The newest post of a help thread is deleted | It stays. Three fresh connects did not remove it |
| A saved answer was written from such a post | The answer stays in use |
| The bot drops again while it still reads, then connects | The second read never runs. A post sent during the second drop is never logged |
| The bot posts an answer during the drop, after a player's post it did not see | The player's post is never logged |
| Someone takes **Read Message History** from the bot | Discord returns an empty history, not an error. The bot erases the whole log of the channel, with its pairs and saved answers |

Offline probes on 2026-12-23 showed all six. Discord's API docs confirm the empty history.

More limits:

- A fresh connect reads at most 5,000 posts per channel. An older post that was deleted stays in the log.
- A resume reads at most 1,000 missed posts per channel. The rest are lost if a newer post is logged before the next read.
- The log stores the bot's own posts with our clock, and players' posts with Discord's clock. The read compares the two, so a post sent within moments of a bot post can be judged wrongly.
- A post edited live during a read can get its old text back. discord.js hides this only for the 200 posts per channel that it keeps in its cache.

The rules for all this sit in the gateway, mixed with the Discord wiring. The gateway has no unit tests, so no test caught these.

## Solution

One **Catch-up** module owns every read of missed #help history: after a fresh connect, after a resume, and the hourly retry. The gateway only reports connects and live edits, and supplies channel history.

| Case | What Catch-up does |
|---|---|
| 🔌 Fresh connect | Reads each channel and thread back to its oldest logged post. Logs new posts, takes edits, removes deleted posts |
| ▶️ Resume | Reads every post newer than the log |
| 🔁 Fresh connect during a read | Lets the read finish, then does one more full read |
| ⏳ Channel that can't be read | Removes nothing there, and reads it again in the next hourly run |

## User Stories

**Deleted posts**

1. As a #help member, I want a post I deleted while the bot was offline removed from the log after it connects, so that the privacy policy is true.
2. As a #help member, I want this to work for the newest post in #help, so that a quick regret counts too.
3. As a #help member, I want this to work for the newest post in a thread, so that threads follow the same rule.
4. As a #help member, I want this to work when I deleted every post in a thread, so that an empty thread leaves no copy.
5. As a #help member, I want this to work for any post still in the log, however old, so that the promise has no hidden limit.
6. As a #help member, I want a saved answer deleted when a post it came from was deleted offline, so that my words are not used after I took them back.
7. As a #help member, I want a thread deleted offline to take its posts and its saved answer with it, as today.
8. As a #help member, I want a post I delete during a read to stay deleted, as today.
9. As a #help member, I want nothing from before my `/forget-me` logged again, as today, so that erased posts don't come back.

**Posts that must stay**

10. As a #help member, I want a post I send during a read to stay in the log, so that the bot doesn't lose my question.
11. As a #help member, I want the bot's answer to me kept when it is posted during a read, so that my follow-up has its context.
12. As the operator, I want a failed read to remove nothing, so that a Discord error never looks like a deletion.
13. As the operator, I want a channel that the bot lost access to left alone, also when Discord returns an empty history instead of an error, so that a permission mistake erases nothing.

**Edits and marks**

14. As a #help member, I want an edit made while the bot was offline taken, as today, so that the log holds my current text.
15. As a #help member, I want an edit I make during a read to win over the older text, so that text I removed doesn't come back or reach the AI provider.
16. As the operator, I want a Solved thread reopened when the bot's ✅ was removed offline, as today.
17. As the operator, I want the state of a thread that was archived or renamed offline refreshed, as today.

**Missed posts**

18. As a #help member, I want a post I sent while the bot was offline logged, as today, so that the next answer in the thread knows it.
19. As a #help member, I want that post logged also when the bot answered after it during the drop, so that the bot's own post doesn't hide mine.
20. As a #help member, I want no late answer to such a post, as today, so that the bot doesn't reply hours later.
21. As a #help member, I want a post logged when I sent it during a second short drop, so that two quick drops lose nothing.
22. As a #help member, I want every missed post logged after a resume, so that a busy hour is not cut off.
23. As a #help member, I want a post from a time when the bot was switched off left out when a later post in the same channel was logged before the connect, as today. The other posts from that time are a known limit.
24. As a #help member, I want a thread opened while the bot was offline read from its start, as today, but without posts past the retention period, so that no expired post comes back.

**Retries**

25. As the operator, I want a channel that failed to read tried again each hour, as today after a fresh connect and now also after a resume, so that one Discord error repairs itself.
26. As the operator, I want the retry to cover everything since the failed read, so that later posts don't hide the gap.
27. As the operator, I want a deleted post found even when its channel failed to read before, so that a failure doesn't break the promise.
28. As the operator, I want a resume to never cancel the retry of a failed full read, so that a deleted post is still found.
29. As the operator, I want the other channels read when one fails, as today after a fresh connect and now also after a resume.
30. As the operator, I want the hourly thread run to wait for a read in progress, as today, so that no thread is judged on half its posts.
31. As the operator, I want the log to name each channel that could not be read, as today, so that I can look into it.

**Live work**

32. As a #help member, I want new questions answered while the bot still reads history, as today, so that a long read doesn't stop help.
33. As the operator, I want one read at a time, as today, so that the bot stays under Discord's rate limits.
34. As the operator, I want one connect to cause one read, although discord.js reports the first one twice, so that a restart costs no extra requests.

**Maintenance**

35. As a maintainer, I want one module that decides what to read and when, so that a change to one case can't break another.
36. As a maintainer, I want these rules tested without Discord, so that a broken promise fails a test.

## Implementation Decisions

### The module

- Catch-up takes the Bot core and a source of channel history. It is told of a fresh connect, a resume and each live edit, and it offers the hourly run a way to wait for reads and retry failed channels.
- It reports what it finds through the events that the core already takes. The core keeps every rule about what a new, edited or deleted post means.
- The core's old event for a history read is now two: one names the deleted posts, and one names the posts without the bot's ✅. Their meaning stays.
- The Discord side is an adapter in the gateway: it lists active threads, fetches a channel or thread, pages through its history, fetches one post by its id, and tells "gone" from "failed". The module holds no discord.js objects.
- The adapter returns fresh data. It must not serve a post, a reaction or a thread state from before the drop out of the discord.js cache, as today.

### Which channels

- A fresh connect reads #help, its active threads, every channel or thread with a logged post, and every thread stored as active. This is today's list.
- A resume reads #help and its active threads, as today.

### The moment

Each channel or thread has a **moment**: the point after which an unlogged post counts as missed.

- It is taken at a fresh connect or a resume. It is the newest logged post there **that the bot did not write**.
- If only bot posts are logged in #help, it is the oldest of those. A thread with only bot posts counts as "nothing logged", because the bot's answer can land after a player's post that it missed.
- If nothing is logged, the moment is "nothing logged", which is older than any post.
- Live posts never move it. A later connect never replaces a moment that is still open.
  - One exception: in #help, a later connect replaces an open "nothing logged". That moment brings back no post, so keeping it would only hide the posts of the next drop.
- It closes when a full read that started after the newest fresh connect succeeds in that channel.
- A resume read closes only a moment taken at that resume, never one that was already open.
- A resume keeps moments only for the channels it reads: #help and the listed active threads. If the list can't be fetched, every channel keeps one.
- A resume during a read takes no moment.

### What counts as new

- An unlogged post newer than the moment is new. In a thread with "nothing logged", every post is new. In #help with "nothing logged", none is.
- An unlogged post older than the moment is not logged.
- A post past the retention period is never logged.
- System messages bound a read and are never logged.
- New posts go to the core oldest first, marked as missed.
- If a post was edited live while the read ran, Catch-up hands over the text with the later edit time. The older text never reaches the core.
- A logged post that was edited live during the read gets no second edit from the read, because the core already took the live one.

### What counts as deleted

- A **full read** goes back to the older of two points: the channel's oldest logged post, and its moment. With "nothing logged", it goes back to the start of the retention period, or to the oldest logged post if that is older.
- A logged post is deleted when it was logged before the read of its channel began, and the complete history does not hold it.
- The adapter fails the read of a channel where the bot lacks View Channel or Read Message History.
- A deletion counts only after a fetch of that post by its id answers "Unknown Message". Any other answer is a failed read of the channel. This catches a permission lost between two pages, also when it is back before the check.
  - One check for the whole channel is not enough: the post it asks for can be really gone while the others still exist.
  - It costs one request for each deleted post, once, because the post then leaves the log. A deleted thread needs none.
- Nothing from a channel goes to the core until its history is complete and confirmed.
- An empty history that passes both checks is complete.
- A post logged after the read began is never counted as deleted. A live delete event covers it.

### Order and clocks

- After the history of a channel is complete and confirmed, the core gets its news in this order: the thread's state, the deleted posts, and the new and edited posts. The posts that lost the bot's ✅ follow after every channel is read.
  - The thread's state goes first, because the core keeps on the stored thread that a saved answer was erased.
  - The deleted posts go before the new ones, so no new post makes a pair with a deleted question and no AI model reads that question.
  - The lost marks go last, because a reopening records the newest logged post of the thread, and the ✅ is often on the question in #help. If the thread of a lost mark could not be read, that mark waits for the retry. Other marks don't wait for it.
  - A lost mark is handled per thread, because two threads can share one ✅. A thread also counts as not read while a second fresh connect waits.
  - A person who marks the thread solved in the meantime has the last word. The bot then puts its own ✅ on the message again. The core counts what people decided on each thread, so the late lost mark does nothing, also when the bot can't set or read that ✅. The hourly judgment is not a person.
  - A lost mark still rejects the saved answer when the thread was reopened another way in the meantime, by the asker or by the hourly judgment. It does nothing when the operator decided on the answer since.
  - A lost mark found while the gateway is down waits until the read after the next connect, because the thread can have newer posts.
- If the history fails, the thread's state waits for the retry too. If only the thread's state can't be read, that is logged and the posts are still handled, as today.
- A deleted post that held the bot's ✅ reopens nothing, as today.
- Posts are compared by their Discord id, which holds Discord's own time. The time stored in the log is never used for this.

### Overlapping connects

- One read runs at a time.
- Each fresh connect needs one full read that starts after it. Connects that wait together share one read.
- The gateway reports a fresh connect on ShardReady only. discord.js fires ClientReady for the same connection.
- Catch-up is not told of drops. The discord.js source shows a path where it connects afresh without reporting one.
- A resume during any read causes no extra read, as today, because Discord replays the missed events.

### No page limit

- Both page limits go. A resume stops when no newer post is left.
- This replaces the known limit "a fresh connect reads 50 pages of a channel" in ticket 08 of the Discord Bot Threads spec.
- The operator's posts and the questions they answer never expire, so a full read grows with the age of #help. It costs one request per 100 posts.
- Stopping at the retention period would break the policy: a player can delete such a question at any time, and our copy must go too.
- Catch-up keeps only ids, marks, new posts and edited posts from each page.
- discord.js already waits when Discord limits the rate. Catch-up adds no delay of its own.

### Failed channels

- A channel is unread while it has an open moment and no read is running. The hourly run repeats the full read for unread channels only. Two hourly runs that wait for the same read share one retry.
- If #help or the list of active threads can't be fetched, every channel stays unread, including threads that the bot does not know yet.
- If a resume read fails anywhere, the hourly run does one full read of the channels that stayed unread, from the moments at that resume. Moments that were already open stay.
- One failed channel does not stop the others.
- All of this stays in memory only, as today. After a restart, posts from that gap are not logged. Deleted posts are still removed, because that check needs only the log.
- A thread that Discord no longer knows is a deleted thread. Any other error is a failed read.

### Unchanged

- What the core does with each event, and who gets an answer. One exception: the core ignores the state of a thread that was just deleted, because that state now arrives after the history.
- The look at each saved answer's source whose log row is gone, after each fresh read.
- The gateway's live events, commands and posting, except that a live edit is also reported to Catch-up.
- Settings, tables, columns and the privacy policy text.

### Docs

- The **Reconnects** row of the internal server docs says that a fresh connect reads back to the oldest logged post.
- The permissions table there says that without Read Message History the bot reads no missed posts and tries again each hour.
- The known limit in ticket 08 gets a note that this spec removed it.
- The gateway's header stays true: what is left in it is wiring.

## Testing Decisions

- A good test sets up a history, drops and connects the bot, and then checks what remains: the logged posts, the saved answers and the threads. It doesn't check which calls the module made.
- One seam: Catch-up with an in-memory history, the real Bot core and a test database. The user approved it on 2026-12-23.
- The in-memory history can delete, edit and add posts, fail a page, and hold a page until the test releases it. It can withhold a channel's posts without an error, and it answers for one post by its id.
- It behaves like Discord where it matters: pages of the same size, system messages in the history, and ids that encode their time.

**Bug tests.** Each is written first and fails with today's rules moved into the module unchanged:

- The newest #help post is deleted offline. It is gone after one fresh connect.
- The newest thread post, the same.
- Every post of a thread is deleted, and the system message that started the thread is left. Run it without that message too. That case passes today and must keep passing.
- A saved answer built on such a post is gone.
- A drop and a fresh connect during a read: a post deleted and a post sent in the second drop are both handled, also when a live post is logged before the second read starts.
- History is withheld without an error: nothing is removed. After the permission is back, the hourly run finds the real deletion.
- A bot answer is posted and logged during the drop, after a player's post. The player's post is logged.
- A post is edited live during a held page, once logged and once not yet logged. The history hands out copies, as the adapter does. The new text stays, and the core never sees the old one.
- A deleted post older than 5,000 posts is gone.
- A resume after more than 1,000 missed posts logs all of them, also when a live post is logged right after the resume.
- A bot post stored with a clock ahead of Discord's: the player's post just after it is logged, and no post at a page edge is removed.
- A thread with nothing logged holds posts past the retention period. Only the younger ones are logged.

**Safety tests**

- A post sent, and an answer posted, during a held page both stay.
- History that is withheld from page 2 on removes nothing.
- A page that fails partway removes nothing and logs nothing twice. The retry finishes the job.
- A channel fails, a live post is logged, and the retry still finds the posts from the gap.
- The same channel fails, drops again with that live post deleted, and the next read removes it.
- A fresh read fails, and a resume read then succeeds. The hourly run still removes the deleted post.
- The list of threads fails, and a live post arrives in a new thread. The hourly run still finds that thread's gap.
- A resume read fails in one channel. The others are read, and the hourly run finishes the job.
- A fresh connect arrives while a read that began during the drop still runs. Posts and deletions from the drop are handled.
- The moment's own post is deleted live before a waiting read starts, with a gap longer than one page. No post of the gap is lost.
- Two more fresh connects during a held read cause one more read. This one counts reads of the history, because the cost is the behavior.
- An access error removes nothing. An unknown thread removes the thread.
- A post from a switched-off time stays unlogged when a later post was logged before the connect. The test name says so.
- A post from before `/forget-me` stays unlogged.
- The hourly run waits for a held read.

**Existing tests**

- The core suites that send the deleted-posts event keep their expected results. If the event's fields change, only the way they send it changes.

**The adapter** keeps no unit tests. discord.js is not installed on the dev machine, so before the ticket closes, a throwaway probe runs the real gateway offline against stand-ins, as ticket 08 did. It also checks that ClientReady adds no read, and that a missing permission is a failed read.

**Prior art**: the bot's erasure, memory and saved-answer suites for the deleted-posts event, and the Bot admission suites for a module tested with the real core.

## Out of Scope

- Finding posts that past gaps already lost. Nothing in the log shows them.
- Keeping failed channels across a restart.
- **Known limit:** posts from a switched-off time that are newer than the moment of their channel, or in a thread with nothing logged. They are logged at the next fresh connect, as today. The privacy policy doesn't promise otherwise, and the user accepted this on 2026-12-23.
- **Known limit:** a thread that was opened offline and archived before the bot got the list of threads, in the same outage or before the hourly retry. Discord lists only active threads, so the bot does not find it until someone posts in it.
- **Known limit:** the asker reopens a thread between the connect and the end of the read of #help. The bot can't tell the operator's removal of the ✅ from its own, so the saved answer becomes a draft and is not rejected. This was so before.
- **Known limit:** a lost mark that waits is only in memory. After a restart, the fresh connect finds it again only if the thread is still solved. If the asker or the hourly judgment reopened the thread before the restart, the saved answer is not rejected.
- **Known limit:** a lost mark that waited for a retry also covers what the operator posted in the thread since the connect. The bot writes no answer from those posts until the operator posts again or marks the thread solved.
- **Known limit:** a resume can replay two edits of a post after a read already took the second one. The log holds the first edit for a moment, until the second one is replayed.
- Telling staff when a channel stays unreadable.
- Reply delivery in the bot, and the other candidates of the review.
- The gateway's other jobs: commands, buttons, reactions and posting.

## Further Notes

- **Until this ships:** nobody should take Read Message History from the bot in #help. The next fresh connect would erase the log.
- **First connect after the deploy:** it removes every deleted post that is still in the log. A saved answer built on one goes too, with its staff post. This is correct, but the operator may see answers disappear.
- **Slow first connect:** the first connect after the deploy also checks every old deletion with one request each.
- **Longer reads:** at an assumed 100 posts a day, #help takes about 365 requests after a year, or 1 to 2 minutes. Each old thread with a kept post adds a request or two. The hourly run waits for all of it.
- **After the deploy:** stop the bot, delete the newest post in a test thread, start the bot, and check that the post is gone from the log.
- The user approved the rules on 2026-12-23. An adversarial review and a mediator then checked them the same day, and the user approved the resulting edits. A throwaway prototype of the combined rules passed 18 scenarios on the real core. It is not in the repo.
