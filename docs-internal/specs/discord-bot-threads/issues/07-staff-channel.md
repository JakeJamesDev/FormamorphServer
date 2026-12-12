# 07: Staff Channel

Status: ready-for-human
Blocked by: 06
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Spec: `docs-internal/specs/discord-bot-threads/spec.md` (Q12, Q15, Q20, Q23; section "Staff channel")

Model rationale: high by rule: concurrency (the operator's decision against a rewrite that is running) and new stored state.

## What to build

Each saved answer is one post in a private staff channel. The operator goes down the list and presses ✅ or ❌.

- The setting gains the staff channel id, or null. With null, nothing is posted there and drafts wait. Stored settings from before the field stay valid.
- A post holds the state, the question, the answer, a link to the thread, and the ratings of the answers that used it. It pings nobody.
- It has two emoji-only buttons. The current decision is green for ✅ and red for ❌, and the other button stays gray.
- ✅ puts a draft in use, or marks one in use as reviewed. ❌ rejects it and removes her ✅ from the question. The other button undoes either.
- Only the operator's press counts. Anyone else gets a private note.
- A decision lasts. Later posts from players add "New posts since your decision" with no model call. An operator post in the thread writes a new answer, in use.
- The post changes when its answer changes. A failed edit or delete is stored and tried again hourly.

Docs: the server doc explains the setting and the buttons. The privacy policy says that a copy is in a private staff channel.

## Acceptance criteria

- [x] An answer in use and a draft each make one post that names its state and links to the thread. Test: "of … names its state, links its thread, holds the text, and pings nobody (an answer in use, a draft)".
- [x] ✅ on a draft makes search return it. ❌ stops that and removes her ✅ from the question. Tests: "puts a draft in use, so that the next player gets it"; "takes an answer out of use and her ✅ off the question, and the ✅ button undoes both".
- [x] After ❌, pressing ✅ puts it back in use, with her ✅ back on the question. Test: the second one above.
- [x] Another member's press shows a private note and changes nothing. Test: "is another member's …: they get a private note, and nothing changes (approve, reject)".
- [x] After a rejection, a "thanks" from the player and 24 quiet hours change nothing. After an approval, neither does "doesn't work". Both add the note to the post and make no model call. Test: "of … outlasts a post from the player and quiet days, with a note and no model call for the answer (rejection, approval)".
- [x] An operator post after a rejection gives a new answer in use, in the same staff post. Test: "of rejection ends with a new post of the user, whose answer is in use in the same staff post".
- [x] A decision made while a rewrite runs is not overwritten by it. Tests: the cases under "a decision while a rewrite runs".
- [x] A null channel posts nothing, and saved answers still work. A setting stored before this field passes validation. Tests: "… posts nothing, and saved answers still work (null, missing)"; the setting test in `tests/discordBot.test.js`.
- [x] The ratings line shows the 👍 and 👎 of the answers that used the saved answer, and a 👎 leaves it in use. Test: "counts everyone's 👍 and 👎 on the answers that used it, and a 👎 leaves it in use".
- [x] A failed staff edit is tried again at the next hourly run. Answers over the length limit still fit one post. Tests: "for an edit is made again by the next hourly run, and the decision counts meanwhile"; the four "over the length limit …" cases.

For you: Go through a few posts in the staff channel: is it quick to read and mark them?

## Landed

The spec session ruled on nine intent questions for this ticket. The spec holds them. The code is in `src/discordBot/staffChannel.js`, `solved.js` and `savedAnswers.js`, and the tests named above without a file are in `tests/discordBotStaffChannel.test.js`. Beyond the list above:

- The setting field is `staffChannelId`. It is optional, and it cannot be the #help channel.
- A ❌ covers every earlier post and drops a running rewrite for good. A ✅ also drops it, but an operator post that no judgment read yet still causes its rewrite. That rewrite is in use and stays approved.
- A ✅ on a post with an older text approves nothing. The post gets the new text, and the next press counts.
- The buttons work while the bot is paused. While it is disabled, a press is only acknowledged.
- Mark solved by the operator in the thread undoes a ❌ too, and brings an earlier approval back.
- A decision survives the loss of the thread's row, for example after the thread expires and a player posts again.
- A new channel id moves every post at the next hourly run. Null leaves the old posts where they are.
- The database gains one table and two columns, so the API and the bot deploy together.

Known limits:

- A staff post that the operator deletes by hand comes back only when its answer changes.
- The hourly run counts from the connect, so a restart moves a retry by up to an hour.
- Nothing deletes a saved answer yet. The staff post of a gone answer is deleted by code that only ticket 08 will use.

**Not verified**

- Nothing ran against Discord or a real model: no real press, post, edit or delete. The request bodies were checked offline with discord.js 14.28.1 and a stubbed REST client.

**For you**

- Go through a few posts in the staff channel: is it quick to read and mark them?
- Make the private channel and set `staffChannelId`. Morphie's role needs View Channel and Send Messages there.
- Deploy 06, 07 and 08 together, after you publish the privacy policy.
