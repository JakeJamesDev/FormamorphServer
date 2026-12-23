const { v4: uuidv4 } = require('uuid');
const db = require('../config/db');
const { englishHash, sameValue, textsOf } = require('../utils/translationText');

const SOURCE = 'en';
const TERMS = 'terms';

const stringId = (namespace, key) => `${namespace}\u0000${key}`;

/** The English strings of the snapshot: namespace + key → `{namespace, key, value, hash}`. */
const englishStrings = () => new Map(
  db.prepare('SELECT namespace, key, value, english_hash FROM translation_strings WHERE language = ? ORDER BY namespace, key')
    .all(SOURCE)
    .map((row) => [stringId(row.namespace, row.key), { namespace: row.namespace, key: row.key, value: JSON.parse(row.value), hash: row.english_hash }])
);

const englishOf = (namespace, key) => {
  const row = db.prepare('SELECT value, english_hash FROM translation_strings WHERE language = ? AND namespace = ? AND key = ?')
    .get(SOURCE, namespace, key);
  return row ? { value: JSON.parse(row.value), hash: row.english_hash } : null;
};

/** An English string as a row of a language: its text there, its state, and its pending count. */
const stringRow = (language, english, row, pending) => ({
  namespace: english.namespace,
  key: english.key,
  english: english.value,
  current: row ? JSON.parse(row.value) : null,
  state: language === SOURCE ? null : (row ? row.state : 'missing'),
  pending: pending || 0
});

const VOTES ='(SELECT COUNT(*) FROM translation_votes v WHERE v.correction_id = c.id)';

/** A correction in the shape its author reads. */
const forAuthor = (row) => {
  const english = englishOf(row.namespace, row.key);
  const olderEnglish = !english || english.hash !== row.english_hash;
  return {
    id: row.id,
    language: row.language,
    namespace: row.namespace,
    key: row.key,
    proposed: JSON.parse(row.value),
    editedFrom: row.edited_from ? JSON.parse(row.edited_from) : null,
    note: row.note,
    status: row.status,
    reason: row.status === 'declined' ? row.reason : null,
    closedReason: row.closed_reason,
    votes: row.votes,
    olderEnglish,
    writtenAgainst: olderEnglish ? JSON.parse(row.english) : null,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    shippedRelease: row.shipped_release
  };
};

/** A pending correction in the shape anyone reads: no author, no note. */
const forPublic = (row, english, viewerId) => {
  const olderEnglish = english.hash !== row.english_hash;
  return {
    id: row.id,
    proposed: JSON.parse(row.value),
    votes: row.votes,
    mine: Boolean(viewerId) && row.user_id === viewerId,
    voted: Boolean(row.voted),
    olderEnglish,
    writtenAgainst: olderEnglish ? JSON.parse(row.english) : null,
    createdAt: row.created_at
  };
};

const termValue = (value) => ('text' in value ? value.text : value.forms);
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Term → its whole-word pattern. Kept because compiling the Unicode classes takes over a millisecond per term. */
const termPatterns = new Map();
const termPattern = (term) => {
  if (!termPatterns.has(term)) {
    termPatterns.set(term, new RegExp(`(?<![\\p{L}\\p{N}_])${escape(term)}(?![\\p{L}\\p{N}_])`, 'iu'));
  }
  return termPatterns.get(term);
};

/**
 * The released catalog strings, and the corrections and votes people send for them.
 */
