# 01: Deleted posts leave the log

Status: ready-for-human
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

- [x] Catch-up owns the three reads and holds no discord.js objects. The gateway keeps the wiring and the history adapter. ✅ `src/discordBot/catchUp.js` has `freshConnect`, `resumed` and `settle`. It loads without discord.js.
- [x] The tests use the one seam of the spec: an in-memory history, the real Bot core and a test database. The history holds system messages, and its ids encode their time. ✅ `tests/discordHistoryFixture.js`.

**Deleted posts**

- [x] After one fresh connect, the newest #help post that was deleted offline is gone. The same holds for the newest post of a thread. ✅ `leaves the log after one fresh connect when it was the newest in #help` and `… in a thread`.
- [x] Every post of a thread is deleted offline. All are gone, with and without the system message that starts the thread. ✅ `leaves the log when every post of its thread went`, both cases.
- [x] A saved answer built on such a post is gone. ✅ `takes the saved answer that was written from it along, with its staff post`.
- [x] A deleted post older than 5,000 newer posts is gone. ✅ `leaves the log when 5,000 posts came after it`.
- [x] An unknown thread is removed with its posts and its saved answer, as today. ✅ `goes with its thread, and so does the saved answer`.
- [x] The operator's missed reply answers a question that was deleted offline. No pair is made, and the deleted question reaches no model. ✅ `makes no pair with the operator's missed reply to it, and reaches no model`.
- [x] A saved answer is erased by an offline deletion in a thread whose stored row had expired. The thread still records that its answer was erased. ✅ `leaves its thread marked as one whose saved answer was erased, also when the row of the thread had expired`.

**Posts that stay**

- [x] History that is withheld without an error removes nothing, from the first page or from page 2 on. After the permission is back, the hourly run finds the real deletion. ✅ `stays when Discord withholds the history with no error …`, 3 cases.
- [x] A deletion counts only after a fetch of that post answers "Unknown Message". Any other answer is a failed read of the channel. ✅ The same 3 cases, `stays with its pair and its saved answer when Discord withholds page 2, and an older post really went`, and `stays when Discord withholds page 2 and other posts really went …`.
- [x] A post sent, and an answer posted, during a held page both stay. ✅ `stays when it was sent, or posted by the bot as an answer, while a page was on its way`.
- [x] A page that fails partway removes nothing and logs nothing. The retry finishes the job and logs each post once. ✅ `stays when a page fails partway, which also logs nothing, and the retry does both once`.
- [x] An access error removes nothing. ✅ `stays when Discord refuses its thread, and the other channels are read`.
- [x] A bot post is stored with a clock ahead of Discord's. The player's post just after it is logged, and no post at a page edge is removed. ✅ `is logged when a player sent it just after a bot post …` and `stays when our clock dated it later than the end of a page …`.

**As today**

- [x] Offline edits, a ✅ removed offline, and a thread archived or renamed offline are taken. ✅ The block `what else changed while the bot was offline`.
- [x] A post from a switched-off time stays unlogged when a later post was logged before the connect. The test name says so. ✅ `stays out when it is from a switched-off time and a later post was logged before the connect`.
- [x] A post from before `/forget-me` stays unlogged. ✅ `stays out when it is from before /forget-me`.
- [x] The hourly run waits for a held read. ✅ `holds the hourly run back, so no thread is judged on half its posts`.
- [x] The core suites that send the deleted-posts event keep their expected results. ✅ Only the events that the erasure, memory and Solved suites send changed. All bot suites pass.

**The adapter and docs**

- [x] A throwaway probe runs the real gateway offline against stand-ins. It shows a fresh connect, a resume, an unknown thread, and a missing View Channel or Read Message History as a failed read. ✅ The probe ran `gateway.js` with the real discord.js 14.28.1 and a stand-in for its network. It showed each case, and a ✅ that only the discord.js cache still held.
- [x] The internal server docs say that a fresh connect reads back to the oldest logged post. The permissions table says what the bot does without Read Message History. ✅ `docs-internal/server.md`, the **Reconnects** row and **Permissions in #help**.
- [x] The known limit in ticket 08 of the Discord Bot Threads spec has a note that this spec removed it. ✅ Read in the diff.

For you: after the deploy, stop the bot, delete the newest post in a test thread, and start the bot. Check that the post is gone from the log.
For you: the first connect after the deploy removes every old deleted post still in the log. Some saved answers and their staff posts can go with them.

## Landed

- One read brings a channel in line in this order: the state of the thread, deleted posts, new and edited posts, then lost ✅ marks. Nothing goes to the core before the history is complete and confirmed. Each deleted post is confirmed by its own fetch.
- The core's `reconcile` event is now two events: `missing` (deleted posts) and `unmarked` (posts without the bot's ✅).
- `catchUp.js` has 100% line coverage. 44 mutations ran, and 42 failed a test. The other two change no result: the core asks Discord before it reopens a thread, and system messages are never logged.

**Not verified**

- Nothing ran against the real Discord. The probe's network was a stand-in, so Discord's answers without a permission come from its docs.

**For you**

- After the deploy, stop the bot, delete the newest post in a test thread, and start the bot. Check that the post is gone from the log.
- The first connect after the deploy removes every old deleted post still in the log. Some saved answers and their staff posts can go with them.
