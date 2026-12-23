# 08: Deletion, Edits and Expiry

Status: done
Blocked by: 07
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Spec: `docs-internal/specs/discord-bot-threads/spec.md` (Q18, Q19; section "Storage, deletion and retention")

Model rationale: high by rule: the erasure promises in the privacy policy, across two processes and a reconnect.

## What to build

A player deletes a post or runs `/forget-me`, and nothing she saved from it remains.

- A deleted source post, its author's `/forget-me`, or a deleted thread removes the saved answer, its vectors and its sources in the same transaction as the post's own rows. Its staff post goes too. No model is needed, so it works while she is paused.
- The thread is saved again only after a new operator post or a forced solve. A rejection stays with the thread, and the asker's forced solve then saves nothing.
- An edited source post clears the saved text at once, and the staff post shows "Being rewritten". The hourly run writes it again. After an operator's edit it has its old state back. After a player's edit it is a draft.
- A delete or edit finds the saved answer by message id, also when the log row has expired. After a fresh connect, the bot fetches each source whose log row is gone and treats a missing one as deleted.
- `/forget-me` already clears the player as asker and the titles of their threads (01) and their ratings (04). Keep both working with saved answers.
- A `/forget-me` that runs while she posts to that player leaves no row with their id. Since 01 it can leave one on the new thread and reply rows.
- An answer in use with an operator post has no end date. Every other one goes after 180 days. Thread rows already go 180 days after the last post (01). A saved answer outlives its thread row.
- The bot's hourly run removes expired answers with their staff posts. The API's sweep leaves them alone.

Docs: the privacy policy covers the contributor id that is kept, and what a deletion, an edit and `/forget-me` do. The spec session mirrors the landing site's page.

## Acceptance criteria

- [x] Deleting a source post removes the answer from storage and search at once and deletes its staff post, also while the bot is paused. (`tests/discordBotErasure.test.js`, "a deleted source")
- [x] `/forget-me` by the asker, and by another member whose post was used, each do the same. No row keeps that player's id except an ignore setting. (same file, "/forget-me": both cases read every `discord_*` table for the id)
- [x] A player's edit clears the old text at once, and the rewrite is a draft. An operator's edit returns the old state, a rejection included. (same file, "an edited source")
- [x] `/forget-me` during a post to that player, between opening the thread and storing the reply, leaves no row with their id. (same file, "… leaves no row with the id of who ran it", at four moments)
- [x] A delete and an edit each work when the log row of the source has expired. (same file, "a source whose log row expired")
- [x] A source deleted while the bot was offline, with its log row expired, is found after a fresh connect. A network error does not count as a deletion. (same file, "is looked for after a fresh connect" and "stays through an error"; the Discord side by an offline probe, see below)
- [x] After a rejection and a deletion, the asker's Mark solved saves nothing. (same file, "after a rejection leaves nothing …")
- [x] At 180 days a draft, a rejected answer and one without an operator post are gone with their staff posts. One in use with an operator post stays. (same file, "180 days")
- [x] A staff post that could not be deleted is tried again hourly until it is gone. (same file, "is tried again every hour until it is gone")
- [x] The API's sweep removes no saved answer. (same file, "are not the API's to count")
- [x] The privacy policy fits its size cap and matches each rule above. (`tests/publishPolicy.test.js` for the cap (26,600 of 40,000 characters); each rule read against the code by a second reviewer)

For you: Read the Discord bot section of the privacy policy before you publish it.
For you: After the deploy, delete a test post that a saved answer used and check that its staff post disappears.

## Landed

- A thread and a saved answer each remember a player's edit, so a delete and a forced solve after it still give a draft.
- The saved answer keeps the asker's id. Without it, `/forget-me` could not find the answer once the thread row had expired. The policy says so.
- `/forget-me` takes the mention of its player out of every logged post. A later edit of that post, which brings Discord's text again, does not bring the mention back.
- With no staff channel set, a post whose text was cleared stays at "Being rewritten" until a channel is set.
- A channel that a fresh connect could not read is read again by the hourly run.
- The review also found four older gaps of the same promise, now closed: a post deleted while missed history is read, a pair or a saved answer embedded while its text goes, and a note written during `/forget-me`.

**Known limits**

- A rejection, and the mark of a player's edit, live on the thread row and the answer. When both have expired, they are gone.
- A fresh connect reads 50 pages of a channel. A post older than that, still in the log and deleted while the bot was offline, stays. The log names the date. (Removed by the [Help Catch-up spec](../../help-catch-up/spec.md): a fresh connect reads back to the oldest logged post.)

**Not verified**

- Nothing ran against Discord or a real model.
- `gateway.js` has no unit tests. A throwaway probe ran it offline on the real discord.js 14.28.1 classes: missed edits, the source lookup (gone, no access), and the hourly retry.

**For you**

- Read the Discord bot section of the privacy policy before you publish it.
- After the deploy, delete a test post that a saved answer used and check that its staff post disappears.
- Publish the policy first, then deploy tickets 06, 07 and 08 together.
