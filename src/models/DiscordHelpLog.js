const db = require('../config/db');

/**
 * The Discord help bot's #help log. `schema/tables` says what a row holds.
 */
const DiscordHelpLog = {
  /**
   * Log one message. A message logged before keeps its row.
   *
   * @param {Object} row
   * @param {string} row.messageId
   * @param {string} row.channelId - The channel, or the thread it was posted in
   * @param {string} row.authorId
   * @param {string} row.content
   * @param {string|null} row.replyTo - The message it is a Discord reply to
   * @param {string} row.createdAt - ISO instant
   */
  record: ({ messageId, channelId, authorId, content, replyTo, createdAt }) => {
    db.prepare(`
      INSERT OR IGNORE INTO discord_help_log (message_id, channel_id, author_id, content, reply_to, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(messageId, channelId, authorId, content, replyTo ?? null, createdAt);
  },

  /**
   * Take an edit, unless the bot already replied to the message.
   *
   * @param {string} messageId
   * @param {string} content - The new text
   */
  edit: (messageId, content) => {
    db.prepare(`
      UPDATE discord_help_log SET content = ?
      WHERE message_id = ? AND NOT EXISTS (SELECT 1 FROM discord_replies WHERE player_message_id = ?)
    `).run(content, messageId, messageId);
  },

  /**
   * @param {string} messageId
   * @returns {{ messageId: string, channelId: string, authorId: string, content: string, replyTo: string|null,
   *   createdAt: string }|undefined}
   */
  get: (messageId) => db.prepare(`
    SELECT message_id AS messageId, channel_id AS channelId, author_id AS authorId, content, reply_to AS replyTo,
      created_at AS createdAt
    FROM discord_help_log WHERE message_id = ?
  `).get(messageId),

  /**
   * The newest logged message in a channel, from which a missed-history read starts.
   *
   * @param {string} channelId
   * @returns {string|null} The message id
   */
  newestIn: (channelId) => db.prepare(`
    SELECT message_id FROM discord_help_log WHERE channel_id = ? ORDER BY created_at DESC LIMIT 1
  `).get(channelId)?.message_id ?? null,

  /**
   * Every row that belongs to one player's side of a channel, oldest first: their messages, the bot's posts to
   * them, and the user's messages that reply to either or mention them. `role` is `player`, `bot` or `user`.
   * A bot post whose log row is gone keeps its time and has null content. `toUser` is 1 on a player message
   * that replies to the user.
   *
   * @param {Object} query
   * @param {string} query.channelId
   * @param {string} query.playerId
   * @param {string|null} query.userId - The user's account id from the setting
   * @param {string} query.before - ISO instant, exclusive
   * @returns {{ messageId: string, role: string, content: string|null, replyTo: string|null, toUser: number,
   *   createdAt: string }[]}
   */
  playerSide: ({ channelId, playerId, userId, before }) => db.prepare(`
    WITH bot AS (
      SELECT message_id, created_at FROM discord_replies WHERE channel_id = @channelId AND player_id = @playerId
    ), player AS (
      SELECT message_id, content, reply_to, created_at FROM discord_help_log
      WHERE channel_id = @channelId AND author_id = @playerId
    ), user_side AS (
      SELECT message_id, content, reply_to, created_at FROM discord_help_log
      WHERE channel_id = @channelId AND author_id = @userId
    )
    SELECT * FROM (
      SELECT message_id AS messageId, 'player' AS role, content, reply_to AS replyTo,
        reply_to IN (SELECT message_id FROM user_side) AS toUser, created_at AS createdAt
      FROM player
      UNION ALL
      SELECT bot.message_id, 'bot', log.content, NULL, 0, bot.created_at FROM bot LEFT JOIN discord_help_log log USING (message_id)
      UNION ALL
      SELECT message_id, 'user', content, reply_to, 0, created_at FROM user_side
      WHERE reply_to IN (SELECT message_id FROM player) OR reply_to IN (SELECT message_id FROM bot)
        OR instr(content, '<@' || @playerId || '>') > 0 OR instr(content, '<@!' || @playerId || '>') > 0
    ) WHERE createdAt < @before ORDER BY createdAt
  `).all({ channelId, playerId, userId, before }),

  /**
   * What a player's note reads, across #help and its threads, oldest first: their messages except those
   * declined as explicit, the bot's posts to them, and the user's messages that reply to either or mention them.
   *
   * @param {Object} query
   * @param {string} query.playerId
   * @param {string|null} query.userId - The user's account id from the setting
   * @param {string} query.after - ISO instant, exclusive
   * @param {string} query.until - ISO instant, inclusive
   * @param {number} [query.limit] - The newest rows to keep
   * @returns {{ role: 'player'|'bot'|'user', content: string, createdAt: string }[]}
   */
  noteSource: ({ playerId, userId, after, until, limit = 40 }) => db.prepare(`
    WITH bot AS (
      SELECT message_id, created_at FROM discord_replies WHERE player_id = @playerId
    ), player AS (
      SELECT message_id, content, created_at FROM discord_help_log
      WHERE author_id = @playerId
        AND message_id NOT IN (SELECT message_id FROM discord_limit_counts WHERE kind = 'decline')
    )
    SELECT * FROM (
      SELECT 'player' AS role, content, created_at AS createdAt FROM player
      UNION ALL
      SELECT 'bot', log.content, bot.created_at FROM bot JOIN discord_help_log log USING (message_id)
      UNION ALL
      SELECT 'user', content, created_at FROM discord_help_log
      WHERE author_id = @userId AND (reply_to IN (SELECT message_id FROM player) OR reply_to IN (SELECT message_id FROM bot)
        OR instr(content, '<@' || @playerId || '>') > 0 OR instr(content, '<@!' || @playerId || '>') > 0)
    ) WHERE createdAt > @after AND createdAt <= @until ORDER BY createdAt DESC LIMIT @limit
  `).all({ playerId, userId, after, until, limit }).reverse()
};

module.exports = DiscordHelpLog;
