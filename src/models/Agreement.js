const crypto = require('crypto');
const db = require('../config/db');
const Policy = require('./Policy');
const { CONTRIBUTOR_AGREEMENT } = require('../config/policies');

/** The contributor agreement and the record of its acceptances. */
const Agreement = {
  /** @returns {{body: string, version: number, bodyHash: string}} The text as it stands and what an accept names */
  current: () => {
    const { body, acceptance_version: version } = Policy.findById(CONTRIBUTOR_AGREEMENT);
    return { body, version, bodyHash: crypto.createHash('sha256').update(body).digest('hex') };
  },

  /** @returns {{version: number, acceptedAt: string}|null} The newest version this account accepted */
  acceptanceOf: (userId) => db.prepare(`
    SELECT version, accepted_at AS acceptedAt FROM agreement_acceptances
    WHERE user_id = ? ORDER BY version DESC LIMIT 1
  `).get(userId) || null,

  /** @returns {boolean} Whether this account accepted the current version */
  hasAccepted: (userId) => Boolean(db.prepare(`
    SELECT 1 FROM agreement_acceptances WHERE user_id = ? AND version = ?
  `).get(userId, Agreement.current().version)),

  /**
   * Record an acceptance. A repeat for the same version keeps the first record.
   * @param {string} userId - User ID
   * @param {{version: number, bodyHash: string}} [agreement] - The text the person accepted; current by default
   */
  accept: (userId, { version, bodyHash } = Agreement.current()) => {
    db.prepare(`
      INSERT OR IGNORE INTO agreement_acceptances (user_id, version, accepted_at, body_hash)
      VALUES (?, ?, ?, ?)
    `).run(userId, version, new Date().toISOString(), bodyHash);
  }
};

module.exports = Agreement;
