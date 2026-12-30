# 01: Keep the user's fix in a Saved answer

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: Default rule: the defect is reproduced, the spec states the in-use rule in full, and there is no migration, prompt change or concurrency change.

## What to build

A failed check no longer hides a post of the user from an answer or a summary. A Saved answer goes in use without the user's ✅ only when the summary read a post of theirs and left out none. Otherwise a solved thread gives a draft.

See "Step 1: the small fix" in the spec for the meaning of "read" and "left out". One helper decides which posts of the user were left out. Ticket 02 uses it for the Staff post, so it must work from stored rows alone.

This ticket also writes the read-only query of "Old answers". It does not run it on production.

No new module and no schema change. An explicit post of the user stays hidden from answers and summaries, as today.

## Acceptance criteria

- [ ] The user calls Morphie with a fix, the check fails, and the asker presses Mark solved. The summary request holds the fix, and the answer is in use.
- [ ] The same with no press: the asker says that it works, and the hourly run writes the answer with the fix.
- [ ] The next answer in the thread also reads a post of the user whose check failed.
- [ ] A player's post whose check failed is handled as today.
- [ ] Each of these gives a draft: a read post then an explicit one; an explicit post then plain chat; a post with only an unread image; an explicit post after a rejection.
- [ ] An answer that the user approved becomes a draft after a newer explicit post of theirs. This also holds when the summary gives no new text.
- [ ] A sticker after a ✅ changes nothing. An explicit post from before the ✅ changes nothing either.
- [ ] A post of the user with typed text and an unread image counts as read. A post with only a mention of the bot and an unread image counts as left out.
- [ ] A post of the user older than the newest 100 posts does not count as left out.
- [ ] After a player edits a source, only a newer post of the user can put the answer in use, as today.
- [ ] The query finds each case of "Old answers" in a scratch database: in use with no cited post of the user, in use with a failed or explicit post of theirs in the thread, and a draft that Mark solved would put back in use. It leaves out answers that the user decided on. Its text is in the `## Landed` section, with neutral names only.
- [ ] GLOSSARY.md (**Saved answer**) and the bot section of `docs-internal/server.md` give the new in-use rule.

For you: After the deploy of 01 and 02, the spec session runs the query read-only and gives you the list in chat. You reject the wrong answers on their Staff posts.
