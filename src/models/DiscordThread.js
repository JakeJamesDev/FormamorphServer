const db = require('../config/db');

const COLUMNS = `
  thread_id AS threadId, asker_id AS askerId, title, archived, created_at AS createdAt, handed_off AS handedOff, solved,
  mark_channel_id AS markChannelId, mark_id AS markId, button_post_id AS buttonPostId, judged_id AS judgedId,
  judged_at AS judgedAt, written_id AS writtenId, summary_owed AS summaryOwed, summary_at AS summaryAt,
  summary_tried_at AS summaryTriedAt, summary_tries AS summaryTries, screen_tries AS screenTries, rejected_id AS rejectedId,
  erased_id AS erasedId, edited_id AS editedId
`;

const parsed = (row) => row && {
  ...row, archived: row.archived === 1, handedOff: row.handedOff === 1, solved: row.solved === 1, summaryOwed: row.summaryOwed === 1
};

/** The columns `setJudgment` takes, by the name `get` gives them. */
const JUDGMENT_COLUMNS = Object.freeze({
  judgedId: 'judged_id', judgedAt: 'judged_at', writtenId: 'written_id', summaryOwed: 'summary_owed', summaryAt: 'summary_at',
  summaryTriedAt: 'summary_tried_at', summaryTries: 'summary_tries', screenTries: 'screen_tries', rejectedId: 'rejected_id',
  erasedId: 'erased_id', editedId: 'edited_id'
});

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
   * @returns {{ threadId: string, askerId: string|null, title: string|null, archived: boolean, createdAt: string,
   *   handedOff: boolean, solved: boolean, markChannelId: string|null, markId: string|null, buttonPostId: string|null,
   *   judgedId: string|null, judgedAt: string|null, writtenId: string|null, summaryOwed: boolean, summaryAt: string|null,
   *   summaryTriedAt: string|null, summaryTries: number, screenTries: number, rejectedId: string|null,
   *   erasedId: string|null, editedId: string|null }|undefined}
   */
  get: (threadId) => parsed(db.prepare(`SELECT ${COLUMNS} FROM discord_threads WHERE thread_id = ?`).get(threadId)),

  /** The thread whose Mark solved button a post of the bot's has, as `get` returns it, or undefined. */
  withButtonOn: (messageId) => parsed(db.prepare(`SELECT ${COLUMNS} FROM discord_threads WHERE button_post_id = ?`).get(messageId)),

  /** The threads whose ✅ from the bot stands on a message, as `get` returns each. */
  markedOn: (messageId) => db.prepare(`SELECT ${COLUMNS} FROM discord_threads WHERE mark_id = ?`).all(messageId).map(parsed),

  /**
   * The ✅ of each solved thread that stands in a channel or thread. Two threads can share one.
   *
   * @param {string} channelId
   * @returns {{ threadId: string, channelId: string, messageId: string }[]}
   */
  marksIn: (channelId) => db.prepare(`
    SELECT thread_id AS threadId, mark_channel_id AS channelId, mark_id AS messageId FROM discord_threads
    WHERE solved = 1 AND mark_channel_id = ?
  `).all(channelId),

  /**
   * @param {string} threadId
   * @param {boolean} solved
   */
  setSolved: (threadId, solved) => {
    db.prepare('UPDATE discord_threads SET solved = ? WHERE thread_id = ?').run(solved ? 1 : 0, threadId);
  },

  /**
   * Record where the bot's ✅ for a thread stands.
   *
   * @param {string} threadId
   * @param {{ channelId: string, messageId: string }|null} mark
   */
  setMark: (threadId, mark) => {
    db.prepare('UPDATE discord_threads SET mark_channel_id = ?, mark_id = ? WHERE thread_id = ?')
      .run(mark?.channelId ?? null, mark?.messageId ?? null, threadId);
  },

  /**
   * @param {string} threadId
   * @param {string} messageId - The bot's post that has the Mark solved button now
   */
  setButtonPost: (threadId, messageId) => {
    db.prepare('UPDATE discord_threads SET button_post_id = ? WHERE thread_id = ?').run(messageId, threadId);
  },

  /**
   * Change what is stored of a thread's judgment and summary. Fields left out stay.
   *
   * @param {string} threadId
   * @param {Object} changes - Fields of `JUDGMENT_COLUMNS`
   */
  setJudgment: (threadId, changes) => {
    const fields = Object.keys(changes);
    const values = fields.map((field) => (typeof changes[field] === 'boolean' ? Number(changes[field]) : changes[field]));
    db.prepare(`UPDATE discord_threads SET ${fields.map((field) => `${JUDGMENT_COLUMNS[field]} = ?`).join(', ')} WHERE thread_id = ?`)
      .run(...values, threadId);
  },

  /** @returns {string[]} Every thread's id, oldest first */
  ids: () => db.prepare('SELECT thread_id FROM discord_threads ORDER BY CAST(thread_id AS INTEGER)').all().map((row) => row.thread_id),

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
