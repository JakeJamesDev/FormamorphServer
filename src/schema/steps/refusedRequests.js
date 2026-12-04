const { tableExists } = require('../columns');

/**
 * `refused_requests`: one row per network hash per UTC day, with a figure per refusing status. The hash is
 * the Signal's network hash; the row holds no address and no account.
 */
const apply = (database) => {
  if (tableExists(database, 'refused_requests')) return false;

  database.exec(`
    CREATE TABLE refused_requests (
      day TEXT NOT NULL,
      network_hash TEXT NOT NULL,
      unauthorized INTEGER NOT NULL DEFAULT 0,
      forbidden INTEGER NOT NULL DEFAULT 0,
      not_found INTEGER NOT NULL DEFAULT 0,
      too_many INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, network_hash)
    );
  `);

  return true;
};

module.exports = { name: 'refusedRequests', apply };
