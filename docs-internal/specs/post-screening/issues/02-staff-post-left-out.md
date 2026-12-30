# 02: Say on the Staff post what was left out

Status: ready-for-human
Blocked by: 01
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: Default rule: the spec gives both texts word for word, and the Rewrite follows the path of an edited source. No named risk.

## What to build

A draft's Staff post says why a post of the user is missing from it. When the user edits a post that was left out, Morphie writes the answer again.

See "The Staff post" in the spec. The two lines and their conditions are there. They come from the stored rows at each sync, through the helper of ticket 01. No schema change.

## Acceptance criteria

- [x] A draft shows the explicit line when its thread holds an explicit post of the user. Verified: "says that it left out an explicit post of the user".
- [x] A draft shows the image line when its thread holds a post of the user that is only images, and none was read. With both kinds of post, it shows both lines. Verified: "says that it left out a post of only images that were not read", "… both".
- [x] An answer in use, an approved one and a rejected one show neither line. Verified: "shows no line on an answer still in use", "loses the line when the user presses ✅" and "❌".
- [x] A line goes when the user presses ✅ or ❌, and when the post is deleted. Verified: "loses the line when the user presses ✅" and "❌", "… when the post is deleted".
- [x] The user edits a left-out post in a thread that has a Saved answer. The Staff post shows that the answer is being rewritten. The next hourly run makes one summary that holds the new text, and the answer stays a draft. Verified: "writes a draft again with the new text of an explicit post" and "… only unread images".
- [x] The same edit in a thread with a rejected answer leaves it rejected. In a thread with no Saved answer, it starts no Rewrite. Verified: "writes a rejected answer again and leaves it rejected", "… no saved answer".
- [x] An edit event that changes no text and no images starts no Rewrite. Verified: "writes nothing again when the edit changes no text and no images".
- [x] An edit of a post of the user that was read and is not a source starts no Rewrite, as today. Verified: "writes nothing again after an edit of a post that was read and is no source".
- [x] A Staff post with both lines and a long answer stays within Discord's limit for one message. Verified: "keeps both lines and a long answer within one message".
- [x] `docs-internal/discord-bot-texts.md` holds both lines. `docs-internal/server.md` says when they show, and that an edit of a left-out post starts a Rewrite. Verified: read the diff of both files.

For you: Deploy after this ticket and before ticket 03 lands. Only the bot restarts. Then look at a draft in the staff channel, and see if the lines read well.

## Landed

The new tests are in `tests/discordBotLeftOut.test.js`. The 1,084 bot tests pass. The full suite takes 54 s after the change (`npm test` gate, before the review fixes). The time before it was not measured here; ticket 01 reported 48 s.

Built beside the criteria, from the spec session's rulings:

- The lines show only under the draft line.
- An edit of a post that no judgment covered starts no Rewrite ("keeps the text of an approved answer …").
- An edit or a delete of a left-out post during a running summary drops that summary ("reads the new text when the edit comes while a summary writes …").

**Not verified**

- Nothing ran against Discord or a real model.

**For you**

- Deploy after this ticket and before ticket 03 lands. Only the bot restarts. Then look at a draft in the staff channel, and see if the lines read well.
- A Rewrite after such an edit shows "Someone edited a message it came from." A left-out post is not a message the answer came from. Change the text if it reads wrong.
