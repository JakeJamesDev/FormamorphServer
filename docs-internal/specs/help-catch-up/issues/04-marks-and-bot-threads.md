# 04: Lost marks and threads with only bot posts

Status: ready-for-agent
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

- [ ] A thread is solved, and the bot's ✅ is on its question in #help. Offline, the operator posts in the thread and the ✅ goes. After a fresh connect and an hourly run a day later, the thread is still reopened, the saved answer is still rejected, and no ✅ is back.
- [ ] The same holds when the thread can't be read at the connect and the hourly run reads it later. The reopening then covers the operator's post.
- [ ] One thread that stays unreadable doesn't hold back the lost marks of other threads.
- [ ] A ✅ removed offline inside a thread reopens it, as today.
- [ ] A deleted post that held the ✅ reopens nothing, as today.

**Threads with only bot posts**

- [ ] The bot's answer is the only logged post of a thread, and a player posted there before it during the drop. The player's post is logged after the fresh connect, and also after a resume.
- [ ] In such a thread, a post past the retention period and a post from before `/forget-me` stay out.
- [ ] #help with only bot posts logged keeps its rule: the oldest of those is the moment.
