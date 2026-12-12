# 04: Rating Buttons

Status: ready-for-human
Blocked by: 03
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Spec: `docs-internal/specs/discord-bot-threads/spec.md` (Q22, Q23, Q25, Q28, Q30, the button shape; sections "Buttons" and "Search and ratings")

Model rationale: high by rule: prompt and output text (the ids an answer used), and Discord's 3-second limit on a press.

## What to build

Every answer shows 👍 and 👎 buttons with counts. A player presses one, and the count changes at once.

- The buttons sit on the last part of each answer. A hand-off and a decline have none. The shape is in the spec's "Buttons" section, from the prototype.
- A press is a new core event. The row updates first, and any other work comes after.
- A second press takes a rating back. The other button moves it. One member has one rating per answer.
- Buttons work after a restart, since each id holds only its action.
- Emoji reactions on her posts no longer count as ratings.
- A 👎 from the asker, when the operator is not in the thread, posts the fixed hand-off line once per thread. It shares 02's one hand-off.
- A rating does nothing else by itself. A 👍 from the asker or the operator makes a bot pair, as the emoji does today, until 06 replaces that in threads.
- Each answer stores which past answers it used and which guide section it linked. The answer model returns the ids it used. Ids it was not given are dropped.
- An edit event for one of her own posts is ignored.

Docs: the privacy policy says that ratings are stored by button. The pinned note names the buttons.

## Acceptance criteria

- [x] An answer in three parts has the row on the last part only, and its rating belongs to the whole answer. ("puts them on the last part of a long answer only", "on a three-part answer makes the whole answer a past answer")
- [x] A press shows the new count. A count of zero shows only the emoji. ("counts for each member, takes a rating back, and moves one to the other button")
- [x] A second press takes the rating back, and the other button moves it. (the same test)
- [x] A press on an answer from before a restart counts. ("counts on an answer from before a restart")
- [x] A 👍 reaction changes nothing. ("an emoji reaction, on or off, changes nothing")
- [x] The asker's 👎 pings the operator once per thread. It pings nobody when the operator is in the thread, when the thread had a hand-off, or when another member presses. (the "the asker's 👎" tests)
- [x] An answer stores the past answers it used and its guide section. An invented id is not stored. (the "what an answer used" tests)
- [x] A button update leaves the logged answer text unchanged. ("an edit event for it leaves the logged text as the bot wrote it")
- [x] `/forget-me` and retention remove ratings as they remove reactions today. (the "/forget-me and retention" tests)

For you: After the deploy, press both buttons on a real answer, on a phone and on a computer.

## Landed

The spec session ruled on eleven intent questions for this ticket. The spec holds them. The tests are in `tests/discordBotRatings.test.js`. Beyond the list above:

- The asker's 👎 waits for an answer she is writing in the same thread. When that answer hands off, no second line goes out.
- When someone opens a thread by hand on an inline answer, its player's 👎 posts the line in that thread. With no thread, the rating is stored and nothing is posted.
- While the bot is paused or over the ceiling, a 👎 counts and posts no line. While it is disabled, a press only takes a rating back.
- A past answer's stored source is its message id (`discord_answer_sources`), so a deleted pair's row id can't point to another answer.
- `/forget-me` or a delete during the embed of a 👍'd answer no longer leaves a pair behind.
- The gateway still sends reaction events, with their intent and partials. The core ignores them until 05 uses them for the ✅.
- The database gains one table (`discord_answer_sources`), so the API and the bot deploy together.

Known limits:

- After `/forget-me`, the buttons on older posts can still show the old counts.
- When two members press at the same moment, the older count can show until the next press. The stored ratings are right.

**Not verified**

- Nothing ran against Discord, and `discord.js` is not installed in this checkout. The button wiring in `src/discordBot/gateway.js` was read against the 14.28.1 source only.
- No real model call was made, so it is not known how well the answer model names the past answers it used.
- The policy's "Last updated" date is still 10 December. It changes when the policy is published.

**For you**

- After the deploy, press both buttons on a real answer, on a phone and on a computer.
- Read the line after a 👎 (`FIXED_REPLIES.missed` in `src/discordBot/persona.js`): "Sorry, I missed on that one, so I'm calling in a human helper."
- Read the new lines in the pinned note (`docs-internal/discord-bot-texts.md`) and the policy's Discord section. Change any wording you don't like.
