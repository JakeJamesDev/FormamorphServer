const db = require('../config/db');

/**
 * 👍 and 👎 on the Discord help bot's posts. `schema/tables` says what a row holds.
 */
const DiscordReaction = {
  /**
   * @param {Object} row
   * @param {string} row.messageId - The bot's post
   * @param {string} row.userId - Who reacted
   * @param {string} row.emoji
   * @param {string} row.createdAt - ISO instant
   */
  add: ({ messageId, userId, emoji, createdAt }) => {
    db.prepare(`
      INSERT OR IGNORE INTO discord_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)
    `).run(messageId, userId, emoji, createdAt);
  },

  /**
   * Take reactions off a post: one person's emoji, every person's emoji, or every reaction.
   *
   * @param {Object} match
   * @param {string} match.messageId
   * @param {string} [match.userId]
   * @param {string} [match.emoji]
   */
  remove: ({ messageId, userId = null, emoji = null }) => {
    db.prepare(`
      DELETE FROM discord_reactions
      WHERE message_id = @messageId AND (@userId IS NULL OR user_id = @userId) AND (@emoji IS NULL OR emoji = @emoji)
    `).run({ messageId, userId, emoji });
  },

  /**
   * @param {string} messageId
   * @returns {{ userId: string, emoji: string }[]}
   */
  on: (messageId) => db.prepare(`
    SELECT user_id AS userId, emoji FROM discord_reactions WHERE message_id = ? ORDER BY created_at, user_id
  `).all(messageId)
};

module.exports = DiscordReaction;
