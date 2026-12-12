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
  `).all(messageId)
};

module.exports = DiscordReaction;
