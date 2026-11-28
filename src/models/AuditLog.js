const db = require('../config/db');
const { badgeRole, isAdmin, roleOf } = require('../config/roles');

/**
 * What happened. One value per kind of event the log records, so the admin filter is a fixed list rather
 * than whatever strings happen to be in the table.
 */
const ACTIONS = [
  'user_suspended',
  'user_unsuspended',
  'suspension_expired',
  'terms_reset_user',
  'terms_reset_all',
  'privacy_reset_user',
  'privacy_reset_all',
  'listing_deleted',
  'comment_deleted',
  'feedback_deleted',
  'listing_quarantined',
  'quarantine_updated',
  'quarantine_released',
  'quarantine_expired',
  'listing_pinned',
  'listing_unpinned',
  'avatar_removed',
  'role_changed',
  'feedback_edited',
  // Staff accepted, changed or cleared a question's answer. The asker doing it is not moderation.
  'feedback_answer_set',
  'event_created',
  'event_edited',
  'event_cancelled',
  'event_deleted',
  'results_announced',
  'podium_edited',
  'entry_withdrawn',
  // How a report group closed. Two actions rather than one with a field, so the log filter can ask for
  // the decisions that changed something apart from the ones that did not.
  'report_actioned',
  'report_dismissed',
  // A like taken off a listing by staff, and every like an account gave cleared in one action.
  'like_removed',
  'likes_cleared',
  // The same two on the guest half of a listing's number: one address's Anonymous Likes, and every
  // Anonymous Like on the listing. The entry names the listing and the count and never the address —
  // the hash behind a group is the one thing here that would follow a person from listing to listing.
  'anonymous_likes_removed',
  'anonymous_likes_cleared',
  // How an account ended: the request, the login that took it back, and the erasure itself. The last is
  // written by the sweeper or by the command-line tool, so it names no actor — only who it was done to,
  // which is the one row where keeping the username is the entire point.
  'account_deletion_requested',
  'account_deletion_canceled',
  'account_deleted',
  // An operator folded one account into another. The target is the kept account, the snippet the old name.
  'account_merged',
  // A flagged account chose a new name. The old name is the target name, the new one the snippet.
  'username_changed',
  // Somebody read the accounts a Signal links to another account. Logged because linkage data is the
  // one thing in here that says where a person was, so looking at it is itself an act with a name on it.
  'signals_viewed',
  // Staff paused signup and feedback filing from an account's recent address hashes, or ended the pause.
  // The entry names the account and the count, never a hash.
  'addresses_blocked',
  'address_block_lifted',
  // A mod's decision on a new listing waiting for review. A rejection also starts its quarantine.
  'listing_approved',
  'listing_rejected',
  // A mod's decision on an author's pending update to an approved listing.
  'update_approved',
  'update_rejected',
  // A listing that skipped review because of who published it, so mods can spot-check it.
  'listing_auto_approved',
  // An admin made an account a trusted author, whose uploads skip review, or took that away.
  'author_trusted',
  'author_untrusted',
  // Staff marked a listing Supporter-only, or cleared it.
  'listing_supporter_only',
  'listing_supporter_only_cleared',
  // Staff set, changed or cleared a Supporter-only listing's end date. The snippet is the new date or "none".
  'listing_supporter_until',
  // Staff set, changed or cleared a Supporter-only listing's tier schedule. The snippet is each tier's opening date.
  'listing_supporter_schedule',
  // A Supporter-only listing reached its end date and the sweep opened it to everyone.
  'listing_supporter_expired',
  // Staff took one account's access to Supporter content away, or gave it back.
  'supporter_access_revoked',
  'supporter_access_restored',
  // An admin lifted the day's Formamorph AI pause.
  'hosted_pause_lifted',
  // Staff cleared an account's bounce or complaint marker. The snippet is the reason cleared.
  'email_marker_cleared'
];

/** Enough of what was removed to know what it was; never the whole of it. */
const SNIPPET_MAX = 200;

/** Columns the list may be narrowed by. A whitelist: values reach the SQL as bound parameters. */
const searchClause = `(
  a.actor_username LIKE @term ESCAPE '\\'
  OR a.target_username LIKE @term ESCAPE '\\'
  OR a.target_name LIKE @term ESCAPE '\\'
)`;

