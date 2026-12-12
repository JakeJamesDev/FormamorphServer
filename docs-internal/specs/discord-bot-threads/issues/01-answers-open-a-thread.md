# 01: Answers Open a Thread

Status: ready-for-human
Base: 88409dd
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Spec: `docs-internal/specs/discord-bot-threads/spec.md` (Q1, Q6, Q7, Q8, Q13, the link shape; sections "Threads and who she answers" and "The check")

Model rationale: high by rule: prompt text (the check and the answer), new tables, and the order of two messages from one player.

## What to build

A player asks in #help. Morphie's answer arrives in a thread on that message, named after the problem. The player keeps typing in the thread, hours later too, and she still knows what it is about.

- Every post she makes about a channel message opens a thread on it: an answer, a hand-off, or an explicit decline. Silence opens nothing. A message that already has a thread gets the post there.
- The check returns the title. An explicit message or an unusable title gets the fixed name.
- The thread is the conversation, with no time limit. The answer model gets the question and the newest 20 posts.
- A question sent as two messages before her first post stays one thread. The spec's "One at a time" holds the rule.
- A thread opened by hand follows the same rules. The spec's "The asker" says who the asker is. With no asker, she stays silent here; 02 adds calls.
- When a thread cannot open, she replies inline and logs the error.
- The answer ends with the named link line instead of the bare link. The bot writes it.
- The bot stores each thread and its archive state from Discord's thread events. A deleted thread counts as the deletion of every logged post in it.
- `/forget-me` clears the player as asker and the titles of their threads, and a thread row goes 180 days after its last post.
- The core's outputs stay a list of actions. Opening a thread is a new action that the posting layer performs.

The channel's current conversation rule stays for conversations with no thread. Other members and the operator in a thread keep today's behavior until 02.

Docs: the pinned note says that answers come in a thread. The server doc says which permissions she needs in #help.

## Acceptance criteria

- [x] An answer, a hand-off and an explicit decline each open a thread on the message, and silence opens none. (`discordBotThreads`: "opens a thread for an answer / a hand-off / an explicit decline", "opens none when the bot stays silent")
- [x] The thread takes the title from the check. An empty title, one with a mention or link, and an explicit message take the fixed name. ("the thread name", 9 unusable titles and the cut; the explicit case is in "opens a thread for…")
- [x] A follow-up in the thread a day later gets an answer that saw the thread's earlier posts. ("answers a follow-up a day later")
- [x] A new question in the channel from the same player opens a second thread. ("is left by a new channel question")
- [x] Two messages sent before her first post open one thread, and the second message is in its conversation. ("open one thread, and the second is answered in it after the first", and when a resume replays the second)
- [x] A thread opened by hand on a player's message has that player as the asker. One the operator opened on their own message has no asker. ("a thread opened by hand")
- [x] A failed thread gives an inline reply, and the error is logged. ("when a thread cannot open")
- [x] Her first post in a new thread pings nobody. ("pings nobody as the first post of a thread"; a hand-off still mentions the operator)
- [x] The answer ends with `📖 Read more: [section heading](<url>)`, also when the heading holds brackets. An answer with no section has no such line. (`discordBotGuide`: "names the section by its heading, whatever signs the heading holds", "adds no link for an unknown section")
- [x] A deleted thread removes its logged posts. A restart loses no thread state. ("goes with a deleted thread", "is the same after a restart", "follows its archive state")

For you: After the deploy, ask a question in #help from a second account and read the thread name: does it say what the problem is?
For you: In the testing channel, post two messages quickly and see if Discord adds its own "started a thread" line to the channel.

## Landed

The spec session ruled on seven intent questions for this ticket. The spec holds them. Beyond the list above:

- The messages of one player wait for each other, so a second question sees the thread and the answer to the first.
- Missed history from before the newest `/forget-me` is not logged. A reconnect reads a thread from its start, which brought erased posts back. One new row, `discord_last_forget`, holds the time and no player.
- A thread on one of her inline answers holds the question that answer was for.
- The database gains two tables and a column, so the API and the bot deploy together.
- Known limit, for 08: a `/forget-me` that runs while she posts to that player can leave the player's id on the new thread and reply rows. The window is the Discord calls of that post. Reply rows had it before this ticket.

**Not verified**

- Nothing ran against Discord. `gateway.js` has no unit tests. It ran offline on the real discord.js 14.28.1 with stubbed REST calls: open, follow-up, existing thread, missing permission, archive, delete and reconnect.
- That the check model writes good titles. No real model call was made.
- Her permissions in #help itself.
- That Discord reports the reopening of an archived thread before the message that reopens it. If it does not, the bot reads the thread at that message.

**For you**

- After the deploy, ask a question in #help from a second account and read the thread name: does it say what the problem is?
- In the testing channel, post two messages quickly and see if Discord adds its own "started a thread" line to the channel.
- Before the deploy, check her #help permissions against the table in `docs-internal/server.md` (FormamorphServer), and post the new pinned note from `docs-internal/discord-bot-texts.md`.
