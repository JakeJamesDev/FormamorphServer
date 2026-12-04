/**
 * Tier changes: one row each time a Patreon link's Tier becomes a different value.
 *
 * Recording ships switched off. The privacy text has to state it before the first row is stored, so the
 * operator turns it on after the text is live.
 */

const { tierRank } = require('./patreon');

/** The setting that gates recording. */
const TIER_HISTORY = 'tier_history';

/** Internal: when recording was last turned on, an ISO stamp, or null while it is off. */
const TIER_HISTORY_SINCE = 'tier_history_since';

/** How long a Tier change row lives. Its own period: the usage retention can differ or be unset. */
const TIER_CHANGE_RETENTION_DAYS = 30;

/** Why a link's Tier changed. */
const CAUSES = Object.freeze({ PATREON: 'patreon', LINK: 'link', UNLINK: 'unlink' });

/** The kinds a net change per Spend subject counts as. */
const CHANGE_KINDS = ['new', 'linked', 'canceled', 'unlinked', 'upgraded', 'downgraded'];

/**
 * The kind of a net change, or null when the Tier ends where it started.
 *
 * @param {string|null} before - The Tier before the first change
 * @param {string|null} after - The Tier after the last change
 * @param {string} cause - The cause of the last change
 * @returns {string|null} One of `CHANGE_KINDS`, or null
 */
const changeKind = (before, after, cause) => {
  if (before === after) return null;
  if (before === null) return cause === CAUSES.LINK ? 'linked' : 'new';
  if (after === null) return cause === CAUSES.UNLINK ? 'unlinked' : 'canceled';
  return tierRank(after) > tierRank(before) ? 'upgraded' : 'downgraded';
};

/**
 * Whether a stored value is one this switch can act on.
 *
 * @param {*} value - Anything the settings route was handed
 * @returns {string|null} What is wrong with it, or null
 */
const validateTierHistory = (value) =>
  typeof value === 'boolean' ? null : 'Tier history recording must be true or false';

module.exports = {
  TIER_HISTORY,
  TIER_HISTORY_SINCE,
  TIER_CHANGE_RETENTION_DAYS,
  CAUSES,
  CHANGE_KINDS,
  changeKind,
  validateTierHistory
};
