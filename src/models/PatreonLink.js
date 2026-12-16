const db = require('../config/db');
const TierChange = require('./TierChange');
const { avatarUrlFor } = require('../utils/avatarUrl');
const { notSuspendedNow } = require('../utils/accountStatus');
const { CAUSES } = require('../config/tierHistory');

/**
 * The link between an account and a Patreon user.
 *
 * One row per account and one per Patreon user ID. A link to a Patreon user ID that another account holds
 * is refused, never moved: the member unlinks there first.
 *
 * Every Tier write stores its Tier change here, in the same transaction, and sets the Member status and
 * Paid-through date with it. A change of the status alone stores no Tier change.
 */

/** Thrown by `link` when another account holds the Patreon user ID. */
class PatreonUserTaken extends Error {}

const isHeldElsewhere = (patreonUserId, userId) => {
  const holder = db.prepare('SELECT user_id FROM patreon_links WHERE patreon_user_id = ?').get(patreonUserId);
  return Boolean(holder) && holder.user_id !== userId;
};

/** The cause of a link's change from no Tier: `link` while the link has never had a good read. */
const causeOf = (row) => (row.tier === null && row.checked_at === null ? CAUSES.LINK : CAUSES.PATREON);

const linkOf = (userId) => db.prepare('SELECT * FROM patreon_links WHERE user_id = ?').get(userId) || null;

/** Store the change of a link that goes away. */
const recordUnlink = (old, at) => TierChange.record({
  subject: old.patreon_user_id, tierBefore: old.tier, tierAfter: null,
  pledgeStartBefore: old.pledge_start, cause: CAUSES.UNLINK, at
});

