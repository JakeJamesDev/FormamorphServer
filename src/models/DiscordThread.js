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
   * @returns {{ threadId: string, askerId: string|null, title: string|null, archived: boolean, createdAt: string }|undefined}
   */
  get: (threadId) => {
    const row = db.prepare(`
      SELECT thread_id AS threadId, asker_id AS askerId, title, archived, created_at AS createdAt
      FROM discord_threads WHERE thread_id = ?
    `).get(threadId);

    return row && { ...row, archived: row.archived === 1 };
  },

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
