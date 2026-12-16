const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const { DAY_MS } = require('../config/time');
const { hourly } = require('./hourly');

/* Account status: whether an account is Normal, Flagged or Suspended now. */

/** The lengths staff may give a timed suspension, in whole days. */
const MIN_SUSPENSION_DAYS = 1;
const MAX_SUSPENSION_DAYS = 90;

/** Whether a length is whole days within the range. A string is not a length. */
const validSuspensionDays = (days) =>
  Number.isInteger(days) && days >= MIN_SUSPENSION_DAYS && days <= MAX_SUSPENSION_DAYS;

/**
 * When a suspension of this many days ends, or null for no end.
 *
 * @param {number|null} days - A validated length, or null
 * @param {number} [now] - Epoch milliseconds to count from, for tests
 * @returns {string|null} ISO instant
 */
const suspensionEnd = (days, now = Date.now()) => (days === null ? null : new Date(now + days * DAY_MS).toISOString());

/**
 * An ISO instant as a refusal names it, to the minute: `2026-10-24 18:30 UTC`.
 *
 * @param {string} iso - The end
 * @returns {string} The end in UTC
 */
const utcMinute = (iso) => `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/**
 * Whether a row is suspended.
 *
 * @param {Object} user - A row that came from `readAccount`
 * @returns {boolean} Whether the account is suspended
 */
const isSuspended = (user) => user.status === 'suspended';

/**
 * Read one account: lift its suspension if the end has passed, and log the lift once. A row that is not
 * due costs no query.
 *
 * @param {Object|null} user - A users row with `id`, `username`, `status` and `suspended_until`
 * @param {string} [now] - ISO instant, for tests
 * @returns {Object|null} The row as it now stands
 */
const readAccount = (user, now = new Date().toISOString()) => {
  // Both sides are ISO instants this server wrote, so they compare as strings.
  if (!user || !isSuspended(user) || !user.suspended_until || user.suspended_until > now) return user;

  if (User.liftSuspensionIfExpired(user.id, now)) {
    // The server lifted it, so the entry names no staff member.
    AuditLog.tryRecord({
      action: 'suspension_expired',
      actor: null,
      targetUser: user,
      targetKind: 'account',
      targetName: user.username,
      snippet: `Ended on ${user.suspended_until}`
    });
  }

  // Read back rather than assumed: another path may have lifted it, or staff may have changed it since.
  return { ...user, ...User.suspensionOf(user.id) };
};

/**
 * The `WHERE` text for "not suspended now", for a list query. It counts an ended suspension as over before
 * the lift. The statement must be run with `@now`, an ISO instant.
 *
 * @param {string} alias - The users table's alias in the query
 * @returns {string} A parenthesized condition
 */
const notSuspendedNow = (alias) =>
  `(${alias}.status != 'suspended' OR (${alias}.suspended_until IS NOT NULL AND ${alias}.suspended_until <= @now))`;

/**
 * Lift every suspension whose end has passed, so an account that never signs in is still returned to Normal
 * and the lift is logged.
 *
 * Never throws: it runs on a timer nobody is watching, and one bad row must not stop the rest.
 *
 * @param {string} [now] - ISO instant to compare ends against, for tests
 * @returns {number} How many due accounts are no longer suspended, including any another path lifted first
 */
const liftAllDue = (now = new Date().toISOString()) => {
  let lifted = 0;

  try {
    for (const user of User.expiredSuspensions(now)) {
      try {
        if (!isSuspended(readAccount(user, now))) lifted += 1;
      } catch (error) {
        console.error(`Failed to lift expired suspension ${user.id}:`, error);
      }
    }
  } catch (error) {
    console.error('Suspension sweep failed:', error);
  }

  return lifted;
};

const startLiftSweeper = () => hourly(liftAllDue);

module.exports = {
  MIN_SUSPENSION_DAYS,
  MAX_SUSPENSION_DAYS,
  validSuspensionDays,
  suspensionEnd,
  utcMinute,
  isSuspended,
  readAccount,
  notSuspendedNow,
  liftAllDue,
  startLiftSweeper
};