const replaceLink = db.transaction(({ userId, patreonUserId, tier, pledgeStart, status, paidThrough, checkedAt, now }) => {
  if (isHeldElsewhere(patreonUserId, userId)) throw new PatreonUserTaken();

  const old = linkOf(userId);
  const same = old?.patreon_user_id === patreonUserId;
  if (old && !same) recordUnlink(old, now);

  // A relink is an unlink plus a link, so the flair toggle starts fresh with the new row.
  db.prepare('DELETE FROM patreon_links WHERE user_id = ?').run(userId);
  db.prepare(`
    INSERT INTO patreon_links (user_id, patreon_user_id, tier, pledge_start, member_status, paid_through, checked_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(userId, patreonUserId, tier, pledgeStart, status ?? null, paidThrough ?? null, checkedAt, now);

  TierChange.record({
    subject: patreonUserId, tierBefore: same ? old.tier : null, tierAfter: tier,
    pledgeStartBefore: same ? old.pledge_start : null, cause: same ? causeOf(old) : CAUSES.LINK, at: now
  });
});

const removeLink = db.transaction((userId) => {
  const old = linkOf(userId);
  if (!old) return;

  db.prepare('DELETE FROM patreon_links WHERE user_id = ?').run(userId);
  recordUnlink(old, new Date().toISOString());
});

const writeTier = db.transaction(({ patreonUserId, tier, pledgeStart, status, paidThrough, checkedAt }) => {
  const old = db.prepare('SELECT * FROM patreon_links WHERE patreon_user_id = ?').get(patreonUserId);
  if (!old) return;

  db.prepare(`
    UPDATE patreon_links SET tier = ?, pledge_start = ?, member_status = ?, paid_through = ?, checked_at = ?
    WHERE patreon_user_id = ?
  `).run(tier, pledgeStart, status ?? null, paidThrough ?? null, checkedAt, patreonUserId);
  TierChange.record({
    subject: patreonUserId, tierBefore: old.tier, tierAfter: tier,
    pledgeStartBefore: old.pledge_start, cause: causeOf(old), at: new Date().toISOString()
  });
});

// Prepared on first use: the table exists only after the schema migration runs.
let flairStatement;

const PatreonLink = {
  PatreonUserTaken,

  /**
   * An account's link, or null.
   *
   * @param {string} userId - The account
   * @returns {Object|null} The row
   */
  findByUser: linkOf,

  /**
   * Whether an account other than this one holds the Patreon user ID.
   *
   * @param {string} patreonUserId - The Patreon user
   * @param {string} userId - The account asking
   * @returns {boolean} Whether the link would be refused
   */
  isHeldElsewhere,

  /**
   * Link an account to a Patreon user, replacing any link the account already has.
   *
   * @param {Object} link - `{ userId, patreonUserId, tier, pledgeStart, status, paidThrough, checkedAt }`;
   *   `checkedAt` null when the tier read failed
   * @throws {PatreonUserTaken} When another account holds the Patreon user ID
   */
  link: ({ userId, patreonUserId, tier, pledgeStart, status, paidThrough, checkedAt }) => {
    replaceLink({ userId, patreonUserId, tier, pledgeStart, status, paidThrough, checkedAt, now: new Date().toISOString() });
  },

  /**
   * The link fields an author object reads, or null with no link.
   *
   * Called once per author on every list, so the statement is prepared once.
   *
   * @param {string} userId - The account
   * @returns {{ tier: string|null, pledge_start: string|null, show_flair: number }|null}
   */
  flairOf: (userId) => {
    flairStatement ||= db.prepare('SELECT tier, pledge_start, show_flair FROM patreon_links WHERE user_id = ?');
    return flairStatement.get(userId) || null;
  },

  /**
   * Set an account's flair toggle.
   *
   * @param {string} userId - The account
   * @param {boolean} showFlair - Whether the flair shows
   * @returns {boolean} Whether the account has a link to set
   */
  setShowFlair: (userId, showFlair) =>
    db.prepare('UPDATE patreon_links SET show_flair = ? WHERE user_id = ?').run(showFlair ? 1 : 0, userId).changes > 0,

  /**
   * The Supporters wall, in display order.
   *
   * The top tier comes first, then Supporter+, then Supporter. Inside a tier, the earliest pledge start
   * comes first; a null start sorts last in its tier. Staff who support are listed. A lapsed member has no tier, and an account with the toggle off hides itself, and
   * a suspended account is left out because its profile reads as not found.
   *
   * @returns {Array<{ id: string, username: string, avatarUrl: string|null, tier: string, since: string|null }>}
   */
  wall: () => db.prepare(`
    SELECT u.id, u.username, u.avatar_file, l.tier, l.pledge_start
    FROM patreon_links l
    JOIN users u ON u.id = l.user_id
    WHERE l.tier IS NOT NULL AND l.show_flair = 1 AND ${notSuspendedNow('u')}
    ORDER BY CASE l.tier WHEN 'supporter_top' THEN 0 WHEN 'supporter_plus' THEN 1 ELSE 2 END,
      l.pledge_start IS NULL, l.pledge_start, u.username
  `).all({ now: new Date().toISOString() }).map((row) => ({
    id: row.id,
    username: row.username,
    avatarUrl: avatarUrlFor(row.avatar_file),
    tier: row.tier,
    since: row.pledge_start
  })),

  /**
   * Remove an account's link. Removing no link is not an error. Erasure calls it inside its own transaction.
   *
   * @param {string} userId - The account
   */
  unlink: removeLink,

  /**
   * Set the tier, Member status, and Paid-through date of the account that links a Patreon user. A Patreon
   * user with no link changes nothing.
   *
   * @param {Object} update - `{ patreonUserId, tier, pledgeStart, status, paidThrough, checkedAt }`
   */
  setTier: writeTier,

  /**
   * The oldest confirmation among links with a tier: `checked_at`, or `created_at` for a link never checked.
   *
   * @returns {string|null} An ISO time, or null with no tiered link
   */
  oldestTieredCheck: () => db.prepare(`
    SELECT MIN(COALESCE(checked_at, created_at)) FROM patreon_links WHERE tier IS NOT NULL
  `).pluck().get() ?? null,

  /**
   * Every link's Spend subject, its Tier, and its account.
   *
   * @returns {{ subject: string, tier: string|null, userId: string }[]}
   */
  subjects: () => db.prepare('SELECT patreon_user_id AS subject, tier, user_id AS userId FROM patreon_links').all(),

  /**
   * Every link in `pending_cancel`, by Paid-through date, then pledge start.
   *
   * @returns {{ subject: string, tier: string|null, pledgeStart: string|null, paidThrough: string|null }[]}
   */
  pendingCancels: () => db.prepare(`
    SELECT patreon_user_id AS subject, tier, pledge_start AS pledgeStart, paid_through AS paidThrough
    FROM patreon_links WHERE member_status = 'pending_cancel'
    ORDER BY paid_through IS NULL, paid_through, pledge_start IS NULL, pledge_start, patreon_user_id
  `).all(),

  /**
   * Set the tier of every link in one transaction.
   *
   * @param {Function} stateOf - Patreon user ID to `{ tier, pledgeStart, status, paidThrough }`
   * @param {string} checkedAt - When the tiers were read
   * @returns {number} How many links were set
   */
  setAllTiers: db.transaction((stateOf, checkedAt) => {
    const ids = db.prepare('SELECT patreon_user_id FROM patreon_links').pluck().all();
    for (const patreonUserId of ids) PatreonLink.setTier({ patreonUserId, ...stateOf(patreonUserId), checkedAt });
    return ids.length;
  })
};

module.exports = PatreonLink;
