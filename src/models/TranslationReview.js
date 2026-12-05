const { v4: uuidv4 } = require('uuid');
const db = require('../config/db');
const Translation = require('./Translation');
const Moderation = require('./TranslationModeration');
const { sameValue } = require('../utils/translationText');

const VOTES = '(SELECT COUNT(*) FROM translation_votes v WHERE v.correction_id = c.id)';

const stringId = (namespace, key) => `${namespace}\u0000${key}`;
const account = (id, username) => (id ? { id, username: username || null } : null);
const parsed = (value) => (value === null || value === undefined ? null : JSON.parse(value));

/** A pending correction in the shape a reviewer reads: the public shape plus author and note. */
const forReviewer = (row, english) => {
  const olderEnglish = !english || english.hash !== row.english_hash;
  return {
    id: row.id,
    proposed: JSON.parse(row.value),
    note: row.note,
    author: account(row.user_id, row.author_name),
    votes: row.votes,
    olderEnglish,
    writtenAgainst: olderEnglish ? JSON.parse(row.english) : null,
    createdAt: row.created_at
  };
};

/** A correction in the shape a decision returns. */
const decided = (row) => ({
  id: row.id,
  language: row.language,
  namespace: row.namespace,
  key: row.key,
  proposed: JSON.parse(row.value),
  editedFrom: parsed(row.edited_from),
  status: row.status,
  reason: row.status === 'declined' ? row.reason : null,
  author: account(row.user_id, row.author_name),
  decidedBy: account(row.decided_by, row.decider_name),
  decidedAt: row.decided_at,
  decisionId: row.decision_id
});

const WITH_NAMES = `
  SELECT c.*, a.username AS author_name, d.username AS decider_name FROM translation_corrections c
  LEFT JOIN users a ON a.id = c.user_id
  LEFT JOIN users d ON d.id = c.decided_by
`;

