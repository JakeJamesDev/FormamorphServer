const db = require('../config/db');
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

const STATUSES = ['normal', 'flagged', 'suspended'];

/** The ways a requested status change can be wrong, in the order they are checked. */
const STATUS_CHANGE_ERRORS = Object.freeze({
  UNKNOWN_STATUS: 'unknown_status',
  LENGTH_WITHOUT_SUSPENSION: 'length_without_suspension',
  BAD_LENGTH: 'bad_length'
});

/**
 * Check a status change before anything is written. Either part may be absent.
 *
 * @param {string} [status] - The requested status
 * @param {*} [days] - The requested length; undefined is absent, and null with a suspension means no end
 * @returns {string|null} One of `STATUS_CHANGE_ERRORS`, or null when the change may go ahead
 */
const checkStatusChange = (status, days) => {
  if (status && !STATUSES.includes(status)) return STATUS_CHANGE_ERRORS.UNKNOWN_STATUS;
  if (days !== undefined && status !== 'suspended') return STATUS_CHANGE_ERRORS.LENGTH_WITHOUT_SUSPENSION;
  if (days !== undefined && days !== null && !validSuspensionDays(days)) return STATUS_CHANGE_ERRORS.BAD_LENGTH;
  return null;
};

/**
 * Change status: apply a checked change for staff, and log it.
 *
 * @param {Object} change
 * @param {Object} change.actor - The staff member making it
 * @param {Object} change.user - The target's users row
 * @param {string} change.status - A status `checkStatusChange` passed
 * @param {number|null} [change.days] - A checked length for a suspension, or null for no end
 * @param {string} [change.now] - ISO instant, for tests
 * @returns {Object} The row as it now stands
 */
const changeStatus = db.transaction(({ actor, user, status, days = null, now = new Date().toISOString() }) => {
  // An ended suspension is lifted first, so the log credits the server with the lift, not staff.
  const before = readAccount(user, now);
  const after = User.update(before.id, {
    status,
    suspended_until: status === 'suspended' ? suspensionEnd(days, Date.parse(now)) : null
  });

  // A changed end on a live suspension keeps the account signed in.
  if (isSuspended(after) && !isSuspended(before)) User.revokeSessions(after.id);

  const unchanged = after.status === before.status && after.suspended_until === before.suspended_until;
  const action = isSuspended(after) ? 'user_suspended' : (isSuspended(before) ? 'user_unsuspended' : null);
  if (!unchanged && action) {
    AuditLog.tryRecord({
      action,
      actor,
      targetUser: after,
      targetKind: 'account',
      targetName: after.username,
      ...(action === 'user_suspended' ? { snippet: after.suspended_until ? `Ends on ${after.suspended_until}` : 'No end' } : {})
    });
  }

  return after;
});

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
  startLiftSweeper,
  STATUS_CHANGE_ERRORS,
  checkStatusChange,
  changeStatus
};
