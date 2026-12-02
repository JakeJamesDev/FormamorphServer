const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

/**
 * The saved total of paid test calls: one small database file, apart from the app's own.
 *
 * The open ledger holds the file's exclusive lock until it closes or its process ends, so two runs never
 * reserve against the same total. Every write is on disk before it returns.
 */

/** Marks a ledger file, so another database at the path is refused. */
const APPLICATION_ID = 0x464d5350;

const DEFAULT_FILE = path.join('.scratch', 'hosted-spend-ledger.db');

/**
 * The one ledger file, in the main checkout also when `root` is a worktree.
 *
 * @param {string} root - The checkout the run starts from
 * @returns {string}
 */
const defaultLedgerFile = (root) => {
  const git = path.join(root, '.git');
  const stat = fs.statSync(git, { throwIfNoEntry: false });
  if (!stat) throw new Error(`No git checkout at ${root}`);
  if (stat.isDirectory()) return path.join(root, DEFAULT_FILE);

  // A worktree's `.git` is a file that points at `<main>/.git/worktrees/<name>`.
  const gitDir = path.resolve(root, fs.readFileSync(git, 'utf8').replace(/^gitdir:/, '').trim());
  const common = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim());
  return path.join(path.dirname(common), DEFAULT_FILE);
};

const checkMicros = (...values) => {
  if (!values.every((value) => Number.isSafeInteger(value) && value >= 0)) throw new Error('A ledger amount must be whole micro-dollars');
};

/**
 * Open the ledger and take its lock.
 *
 * @param {string} file - The ledger file
 * @param {{ create?: boolean }} [options] - `create` starts a new one, and refuses when the file exists
 * @returns {Object} `reserve`, `settle`, `totals` and `close`
 */
const openLedger = (file, { create = false } = {}) => {
  if (create) {
    if (fs.existsSync(file)) throw new Error(`A ledger already exists at ${file}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.closeSync(fs.openSync(file, 'wx'));
  } else if (!fs.existsSync(file)) {
    throw new Error(`No ledger at ${file}. Pass --new-ledger only if no paid call was ever counted`);
  }

  let db;
  try {
    db = new Database(file, { timeout: 0, fileMustExist: true });
    db.pragma('locking_mode = EXCLUSIVE');
    db.pragma('synchronous = FULL');
    // The exclusive mode keeps the lock this transaction takes.
    db.exec('BEGIN EXCLUSIVE');
    if (create) {
      db.exec(`
        CREATE TABLE calls (
          id INTEGER PRIMARY KEY,
          request_id TEXT NOT NULL,
          started_at TEXT NOT NULL,
          reserve_micros INTEGER NOT NULL,
          billed_micros INTEGER,
          computed_micros INTEGER,
          http_error_micros INTEGER,
          worst_case_micros INTEGER
        );
        PRAGMA application_id = ${APPLICATION_ID};
      `);
    } else if (db.pragma('application_id', { simple: true }) !== APPLICATION_ID || db.pragma('quick_check', { simple: true }) !== 'ok') {
      throw new Error('not a spending ledger');
    }
    db.exec('COMMIT');
  } catch (error) {
    db?.close();
    if (error.code?.startsWith('SQLITE_BUSY')) throw new Error(`Another run holds the ledger at ${file}`);
    throw new Error(`The ledger at ${file} cannot be read: ${error.message}`);
  }

  const insert = db.prepare('INSERT INTO calls (request_id, started_at, reserve_micros) VALUES (?, ?, ?)');
  const update = db.prepare(`
    UPDATE calls SET billed_micros = ?, computed_micros = ?, http_error_micros = ?, worst_case_micros = ?
    WHERE id = ? AND billed_micros IS NULL
  `);
  const sums = db.prepare(`
    SELECT COALESCE(SUM(billed_micros), 0) AS measuredMicros, COALESCE(SUM(computed_micros), 0) AS computedMicros,
      COALESCE(SUM(http_error_micros), 0) AS httpErrorMicros, COALESCE(SUM(worst_case_micros), 0) AS worstCaseMicros,
      COALESCE(SUM(CASE WHEN billed_micros IS NULL THEN reserve_micros END), 0) AS openMicros
    FROM calls
  `);

  return {
    /** Count a call's reserve before it is sent. Returns the entry to settle. */
    reserve: (requestId, micros) => {
      checkMicros(micros);
      return Number(insert.run(requestId, new Date().toISOString(), micros).lastInsertRowid);
    },
    /** Replace an entry's reserve with what the call counted, by cost class. */
    settle: (entry, { billed, computed, http_error: httpError, worst_case: worstCase }) => {
      checkMicros(billed, computed, httpError, worstCase);
      if (update.run(billed, computed, httpError, worstCase, entry).changes !== 1) throw new Error('The ledger entry is already settled');
    },
    /** What every run counted: billed, each unbilled class, never settled, and all together. */
    totals: () => {
      const parts = sums.get();
      return { ...parts, totalMicros: Object.values(parts).reduce((total, micros) => total + micros, 0) };
    },
    close: () => db.close()
  };
};

module.exports = { defaultLedgerFile, openLedger };