/**
 * Append-only record of what was done to accounts and to published work.
 *
 * Every name is stored as a snapshot rather than joined at read time: an entry has to still read after
 * the world, the comment or the account it describes is gone — which is the whole reason to keep one.
 *
 * There is deliberately no delete or update. An audit trail somebody can edit is not one.
 */
const AuditLog = {
  ACTIONS,
  SNIPPET_MAX,

  /**
   * Record one event.
   *
   * @param {Object} entry - `{ action, actor, targetUser, targetKind, targetName, targetId, snippet }`.
   *   `actor` and `targetUser` are user rows (or anything with `id`/`username`); both are optional, since
   *   not every event has a person on the other end of it. `targetId` links an entry back to what it names.
   * @returns {Object} The stored entry
   */
  record: ({ action, actor = null, targetUser = null, targetKind = null, targetName = null, targetId = null, snippet = null }) => {
    const info = db.prepare(`
      INSERT INTO audit_log (
        action, actor_id, actor_username, actor_was_admin, actor_role,
        target_user_id, target_username, target_kind, target_name, target_id, snippet, created_at
      )
      VALUES (@action, @actorId, @actorUsername, @actorWasAdmin, @actorRole,
              @targetUserId, @targetUsername, @targetKind, @targetName, @targetId, @snippet, @createdAt)
    `).run({
      action,
      actorId: actor ? actor.id : null,
      actorUsername: actor ? actor.username : null,
      // Recorded as it was at the time: an account demoted later did not act as an ordinary user then.
      // The role is the real answer; `actor_was_admin` is derived from it so rows written before the mod
      // team existed and rows written after can be read the same way.
      actorRole: actor ? badgeRole(roleOf(actor)) : null,
      actorWasAdmin: actor && isAdmin(actor) ? 1 : 0,
      targetUserId: targetUser ? targetUser.id : null,
      targetUsername: targetUser ? targetUser.username : null,
      targetKind,
      targetName: targetName === null || targetName === undefined ? null : String(targetName).slice(0, SNIPPET_MAX),
      targetId,
      snippet: snippet === null || snippet === undefined ? null : String(snippet).slice(0, SNIPPET_MAX),
      createdAt: new Date().toISOString()
    });

    return AuditLog.findById(info.lastInsertRowid);
  },

  /**
   * Record one event, swallowing any failure.
   *
   * What every caller uses. The action it describes has already happened by the time this runs, so a
   * failure here must not turn a completed suspension or takedown into a 500 the caller retries — a gap
   * in the trail is bad, an action that reports failure after succeeding is worse. It fails loudly to the
   * console so the gap is at least visible to whoever runs the server.
   *
   * @param {Object} entry - As `record`
   * @returns {Object|null} The stored entry, or null when it could not be written
   */
  tryRecord: (entry) => {
    try {
      return AuditLog.record(entry);
    } catch (error) {
      console.error('Failed to write an audit log entry:', entry && entry.action, error);
      return null;
    }
  },

  /**
   * Read one entry.
   * @param {number} id - Entry ID
   * @returns {Object|undefined} The row, or undefined when there is no such entry
   */
  findById: (id) => db.prepare('SELECT * FROM audit_log a WHERE a.id = ?').get(id),

  /**
   * A page of entries, newest first.
   *
   * Ordered by the autoincrement id rather than the timestamp: it is the real insertion order, so two
   * events in the same millisecond can't repeat or vanish between pages.
   *
   * @param {Object} [options] - `{ page, limit, action, search }`; `search` matches the actor, the target
   *   account or the target's name
   * @returns {Object} `{ entries, count, total }` — `total` is the match count before paging
   */
  getAll: (options = {}) => {
    const { page = 1, limit = 20, action = null, search = '' } = options;
    const offset = (page - 1) * limit;

    const where = [];
    const params = {};
    if (action) {
      where.push('a.action = @action');
      params.action = action;
    }
    if (search) {
      // Escape LIKE wildcards so a search for `%` matches a literal percent instead of every row.
      params.term = `%${String(search).replace(/[\\%_]/g, '\\$&')}%`;
      where.push(searchClause);
    }
    const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const entries = db.prepare(`
      SELECT * FROM audit_log a
      ${filter}
      ORDER BY a.id DESC
      LIMIT @limit OFFSET @offset
    `).all({ ...params, limit, offset });

    const countRow = db.prepare(`SELECT COUNT(*) AS count FROM audit_log a ${filter}`).get(params);

    return { entries, count: entries.length, total: countRow ? countRow.count : 0 };
  }
};

module.exports = AuditLog;
