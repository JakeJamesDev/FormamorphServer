const { v4: uuidv4 } = require('uuid');
const db = require('../config/db');

const account = (id, username) => (id ? { id, username: username || null } : null);
const parsed = (value) => (value === null || value === undefined ? null : JSON.parse(value));

/** A correction in the shape staff reads beside a flag. */
const forStaff = (row) => ({
  id: row.id,
  language: row.language,
  namespace: row.namespace,
  key: row.key,
  proposed: JSON.parse(row.value),
  editedFrom: parsed(row.edited_from),
  note: row.note,
  status: row.status,
  reason: row.status === 'declined' ? row.reason : null,
  closedReason: row.closed_reason,
  createdAt: row.created_at,
  decidedAt: row.decided_at
});

const FLAGS = `
  SELECT f.*, u.username, g.username AS flagger_name FROM translation_flags f
  JOIN users u ON u.id = f.user_id LEFT JOIN users g ON g.id = f.flagged_by
`;

/** A flag without the flagged person. */
const flagOf = (row) => ({
  id: row.id,
  language: row.language,
  note: row.note,
  flaggedBy: account(row.flagged_by, row.flagger_name),
  createdAt: row.created_at,
  updatedAt: row.updated_at
});

const blockOf = (userId) => {
  const row = db.prepare(`
    SELECT b.blocked_by, u.username, b.blocked_at FROM translation_blocks b
    LEFT JOIN users u ON u.id = b.blocked_by WHERE b.user_id = ?
  `).get(userId);
  return row ? { blockedBy: account(row.blocked_by, row.username), blockedAt: row.blocked_at } : null;
};

/**
 * Reviewers' flags on a person, staff blocks of the right to send text, the credit choice and credits list,
 * and what an account erasure takes from the corrections.
 */
const TranslationModeration = {
  /** @returns {boolean} Whether the account has any correction in the language */
  hasCorrectionIn: (userId, language) => Boolean(
    db.prepare('SELECT 1 FROM translation_corrections WHERE user_id = ? AND language = ? LIMIT 1').get(userId, language)
  ),

  /**
   * Flag a person in a language. A repeat flag by the same reviewer replaces the note.
   *
   * @returns {Object} The flag
   */
  flag: ({ userId, language, by, note }) => {
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO translation_flags (id, user_id, language, flagged_by, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (user_id, language, flagged_by) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at
    `).run(uuidv4(), userId, language, by, note, now, now);
    const row = db.prepare(`${FLAGS} WHERE f.user_id = ? AND f.language = ? AND f.flagged_by = ?`).get(userId, language, by);
    return { ...flagOf(row), user: account(row.user_id, row.username) };
  },

  /** @returns {Object[]} Each flagged person with their flags, block and corrections; the latest flag first */
  flagged: () => {
    const people = new Map();
    for (const row of db.prepare(`${FLAGS} ORDER BY f.updated_at DESC, f.id`).all()) {
      if (!people.has(row.user_id)) people.set(row.user_id, { user: account(row.user_id, row.username), flags: [] });
      people.get(row.user_id).flags.push(flagOf(row));
    }
    const corrections = db.prepare(`
      SELECT * FROM translation_corrections WHERE user_id = ? ORDER BY created_at DESC, id DESC
    `);
    return [...people.values()].map((person) => ({
      ...person,
      block: blockOf(person.user.id),
      corrections: corrections.all(person.user.id).map(forStaff)
    }));
  },

  /** @returns {number} How many flags on the person were cleared */
  clearFlags: (userId) => db.prepare('DELETE FROM translation_flags WHERE user_id = ?').run(userId).changes,

  /** @returns {boolean} Whether the account may not send text */
  isBlocked: (userId) => Boolean(db.prepare('SELECT 1 FROM translation_blocks WHERE user_id = ?').get(userId)),

  /**
   * Block a person and close their pending corrections. A repeat block keeps the first record.
   *
   * @returns {{block: Object, closed: number}}
   */
  block: db.transaction((userId, by) => {
    db.prepare('INSERT OR IGNORE INTO translation_blocks (user_id, blocked_by, blocked_at) VALUES (?, ?, ?)')
      .run(userId, by, new Date().toISOString());
    return { block: blockOf(userId), closed: TranslationModeration.closeBlockedPending(userId) };
  }),

  /** @returns {number} The pending corrections closed: all of a blocked account's, none otherwise */
  closeBlockedPending: (userId) => db.prepare(`
    UPDATE translation_corrections SET status = 'closed', closed_reason = 'blocked', decided_at = ?
    WHERE user_id = ? AND status = 'pending' AND EXISTS (SELECT 1 FROM translation_blocks WHERE user_id = ?)
  `).run(new Date().toISOString(), userId, userId).changes,

  /** @returns {boolean} Whether a block was lifted */
  unblock: (userId) => db.prepare('DELETE FROM translation_blocks WHERE user_id = ?').run(userId).changes > 0,

  /** @returns {Object[]} Every blocked account, newest block first */
  blocks: () => db.prepare(`
    SELECT b.user_id, u.username FROM translation_blocks b JOIN users u ON u.id = b.user_id
    ORDER BY b.blocked_at DESC, u.username
  `).all().map((row) => ({ user: account(row.user_id, row.username), ...blockOf(row.user_id) })),

  /** @returns {boolean} Whether the account shows its name in the credits; off until it says otherwise */
  creditShown: (userId) => Boolean(db.prepare('SELECT show FROM translation_credits WHERE user_id = ?').get(userId)?.show),

  /** @returns {boolean} The stored choice */
  setCreditShown: (userId, show) => {
    db.prepare(`
      INSERT INTO translation_credits (user_id, show, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (user_id) DO UPDATE SET show = excluded.show, updated_at = excluded.updated_at
    `).run(userId, show ? 1 : 0, new Date().toISOString());
    return show;
  },

  /** @returns {string[]} The usernames credited in a language, ignoring case in the order */
  credits: (language) => db.prepare(`
    SELECT u.username FROM users u JOIN translation_credits k ON k.user_id = u.id AND k.show = 1
    WHERE EXISTS (
      SELECT 1 FROM translation_corrections c
      WHERE c.user_id = u.id AND c.language = ? AND c.status IN ('accepted', 'shipped')
    )
    ORDER BY u.username COLLATE NOCASE, u.username
  `).all(language).map((row) => row.username),

  /**
   * What an erasure takes from the corrections: every one that ships nothing, and the note of the rest.
   * The account row's foreign keys do the remainder: accepted and shipped text loses its author; votes, the
   * credit choice, flags on the account and its block cascade; flags it made keep no flagger.
   */
  forgetUser: (userId) => {
    db.prepare("DELETE FROM translation_corrections WHERE user_id = ? AND status NOT IN ('accepted', 'shipped')").run(userId);
    db.prepare('UPDATE translation_corrections SET note = NULL WHERE user_id = ?').run(userId);
  }
};

module.exports = TranslationModeration;
