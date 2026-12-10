const Database = require('better-sqlite3');

/** How long a statement waits for the other process's lock before it fails with SQLITE_BUSY. */
const BUSY_TIMEOUT_MS = 5000;

/**
 * Open a connection the way every process that shares the database must.
 *
 * The API and the Discord bot write one file. WAL lets one write while the other reads, and the busy
 * timeout makes a write wait for the other's lock instead of failing. WAL is stored in the file, so a
 * read-only connection inherits it and never sets it.
 *
 * @param {string} file - The database path, or `:memory:`
 * @param {Object} [options] - better-sqlite3 options; `readonly` and `verbose` are passed through
 * @returns {Object} The open connection
 */
const openDatabase = (file, options = {}) => {
  const connection = new Database(file, { ...options, timeout: BUSY_TIMEOUT_MS });
  if (!options.readonly) connection.pragma('journal_mode = WAL');
  connection.pragma('foreign_keys = ON');

  return connection;
};

module.exports = { BUSY_TIMEOUT_MS, openDatabase };
