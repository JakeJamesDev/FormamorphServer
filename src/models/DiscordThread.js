const db = require('../config/db');

/**
 * The threads in #help. `schema/tables` says what a row holds.
 */
const DiscordThread = {
  /**
   * Store a thread, or update the name and archive state of a stored one. The asker never changes, and a title
   * `/forget-me` cleared stays cleared.
   *
   * @param {Object} thread
   * @param {string} thread.threadId
   * @param {string|null} thread.askerId
   * @param {string} thread.title
   * @param {boolean} thread.archived
   * @param {string} thread.createdAt - ISO instant it was first seen
   */
  save: ({ threadId, askerId, title, archived, createdAt }) => {
    db.prepare(`
      INSERT INTO discord_threads (thread_id, asker_id, title, archived, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (thread_id) DO UPDATE SET
        archived = excluded.archived,
        title = CASE WHEN discord_threads.title IS NULL THEN NULL ELSE excluded.title END
    `).run(threadId, askerId, title, archived ? 1 : 0, createdAt);
  },

  /**
   * @param {string} threadId
   * @returns {{ threadId: string, askerId: string|null, title: string|null, archived: boolean, createdAt: string, handedOff: boolean }|undefined}
   */
  get: (threadId) => {
    const row = db.prepare(`
      SELECT thread_id AS threadId, asker_id AS askerId, title, archived, created_at AS createdAt, handed_off AS handedOff
      FROM discord_threads WHERE thread_id = ?
    `).get(threadId);

    return row && { ...row, archived: row.archived === 1, handedOff: row.handedOff === 1 };
  },

  /**
   * Record that a hand-off or a decline went in a thread. An id that is no stored thread changes nothing.
   *
   * @param {string} threadId
   */
  markHandedOff: (threadId) => {
    db.prepare('UPDATE discord_threads SET handed_off = 1 WHERE thread_id = ?').run(threadId);
  },

  /**
   * The stored thread a channel message belongs to: the one started on it, the one it joined, or the one started
   * on the bot's inline answer to it.
   *
   * @param {string|null} messageId
   * @returns {string|null} The thread id
   */
  ofMessage: (messageId) => db.prepare(`
    SELECT thread_id AS threadId FROM discord_threads
    WHERE thread_id IN (@messageId, (SELECT thread_id FROM discord_help_log WHERE message_id = @messageId))
      OR thread_id IN (SELECT message_id FROM discord_replies WHERE player_message_id = @messageId)
    ORDER BY thread_id = @messageId DESC LIMIT 1
  `).get({ messageId })?.threadId ?? null,

  /** @returns {string[]} The ids of the threads stored as not archived */
  activeIds: () => db.prepare('SELECT thread_id FROM discord_threads WHERE archived = 0').all().map((row) => row.thread_id),

  /**
   * The newest thread of a player that a channel message was sent into: after the message the thread was
   * started on, and before the bot's first post in it. Discord's ids carry its clock, so they give the order.
   *
   * @param {string} playerId
   * @param {string} messageId - The player's channel message
   * @returns {string|null} The thread id
   */
  openAt: (playerId, messageId) => db.prepare(`
    SELECT thread_id AS threadId FROM discord_threads t
    WHERE asker_id = @playerId AND CAST(thread_id AS INTEGER) < CAST(@messageId AS INTEGER)
      AND (SELECT MIN(CAST(message_id AS INTEGER)) FROM discord_replies WHERE channel_id = t.thread_id) > CAST(@messageId AS INTEGER)
    ORDER BY CAST(thread_id AS INTEGER) DESC LIMIT 1
  `).get({ playerId, messageId })?.threadId ?? null
};

module.exports = DiscordThread;
