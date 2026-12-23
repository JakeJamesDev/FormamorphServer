const db = require('../config/db');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const AccountToken = require('./AccountToken');
const { PLACEHOLDER_ID } = require('../config/accountDeletion');
const { RESET } = require('../config/accountTokens');
const { foldedAddress } = require('../utils/emailAddress');
const { collapseUsername, foldedUsernameSql } = require('../config/username');

const PASSWORD_HASH_COST = 10;

// A real hash that no password matches. Same cost as a stored one, so comparing against it takes as long.
const UNMATCHED_HASH = bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), PASSWORD_HASH_COST);

/**
 * User model
 */
/**
 * Columns the admin table may order by, keyed by the name a client sends. A whitelist rather than a
 * check: the value is interpolated into the ORDER BY, so nothing outside this map can reach the SQL.
 *
 * Null-prototype, so an inherited name like `constructor` is a miss rather than a hit carrying a
 * function where a column string is expected.
 *
 * `terms` has no column of its own — it is how the user last answered the upload gate, which is only an
 * answer at all while it matches the policy's current version. The buckets read worst-first ascending:
 * unanswered, then declined, then accepted. `privacy` buckets the Privacy Policy answer the same way.
 */
/** One policy answer as a sort bucket; a stale version counts as unanswered. */
const answerBucket = (acceptance, policy) => `CASE
    WHEN ${acceptance}.accepted_version IS NULL OR ${acceptance}.accepted_version <> ${policy}.acceptance_version THEN 0
    WHEN ${acceptance}.response = 'declined' THEN 1
    ELSE 2
  END`;

const SORT_FIELDS = Object.assign(Object.create(null), {
  username: 'u.username COLLATE NOCASE',
  email: 'u.email COLLATE NOCASE',
  type: 'u.account_type COLLATE NOCASE',
  status: 'u.status COLLATE NOCASE',
  terms: answerBucket('a', 'p'),
  privacy: answerBucket('pa', 'pp')
});

/** Sort keys that read an email, so a caller without email access cannot order by it. */
const EMAIL_SORT_FIELDS = ['email'];

