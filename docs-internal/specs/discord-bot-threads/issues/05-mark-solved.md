# 05: Mark Solved

Status: ready-for-human
Blocked by: 04
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Spec: `docs-internal/specs/discord-bot-threads/spec.md` (Q9, Q14, Q16, Q28, Q29, Q30, Q31; sections "Buttons" and "Solved and saved answers")

Model rationale: high by rule: concurrency. Her own ✅ removal and the operator's arrive as the same event.

## What to build

The asker presses **Mark solved**, and the question in #help gets a ✅. Anyone who scrolls the channel sees which questions have a fix.

- Only her newest post in a thread has the button, a hand-off and a decline included. It moves when she posts again.
- The asker and the operator can press it. It turns green and reads "Solved". A second press reopens the thread.
- Anyone else gets the private note, and nothing changes.
- She puts her ✅ on the question in #help. A thread with no such message gets it on its first post, or nowhere when the thread is archived.
- The operator's ✅ on the question or on any post in the thread also marks it solved. Removing her ✅ reopens the thread.
- Discord does not say who removed a reaction. The core records the new state before it removes its own ✅, and ignores the event that follows.
- She never reopens an archived thread only to change a button.

This ticket saves no answers, and no model judges a thread. 06 adds both.

Docs: the pinned note names Mark solved.

## Acceptance criteria

- [x] The asker and the operator can each mark a thread solved and reopen it. The button and the ✅ agree after each press. ("by the asker / the user marks the thread and its question solved, and a second one reopens both")
- [x] Another member's press shows them the private note and changes no state. ("by another member shows them the private note and changes nothing, in either state")
- [x] After a second answer, only the newer post has Mark solved, and both keep their ratings. ("is only the newest one, with the state of the thread…")
- [x] A hand-off post has Mark solved and no ratings. ("is a hand-off… / a decline, with no ratings")
- [x] The operator's ✅ on the question, and on a post in the thread, each mark it solved. Another member's ✅ does nothing. (the "the user's ✅" tests)
- [x] Removing her ✅ reopens the thread. Her own removal causes no second change. (the "the removal of the bot's ✅" tests, also with her own removal reported late)
- [x] A thread with no message in #help gets the ✅ on its first post. An archived one gets none, with no error. (the "where the ✅ goes" tests)
- [x] The solved state survives a restart. ("keeps the solved state, the button and the ✅")

For you: In the testing channel, remove her ✅ as a server admin and check that the button goes back to "Mark solved".
For you: Press a button in an archived thread. If Discord refuses it, tell the spec session, since that becomes a known limit.

## Landed

The spec session ruled on nine intent questions for this ticket. The spec holds them. The code is in `src/discordBot/solved.js`, and the tests are in `tests/discordBotSolved.test.js`. Beyond the list above:

- The button has two ids, `solve` and `reopen`. A press on an outdated button does what its words say, and never the opposite.
- A removal of her ✅ counts only after Discord confirms that it is gone. Her own removal can be reported after the thread was solved again.
- A press or an operator ✅ that comes while she checks a removal wins.
- After a restart she compares her ✅ with the stored state in the history she already reads. A confirmed difference reopens the thread.
- When the question is deleted, her ✅ moves to the thread's first post.
- A thread on the question and one on her inline answer to it share one ✅. It goes when both are reopened.
- The database gains five columns, so the API and the bot deploy together.

Known limits:

- A question deleted while the bot is offline takes the ✅ along. The next reopen and solve puts it on the first post.
- A thread with no message in #help can be reopened while it is archived. Its ✅ then stays until the thread is solved and reopened again.
- The "first post" is the oldest one she logged. After the asker's `/forget-me` that can be a later post, or none.
- A post whose rows `/forget-me` deleted keeps its Mark solved, and loses its 👍 and 👎 at the next change.

**Not verified**

- Nothing ran against Discord. The wiring in `src/discordBot/gateway.js` ran offline on the real discord.js 14.28.1 with stubbed REST calls: the reaction events, a press, the private note, the button edit, and adding, removing and reading her ✅. The reconnect read did not run.
- Whether Discord accepts a press in an archived thread.

**For you**

- In the testing channel, remove her ✅ as a server admin and check that the button goes back to "Mark solved".
- Press a button in an archived thread. If Discord refuses it, tell the spec session, since that becomes a known limit.
- Read the private note (`NOT_YOURS_TO_SOLVE` in `src/discordBot/persona.js`): "Only the person who asked can mark this solved or open it again."
- Read the new **Press Mark solved** line in the pinned note (`docs-internal/discord-bot-texts.md`).
