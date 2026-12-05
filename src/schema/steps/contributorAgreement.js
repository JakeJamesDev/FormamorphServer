const { tableExists } = require('../columns');
const { CONTRIBUTOR_AGREEMENT } = require('../../config/policies');
const { readAgreementBody } = require('../../utils/policyBody');

/**
 * The contributor agreement: its text as a policy row, seeded only when absent, and one acceptance row per
 * account per version. `body_hash` is the sha256 of the accepted text.
 */
const apply = (database) => {
  let changed = false;

  if (!tableExists(database, 'agreement_acceptances')) {
    database.exec(`
      CREATE TABLE agreement_acceptances (
        user_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        accepted_at TEXT NOT NULL,
        body_hash TEXT NOT NULL,
        PRIMARY KEY (user_id, version),
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
      )
    `);
    changed = true;
  }

  const seeded = database.prepare(`
    INSERT OR IGNORE INTO policies (id, enabled, title, body, tags, acceptance_version, updated_at)
    VALUES (?, 1, 'Contributor License Agreement', ?, '[]', 1, ?)
  `).run(CONTRIBUTOR_AGREEMENT, readAgreementBody(), new Date().toISOString());

  return changed || seeded.changes > 0;
};

module.exports = { name: 'contributorAgreement', apply };
