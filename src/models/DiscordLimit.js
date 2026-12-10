const db = require('../config/db');

/**
 * The Discord help bot's per-player limit counters. `schema/tables` says what a row holds.
 */
const DiscordLimit = {
  /**
   * Hold a reply slot for a player message, before any model call.
   *
   * @param {Object} row
   * @param {string} row.playerId
   * @param {string} row.messageId - The player message
   * @param {'answer'|'handoff'|'decline'|'image'} row.kind - The reply it will be
   * @param {string} row.createdAt - ISO instant
   * @returns {number} The slot id
   */
  claim: ({ playerId, messageId, kind, createdAt }) => Number(db.prepare(`
    INSERT INTO discord_limit_counts (player_id, message_id, kind, created_at) VALUES (?, ?, ?, ?)
  `).run(playerId, messageId, kind, createdAt).lastInsertRowid),

  /**
   * Name the reply a held slot became.
   *
   * @param {number} id - From `claim`
   * @param {'answer'|'handoff'|'decline'|'image'} kind
   */
  settle: (id, kind) => {
    db.prepare('UPDATE discord_limit_counts SET kind = ? WHERE id = ?').run(kind, id);
  },

  /**
   * Give back a slot whose message got no reply.
   *
   * @param {number} id - From `claim`
   */
  release: (id) => {
    db.prepare('DELETE FROM discord_limit_counts WHERE id = ?').run(id);
  },

  /**
   * How many replies a player holds in a time range.
   *
   * @param {string} playerId
   * @param {string} from - ISO instant, inclusive
   * @param {string} to - ISO instant, exclusive
   * @returns {number}
   */
  repliesBetween: (playerId, from, to) => db.prepare(`
    SELECT COUNT(*) AS n FROM discord_limit_counts
    WHERE player_id = ? AND kind != 'reaction' AND created_at >= ? AND created_at < ?
  `).get(playerId, from, to).n,

  /**
   * The newest reply of one kind to a player.
   *
   * @param {string} playerId
   * @param {'answer'|'handoff'|'decline'|'image'} kind
   * @returns {string|null} ISO instant
   */
  lastOfKind: (playerId, kind) => db.prepare(`
    SELECT MAX(created_at) AS at FROM discord_limit_counts WHERE player_id = ? AND kind = ?
  `).get(playerId, kind).at,

  /**
   * The reply a player message got, as its slot names it.
   *
   * @param {string} messageId - The player message
   * @returns {string|null}
   */
  replyKind: (messageId) => db.prepare(`
    SELECT kind FROM discord_limit_counts WHERE message_id = ? AND kind != 'reaction' ORDER BY id DESC LIMIT 1
  `).get(messageId)?.kind ?? null,

  /**
   * Spend a window's one reaction.
   *
   * @param {Object} row
   * @param {string} row.playerId
   * @param {string} row.messageId - The message reacted to
   * @param {string} row.window - The window's key
   * @param {string} row.createdAt - ISO instant
   * @returns {boolean} Whether the window still had its reaction
   */
  spendReaction: ({ playerId, messageId, window, createdAt }) => db.transaction(() => {
    const spent = db.prepare(`
      SELECT 1 FROM discord_limit_counts WHERE player_id = ? AND kind = 'reaction' AND limit_window = ?
    `).get(playerId, window);
    if (spent) return false;
    db.prepare(`
      INSERT INTO discord_limit_counts (player_id, message_id, kind, limit_window, created_at) VALUES (?, ?, 'reaction', ?, ?)
    `).run(playerId, messageId, window, createdAt);
    return true;
  })()
};

module.exports = DiscordLimit;
