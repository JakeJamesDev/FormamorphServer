const db = require('../config/db');
const Setting = require('./Setting');
const { REFUSED_REQUEST_RETENTION_DAYS, REFUSED_REQUESTS_SINCE } = require('../config/refusedRequests');
const { DAY_MS, utcDay } = require('../config/time');

const UPSERT = `
  INSERT INTO refused_requests (day, network_hash, unauthorized, forbidden, not_found, too_many)
  VALUES (@day, @networkHash, @unauthorized, @forbidden, @notFound, @tooMany)
  ON CONFLICT (day, network_hash) DO UPDATE SET
    unauthorized = unauthorized + excluded.unauthorized,
    forbidden = forbidden + excluded.forbidden,
    not_found = not_found + excluded.not_found,
    too_many = too_many + excluded.too_many
`;

/**
 * Refused-request counts. `schema/steps/refusedRequests` says what a row holds.
 */
const RefusedRequest = {
  /**
   * The first UTC day the counter ran, or null before it ever ran.
   *
   * @returns {string|null} 'YYYY-MM-DD'
   */
  countedSince: () => Setting.get(REFUSED_REQUESTS_SINCE),

  /**
   * Add counts to their rows, all or none.
   *
   * @param {{ day: string, networkHash: string, unauthorized: number, forbidden: number, notFound: number, tooMany: number }[]} rows
   */
  add: (rows) => {
    const upsert = db.prepare(UPSERT);
    db.transaction(() => {
      for (const row of rows) upsert.run(row);
    })();
  },

  /**
   * The highest per-network totals of one day. A tie breaks by the hash, which is not returned.
   *
   * @param {string} day - 'YYYY-MM-DD'
   * @param {number} limit - How many networks
   * @returns {{ total: number, unauthorized: number, forbidden: number, notFound: number, tooMany: number }[]}
   */
  top: (day, limit) => db.prepare(`
    SELECT unauthorized + forbidden + not_found + too_many AS total,
      unauthorized, forbidden, not_found AS notFound, too_many AS tooMany
    FROM refused_requests WHERE day = ?
    ORDER BY total DESC, network_hash LIMIT ?
  `).all(day, limit),

  /**
   * The first day retention keeps: a row of an earlier day is deleted, and the Summary reads it as null.
   *
   * @param {Date|string} [now]
   * @returns {string} 'YYYY-MM-DD'
   */
  cutoffDay: (now = new Date()) => utcDay(new Date(new Date(now).getTime() - REFUSED_REQUEST_RETENTION_DAYS * DAY_MS)),

  /**
   * Delete the rows of days before `cutoffDay`.
   *
   * @param {string} cutoffDay - 'YYYY-MM-DD'
   * @returns {number} Rows deleted
   */
  deleteBefore: (cutoffDay) => db.prepare('DELETE FROM refused_requests WHERE day < ?').run(cutoffDay).changes
};

module.exports = RefusedRequest;
