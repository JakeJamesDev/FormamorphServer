# 04: Lost marks and threads with only bot posts

Status: ready-for-human
Source: close review 2026-12-23: a ✅ removed offline from the #help question can come back, and a player's post is lost in a thread where only the bot's post is logged
Blocked by: 03
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, concurrency: a lost mark now depends on reads of other channels and their retries, and a wrong order puts a rejected answer back in use without an error.

## What to build

Two gaps that the close review found and the user approved for fixing. Both were reproduced on the real Bot core.

1. **A rejected answer comes back.** The operator reopens a solved thread while the bot is offline: they post in the thread, and they take the bot's ✅ off the question in #help. Today the bot reads #help first, so the reopening doesn't cover the operator's post. A day later, the hourly run can solve the thread again and put a saved answer in use. After this ticket, the thread stays reopened, as it does when the bot is online.
2. **A player's post is lost.** The connection drops while the bot writes an answer. Someone opens a thread on the question, a player posts there, and then the bot's answer lands in it. Today that player's post is never logged. After this ticket, it is.

See "The moment" and "Order and clocks" in the spec.

## Acceptance criteria

**Lost marks**

- [x] A thread is solved, and the bot's ✅ is on its question in #help. Offline, the operator posts in the thread and the ✅ goes. After a fresh connect and an hourly run a day later, the thread is still reopened, the saved answer is still rejected, and no ✅ is back. ✅ "reopens the thread for good".
- [x] The same holds when the thread can't be read at the connect and the hourly run reads it later. The reopening then covers the operator's post. ✅ "does so after the hourly run that can read the thread".
- [x] One thread that stays unreadable doesn't hold back the lost marks of other threads. ✅ "reopens the threads that could be read", and "reopens one of the two threads that share it".
- [x] A ✅ removed offline inside a thread reopens it, as today. ✅ "someone removed after the last post".
- [x] A deleted post that held the ✅ reopens nothing, as today. ✅ "takes the bot's ✅ along".
- [x] A ✅ went offline, and its thread can't be read at the connect. A person then marks the thread solved. After the retry, the thread is still solved, the saved answer is not rejected, and the bot's ✅ is on the message. ✅ "reopens nothing after …", for the asker's press, the operator's ✅ and their ✅ on the saved answer. Also when Discord refuses the ✅, does not answer for it, or the question is gone.
- [x] A ✅ went offline, and its thread can't be read at the connect. Before the retry, the asker or the hourly judgment reopens the thread. After the retry, the saved answer is rejected, unless the operator decided on it since. ✅ "still rejects the saved answer when …", and "rejects nothing when the operator approved".

**Threads with only bot posts**

- [x] The bot's answer is the only logged post of a thread, and a player posted there before it during the drop. The player's post is logged after the fresh connect, and also after a resume. ✅ "where the log holds only the bot's answer", both connects.
- [x] In such a thread, a post past the retention period and a post from before `/forget-me` stay out. ✅ "stays out of such a thread …", three tests.
- [x] #help with only bot posts logged keeps its rule: the oldest of those is the moment. ✅ "is logged in #help when it came after the oldest of the bot's posts".

## Landed

The tests are in `tests/discordBotCatchUp.test.js`, on the real Bot core and a history like Discord's. Each new rule was broken on purpose once, and its test failed.

**Not verified**

- Nothing ran against Discord itself. The gateway's adapter did not change.

**Good to know**

- The `unmarked` event names a thread now, and Catch-up asks the core for two facts: whether the gateway is live, and how often a person ruled on a thread.
- A lost ✅ no longer depends on a second look in Discord. The count of rulings protects a person's later word.
- Two threads that share one ✅: when a person marks one of them solved, the other is still reopened by the lost ✅. The spec accepted a weaker result here.
- **Known limit:** the asker reopens the thread in the moments between the connect and the end of the read of #help. The operator's removal of the ✅ then can't be told from the bot's own, so the saved answer becomes a draft and is not rejected. This was so before.
- **Known limit:** a lost ✅ that waited also covers what the operator posted in the thread since the connect. The spec accepts this.
- **Known limit:** a waiting lost ✅ and the count of rulings are in memory only. After a restart, the fresh connect finds the loss again if the thread is still solved. If the asker or a judgment reopened it before the restart, the saved answer is not rejected.
- Two reviewers read the first version, one for the standards and one for the spec. Their findings are fixed. The fixes have tests, and no second review.
- One Solved test for a ✅ that the read did not reach moved to the Catch-up suite, because Catch-up now decides that.

**For you**

- Nothing that only a player can judge. The check after the deploy in ticket 02 covers the reads.
