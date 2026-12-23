# 02: No missed post is lost

Status: ready-for-human
Blocked by: 01
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, concurrency: connects, live posts and retries overlap, and a wrong order loses posts without an error.

## What to build

A player posts while the bot is offline. The bot logs the post after it connects, also when the bot drops twice, answers someone else in between, misses more than 1,000 posts, or can't read the channel at first.

Catch-up gets the moment, one full read for each fresh connect, and retries that only a full read can clear. See "The moment", "What counts as new", "What counts as deleted" (how far a full read goes), "Overlapping connects", "No page limit" and "Failed channels" in the spec. The rule about posts edited during a read comes in ticket 03.

## Acceptance criteria

**Missed posts**

- [x] A bot answer is posted and logged during the drop, after a player's post. The player's post is logged. ✅ `is logged when the bot finished an answer after it, before it connected`.
- [x] A thread where only bot posts are logged gets the player's missed posts. ✅ `is logged in a thread where the log holds only posts of the bot, one of them newer`.
- [x] A resume after more than 1,000 missed posts logs all of them, also when a live post is logged right after the resume. ✅ `is logged after a resume with 1,050 others, also when a live post is logged right after it`.
- [x] A thread with nothing logged holds posts past the retention period. Only the younger ones are logged. ✅ `is logged after … in a thread with nothing logged, unless it is past the retention period`, for a fresh connect and a resume.
- [x] An old post that is kept past the retention period still leaves the log when it was deleted offline. ✅ `leaves the log when it was kept there past the retention period`.
- [x] #help with nothing logged gets no old posts. ✅ `stays out of #help when nothing was logged there before the connect, and one page is read`.

**Overlapping connects**

- [x] The bot drops and connects afresh during a read. A post deleted and a post sent in the second drop are both handled, also when a live post is logged before the second read starts. ✅ `is followed by one that takes what the second drop missed, also when a live post is logged first`, and the same for a channel that was read before the drop and for a new thread.
- [x] A fresh connect arrives while a read that began during the drop still runs. Posts and deletions from the drop are handled. ✅ `is followed by a full read when it began during the drop`.
- [x] Two more fresh connects during a held read cause one more read. This test counts reads of the history. ✅ `is followed by one more when the bot connected afresh twice meanwhile` counts the pages.
- [x] A resume during a read causes no extra read. ✅ `is the only one when a resume comes meanwhile, also for a channel that was read before the resume`.
- [x] The moment's own post is deleted live before a waiting read starts, with a gap longer than one page. No post of the gap is lost. ✅ `is followed by one that loses no post when the newest logged one is deleted live first`.
- [x] The gateway reports a fresh connect on ShardReady only, and it no longer reports drops to Catch-up. A throwaway probe of the real gateway shows that ClientReady adds no read. ✅ The probe ran `gateway.js` with the real discord.js 14.28.1 against a local stand-in for Discord. The first connect gave one read. With the old call put back in ClientReady, it gave two.

**Failed channels**

- [x] A channel fails, a live post is logged, and the retry still finds the posts from the gap. ✅ `is read by the hourly run after …, also when a live post was logged first`, for a fresh connect and a resume.
- [x] The same channel fails, and the bot drops again while that live post is deleted. The next read removes it. ✅ `loses the live post that was deleted in the next drop, and still gets the one from the first`.
- [x] A fresh read fails, and a resume read then succeeds. The hourly run still removes the deleted post. ✅ `is still owed its full read after a resume that could read it`.
- [x] The list of threads fails, and a live post arrives in a new thread. The hourly run still finds that thread's gap. ✅ `is each thread when Discord did not list them after …, also a new one with a live post`, 5 cases.
- [x] A resume read fails in one channel. The others are read, and the hourly run finishes the job. ✅ `after a resume leaves the others read, and is the only one that the hourly run reads`.
- [x] The hourly run reads unread channels only. The log names each channel that could not be read. ✅ `is the only one that the hourly run reads, once, and the log names it`.

**Docs**

- [x] The internal server docs match the new rules for a resume, a second drop and the hourly retry. ✅ `docs-internal/server.md`, the **Reconnects** row and **Permissions in #help**.

## Landed

- Each channel keeps its moment from a connect until a read brings it in line. Until Discord lists the threads, a channel that the log does not know counts as open too.
- The spec session ruled during the build: a later connect replaces an open "nothing logged" moment in #help. Threads keep the rule. ✅ `is #help with nothing logged, …`, 3 cases.
- The review found that two waiting hourly runs each started a full read. Now they share one. ✅ `is followed by one retry when two hourly runs waited for it`.
- Two old tests are gone. One said that discord.js reports the same connect twice, which the gateway no longer does. The other covered `newestIn`, which nothing used any more.
- `catchUp.js` has 100% line coverage. Each of the 41 bugs that were put back on purpose was caught. One of them made a read repeat without end.

**Not verified**

- Nothing ran against the real Discord. The probe's Discord was a local stand-in.
- No test in the suite covers the connect events of `gateway.js`. Only the probe did.

**Known limit**

- A thread opens offline, the list of threads fails, and the thread is archived before the hourly retry. Its posts are not found, because Discord lists only active threads. The spec accepts this.

**For you**

- After the deploy, stop the bot, post in #help and in a test thread from another account, and start the bot. Check that both posts are in the log and that the bot answers neither.
