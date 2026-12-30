# 02: Say on the Staff post what was left out

Status: ready-for-agent
Blocked by: 01
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: Default rule: the spec gives both texts word for word, and the Rewrite follows the path of an edited source. No named risk.

## What to build

A draft's Staff post says why a post of the user is missing from it. When the user edits a post that was left out, Morphie writes the answer again.

See "The Staff post" in the spec. The two lines and their conditions are there. They come from the stored rows at each sync, through the helper of ticket 01. No schema change.

## Acceptance criteria

- [ ] A draft shows the explicit line when its thread holds an explicit post of the user.
- [ ] A draft shows the image line when its thread holds a post of the user that is only images, and none was read. With both kinds of post, it shows both lines.
- [ ] An answer in use, an approved one and a rejected one show neither line.
- [ ] A line goes when the user presses ✅ or ❌, and when the post is deleted.
- [ ] The user edits a left-out post in a thread that has a Saved answer. The Staff post shows that the answer is being rewritten. The next hourly run makes one summary that holds the new text, and the answer stays a draft.
- [ ] The same edit in a thread with a rejected answer leaves it rejected. In a thread with no Saved answer, it starts no Rewrite.
- [ ] An edit event that changes no text and no images starts no Rewrite.
- [ ] An edit of a post of the user that was read and is not a source starts no Rewrite, as today.
- [ ] A Staff post with both lines and a long answer stays within Discord's limit for one message.
- [ ] `docs-internal/discord-bot-texts.md` holds both lines. `docs-internal/server.md` says when they show, and that an edit of a left-out post starts a Rewrite.

For you: Deploy after this ticket and before ticket 03 lands. Only the bot restarts. Then look at a draft in the staff channel, and see if the lines read well.
