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
