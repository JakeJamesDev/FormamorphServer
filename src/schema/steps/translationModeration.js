const { addColumns, tableExists } = require('../columns');

/**
 * Translation moderation and credit: reviewers' flags on a person, staff blocks, the credit choice, and the
 * English each decision was made against.
 */
const apply = (database) => {
  let changed = false;

  if (!tableExists(database, 'translation_flags')) {
    database.exec(`
      CREATE TABLE translation_flags (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        language TEXT NOT NULL,
        flagged_by TEXT,
        note TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
        FOREIGN KEY (flagged_by) REFERENCES users (id) ON DELETE SET NULL
      );
      CREATE UNIQUE INDEX idx_translation_flags_one ON translation_flags(user_id, language, flagged_by);
    `);
    changed = true;
  }

  if (!tableExists(database, 'translation_blocks')) {
    database.exec(`
      CREATE TABLE translation_blocks (
        user_id TEXT PRIMARY KEY,
        blocked_by TEXT,
        blocked_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
        FOREIGN KEY (blocked_by) REFERENCES users (id) ON DELETE SET NULL
      )
    `);
    changed = true;
  }

  if (!tableExists(database, 'translation_credits')) {
    database.exec(`
      CREATE TABLE translation_credits (
        user_id TEXT PRIMARY KEY,
        show INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
      )
    `);
    changed = true;
  }

  if (addColumns(database, 'translation_corrections', [['decision_english', 'TEXT']]).length) {
    // An earlier accept was made against the current English when no snapshot came after it; otherwise unknown.
    // 'en' is the source language; a schema step reads no model.
    database.exec(`
      UPDATE translation_corrections SET decision_english = (
        SELECT s.value FROM translation_strings s
        WHERE s.language = 'en' AND s.namespace = translation_corrections.namespace AND s.key = translation_corrections.key
      )
      WHERE status = 'accepted' AND decided_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM translation_snapshots WHERE uploaded_at > translation_corrections.decided_at)
    `);
    changed = true;
  }

  return changed;
};

module.exports = { name: 'translationModeration', apply };
