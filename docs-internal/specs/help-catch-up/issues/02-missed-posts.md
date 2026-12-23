# 02: No missed post is lost

Status: ready-for-agent
Blocked by: 01
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, concurrency: connects, live posts and retries overlap, and a wrong order loses posts without an error.

## What to build

A player posts while the bot is offline. The bot logs the post after it connects, also when the bot drops twice, answers someone else in between, misses more than 1,000 posts, or can't read the channel at first.

Catch-up gets the moment, one full read for each fresh connect, and retries that only a full read can clear. See "The moment", "What counts as new", "What counts as deleted" (how far a full read goes), "Overlapping connects", "No page limit" and "Failed channels" in the spec. The rule about posts edited during a read comes in ticket 03.

## Acceptance criteria

**Missed posts**

- [ ] A bot answer is posted and logged during the drop, after a player's post. The player's post is logged.
- [ ] A thread where only bot posts are logged gets the player's missed posts.
- [ ] A resume after more than 1,000 missed posts logs all of them, also when a live post is logged right after the resume.
- [ ] A thread with nothing logged holds posts past the retention period. Only the younger ones are logged.
- [ ] An old post that is kept past the retention period still leaves the log when it was deleted offline.
- [ ] #help with nothing logged gets no old posts.

**Overlapping connects**

- [ ] The bot drops and connects afresh during a read. A post deleted and a post sent in the second drop are both handled, also when a live post is logged before the second read starts.
- [ ] A fresh connect arrives while a read that began during the drop still runs. Posts and deletions from the drop are handled.
- [ ] Two more fresh connects during a held read cause one more read. This test counts reads of the history.
- [ ] A resume during a read causes no extra read.
- [ ] The moment's own post is deleted live before a waiting read starts, with a gap longer than one page. No post of the gap is lost.
- [ ] The gateway reports a fresh connect on ShardReady only, and it no longer reports drops to Catch-up. A throwaway probe of the real gateway shows that ClientReady adds no read.

**Failed channels**

- [ ] A channel fails, a live post is logged, and the retry still finds the posts from the gap.
- [ ] The same channel fails, and the bot drops again while that live post is deleted. The next read removes it.
- [ ] A fresh read fails, and a resume read then succeeds. The hourly run still removes the deleted post.
- [ ] The list of threads fails, and a live post arrives in a new thread. The hourly run still finds that thread's gap.
- [ ] A resume read fails in one channel. The others are read, and the hourly run finishes the job.
- [ ] The hourly run reads unread channels only. The log names each channel that could not be read.

**Docs**

- [ ] The internal server docs match the new rules for a resume, a second drop and the hourly retry.
