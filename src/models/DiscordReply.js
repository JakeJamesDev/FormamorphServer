const db = require('../config/db');

/**
 * Messages the Discord help bot posted. A long answer has one row per part.
 */
const DiscordReply = {
  /**
   * Record one posted message.
   *
   * @param {Object} row
   * @param {string} row.messageId - The bot's Discord message
   * @param {string} row.channelId - Where it was posted
   * @param {string} row.playerMessageId - The player message it answers
   * @param {string} row.playerId - The player's Discord user id
   * @param {number} row.part - 1 for the first part of an answer
   * @param {string} row.createdAt - ISO instant
   */
  record: ({ messageId, channelId, playerMessageId, playerId, part, createdAt }) => {
    db.prepare(`
      INSERT INTO discord_replies (message_id, channel_id, player_message_id, player_id, part, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(messageId, channelId, playerMessageId, playerId, part, createdAt);
  },

  /**
   * @param {string} messageId - The bot's Discord message
   * @returns {{ messageId: string, channelId: string, playerId: string, createdAt: string }|undefined}
   */
  get: (messageId) => db.prepare(`
    SELECT message_id AS messageId, channel_id AS channelId, player_id AS playerId, created_at AS createdAt
    FROM discord_replies WHERE message_id = ?
  `).get(messageId)
};

module.exports = DiscordReply;
