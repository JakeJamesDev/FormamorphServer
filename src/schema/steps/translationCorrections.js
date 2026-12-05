const { tableExists } = require('../columns');

/**
 * Translation corrections: the released catalog snapshot, the corrections people send for its strings,
 * and their votes.
 *
 * `translation_strings` holds one row per translated string; an English string with no row in a language
 * is untranslated there. `value` and `english` are JSON, `{"text": …}` or `{"forms": {…}}`.
 * A correction stores the English it was written against, so a later snapshot can show the older English.
 */
const apply = (database) => {
  if (tableExists(database, 'translation_corrections')) return false;

  database.exec(`
    CREATE TABLE translation_snapshots (
      id INTEGER PRIMARY KEY,
      release TEXT NOT NULL,
      uploaded_by TEXT,
      uploaded_at TEXT NOT NULL,
      FOREIGN KEY (uploaded_by) REFERENCES users (id) ON DELETE SET NULL
    );
    CREATE TABLE translation_languages (
      language TEXT PRIMARY KEY
    );
    CREATE TABLE translation_strings (
      language TEXT NOT NULL,
      namespace TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      state TEXT CHECK (state IS NULL OR state IN ('draft', 'reviewed', 'needs-review')),
      english_hash TEXT,
      PRIMARY KEY (language, namespace, key)
    );
    CREATE TABLE translation_corrections (
      id TEXT PRIMARY KEY,
      language TEXT NOT NULL,
      namespace TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      note TEXT,
      user_id TEXT,
      english_hash TEXT NOT NULL,
      english TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'declined', 'withdrawn', 'closed', 'shipped')),
      reason TEXT,
      closed_reason TEXT CHECK (closed_reason IS NULL OR closed_reason IN ('text-removed', 'blocked')),
      decided_by TEXT,
      decided_at TEXT,
      shipped_release TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL,
      FOREIGN KEY (decided_by) REFERENCES users (id) ON DELETE SET NULL
    );
    CREATE UNIQUE INDEX idx_translation_corrections_pending
      ON translation_corrections(user_id, language, namespace, key) WHERE status = 'pending';
    CREATE INDEX idx_translation_corrections_string
      ON translation_corrections(language, namespace, key, status);
    CREATE INDEX idx_translation_corrections_user ON translation_corrections(user_id, created_at);
    CREATE TABLE translation_votes (
      correction_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (correction_id, user_id),
      FOREIGN KEY (correction_id) REFERENCES translation_corrections (id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    );
  `);

  return true;
};

module.exports = { name: 'translationCorrections', apply };
