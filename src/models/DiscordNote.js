const db = require('../config/db');

/**
 * The Discord help bot's note per player. `schema/tables` says what a row holds.
 */
const DiscordNote = {
  /**
   * @param {string} playerId
   * @returns {{ note: string, coveredUntil: string, updatedAt: string }|undefined}
   */
  get: (playerId) => db.prepare(`
    SELECT note, covered_until AS coveredUntil, updated_at AS updatedAt FROM discord_notes WHERE player_id = ?
  `).get(playerId),

  /**
   * Store a player's note, replacing the one before.
   *
   * @param {Object} row
   * @param {string} row.playerId
   * @param {string} row.note
   * @param {string} row.coveredUntil - ISO instant of the newest message the note read
   * @param {string} row.updatedAt - ISO instant
   */
  write: ({ playerId, note, coveredUntil, updatedAt }) => {
    db.prepare(`
      INSERT INTO discord_notes (player_id, note, covered_until, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (player_id) DO UPDATE SET note = excluded.note, covered_until = excluded.covered_until,
        updated_at = excluded.updated_at
    `).run(playerId, note, coveredUntil, updatedAt);
  },

  /**
   * A player's newest activity (Q42): their own newest message, the bot's newest post to them, or the user's
   * newest message that replies to either or mentions them.
   *
   * @param {string} playerId
   * @param {string|null} userId - The user's account id; null counts the player's side only
   * @returns {string|null} ISO instant, or null when none exists
   */
  lastActivity: (playerId, userId) => db.prepare(`
    SELECT MAX(at) AS at FROM (
      SELECT MAX(created_at) AS at FROM discord_help_log WHERE author_id = @playerId
      UNION ALL SELECT MAX(created_at) FROM discord_replies WHERE player_id = @playerId
      UNION ALL SELECT MAX(created_at) FROM discord_help_log
      WHERE author_id = @userId AND (
        reply_to IN (SELECT message_id FROM discord_help_log WHERE author_id = @playerId)
        OR reply_to IN (SELECT message_id FROM discord_replies WHERE player_id = @playerId)
        OR instr(content, '<@' || @playerId || '>') > 0 OR instr(content, '<@!' || @playerId || '>') > 0)
    )
  `).get({ playerId, userId }).at,

  /**
   * Players the bot answered after their note last read their messages. The line after a 👎 is no answer.
   *
   * @returns {string[]} Player ids
   */
  pending: () => db.prepare(`
    SELECT DISTINCT r.player_id AS playerId
    FROM discord_replies r LEFT JOIN discord_notes n ON n.player_id = r.player_id
    WHERE r.created_at > COALESCE(n.covered_until, '')
      AND r.player_message_id NOT IN (SELECT message_id FROM discord_replies)
  `).all().map((row) => row.playerId)
};

module.exports = DiscordNote;
