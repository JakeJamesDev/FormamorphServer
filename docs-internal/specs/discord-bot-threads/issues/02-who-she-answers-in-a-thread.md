# 02: Who She Answers in a Thread

Status: ready-for-human
Blocked by: 01
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Spec: `docs-internal/specs/discord-bot-threads/spec.md` (Q2, Q3, Q5, Q17, Q21; sections "Threads and who she answers" and "Screening")

Model rationale: high by rule: prompt text (labels for each person), and the rule that no unchecked text reaches the answer model.

## What to build

Several people post in one thread. Morphie reads them all, answers the person who asked, and leaves when the operator arrives.

- Another member's post is context and gets no answer. A mention of her, or a Reply to one of her posts, is a call: she answers that person once. The call counts toward that member's limits.
- From the operator's first post in a thread she stays out, with no Reply or mention needed from them. A call brings her back for one answer.
- After a hand-off she answers the asker's next posts only when the check says she can. Otherwise she stays quiet. One thread pings the operator once, unless someone calls her.
- The operator's Reply in the channel to a question that has a thread counts as a post in that thread. With no thread it makes a pair, as today.
- A player's Reply in the channel to a message of an older thread is answered in that thread, with a ping.
- The models see each post labeled as the asker, another member, the operator, or Morphie.
- A post that no check has read is checked when it is first needed. Explicit and failed ones never reach the answer model.

## Acceptance criteria

- [x] Another member's question in the thread gets no answer. The asker's next answer saw that post. ("gets no answer and no model call, and the asker's next answer saw the post")
- [x] A mention and a Reply to her post each get one answer, also in a thread the operator is in. The next uncalled post gets none. ("a call in a thread": a mention in both forms, her role, a Reply, each for another member and for the asker in a held thread)
- [x] A plain operator post, with no Reply and no mention, stops her for the asker's later posts, also after a restart. ("stops her for the asker's later posts with one plain post, also after a restart")
- [x] A second hand-off verdict in one thread posts nothing and pings nobody. A called one pings. ("after a hand-off in a thread", also for a decline and for a hand-off that the answer model gives)
- [x] After a hand-off, an answerable post from the asker gets an answer. ("answers the asker's next post that she can answer")
- [x] The operator's channel Reply to a question with a thread holds that thread and makes no pair. With no thread it makes one. ("the operator's Reply in the channel")
- [x] A player's channel Reply to their older question is answered in the older thread and pings them. ("to their older question is answered in that thread and pings them")
- [x] A new channel question still gets an answer when the operator is in that player's older thread. ("leaves that player's new channel question with her")
- [x] An explicit post by another member never appears in an answer request. ("never has a post screened explicit in an answer request", and the same for a failed check)

For you: After the deploy, answer someone in a thread with two plain messages. Morphie should stay out until somebody mentions her.

## Landed

The spec session ruled on seven intent questions for this ticket. The spec holds them. Beyond the list above:

- The messages of one thread run in turn, whoever wrote them, so each answer sees the one before it.
- A post that no check read is checked in channel conversations too, not only in threads.
- An operator's Reply in a thread to one of her posts is a call. When she answers it, it makes no pair. When she stays silent, it teaches as before.
- After a reconnect, the history read starts from what the log held before the connect. An older operator post can no longer be skipped because a newer message came first.
- The database gains two columns (`discord_threads.handed_off`, `discord_help_log.image_count`), so the API and the bot deploy together.

Known limits:

- The bot goes live before it has read the history it missed. If the operator posted in a thread while she was offline, and the asker posts in the first seconds after the reconnect, she can still answer that one post.
- A player note can draw on a post that no check read. It already leaves out explicit and failed ones. More posts stay unchecked now, so 06 could check them before a note.

**Not verified**

- Nothing ran against Discord, and `discord.js` is not installed in this checkout. Three parts of the gateway were only read against the 14.28.1 source: her own role, the author of the message a Reply is to, and the history read above.
- No real model call was made, so the new prompt text is not tested on a model: the four labels, a lone "@Morphie", and "Thanks @Morphie".

**For you**

- After the deploy, answer someone in a thread with two plain messages. Morphie should stay out until somebody mentions her.
- In the testing channel, mention her with the role from Discord's @ menu in a thread, and see if she answers.
