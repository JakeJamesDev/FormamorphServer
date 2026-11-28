const crypto = require('crypto');
const db = require('../config/db');
const { DAY_MS } = require('../config/time');

/** The longest pause staff can set, in days. The privacy policy states this number. */
const MAX_DAYS = 30;

/** The pause length when staff give none, in days. */
const DEFAULT_DAYS = 7;

/** How far back an account's Signals supply the hashes to pause, in days. */
const SOURCE_DAYS = 7;

const ACTIVE = 'lifted_at IS NULL AND expires_at > @now';

const nowIso = () => new Date().toISOString();

/**
 * Staff pauses on signup, feedback and reports from address hashes. One pause is the rows sharing a
 * `pause_id`, one per hash, and each ends on its own.
 */
const AddressBlock = {
  MAX_DAYS,
  DEFAULT_DAYS,
  SOURCE_DAYS,

  /**
   * Pause every network an account acted from in the last `SOURCE_DAYS`.
   *
   * A Signal written before `network_hash` existed falls back to its address hash.
   *
   * @param {Object} options - `{ sourceUserId, createdBy, days, now }`
   * @returns {{ id: string|null, count: number, expiresAt: string }} The pause, with a null id when the
   *   account has no recent Signals
   */
  blockFromAccount: ({ sourceUserId, createdBy, days, now = nowIso() }) => {
    const nowMs = new Date(now).getTime();
    const since = new Date(nowMs - SOURCE_DAYS * DAY_MS).toISOString();
    const expiresAt = new Date(nowMs + days * DAY_MS).toISOString();

    const hashes = db.prepare(`
      SELECT DISTINCT COALESCE(network_hash, address_hash) AS hash
      FROM signals WHERE user_id = ? AND created_at >= ?
    `).all(sourceUserId, since).map((row) => row.hash);
    if (hashes.length === 0) return { id: null, count: 0, expiresAt };

    const id = crypto.randomUUID();
    const insert = db.prepare(`
      INSERT INTO address_blocks (pause_id, address_hash, source_user_id, created_by, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    db.transaction(() => {
      for (const hash of hashes) insert.run(id, hash, sourceUserId, createdBy, now, expiresAt);
    })();

    return { id, count: hashes.length, expiresAt };
  },

  /**
   * The latest end of any active pause on these hashes, or null when none is paused.
   *
   * @param {string[]} hashes - Hashes of one request: its address and its network
   * @param {string} [now] - ISO instant, for tests
   * @returns {string|null} ISO instant
   */
  activeUntil: (hashes, now = nowIso()) => {
    const params = { now };
    hashes.forEach((hash, i) => { params[`h${i}`] = hash; });
    const list = hashes.map((_, i) => `@h${i}`).join(', ');

    return db.prepare(`
      SELECT MAX(expires_at) AS until FROM address_blocks WHERE address_hash IN (${list}) AND ${ACTIVE}
    `).get(params).until || null;
  },

  /**
   * The active pause placed from each of these accounts.
   *
   * @param {string[]} userIds - The accounts
   * @param {string} [now] - ISO instant, for tests
   * @returns {Map<string, { count: number, expiresAt: string }>} Only accounts with an active pause
   */
  forAccounts: (userIds, now = nowIso()) => {
    const byAccount = new Map();
    if (userIds.length === 0) return byAccount;

    const params = { now };
    userIds.forEach((id, i) => { params[`u${i}`] = id; });
    const rows = db.prepare(`
      SELECT source_user_id, COUNT(DISTINCT address_hash) AS count, MAX(expires_at) AS expiresAt
      FROM address_blocks
      WHERE source_user_id IN (${userIds.map((_, i) => `@u${i}`).join(', ')}) AND ${ACTIVE}
      GROUP BY source_user_id
    `).all(params);
    for (const row of rows) byAccount.set(row.source_user_id, { count: row.count, expiresAt: row.expiresAt });

    return byAccount;
  },

  /**
   * Every active pause, latest end first. An erased source account reads as a null id and username.
   *
   * @param {string} [now] - ISO instant, for tests
   * @returns {Array<{ id: string, sourceUserId: string|null, sourceUsername: string|null, count: number,
   *   createdAt: string, expiresAt: string }>}
   */
  listActive: (now = nowIso()) => db.prepare(`
    SELECT b.pause_id AS id, b.source_user_id AS sourceUserId, u.username AS sourceUsername,
           COUNT(*) AS count, MIN(b.created_at) AS createdAt, MAX(b.expires_at) AS expiresAt
    FROM address_blocks b
    LEFT JOIN users u ON u.id = b.source_user_id
    WHERE b.lifted_at IS NULL AND b.expires_at > @now
    GROUP BY b.pause_id
    ORDER BY expiresAt DESC
  `).all({ now }),

  /**
   * The source account of an active pause, or undefined when there is no such active pause.
   *
   * @param {string} pauseId - The pause
   * @param {string} [now] - ISO instant, for tests
   * @returns {{ sourceUserId: string|null }|undefined}
   */
  findActive: (pauseId, now = nowIso()) => db.prepare(`
    SELECT source_user_id AS sourceUserId FROM address_blocks WHERE pause_id = @pauseId AND ${ACTIVE} LIMIT 1
  `).get({ pauseId, now }),

  /**
   * End one pause.
   *
   * @param {Object} options - `{ pauseId, liftedBy, now }`
   * @returns {number} Rows lifted
   */
  liftPause: ({ pauseId, liftedBy, now = nowIso() }) => db.prepare(`
    UPDATE address_blocks SET lifted_at = @now, lifted_by = @liftedBy WHERE pause_id = @pauseId AND ${ACTIVE}
  `).run({ pauseId, liftedBy, now }).changes,

  /**
   * End every active pause placed from one account.
   *
   * @param {Object} options - `{ sourceUserId, liftedBy, now }`
   * @returns {number} Rows lifted
   */
  liftForAccount: ({ sourceUserId, liftedBy, now = nowIso() }) => db.prepare(`
    UPDATE address_blocks SET lifted_at = @now, lifted_by = @liftedBy
    WHERE source_user_id = @sourceUserId AND ${ACTIVE}
  `).run({ sourceUserId, liftedBy, now }).changes,

  /**
   * Delete every row whose pause has ended, by expiry or by lift.
   *
   * @param {string} now - ISO instant
   * @returns {number} Rows deleted
   */
  deleteEnded: (now) => db.prepare(`
    DELETE FROM address_blocks WHERE expires_at <= @now OR lifted_at IS NOT NULL
  `).run({ now }).changes
};

module.exports = AddressBlock;