const Translation = {
  SOURCE,

  /**
   * Replace the stored strings with a snapshot, and close the pending corrections whose string is gone.
   *
   * @param {Object} snapshot - From `readSnapshot`
   * @param {string} userId - The staff account
   * @returns {{release: string, languages: number, strings: number, closed: number, shipped: number}}
   */
  replaceSnapshot: db.transaction(({ release, languages }, userId) => {
    const now = new Date().toISOString();
    termPatterns.clear();
    db.prepare('DELETE FROM translation_strings').run();
    db.prepare('DELETE FROM translation_languages').run();
    db.prepare('INSERT INTO translation_snapshots (release, uploaded_by, uploaded_at) VALUES (?, ?, ?)').run(release, userId, now);

    const addLanguage = db.prepare('INSERT INTO translation_languages (language) VALUES (?)');
    const addString = db.prepare(`
      INSERT INTO translation_strings (language, namespace, key, value, state, english_hash) VALUES (?, ?, ?, ?, ?, ?)
    `);
    let strings = 0;
    for (const [language, namespaces] of Object.entries(languages)) {
      addLanguage.run(language);
      for (const [namespace, keys] of Object.entries(namespaces)) {
        for (const [key, { value, state }] of Object.entries(keys)) {
          addString.run(language, namespace, key, JSON.stringify(value), state, language === SOURCE ? englishHash(value) : null);
          if (language === SOURCE) strings += 1;
        }
      }
    }

    const closed = db.prepare(`
      UPDATE translation_corrections
      SET status = 'closed', closed_reason = 'text-removed', decided_at = @now
      WHERE status = 'pending' AND (
        language NOT IN (SELECT language FROM translation_languages)
        OR NOT EXISTS (
          SELECT 1 FROM translation_strings s
          WHERE s.language = @source AND s.namespace = translation_corrections.namespace AND s.key = translation_corrections.key
        )
      )
    `).run({ now, source: SOURCE }).changes;

    // An accepted text ships when the release holds it; outside English, only once the export marked it reviewed.
    const candidates = db.prepare(`
      SELECT c.id, c.value AS accepted, s.value AS released FROM translation_corrections c
      JOIN translation_strings s ON s.language = c.language AND s.namespace = c.namespace AND s.key = c.key
      WHERE c.status = 'accepted' AND (c.language = @source OR s.state = 'reviewed')
    `).all({ source: SOURCE });
    const ship = db.prepare("UPDATE translation_corrections SET status = 'shipped', shipped_release = ? WHERE id = ?");
    let shipped = 0;
    for (const row of candidates) {
      if (sameValue(JSON.parse(row.accepted), JSON.parse(row.released))) shipped += ship.run(release, row.id).changes;
    }

    return { release, languages: Object.keys(languages).length, strings, closed, shipped };
  }),

  /** @returns {number} The pending corrections written against older English */
  olderEnglishCount: () => db.prepare(`
    SELECT COUNT(*) AS n FROM translation_corrections c
    JOIN translation_strings s ON s.language = ? AND s.namespace = c.namespace AND s.key = c.key
    WHERE c.status = 'pending' AND s.english_hash <> c.english_hash
  `).get(SOURCE).n,

  /** @returns {{release: string, uploadedAt: string}|null} The latest snapshot */
  latestSnapshot: () => db.prepare('SELECT release, uploaded_at AS uploadedAt FROM translation_snapshots ORDER BY id DESC LIMIT 1').get() || null,

  /** @returns {boolean} Whether the snapshot holds this language */
  hasLanguage: (language) => Boolean(db.prepare('SELECT 1 FROM translation_languages WHERE language = ?').get(language)),

  /** @returns {Object[]} Each language with its draft flag and reviewed share; English first */
  languages: () => {
    const languages = db.prepare('SELECT language FROM translation_languages ORDER BY language').all().map((row) => row.language);
    const { total } = db.prepare('SELECT COUNT(*) AS total FROM translation_strings WHERE language = ? AND namespace <> ?').get(SOURCE, TERMS);
    const stateCount = db.prepare(`
      SELECT
        SUM(CASE WHEN state = 'reviewed' AND namespace <> ? THEN 1 ELSE 0 END) AS reviewed,
        SUM(CASE WHEN state = 'draft' THEN 1 ELSE 0 END) AS drafts
      FROM translation_strings WHERE language = ?
    `);
    return languages
      .sort((a, b) => (a === SOURCE ? -1 : b === SOURCE ? 1 : 0))
      .map((language) => {
        if (language === SOURCE) return { language, source: true, draft: false, reviewedShare: 1 };
        const counts = stateCount.get(TERMS, language);
        return {
          language,
          source: false,
          draft: (counts.drafts || 0) > 0,
          reviewedShare: total ? (counts.reviewed || 0) / total : 0
        };
      });
  },

  /** @returns {{value: Object, hash: string}|null} A string's English entry */
  english: englishOf,

  /** @returns {Object|null} A string's current text in a language, `{text}` or `{forms}`; English is its own */
  current: (language, namespace, key) => {
    const row = db.prepare('SELECT value FROM translation_strings WHERE language = ? AND namespace = ? AND key = ?')
      .get(language, namespace, key);
    return row ? JSON.parse(row.value) : null;
  },

  /**
   * Every English string as a row of one language, in namespace and key order.
   *
   * @returns {Object[]} `{namespace, key, english, current, state, pending}`
   */
  strings: (language) => {
    const translated = new Map(
      db.prepare('SELECT namespace, key, value, state FROM translation_strings WHERE language = ?').all(language)
        .map((row) => [stringId(row.namespace, row.key), row])
    );
    const pending = new Map(
      db.prepare(`
        SELECT namespace, key, COUNT(*) AS n FROM translation_corrections
        WHERE language = ? AND status = 'pending' GROUP BY namespace, key
      `).all(language).map((row) => [stringId(row.namespace, row.key), row.n])
    );
    return [...englishStrings().entries()].map(([id, english]) => stringRow(language, english, translated.get(id), pending.get(id)));
  },

  /** @returns {Object|null} One string as a row of a language, or null when English lacks it */
  string: (language, namespace, key) => {
    const english = englishOf(namespace, key);
    if (!english) return null;
    const row = db.prepare('SELECT value, state FROM translation_strings WHERE language = ? AND namespace = ? AND key = ?')
      .get(language, namespace, key);
    const { n } = db.prepare(`
      SELECT COUNT(*) AS n FROM translation_corrections
      WHERE language = ? AND namespace = ? AND key = ? AND status = 'pending'
    `).get(language, namespace, key);
    return stringRow(language, { namespace, key, value: english.value }, row, n);
  },

  /**
   * The term list entries whose English term is a whole word or phrase of a text, ignoring case.
   *
   * @param {string} language - The language whose fixed translation to give
   * @param {Object} english - The string's English entry, `{text}` or `{forms}`
   * @returns {Object[]} `{key, english, translation}`
   */
  termsIn: (language, english) => {
    const texts = textsOf(english);
    const translations = new Map(
      db.prepare('SELECT key, value FROM translation_strings WHERE language = ? AND namespace = ?').all(language, TERMS)
        .map((row) => [row.key, JSON.parse(row.value)])
    );
    return db.prepare('SELECT key, value FROM translation_strings WHERE language = ? AND namespace = ? ORDER BY key').all(SOURCE, TERMS)
      .map((row) => ({ key: row.key, value: JSON.parse(row.value) }))
      .filter(({ value }) => {
        const term = 'text' in value ? value.text : value.forms.other;
        if (!term) return false;
        return texts.some((text) => termPattern(term).test(text));
      })
      .map(({ key, value }) => ({
        key,
        english: termValue(value),
        translation: translations.has(key) ? termValue(translations.get(key)) : null
      }));
  },

  /** @returns {Object[]} A string's pending corrections, most votes first, then oldest first */
  pendingCorrections: (language, namespace, key, viewerId) => {
    const english = englishOf(namespace, key);
    return db.prepare(`
      SELECT c.*, ${VOTES} AS votes,
        EXISTS (SELECT 1 FROM translation_votes v WHERE v.correction_id = c.id AND v.user_id = ?) AS voted
      FROM translation_corrections c
      WHERE c.language = ? AND c.namespace = ? AND c.key = ? AND c.status = 'pending'
      ORDER BY votes DESC, c.created_at ASC, c.id ASC
    `).all(viewerId || null, language, namespace, key).map((row) => forPublic(row, english, viewerId));
  },

  /** @returns {Object|null} The string's accepted, not shipped correction, `{id, value}` */
  accepted: (language, namespace, key) => {
    const row = db.prepare(`
      SELECT id, value FROM translation_corrections WHERE language = ? AND namespace = ? AND key = ? AND status = 'accepted'
    `).get(language, namespace, key);
    return row ? { id: row.id, value: JSON.parse(row.value) } : null;
  },

  /** @returns {Object|null} A stored correction row */
  findRow: (id) => db.prepare('SELECT * FROM translation_corrections WHERE id = ?').get(id) || null,

  /** @returns {Object|null} A correction in the shape its author reads */
  findForAuthor: (id) => {
    const row = db.prepare(`SELECT c.*, ${VOTES} AS votes FROM translation_corrections c WHERE c.id = ?`).get(id);
    return row ? forAuthor(row) : null;
  },

  /** @returns {Object|null} The account's pending correction for a string */
  ownPending: (userId, language, namespace, key) => db.prepare(`
    SELECT id FROM translation_corrections
    WHERE user_id = ? AND language = ? AND namespace = ? AND key = ? AND status = 'pending'
  `).get(userId, language, namespace, key) || null,

  /** @returns {Object|null} A pending correction of the string with the same text */
  pendingWithValue: (language, namespace, key, value) => db.prepare(`
    SELECT id, value FROM translation_corrections
    WHERE language = ? AND namespace = ? AND key = ? AND status = 'pending'
  `).all(language, namespace, key).find((row) => sameValue(JSON.parse(row.value), value)) || null,

  /**
   * Store a pending correction with the English it was written against.
   *
   * @returns {Object} The correction in the shape its author reads
   */
  create: ({ userId, language, namespace, key, value, note, english }) => {
    const id = uuidv4();
    db.prepare(`
      INSERT INTO translation_corrections (id, language, namespace, key, value, note, user_id, english_hash, english, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
    `).run(id, language, namespace, key, JSON.stringify(value), note, userId, english.hash, JSON.stringify(english.value), new Date().toISOString());
    return Translation.findForAuthor(id);
  },

  /** @returns {boolean} Whether a pending correction was withdrawn */
  withdraw: (id) => db.prepare("UPDATE translation_corrections SET status = 'withdrawn' WHERE id = ? AND status = 'pending'")
    .run(id).changes > 0,

  /**
   * Give or take back one account's vote. A second vote is a no-op.
   *
   * @returns {number} The correction's vote count after the change
   */
  setVote: (correctionId, userId, voted) => {
    if (voted) {
      db.prepare('INSERT OR IGNORE INTO translation_votes (correction_id, user_id, created_at) VALUES (?, ?, ?)')
        .run(correctionId, userId, new Date().toISOString());
    } else {
      db.prepare('DELETE FROM translation_votes WHERE correction_id = ? AND user_id = ?').run(correctionId, userId);
    }
    return db.prepare('SELECT COUNT(*) AS n FROM translation_votes WHERE correction_id = ?').get(correctionId).n;
  },

  /** @returns {Object[]} The account's corrections except withdrawn ones, newest first */
  mine: (userId) => db.prepare(`
    SELECT c.*, ${VOTES} AS votes FROM translation_corrections c
    WHERE c.user_id = ? AND c.status <> 'withdrawn'
    ORDER BY c.created_at DESC, c.id DESC
  `).all(userId).map(forAuthor)
};

module.exports = Translation;
