const { tableExists } = require('../columns');

/**
 * Tier changes and Supporter totals.
 *
 * `tier_changes`: one row each time a Patreon link's Tier becomes a different value. It holds the Spend
 * subject and no account, so a merge needs no rule and an erasure leaves the row to its 30 days.
 *
 * `supporter_totals`: one row per name per UTC day, long format as `storage_days` is. Kept forever.
 */
const apply = (database) => {
  let changed = false;

  if (!tableExists(database, 'tier_changes')) {
    database.exec(`
      CREATE TABLE tier_changes (
        id INTEGER PRIMARY KEY,
        subject TEXT NOT NULL,
        tier_before TEXT,
        tier_after TEXT,
        pledge_start_before TEXT,
        cause TEXT NOT NULL CHECK (cause IN ('patreon', 'link', 'unlink')),
        changed_at TEXT NOT NULL
      );
      CREATE INDEX idx_tier_changes_changed_at ON tier_changes (changed_at);
    `);
    changed = true;
  }

  if (!tableExists(database, 'supporter_totals')) {
    database.exec(`
      CREATE TABLE supporter_totals (
        day TEXT NOT NULL,
        name TEXT NOT NULL,
        count INTEGER NOT NULL,
        PRIMARY KEY (day, name)
      );
    `);
    changed = true;
  }

  return changed;
};

module.exports = { name: 'tierHistory', apply };
