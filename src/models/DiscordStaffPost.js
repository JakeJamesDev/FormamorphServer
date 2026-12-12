const db = require('../config/db');

const COLUMNS = 'message_id AS messageId, thread_id AS threadId, channel_id AS channelId, shown, written_at AS writtenAt';

/**
 * The staff channel's posts, one per saved answer. `schema/tables` says what a row holds.
 *
 * @typedef {{ messageId: string, threadId: string, channelId: string, shown: string|null, writtenAt: string }} StaffPost
 */
const DiscordStaffPost = {
  /**
   * @param {string} messageId
   * @returns {StaffPost|undefined}
   */
  get: (messageId) => db.prepare(`SELECT ${COLUMNS} FROM discord_staff_posts WHERE message_id = ?`).get(messageId),

  /**
   * @param {string} threadId
   * @returns {StaffPost[]} More than one while an old channel's post waits for its deletion
   */
  ofThread: (threadId) => db.prepare(`SELECT ${COLUMNS} FROM discord_staff_posts WHERE thread_id = ? ORDER BY CAST(message_id AS INTEGER)`)
    .all(threadId),

  /** @returns {string[]} Every thread with a saved answer or a staff post, oldest first */
  threadIds: () => db.prepare(`
    SELECT thread_id FROM (SELECT thread_id FROM discord_saved_answers UNION SELECT thread_id FROM discord_staff_posts)
    ORDER BY CAST(thread_id AS INTEGER)
  `).all().map((row) => row.thread_id),

  /**
   * Store what a post shows now.
   *
   * @param {StaffPost} post
   */
  save: ({ messageId, threadId, channelId, shown, writtenAt }) => {
    db.prepare(`
      INSERT INTO discord_staff_posts (message_id, thread_id, channel_id, shown, written_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (message_id) DO UPDATE SET shown = excluded.shown, written_at = excluded.written_at
    `).run(messageId, threadId, channelId, shown, writtenAt);
  },

  /** Have a post edited at the next sync, whatever it shows. */
  setOutdated: (messageId) => {
    db.prepare('UPDATE discord_staff_posts SET shown = NULL WHERE message_id = ?').run(messageId);
  },

  /** @param {string} messageId - A post that is gone from Discord */
  remove: (messageId) => {
    db.prepare('DELETE FROM discord_staff_posts WHERE message_id = ?').run(messageId);
  }
};

module.exports = DiscordStaffPost;