const User = {
  /** Why mail to an account's address stopped: the values of `email_marker`. */
  EMAIL_MARKERS: { BOUNCE: 'bounce', COMPLAINT: 'complaint' },

  /**
   * Find a user by ID
   * @param {string} id - User ID
   * @returns {Object|null} User object or null if not found
   */
  findById: (id) => {
    // `token_version` is here so a caller minting a token signs the current generation; every response
    // builds its own DTO field by field, so it never reaches a client.
    return db.prepare('SELECT id, username, username_rename_required, email, email_verified_at, email_set_at, email_marker, email_marked_at, status, suspended_until, account_type, trusted_at, supporter_content_revoked_at, language, avatar_file, avatar_updated_at, feed_seen_at, token_version, created_at, updated_at FROM users WHERE id = ?').get(id);
  },

  /**
   * Store the Account Language. The last report wins.
   *
   * @param {string} id - User ID
   * @param {string} language - A checked language tag
   */
  setLanguage: (id, language) => {
    db.prepare('UPDATE users SET language = ? WHERE id = ?').run(language, id);
  },

  /**
   * Take one account's access to Supporter content away, or give it back. The account and its Supporter
   * Flair are untouched. A revoke keeps the first `supporter_content_revoked_at`.
   *
   * @param {string} id - User ID
   * @param {boolean} revoked - True to revoke, false to restore
   * @returns {boolean} Whether this call changed the row
   */
  setSupporterContentRevoked: (id, revoked) => {
    const now = new Date().toISOString();
    const statement = revoked
      ? 'UPDATE users SET supporter_content_revoked_at = @now WHERE id = @id AND supporter_content_revoked_at IS NULL'
      : 'UPDATE users SET supporter_content_revoked_at = NULL WHERE id = @id AND supporter_content_revoked_at IS NOT NULL';

    return db.prepare(statement).run({ id, now }).changes > 0;
  },

  /**
   * Give a flagged account its new name and clear the flag, in one statement.
   *
   * @param {string} id - User ID
   * @param {string} username - The checked new name
   * @returns {boolean} Whether this call renamed it
   */
  renameFlagged: (id, username) => db.prepare(`
    UPDATE users
    SET username = @username, username_rename_required = 0, updated_at = @now
    WHERE id = @id AND username_rename_required = 1
  `).run({ id, username, now: new Date().toISOString() }).changes > 0,

  /**
   * Grant or revoke trusted-author status. A grant keeps the first `trusted_at`.
   *
   * One conditional statement, so two admins racing over the same change write it once.
   *
   * @param {string} id - User ID
   * @param {boolean} trusted - True to grant, false to revoke
   * @returns {boolean} Whether this call changed the row
   */
  setTrusted: (id, trusted) => {
    const now = new Date().toISOString();
    const statement = trusted
      ? 'UPDATE users SET trusted_at = @now, updated_at = @now WHERE id = @id AND trusted_at IS NULL'
      : 'UPDATE users SET trusted_at = NULL, updated_at = @now WHERE id = @id AND trusted_at IS NOT NULL';

    return db.prepare(statement).run({ id, now }).changes > 0;
  },

  /**
   * Find a user by username
   * @param {string} username - Username
   * @returns {Object|null} User object or null if not found
   */
  findByUsername: (username) => {
    return db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  },

  /**
   * Every account whose name matches this one once folded (capitals, and a space as `_`), oldest first.
   *
   * Plural because the unique constraint on `username` compares byte for byte: `wren` and `Wren` are two
   * accounts, and a lookup that returned one row would have to decide which — a choice that depends on
   * whether the caller may show a suspended account, which the model does not know. So it hands back the
   * candidates and the caller picks.
   *
   * One query rather than an exact lookup and a folded fallback: the same work runs whoever is asked
   * about, so the cost of the answer never says whether a name was taken.
   *
   * Same-second signups tie on `created_at` and settle on the id. That only makes the order stable — the
   * same link keeps reaching the same account — and the id itself means nothing.
   *
   * @param {*} username - Whatever arrived in the name position of a URL
   * @returns {Array<Object>} Matching user rows, oldest first; empty when the field is not a name
   */
  findAllByUsernameFolded: (username) => {
    if (typeof username !== 'string' || !username) return [];

    return db
      .prepare(`SELECT * FROM users WHERE username_key = ${foldedUsernameSql('?')} ORDER BY created_at, id`)
      .all(username);
  },

  /**
   * Every account a typed name could sign in to: the stored name exactly, or the folded key of the tidied
   * name. `signInAccount` picks one.
   *
   * One query, for the reason `findAllByUsernameFolded` gives.
   *
   * @param {*} typed - Whatever the route read as the name
   * @returns {Array<Object>} Matching user rows; empty when the field is not a name
   */
  findAllForSignIn: (typed) => {
    if (typeof typed !== 'string' || !typed) return [];

    return db
      .prepare(`SELECT * FROM users WHERE username = ? OR username_key = ${foldedUsernameSql('?')}`)
      .all(typed, collapseUsername(typed));
  },

  /**
   * `findAllByUsernameFolded` for many names in one query, skipping accounts flagged for rename
   * (unlike the singular, which returns them).
   * @param {Array<string>} usernames - Names, in any capitals
   * @returns {Array<Object>} Every matching unflagged user row, oldest first
   */
  findAllUnflaggedByUsernamesFolded: (usernames) => db
    .prepare(`SELECT * FROM users WHERE username_key IN (SELECT ${foldedUsernameSql('value')} FROM json_each(?)) AND username_rename_required = 0 ORDER BY created_at, id`)
    .all(JSON.stringify(usernames)),

  /**
   * Find a user by email address, however either side spells the capitals.
   *
   * `COLLATE NOCASE` here is what lets the unique index on `email` answer the query, and it is the same
   * folding that index applies — so a lookup can never disagree with the constraint about which two
   * spellings are one address.
   *
   * @param {*} email - Whatever arrived in an email field
   * @returns {Object|null} User object, or null when the field carries no address or nobody holds it
   */
  findByEmail: (email) => {
    const address = foldedAddress(email);
    if (!address) return null;

    return db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(address) || null;
  },

  /**
   * Stamp an account's email as proven, if it has not been already.
   *
   * The guard is in the statement rather than around it, so a second link opened at the same moment
   * cannot move a stamp that already stands.
   *
   * A marked address is never stamped.
   *
   * @param {string} id - User ID
   * @returns {boolean} Whether this call is the one that stamped it
   */
  markEmailVerified: (id) => db
    .prepare('UPDATE users SET email_verified_at = @now, updated_at = @now WHERE id = @id AND email_verified_at IS NULL AND email_marker IS NULL')
    .run({ now: new Date().toISOString(), id }).changes > 0,

  /**
   * Put a new address on an account: unverified, unmarked, and stamped as set now. A reset link mailed to
   * the old address dies with it.
   *
   * @param {string} id - User ID
   * @param {string|null} email - The new address
   * @returns {Object} The updated user
   * @throws {Error} SQLITE_CONSTRAINT_UNIQUE when another account holds the address
   */
  changeEmail: (id, email) => {
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(`
        UPDATE users
        SET email = @email, email_verified_at = NULL, email_set_at = @now, email_marker = NULL, email_marked_at = NULL,
          updated_at = @now
        WHERE id = @id
      `).run({ id, email, now });
      AccountToken.retire({ userId: id, purpose: RESET });
    })();

    return User.findById(id);
  },

  /**
   * Mark an account's address after a hard bounce or a complaint, and remove its verification.
   *
   * Only when the mail was sent to the current address, that is at or after the address was set. An
   * address already marked keeps its first reason and time.
   *
   * @param {string} id - User ID
   * @param {'bounce'|'complaint'} reason - Why mail to the address stops
   * @param {string} sentAt - When the bounced mail was sent, as an ISO instant
   * @returns {boolean} Whether this call marked it
   */
  markEmail: (id, reason, sentAt) => {
    const now = new Date().toISOString();

    return db.prepare(`
      UPDATE users
      SET email_marker = @reason, email_marked_at = @now, email_verified_at = NULL, updated_at = @now
      WHERE id = @id AND email IS NOT NULL AND email_marker IS NULL
        AND (email_set_at IS NULL OR email_set_at <= @sentAt)
    `).run({ id, reason, sentAt, now }).changes > 0;
  },

  /**
   * Remove an account's address marker. Verification stays removed.
   *
   * @param {string} id - User ID
   * @returns {boolean} Whether this call removed it
   */
  clearEmailMarker: (id) => db.prepare(`
    UPDATE users SET email_marker = NULL, email_marked_at = NULL, updated_at = @now
    WHERE id = @id AND email_marker IS NOT NULL
  `).run({ id, now: new Date().toISOString() }).changes > 0,

  /**
   * Create a new user
   * @param {Object} userData - User data
   * @returns {Object} Created user object
   */
  create: async (userData) => {
    try {
      // Generate UUID for user ID
      const userId = uuidv4();
      
      // Hash password
      const salt = await bcrypt.genSalt(PASSWORD_HASH_COST);
      const hashedPassword = await bcrypt.hash(userData.password, salt);
      
      // Insert user into database
      db.prepare(`
        INSERT INTO users (id, username, password, email, email_set_at, status, account_type)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        userId,
        userData.username,
        hashedPassword,
        userData.email || null,
        new Date().toISOString(),
        userData.status || 'normal',
        userData.account_type || 'normal'
      );
      
      // Return created user (without password)
      return User.findById(userId);
    } catch (error) {
      throw error;
    }
  },

  /**
   * Update a user
   * @param {string} id - User ID
   * @param {Object} userData - User data to update
   * @returns {Object} Updated user object
   */
  update: (id, userData) => {
    try {
      // Update timestamp
      userData.updated_at = new Date().toISOString();
      
      // Build update query
      const fields = Object.keys(userData).filter(key => key !== 'id');
      const placeholders = fields.map(field => `${field} = ?`).join(', ');
      const values = fields.map(field => userData[field]);
      
      // Add ID to values
      values.push(id);
      
      // Update user in database
      db.prepare(`
        UPDATE users
        SET ${placeholders}
        WHERE id = ?
      `).run(...values);
      
      // Return updated user
      return User.findById(id);
    } catch (error) {
      throw error;
    }
  },

  /**
   * Change a user's password
   * @param {string} id - User ID
   * @param {string} currentPassword - Current password
   * @param {string} newPassword - New password
   * @returns {boolean} True if password was changed successfully
   */
  changePassword: async (id, currentPassword, newPassword) => {
    try {
      // Get user with password
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
      
      if (!user) {
        throw new Error('User not found');
      }
      
      // Check if current password is correct
      const isMatch = await bcrypt.compare(currentPassword, user.password);
      
      if (!isMatch) {
        throw new Error('Current password is incorrect');
      }
      
      return User.setPassword(id, newPassword);
    } catch (error) {
      throw error;
    }
  },

  /**
   * Write a new password, whoever proved they may.
   *
   * The proof lives in the caller: the old password for a change, a mailed token for a reset. What is
   * shared is the write, and the version bump goes in the same statement as the new hash — a password
   * replaced has to end the sessions it protected, or whoever prompted the replacement keeps the session
   * they already hold. An unused reset link dies for the same reason.
   *
   * @param {string} id - User ID
   * @param {string} newPassword - The password to store
   * @returns {Promise<boolean>} Whether a row was written
   */
  setPassword: async (id, newPassword) => {
    const salt = await bcrypt.genSalt(PASSWORD_HASH_COST);
    const hashedPassword = await bcrypt.hash(newPassword, salt);

    return db.transaction(() => {
      AccountToken.retire({ userId: id, purpose: RESET });

      return db.prepare(`
        UPDATE users
        SET password = ?, token_version = token_version + 1, updated_at = ?
        WHERE id = ?
      `).run(hashedPassword, new Date().toISOString(), id).changes > 0;
    })();
  },

  /**
   * Whether this password is the account's.
   *
   * Reads the hash itself rather than handing it to a caller: nothing outside this model has a reason to
   * hold one, and an endpoint that asks somebody to prove who they are only needs the answer.
   *
   * @param {string} id - User ID
   * @param {string} password - The password to check
   * @returns {Promise<boolean>} Whether it matches
   */
  verifyPassword: async (id, password) => {
    const row = db.prepare('SELECT password FROM users WHERE id = ?').get(id);
    if (!row || typeof password !== 'string' || !password) return false;

    return bcrypt.compare(password, row.password);
  },

  /**
   * Stamp an account as asking to be erased.
   *
   * Nothing else changes: the listings, the comments and the profile stay exactly where they are for the
   * whole grace period, which is what makes cancelling free — there is nothing to put back.
   *
   * @param {string} id - User ID
   * @param {boolean} removesContent - Whether their published work goes with the account
   * @returns {string} The ISO timestamp stamped on the row
   */
  requestDeletion: (id, removesContent) => {
    const stamp = new Date().toISOString();

    db.prepare(`
      UPDATE users
      SET deletion_requested_at = ?, deletion_removes_content = ?, updated_at = ?
      WHERE id = ?
    `).run(stamp, removesContent ? 1 : 0, stamp, id);

    return stamp;
  },

  /**
   * When this account asked to be erased, or null when it has not.
   *
   * @param {string} id - User ID
   * @returns {string|null} The ISO timestamp of the standing request
   */
  deletionRequestedAt: (id) => {
    const row = db.prepare('SELECT deletion_requested_at FROM users WHERE id = ?').get(id);

    return row ? row.deletion_requested_at : null;
  },

  /**
   * Take a pending request back.
   *
   * @param {string} id - User ID
   * @returns {boolean} Whether there was one to take back
   */
  cancelDeletion: (id) => {
    const info = db.prepare(`
      UPDATE users
      SET deletion_requested_at = NULL, deletion_removes_content = 0, updated_at = ?
      WHERE id = ? AND deletion_requested_at IS NOT NULL
    `).run(new Date().toISOString(), id);

    return info.changes > 0;
  },

  /**
   * Every account whose request was made before `cutoff`, whole rows, for the sweeper to erase.
   *
   * Both sides are ISO timestamps this server wrote, so they compare as strings — the same comparison
   * `World.expiredQuarantines` makes against its own deadline.
   *
   * @param {string} cutoff - ISO timestamp a request must predate to be due
   * @returns {Array<Object>} The user rows
   */
  deletionsRequestedBefore: (cutoff) => db.prepare(`
    SELECT * FROM users
    WHERE deletion_requested_at IS NOT NULL
      AND deletion_requested_at <= ?
  `).all(cutoff),

  /**
   * Return an account to Normal if its suspension has ended.
   *
   * One conditional statement, so two paths that race over the same lift change the row once.
   *
   * @param {string} id - User ID
   * @param {string} now - ISO instant the end must not be after
   * @returns {boolean} Whether this call lifted it
   */
  liftSuspensionIfExpired: (id, now) => db.prepare(`
    UPDATE users
    SET status = 'normal', suspended_until = NULL, updated_at = @now
    WHERE id = @id AND status = 'suspended' AND suspended_until IS NOT NULL AND suspended_until <= @now
  `).run({ id, now }).changes > 0,

  /**
   * Every suspended account whose end is not after `now`, whole rows, for the sweeper to lift.
   *
   * @param {string} now - ISO instant
   * @returns {Array<Object>} The user rows
   */
  expiredSuspensions: (now) => db.prepare(`
    SELECT * FROM users
    WHERE status = 'suspended' AND suspended_until IS NOT NULL AND suspended_until <= ?
  `).all(now),

  /**
   * An account's status and suspension end, as they stand now.
   *
   * @param {string} id - User ID
   * @returns {Object|undefined} `{ status, suspended_until }`
   */
  suspensionOf: (id) => db.prepare('SELECT status, suspended_until FROM users WHERE id = ?').get(id),

  /**
   * Cut every signed-in session for an account loose.
   *
   * Suspending somebody who is already signed in otherwise changed nothing they could feel until their
   * token expired, and a demoted moderator kept their powers for the same window. Bumping the generation
   * is what makes both take effect on the next request instead.
   *
   * @param {string} id - User ID
   * @returns {boolean} Whether a row was updated
   */
  revokeSessions: (id) => {
    const info = db.prepare(`
      UPDATE users
      SET token_version = token_version + 1, updated_at = ?
      WHERE id = ?
    `).run(new Date().toISOString(), id);

    return info.changes > 0;
  },


  /**
   * Point a user at a new profile image, or at none.
   *
   * Returns the filename that was there before, so the caller can delete it — the row is the record of
   * what is current, and an orphaned file on disk is the one thing this cannot clean up itself.
   *
   * @param {string} id - User ID
   * @param {string|null} avatarFile - The stored filename, or null to clear it
   * @returns {string|null} The filename this replaced, or null if there was none
   */
  setAvatar: (id, avatarFile) => {
    const current = db.prepare('SELECT avatar_file FROM users WHERE id = ?').get(id);

    db.prepare('UPDATE users SET avatar_file = ?, avatar_updated_at = ?, updated_at = ? WHERE id = ?')
      .run(avatarFile, new Date().toISOString(), new Date().toISOString(), id);

    return current ? current.avatar_file : null;
  },

  SORT_FIELDS,

  /**
   * Get a page of users, optionally filtered by a username/email substring and ordered by a column.
   *
   * Paged and counted the same way as `World.getAll` so the admin table can share its client logic.
   *
   * Sorting is server-side because the table is paged: ordering only what a page happens to contain
   * would sort ten rows rather than the userbase.
   *
   * @param {Object} [options] - `{ page, limit, search, sort, order, includeEmail }`; `sort` is a
   *   `SORT_FIELDS` key. Without `includeEmail`, search and sort do not read the email.
   * @returns {Object} `{ users, count, pagination, total }` — `total` is the match count before paging
   */
  getAll: (options = {}) => {
    const { page = 1, limit = 10, search = '', sort = null, order = 'asc', includeEmail = false } = options;
    const offset = (page - 1) * limit;

    // The policy answers are not on `users`, so ordering by them needs the answers joined in. The joins
    // are always present rather than conditional: one shape is easier to reason about than two.
    const from = `
      FROM users u
      LEFT JOIN policy_acceptances a ON a.user_id = u.id AND a.policy_id = 'upload_gate'
      LEFT JOIN policies p ON p.id = a.policy_id
      LEFT JOIN policy_acceptances pa ON pa.user_id = u.id AND pa.policy_id = 'privacy_policy'
      LEFT JOIN policies pp ON pp.id = pa.policy_id
    `;

    let query = `SELECT u.id, u.username, u.email, u.status, u.suspended_until, u.account_type, u.trusted_at, u.language, u.avatar_file, u.created_at, u.updated_at ${from}`;
    // The joins match at most one row per user and the filter reads only `users`, so the count skips them.
    let countQuery = 'SELECT COUNT(*) as count FROM users u';
    // The reserved `[deleted user]` row is left out of every page and every count. It is where a departed
    // account's work is parked rather than somebody staff have business with, and listing it would only
    // invite acting on it.
    const params = [PLACEHOLDER_ID];
    let filter = ' WHERE u.id <> ?';

    if (search) {
      // The name side compares folded keys, so a space and `_` match each other.
      const byName = `instr(u.username_key, ${foldedUsernameSql('?')}) > 0`;
      if (includeEmail) {
        // Escape LIKE wildcards so a search for `%` matches a literal percent instead of every row.
        const term = `%${String(search).replace(/[\\%_]/g, '\\$&')}%`;
        filter += ` AND (${byName} OR u.email LIKE ? ESCAPE '\\')`;
        params.push(String(search), term);
      } else {
        filter += ` AND ${byName}`;
        params.push(String(search));
      }
    }

    query += filter;
    countQuery += filter;

    // `created_at` is CURRENT_TIMESTAMP, i.e. second-resolution, so same-second signups tie. `id` breaks
    // the tie: without it a tied row's page is a query-plan detail, and a page could repeat or skip a user.
    const direction = String(order).toLowerCase() === 'desc' ? 'DESC' : 'ASC';
    // Only a known key reaches the SQL — `sort` is a request parameter, and these are interpolated.
    const column = includeEmail || !EMAIL_SORT_FIELDS.includes(sort) ? SORT_FIELDS[sort] : undefined;
    query += column
      ? ` ORDER BY ${column} ${direction}, u.id ASC LIMIT ? OFFSET ?`
      : ' ORDER BY u.created_at DESC, u.id ASC LIMIT ? OFFSET ?';

    const users = db.prepare(query).all(...params, limit, offset);
    const countResult = db.prepare(countQuery).get(...params);
    const total = countResult ? countResult.count : 0;

    const pagination = {};
    if (offset + limit < total) {
      pagination.next = { page: page + 1, limit };
    }
    if (page > 1) {
      pagination.prev = { page: page - 1, limit };
    }

    return { users, count: users.length, pagination, total };
  },

  /**
   * Match a user's password
   * @param {string} enteredPassword - Password to check
   * @param {string} hashedPassword - Hashed password from database
   * @returns {boolean} True if passwords match
   */
  matchPassword: async (enteredPassword, hashedPassword) => {
    return await bcrypt.compare(enteredPassword, hashedPassword);
  },

  /**
   * Spend one compare for a sign-in that has no account, so it takes as long as a wrong password.
   * @param {string} enteredPassword - Plain text password
   * @returns {Promise<boolean>} Always false
   */
  matchNoPassword: async (enteredPassword) => {
    await bcrypt.compare(enteredPassword, UNMATCHED_HASH);
    return false;
  }
};

module.exports = User;
