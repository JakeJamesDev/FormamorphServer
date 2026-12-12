const db = require('../config/db');

/**
 * 👍 and 👎 ratings of the Discord help bot's answers. `schema/tables` says what a row holds.
 */
const DiscordReaction = {
  /**
   * Press one rating: it replaces the person's other one, and pressing their own again takes it back.
   *
   * @param {Object} row
   * @param {string} row.messageId - The bot's post that carries the answer's buttons
   * @param {string} row.userId - Who pressed
   * @param {string} row.emoji
   * @param {string} row.createdAt - ISO instant
   */
  toggle: ({ messageId, userId, emoji, createdAt }) => db.transaction(() => {
    const had = DiscordReaction.has({ messageId, userId, emoji });
    db.prepare('DELETE FROM discord_reactions WHERE message_id = ? AND user_id = ?').run(messageId, userId);
    if (had) return;
    db.prepare('INSERT INTO discord_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)')
      .run(messageId, userId, emoji, createdAt);
  })(),

  /**
   * @param {{ messageId: string, userId: string, emoji: string }} row
   * @returns {boolean} Whether the person's rating of the post is this one
   */
  has: ({ messageId, userId, emoji }) => Boolean(db.prepare(`
    SELECT 1 FROM discord_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?
  `).get(messageId, userId, emoji)),

  /**
   * @param {string} messageId
   * @returns {{ userId: string, emoji: string }[]}
   */
  on: (messageId) => db.prepare(`
    SELECT user_id AS userId, emoji FROM discord_reactions WHERE message_id = ? ORDER BY created_at, user_id
  `).all(messageId),

  /**
   * The ratings of one emoji that given people gave the bot's answers of a thread: in it, and in the channel to a
   * message that belongs to it or on the inline answer it was started on.
   *
   * @param {Object} query
   * @param {string} query.threadId
   * @param {string} query.emoji
   * @param {(string|null)[]} query.userIds
   * @returns {{ messageId: string, createdAt: string }[]}
   */
  inThread: ({ threadId, emoji, userIds }) => db.prepare(`
    WITH asked AS (
      SELECT ? AS message_id
      UNION SELECT player_message_id FROM discord_replies WHERE message_id = ?
      UNION SELECT message_id FROM discord_help_log WHERE thread_id = ?
    )
    SELECT r.message_id AS messageId, r.created_at AS createdAt
    FROM discord_reactions r JOIN discord_replies p ON p.message_id = r.message_id
    WHERE r.emoji = ? AND r.user_id IN (${userIds.map(() => '?').join(', ')}) AND p.rated = 1
      AND (p.channel_id = ? OR p.player_message_id IN (SELECT message_id FROM asked))
  `).all(threadId, threadId, threadId, emoji, ...userIds, threadId),

  /**
   * How many ratings of one emoji the answers that used a saved answer have, from everyone.
   *
   * @param {{ threadId: string, emoji: string }} query - The saved answer's thread
   * @returns {number}
   */
  countOnAnswersUsing: ({ threadId, emoji }) => db.prepare(`
    SELECT COUNT(*) AS count FROM discord_answer_sources s JOIN discord_reactions r ON r.message_id = s.answer_id
    WHERE s.kind = 'saved' AND s.source_id = ? AND r.emoji = ?
  `).get(threadId, emoji).count
};

module.exports = DiscordReaction;
