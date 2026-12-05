const { addColumns, tableExists } = require('../columns');

/** Translation review: the reviewer role (account plus language) and the decision columns of a correction. */
const apply = (database) => {
  let changed = false;

  if (!tableExists(database, 'translation_reviewers')) {
    database.exec(`
      CREATE TABLE translation_reviewers (
        user_id TEXT NOT NULL,
        language TEXT NOT NULL,
        granted_by TEXT,
        granted_at TEXT NOT NULL,
        PRIMARY KEY (user_id, language),
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
        FOREIGN KEY (granted_by) REFERENCES users (id) ON DELETE SET NULL
      )
    `);
    changed = true;
  }

  const added = addColumns(database, 'translation_corrections', [
    ['decision_id', 'TEXT'],
    ['edited_from', 'TEXT'],
    ['from_review', 'INTEGER NOT NULL DEFAULT 0']
  ]);
  if (added.length) {
    database.exec('CREATE INDEX IF NOT EXISTS idx_translation_corrections_decision ON translation_corrections(decision_id)');
    changed = true;
  }

  return changed;
};

module.exports = { name: 'translationReview', apply };
