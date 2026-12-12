const db = require('../config/db');

/**
 * The Discord players the help bot does not reply to unless they call it (Q32). `schema/tables` says what a row holds.
 */
const DiscordIgnoredPlayer = {
  /**
   * @param {string} playerId
   * @returns {boolean}
   */
  has: (playerId) => db.prepare('SELECT 1 FROM discord_ignored_players WHERE player_id = ?').get(playerId) !== undefined,

  /**
   * Switch the setting for a player. Turning it on deletes their note.
   *
   * @param {string} playerId
   * @param {string} at - ISO instant
   * @returns {boolean} Whether the player is ignored now
   */
  toggle: (playerId, at) => db.transaction(() => {
    if (db.prepare('DELETE FROM discord_ignored_players WHERE player_id = ?').run(playerId).changes > 0) return false;
    db.prepare('INSERT INTO discord_ignored_players (player_id, ignored_at) VALUES (?, ?)').run(playerId, at);
    db.prepare('DELETE FROM discord_notes WHERE player_id = ?').run(playerId);

    return true;
  })()
};

module.exports = DiscordIgnoredPlayer;
