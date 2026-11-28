const { tableExists } = require('../columns');

/**
 * Staff pauses on signup, feedback and reports from address hashes, each with an end.
 *
 * One row per hash; the rows one pause placed share `pause_id`. Holds the Signal network hash, never the
 * address. Erasing the source account keeps the pause until it ends, listed and endable by its id.
 */
const apply = (database) => {
  if (tableExists(database, 'address_blocks')) return false;

  database.exec(`
    CREATE TABLE address_blocks (
      id INTEGER PRIMARY KEY,
      pause_id TEXT NOT NULL,
      address_hash TEXT NOT NULL,
      source_user_id TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      lifted_at TEXT,
      lifted_by TEXT,
      FOREIGN KEY (source_user_id) REFERENCES users (id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL,
      FOREIGN KEY (lifted_by) REFERENCES users (id) ON DELETE SET NULL
    );
    CREATE INDEX idx_address_blocks_hash ON address_blocks(address_hash, expires_at);
    CREATE INDEX idx_address_blocks_source ON address_blocks(source_user_id);
    CREATE INDEX idx_address_blocks_pause ON address_blocks(pause_id);
  `);

  return true;
};

module.exports = { name: 'addressBlocks', apply };
