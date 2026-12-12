# 03: The /ignore-me Command

Status: ready-for-human
Blocked by: 02
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: medium
Spec: `docs-internal/specs/discord-bot-threads/spec.md` (Q32 to Q35; section "Ignored players")

Model rationale: medium by rule: clear scope that the tests check. It copies the shape of `/forget-me`.

## What to build

A player who wants only human help runs `/ignore-me`. Morphie stops replying to them, and the same command turns her back on.

- The command is open to every member, works while the bot is paused, and replies privately with the new state.
- While it is on, their posts are logged but get no check, no image read, no hand-off and no limit slot. This covers the channel and every thread, also ones she is already in.
- A call (02) still gets one answer under the normal rules. They stay ignored.
- Turning it on deletes the player's note, and none is written while it is on.
- `/forget-me` keeps the setting, and its reply says so.
- She still answers other members who call her in a thread the ignored player started.

Docs: the privacy policy's Discord section says what the command stops, that posts are still logged and can be used, and that the setting stays after `/forget-me`. The pinned note and the server doc name the command.

## Acceptance criteria

- [x] Running it twice turns it on and then off, and each private reply names the new state. ("turns on and then off, and each reply names the new state", and the same while paused)
- [x] An ignored player's question makes no model call and no post, in the channel and in a thread. ("an ignored player's post", both with an image)
- [x] A mention from an ignored player gets one answer, and their next plain post gets none. ("in the channel gets one answer in a thread, and the next plain post gets none", and in a thread by a mention and by a Reply)
- [x] Turning it on deletes their note, and a finished conversation writes none. ("the note of an ignored player")
- [x] `/forget-me` leaves them ignored and says so. For a player who is not ignored, its reply is unchanged. ("stays after /forget-me, whose reply says so only to an ignored player")
- [x] The setting survives a restart and the retention sweep. ("stays after a restart and the retention sweep")
- [x] The operator still makes a pair by answering an ignored player. ("still makes a pair when the user answers it")
- [x] The privacy policy fits its size cap, and its Discord section covers the command. (23,288 of 40,000 characters, measured once; a new paragraph after `/forget-me` and a line in the retention list)

## Landed

The spec session ruled on nine intent questions for this ticket. The spec holds them. The tests are in `tests/discordBotIgnore.test.js`. Beyond the list above:

- When an ignored player calls her in the channel right after their own question, she reads that question. She checks it first, and it joins the new thread when she posts there.
- Turning it on while she writes an uncalled answer drops the answer and gives the limit slot back.
- A note the model is writing is dropped too, also when the player turns the setting on and off again during the call.
- The operator can't turn it on. A private reply says that she answers them only when they call.
- The database gains one table (`discord_ignored_players`), so the API and the bot deploy together.

Known limits:

- When a player turns it on during a check, the model calls for that one message still run. Their result is dropped.
- When a player turns it on in the moment Discord receives an answer, that answer still appears.

**Not verified**

- Nothing ran against Discord, and `discord.js` is not installed in this checkout. The registration of the command in the gateway was only read.
- No real model call was made.
- The policy's "Last updated" date is still 10 December. It changes when the policy is published.

**For you**

- Read the reply texts (`IGNORE_REPLIES` in `src/discordBot/persona.js`), the new line of the pinned note (`docs-internal/discord-bot-texts.md`), and the policy paragraph. Change any wording you don't like.
- After the deploy, run `/ignore-me` in the testing channel from a second account. Post a question, mention Morphie, then run the command again.
