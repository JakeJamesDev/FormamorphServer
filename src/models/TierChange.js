const db = require('../config/db');
const Setting = require('./Setting');
const { DAY_MS } = require('../config/time');
const { TIER_HISTORY, TIER_HISTORY_SINCE, TIER_CHANGE_RETENTION_DAYS } = require('../config/tierHistory');

/**
 * Tier changes: one row each time a Patreon link's Tier becomes a different value.
 *
 * Only the Patreon link model writes rows, inside its own Tier write. A row holds the Spend subject and no
 * account. Nothing is stored while `tier_history` is off.
 */
const TierChange = {
  /**
   * When recording was turned on, or null while it is off.
   *
   * @returns {string|null} An ISO stamp
   */
  recordingSince: () => (Setting.get(TIER_HISTORY) === true ? Setting.get(TIER_HISTORY_SINCE) : null),

  /**
   * Store one change. A write that leaves the Tier the same, or one while recording is off, stores nothing.
   *
   * @param {Object} change - `{ subject, tierBefore, tierAfter, pledgeStartBefore, cause, at }`
   */
  record: ({ subject, tierBefore, tierAfter, pledgeStartBefore, cause, at }) => {
    if ((tierBefore ?? null) === (tierAfter ?? null) || !TierChange.recordingSince()) return;

    db.prepare(`
      INSERT INTO tier_changes (subject, tier_before, tier_after, pledge_start_before, cause, changed_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(subject, tierBefore ?? null, tierAfter ?? null, pledgeStartBefore ?? null, cause, at);
  },

  /**
   * Every change from `since` up to `before`, oldest first.
   *
   * @param {string} since - ISO, inclusive
   * @param {string} before - ISO, exclusive
   * @returns {Object[]} The rows
   */
  between: (since, before) => db.prepare(`
    SELECT subject, tier_before, tier_after, pledge_start_before, cause, changed_at
    FROM tier_changes WHERE changed_at >= ? AND changed_at < ?
    ORDER BY changed_at, id
  `).all(since, before),

  /**
   * The instant before which rows are deleted.
   *
   * @param {string|Date} [now] - The clock
   * @returns {string} ISO
   */
  cutoff: (now = new Date()) => new Date(new Date(now).getTime() - TIER_CHANGE_RETENTION_DAYS * DAY_MS).toISOString(),

  /**
   * Delete the rows older than `cutoff`.
   *
   * @param {string} cutoff - ISO
   * @returns {number} How many rows went
   */
  deleteBefore: (cutoff) => db.prepare('DELETE FROM tier_changes WHERE changed_at < ?').run(cutoff).changes
};

module.exports = TierChange;