/** The corrections in the order of `ids`. */
const rowsByIds = (ids) => {
  const byId = new Map(db.prepare(`${WITH_NAMES} WHERE c.id IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(ids)).map((row) => [row.id, decided(row)]));
  return ids.map((id) => byId.get(id));
};

const declineIds = (ids, { reason, by, now, decisionId }) => {
  const decline = db.prepare(`
    UPDATE translation_corrections SET status = 'declined', reason = ?, decided_by = ?, decided_at = ?, decision_id = ? WHERE id = ?
  `);
  for (const id of ids) decline.run(reason, by, now, decisionId, id);
  return ids;
};

const declinePending = (language, namespace, key, { except = null, ...decision }) => declineIds(db.prepare(`
  SELECT id FROM translation_corrections
  WHERE language = ? AND namespace = ? AND key = ? AND status = 'pending' AND id IS NOT ?
`).all(language, namespace, key, except).map((row) => row.id), decision);

/** The pending correction of an author for a string, other than `id`. */
const otherPending = (row) => row.user_id && db.prepare(`
  SELECT 1 FROM translation_corrections
  WHERE user_id = ? AND language = ? AND namespace = ? AND key = ? AND status = 'pending' AND id <> ?
`).get(row.user_id, row.language, row.namespace, row.key, row.id);

/**
 * Reviewers per language, and the decisions they make on corrections.
 */
const TranslationReview = {
  /** @returns {boolean} Whether the account holds the reviewer role for the language */
  isReviewer: (userId, language) => Boolean(
    db.prepare('SELECT 1 FROM translation_reviewers WHERE user_id = ? AND language = ?').get(userId, language)
  ),

  /** @returns {string[]} The languages the account reviews */
  languagesOf: (userId) => db.prepare('SELECT language FROM translation_reviewers WHERE user_id = ? ORDER BY language')
    .all(userId).map((row) => row.language),

  /** @returns {Object[]} Every reviewer row, by language then username */
  reviewers: () => db.prepare(`
    SELECT r.language, r.user_id, u.username, r.granted_by, g.username AS granter_name, r.granted_at
    FROM translation_reviewers r
    JOIN users u ON u.id = r.user_id
    LEFT JOIN users g ON g.id = r.granted_by
    ORDER BY r.language, u.username
  `).all().map((row) => ({
    language: row.language,
    user: account(row.user_id, row.username),
    grantedBy: account(row.granted_by, row.granter_name),
    grantedAt: row.granted_at
  })),

  /** @returns {Object} The reviewer row; a repeat give keeps the first record */
  give: (userId, language, grantedBy) => {
    db.prepare('INSERT OR IGNORE INTO translation_reviewers (user_id, language, granted_by, granted_at) VALUES (?, ?, ?, ?)')
      .run(userId, language, grantedBy, new Date().toISOString());
    return TranslationReview.reviewers().find((row) => row.user.id === userId && row.language === language);
  },

  /** @returns {boolean} Whether a role was removed */
  remove: (userId, language) => db.prepare('DELETE FROM translation_reviewers WHERE user_id = ? AND language = ?')
    .run(userId, language).changes > 0,

  /**
   * The review queue of a language: the strings with pending corrections, and the `needs-review` strings
   * with no accepted correction against the current English. Most votes first, then most pending.
   *
   * @returns {Object[]} String rows with `votes` and their pending corrections inline
   */
  queue: (language) => {
    const pending = db.prepare(`
      SELECT c.*, ${VOTES} AS votes, a.username AS author_name FROM translation_corrections c
      LEFT JOIN users a ON a.id = c.user_id
      WHERE c.language = ? AND c.status = 'pending'
      ORDER BY votes DESC, c.created_at ASC, c.id ASC
    `).all(language);
    const byString = new Map();
    const entry = ({ namespace, key }) => {
      const id = stringId(namespace, key);
      if (!byString.has(id)) byString.set(id, { namespace, key, rows: [] });
      return byString.get(id);
    };
    for (const row of pending) entry(row).rows.push(row);

    const stale = db.prepare(`
      SELECT s.namespace, s.key FROM translation_strings s
      JOIN translation_strings e ON e.language = ? AND e.namespace = s.namespace AND e.key = s.key
      WHERE s.language = ? AND s.state = 'needs-review' AND NOT EXISTS (
        SELECT 1 FROM translation_corrections c
        WHERE c.language = s.language AND c.namespace = s.namespace AND c.key = s.key
          AND c.status = 'accepted'
          AND (c.decision_english = e.value OR (c.decision_english IS NULL AND c.english_hash = e.english_hash))
      )
    `).all(Translation.SOURCE, language);
    for (const row of stale) entry(row);

    return [...byString.values()]
      .map(({ namespace, key, rows }) => {
        const string = Translation.string(language, namespace, key);
        if (!string) return null;
        const english = Translation.english(namespace, key);
        return {
          ...string,
          votes: rows.reduce((sum, row) => sum + row.votes, 0),
          corrections: rows.map((row) => forReviewer(row, english))
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.votes - a.votes || b.pending - a.pending
        || a.namespace.localeCompare(b.namespace) || a.key.localeCompare(b.key));
  },

  /**
   * Accept one text for a string and decline its other pending corrections, as one decision.
   *
   * @param {Object} fields
   * @param {Object|null} fields.row - The pending correction to accept, or null for a text the action creates
   * @param {Object} fields.value - The accepted entry
   * @param {boolean} fields.edited - Whether `value` replaces the correction's own text
   * @param {string|null} fields.authorId - The author of a created correction: the reviewer, or null for "shown text is right"
   * @returns {{decisionId: string, corrections: Object[]}}
   */
  accept: db.transaction(({ language, namespace, key, english, row, value, edited, authorId, by, reason }) => {
    const now = new Date().toISOString();
    const decisionId = uuidv4();
    let id = row && row.id;
    if (row) {
      db.prepare(`
        UPDATE translation_corrections
        SET status = 'accepted', value = ?, edited_from = ?, reason = NULL, decided_by = ?, decided_at = ?, decision_id = ?,
          decision_english = ?
        WHERE id = ?
      `).run(JSON.stringify(value), edited ? row.value : null, by, now, decisionId, JSON.stringify(english.value), id);
    } else {
      id = uuidv4();
      db.prepare(`
        INSERT INTO translation_corrections
          (id, language, namespace, key, value, user_id, english_hash, english, decision_english, status, decided_by, decided_at,
           decision_id, from_review, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'accepted', ?, ?, ?, 1, ?)
      `).run(id, language, namespace, key, JSON.stringify(value), authorId, english.hash, JSON.stringify(english.value),
        JSON.stringify(english.value), by, now, decisionId, now);
    }
    const declined = declinePending(language, namespace, key, { except: id, reason, by, now, decisionId });
    return { decisionId, corrections: rowsByIds([id, ...declined]) };
  }),

  /**
   * Decline one pending correction, or every pending correction of its string, as one decision.
   *
   * @returns {{decisionId: string, corrections: Object[]}}
   */
  decline: db.transaction(({ language, namespace, key, row = null, reason, by }) => {
    const now = new Date().toISOString();
    const decisionId = uuidv4();
    const decision = { reason, by, now, decisionId };
    const ids = row ? declineIds([row.id], decision) : declinePending(language, namespace, key, decision);
    return { decisionId, corrections: rowsByIds(ids) };
  }),

  /** @returns {Object[]} The rows of a decision in a language */
  decisionRows: (decisionId, language) => db.prepare('SELECT * FROM translation_corrections WHERE decision_id = ? AND language = ?')
    .all(decisionId, language),

  /**
   * Reverse a decision; the rules are in `docs-internal/server.md` › "Translation review".
   *
   * @returns {{decisionId: string, corrections: Object[]}}
   */
  undo: db.transaction((decisionId, rows) => {
    const set = (id, fields) => db.prepare(`
      UPDATE translation_corrections SET ${fields}, decided_by = NULL, decided_at = NULL, decision_id = NULL, decision_english = NULL
      WHERE id = ?
    `).run(id);
    const restored = 'reason = NULL, value = COALESCE(edited_from, value), edited_from = NULL';
    for (const row of rows) {
      if (row.from_review) {
        set(row.id, "status = 'withdrawn'");
      } else if (!Translation.english(row.namespace, row.key)) {
        // Closed as a snapshot closes it: stamped, with no decider.
        db.prepare(`
          UPDATE translation_corrections SET status = 'closed', closed_reason = 'text-removed', ${restored},
            decided_by = NULL, decided_at = ?, decision_id = NULL, decision_english = NULL WHERE id = ?
        `).run(new Date().toISOString(), row.id);
      } else if (otherPending(row)) {
        if (row.status === 'accepted') set(row.id, `status = 'withdrawn', ${restored}`);
        else db.prepare('UPDATE translation_corrections SET decision_id = NULL, decision_english = NULL WHERE id = ?').run(row.id);
      } else {
        set(row.id, `status = 'pending', ${restored}`);
      }
    }
    for (const userId of new Set(rows.map((row) => row.user_id).filter(Boolean))) Moderation.closeBlockedPending(userId);
    return { decisionId, corrections: rowsByIds(rows.map((row) => row.id)) };
  }),

  /**
   * Replace the stored strings, then return to the queue each accepted, not shipped decision whose English
   * changed, through the undo rules.
   *
   * @returns {Object} `replaceSnapshot`'s counts, with `returned` (corrections back to pending) and `olderEnglish`
   */
  applySnapshot: db.transaction((snapshot, userId) => {
    const counts = Translation.replaceSnapshot(snapshot, userId);
    const changed = new Map();
    const rows = db.prepare(`
      SELECT c.decision_id, c.language, c.decision_english, s.value AS english FROM translation_corrections c
      LEFT JOIN translation_strings s ON s.language = ? AND s.namespace = c.namespace AND s.key = c.key
      WHERE c.status = 'accepted' AND c.decision_english IS NOT NULL
    `).all(Translation.SOURCE);
    for (const row of rows) {
      if (!row.english || !sameValue(JSON.parse(row.decision_english), JSON.parse(row.english))) changed.set(row.decision_id, row.language);
    }
    let returned = 0;
    for (const [decisionId, language] of changed) {
      const undone = TranslationReview.undo(decisionId, TranslationReview.decisionRows(decisionId, language));
      returned += undone.corrections.filter((correction) => correction.status === 'pending').length;
    }
    return { ...counts, returned, olderEnglish: Translation.olderEnglishCount() };
  }),

  /** @returns {Object[]} Every accepted correction not yet in a release: what the export reads */
  acceptedNotShipped: () => db.prepare(`${WITH_NAMES} WHERE c.status = 'accepted' ORDER BY c.language, c.namespace, c.key`)
    .all().map((row) => ({
      id: row.id,
      language: row.language,
      namespace: row.namespace,
      key: row.key,
      accepted: JSON.parse(row.value),
      english: parsed(row.decision_english),
      author: account(row.user_id, row.author_name),
      decidedBy: account(row.decided_by, row.decider_name),
      decidedAt: row.decided_at,
      decisionId: row.decision_id
    }))
};

module.exports = TranslationReview;
