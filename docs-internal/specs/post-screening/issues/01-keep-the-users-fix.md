# 01: Keep the user's fix in a Saved answer

Status: ready-for-human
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

- [x] The user calls Morphie with a fix, the check fails, and the asker presses Mark solved. The summary request holds the fix, and the answer is in use. Verified: test "is read by the summary of Mark solved when its check failed, and the answer is in use".
- [x] The same with no press: the asker says that it works, and the hourly run writes the answer with the fix. Verified: test "is read by the hourly run too, after the asker says that it works".
- [x] The next answer in the thread also reads a post of the user whose check failed. Verified: test "is read by the next answer in the thread, and a player's failed post is not".
- [x] A player's post whose check failed is handled as today. Verified: the same test, and the earlier tests "waits for a check that fails" and "goes on without a post whose check fails".
- [x] Each of these gives a draft: a read post then an explicit one; an explicit post then plain chat; a post with only an unread image; an explicit post after a rejection. Verified: tests "gives a draft: ..." and "gives a draft after a rejection".
- [x] An answer that the user approved becomes a draft after a newer explicit post of theirs. This also holds when the summary gives no new text. Verified: tests "makes an approved answer a draft after a summary with a new text / no text / three unusable outputs".
- [x] A sticker after a ✅ changes nothing. An explicit post from before the ✅ changes nothing either. Verified: tests "counts for nothing after a ✅ ..." (sticker, bare mention) and "changes nothing when it is from before the ✅".
- [x] A post of the user with typed text and an unread image counts as read. A post with only a mention of the bot and an unread image counts as left out. Verified: tests "counts as read when it has typed text beside an unread image" and "gives a draft: a mention of the bot with an unread image".
- [x] A post of the user older than the newest 100 posts does not count as left out. Verified: test "does not count when it is older than the newest 100 posts".
- [x] After a player edits a source, only a newer post of the user can put the answer in use, as today. Verified: test "is not made up for by an older read post after a player's edit of a source".
- [x] The query finds each case of "Old answers" in a scratch database: in use with no cited post of the user, in use with a failed or explicit post of theirs in the thread, and a draft that Mark solved would put back in use. It leaves out answers that the user decided on. Its text is in the `## Landed` section, with neutral names only. Verified: `tests/discordBotOldAnswers.test.js` runs the SQL file on the scratch database.
- [x] GLOSSARY.md (**Saved answer**) and the bot section of `docs-internal/server.md` give the new in-use rule. Verified: both texts changed.

For you: After the deploy of 01 and 02, the spec session runs the query read-only and gives you the list in chat. You reject the wrong answers on their Staff posts.

## Landed

The tests named above are in `tests/discordBotSavedAnswers.test.js`. The spec session's rulings on a bare mention, a Rewrite and each end without new text are built too. The repo has no mutation check, so 15 faults of the in-use rule were put in by hand. A test failed for each.

The full suite takes 48 s after the change. The time before it was not measured.

The query for the old answers is also in `docs-internal/specs/post-screening/old-answers.sql`:

```sql
-- Saved answers to look at again ("Old answers" in spec.md). Read-only.
-- It lists answers in use, and drafts that Mark solved puts back in use, without a decision of the user.
WITH cfg AS (
  SELECT json_extract(value, '$.userId') AS user_id FROM settings WHERE key = 'discord_bot'
),
candidates AS (
  SELECT thread_id, state, question, answer FROM discord_saved_answers
  WHERE decided = 0 AND COALESCE(prior_decided, 0) = 0
    AND (state = 'in_use' OR (state = 'draft' AND prior_state = 'in_use'))
),
-- The messages each thread was started on, as `DiscordHelpLog.threadSide` finds them.
started AS (
  SELECT thread_id, thread_id AS message_id FROM candidates
  UNION SELECT c.thread_id, r.player_message_id FROM candidates c JOIN discord_replies r ON r.message_id = c.thread_id
  UNION SELECT c.thread_id, h.message_id FROM candidates c JOIN discord_help_log h ON h.thread_id = c.thread_id
),
flagged AS (
  SELECT c.thread_id, c.state,
    NOT EXISTS (
      SELECT 1 FROM discord_saved_answer_posts p, cfg WHERE p.thread_id = c.thread_id AND p.author_id = cfg.user_id
    ) AS cites_no_post_of_user,
    EXISTS (
      SELECT 1 FROM discord_help_log h, cfg
      WHERE h.author_id = cfg.user_id AND h.screen IN ('failed', 'explicit') AND (
        h.channel_id = c.thread_id
        OR h.message_id IN (SELECT message_id FROM started s WHERE s.thread_id = c.thread_id)
        OR h.reply_to IN (SELECT message_id FROM started s WHERE s.thread_id = c.thread_id)
      )
    ) AS has_failed_or_explicit_post,
    c.question, c.answer
  FROM candidates c
)
SELECT * FROM flagged
WHERE cites_no_post_of_user OR has_failed_or_explicit_post
ORDER BY CAST(thread_id AS INTEGER);
```

**Not verified**

- The query on production data. The ticket forbids that run.

**For you**

- After the deploy of 01 and 02, the spec session runs the query read-only and gives you the list in chat. You reject the wrong answers on their Staff posts.
