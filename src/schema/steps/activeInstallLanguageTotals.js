const { tableExists } = require('../columns');

/**
 * Closed periods of the Daily Send by language: one count per day or month, dimension and language.
 *
 * The Month Close writes these only for a month with no platform totals; the unique index refuses a second count.
 */
const apply = (database) => {
  if (tableExists(database, 'active_install_language_totals')) return false;

  database.exec(`
    CREATE TABLE active_install_language_totals (
      kind TEXT NOT NULL CHECK (kind IN ('day', 'month')),
      period TEXT NOT NULL,
      dimension TEXT NOT NULL CHECK (dimension IN ('device', 'ai')),
      language TEXT NOT NULL,
      count INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX idx_active_install_language_totals_key
      ON active_install_language_totals(kind, period, dimension, language);
  `);

  return true;
};

module.exports = { name: 'activeInstallLanguageTotals', apply };
