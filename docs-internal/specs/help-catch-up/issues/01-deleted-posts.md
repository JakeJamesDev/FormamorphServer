# 01: Deleted posts leave the log

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, concurrency: posts arrive while a read runs, and a wrong rule erases #help posts and saved answers for good.

## What to build

A player deletes a post while the bot is offline. After the bot connects again, the post is gone from our log, however old it was, and so is a saved answer built on it. If the bot loses Read Message History, it erases nothing.

The new Catch-up module takes over all three reads: fresh connect, resume and hourly retry. This ticket changes what counts as deleted, how far a full read goes, and how posts are ordered. The rules for connects during a read, failed channels, missed posts and the resume limit move in as they are today. Ticket 02 changes those.

See "The module", "Which channels", "What counts as deleted", "Order and clocks", "No page limit" and "Testing Decisions" in the spec. The retention limit on a full read comes in ticket 02.

## Acceptance criteria

**The module**

- [ ] Catch-up owns the three reads and holds no discord.js objects. The gateway keeps the wiring and the history adapter.
- [ ] The tests use the one seam of the spec: an in-memory history, the real Bot core and a test database. The history holds system messages, and its ids encode their time.

**Deleted posts**

- [ ] After one fresh connect, the newest #help post that was deleted offline is gone. The same holds for the newest post of a thread.
- [ ] Every post of a thread is deleted offline. All are gone, with and without the system message that starts the thread.
- [ ] A saved answer built on such a post is gone.
- [ ] A deleted post older than 5,000 newer posts is gone.
- [ ] An unknown thread is removed with its posts and its saved answer, as today.

**Posts that stay**

- [ ] History that is withheld without an error removes nothing, from the first page or from page 2 on. After the permission is back, the hourly run finds the real deletion.
- [ ] The first deletion in a channel counts only after a fetch of one missing post answers "Unknown Message". Any other answer is a failed read.
- [ ] A post sent, and an answer posted, during a held page both stay.
- [ ] A page that fails partway removes nothing and logs nothing. The retry finishes the job and logs each post once.
- [ ] An access error removes nothing.
- [ ] A bot post is stored with a clock ahead of Discord's. The player's post just after it is logged, and no post at a page edge is removed.

**As today**

- [ ] Offline edits, a ✅ removed offline, and a thread archived or renamed offline are taken.
- [ ] A post from a switched-off time stays unlogged when a later post was logged before the connect. The test name says so.
- [ ] A post from before `/forget-me` stays unlogged.
- [ ] The hourly run waits for a held read.
- [ ] The core suites that send the deleted-posts event keep their expected results.

**The adapter and docs**

- [ ] A throwaway probe runs the real gateway offline against stand-ins. It shows a fresh connect, a resume, an unknown thread, and a missing View Channel or Read Message History as a failed read.
- [ ] The internal server docs say that a fresh connect reads back to the oldest logged post. The permissions table says what the bot does without Read Message History.
- [ ] The known limit in ticket 08 of the Discord Bot Threads spec has a note that this spec removed it.

For you: after the deploy, stop the bot, delete the newest post in a test thread, and start the bot. Check that the post is gone from the log.
For you: the first connect after the deploy removes every old deleted post still in the log. Some saved answers and their staff posts can go with them.
