const db = require('../config/db');
const { PLACEHOLDER_ID, PLACEHOLDER_USERNAME } = require('../config/accountDeletion');
const resultsNotice = require('../utils/resultsNotice');
const reportNotices = require('../utils/reportNotices');
const CorefContribution = require('./CorefContribution');
const HostedRefusal = require('./HostedRefusal');
const HostedUsage = require('./HostedUsage');
const PatreonLink = require('./PatreonLink');
const Report = require('./Report');
const TranslationModeration = require('./TranslationModeration');
const User = require('./User');

/**
 * Account references: every place an account appears, and what a rename, a merge and an Erasure do there.
 *
 * Each operation changes rows only, in one immediate transaction that reads its accounts again. Who may be
 * renamed, merged or erased, files, caches, Audit log lines and Listing removal stay with the callers.
 */

/** The operation changes nothing here. */
const KEEP = 'keep';
/** Merge: repoint the row. Where the kept account already has the same one, the delete rule takes it. */
const MOVE = 'move';
/** Merge: leave the row to the foreign key's delete rule. */
const DROP = 'drop';
/** Merge: move the row, and refuse when both accounts have one, because one would be lost. */
const SOLE = 'sole';
/** Erasure: the foreign key's delete rule does all of it. */
const BY_KEY = 'by key';

const CASCADE = 'CASCADE';
const SET_NULL = 'SET NULL';
const NO_ACTION = 'NO ACTION';

/** A foreign key to `users`, which a rename never changes. `onDelete` is the delete rule that the schema must have. */
const key = (onDelete, merge, erase = BY_KEY) => ({ onDelete, rename: KEEP, merge, erase });

/** An account ID without a foreign key, or a copy of a username. */
const loose = (rename, merge, erase) => ({ onDelete: null, rename, merge, erase });

/** Without `keepContent`, a row that the caller failed to delete stops the Erasure at its foreign key. */
const toPlaceholder = (table) => ({ id }, { keepContent }) => {
  if (keepContent) db.prepare(`UPDATE ${table} SET author_id = ? WHERE author_id = ?`).run(PLACEHOLDER_ID, id);
};

const flagProfileGone = ({ id }) => { Report.flagTargetGone('profile', id); };

/** What an erased account becomes on a Podium and in a results Notice. */
const PLACEHOLDER = { id: PLACEHOLDER_ID, username: PLACEHOLDER_USERNAME };

const changeResultsNotices = (from, to) => resultsNotice.changeAuthor(db, from, to);

/** Give an account's Places on every Podium to another account, or to the same one under its new name. */
const givePlaces = (from, to) => db
  .prepare('UPDATE event_placements SET author_id = ?, author_name = ? WHERE author_id = ?')
  .run(to.id, to.username, from.id).changes;

/**
 * One entry per `table.column`, with a rule for each operation. `tests/accountReferences.test.js` fails for a
 * new account column that is not here.
 *
 * A function rule gets the account as it was read in the transaction. A rename and a merge also pass the
 * renamed or the kept account, and an Erasure passes its options. A merge rule can return counts for the
 * merge report. The rules run in this order.
 */
const REFERENCES = {
  'worlds.author_id': key(NO_ACTION, MOVE, toPlaceholder('worlds')),
  'comments.author_id': key(NO_ACTION, MOVE, toPlaceholder('comments')),
  'messages.sender_id': key(SET_NULL, MOVE),
  'messages.recipient_id': key(CASCADE, MOVE),
  'message_states.user_id': key(CASCADE, MOVE),
  'policy_acceptances.user_id': key(CASCADE, MOVE),
  'agreement_acceptances.user_id': key(CASCADE, MOVE),
  'feedback.reporter_id': key(SET_NULL, MOVE),
  'feedback_comments.author_id': key(SET_NULL, MOVE),
  'feedback_reads.user_id': key(CASCADE, MOVE),
  'feedback_votes.user_id': key(CASCADE, MOVE),
  'feedback_mentions.user_id': key(CASCADE, MOVE),
  'world_likes.user_id': key(CASCADE, MOVE),
  'install_claims.user_id': key(CASCADE, MOVE),
  'follows.follower_id': key(CASCADE, MOVE),
  'follows.followed_id': key(CASCADE, MOVE),
  'events.created_by': key(SET_NULL, MOVE),
  'reports.reporter_id': key(SET_NULL, MOVE),
  'reports.resolved_by': key(SET_NULL, MOVE),
  'signals.user_id': key(CASCADE, MOVE),
  'hosted_grants.user_id': key(CASCADE, MOVE),
  'hosted_grants.created_by': key(SET_NULL, MOVE),
  'mail_log.user_id': key(CASCADE, MOVE),
  // Accepted contributions stay in the corpus with no account (Character Mentions spec Q15, Q37).
  'coref_contributions.user_id': key(SET_NULL, MOVE, ({ id }) => CorefContribution.dropUnaccepted(id)),
  'coref_contributions.reviewed_by': key(SET_NULL, MOVE),
  'translation_snapshots.uploaded_by': key(SET_NULL, MOVE),
  // Accepted text stays with no author; the rest of the person's corrections go (Translation Corrections spec Q19).
  'translation_corrections.user_id': key(SET_NULL, MOVE, ({ id }) => TranslationModeration.forgetUser(id)),
  'translation_corrections.decided_by': key(SET_NULL, MOVE),
  'translation_votes.user_id': key(CASCADE, MOVE),
  'translation_reviewers.user_id': key(CASCADE, MOVE),
  'translation_reviewers.granted_by': key(SET_NULL, MOVE),
  'translation_flags.user_id': key(CASCADE, MOVE),
  'translation_flags.flagged_by': key(SET_NULL, MOVE),
  'translation_blocks.user_id': key(CASCADE, MOVE),
  'translation_blocks.blocked_by': key(SET_NULL, MOVE),
  'translation_credits.user_id': key(CASCADE, MOVE),
  'address_blocks.source_user_id': key(SET_NULL, MOVE),
  'address_blocks.created_by': key(SET_NULL, MOVE),
  'address_blocks.lifted_by': key(SET_NULL, MOVE),
  'account_tokens.user_id': key(CASCADE, DROP),
  'patreon_pending_links.user_id': key(CASCADE, DROP),
  'hosted_warning_acks.user_id': key(CASCADE, DROP),
  // Through the model, not the cascade, so the Tier change is stored as an unlink.
  'patreon_links.user_id': key(CASCADE, SOLE, ({ id }) => PatreonLink.unlink(id)),
  // A leaked file carries this mark, so losing it loses who leaked it.
  'watermark_marks.user_id': key(CASCADE, SOLE),

  // Usage stays with whoever spent it; an erased row keeps its Spend subject, so the sums hold.
  'hosted_usage.user_id': loose(KEEP, MOVE, ({ id }) => HostedUsage.forgetUser(id)),
  'hosted_refusals.user_id': loose(KEEP, MOVE, ({ id }) => HostedRefusal.forgetUser(id)),
  'hosted_pause.lifted_by': loose(KEEP, KEEP, KEEP),

  // Who may close a Report is read from the author's live account, so the ID follows a merge. The names stay as filed.
  'reports.target_author_id': loose(KEEP, MOVE, KEEP),
  'reports.target_author_username': loose(KEEP, KEEP, KEEP),
  // A Report on a profile holds the account ID and the username here.
  'reports.target_id': loose(KEEP, flagProfileGone, flagProfileGone),
  'reports.target_name': loose(KEEP, KEEP, KEEP),

  // Before the Places: a plain-text Notice is found through them, by the names that they still hold.
  'messages.notice_params': loose(
    changeResultsNotices,
    (from, into) => ({ notices: changeResultsNotices(from, into) }),
    // Results Notices, then the Notices about a Report on the profile.
    (account) => {
      changeResultsNotices(account, PLACEHOLDER);
      reportNotices.unnameProfile(db, account.id);
    }
  ),
  // The rules for the values above also write the text.
  'messages.body': loose(KEEP, KEEP, KEEP),

  'event_placements.author_id': {
    onDelete: SET_NULL,
    rename: givePlaces,
    merge: (from, into) => ({ placements: givePlaces(from, into) }),
    erase: (account) => givePlaces(account, PLACEHOLDER)
  },
  // The rules for the ID above write the name with it.
  'event_placements.author_name': loose(KEEP, KEEP, KEEP),

  // The Audit log is append-only and keeps every name as written. A merge and a rename put one in the snippet.
  'audit_log.actor_id': loose(KEEP, KEEP, KEEP),
  'audit_log.actor_username': loose(KEEP, KEEP, KEEP),
  'audit_log.target_user_id': loose(KEEP, KEEP, KEEP),
  'audit_log.target_username': loose(KEEP, KEEP, KEEP),
  'audit_log.target_id': loose(KEEP, KEEP, KEEP),
  'audit_log.target_name': loose(KEEP, KEEP, KEEP),
  'audit_log.snippet': loose(KEEP, KEEP, KEEP)
};

const accountRow = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);

const functionRules = (operation) =>
  Object.values(REFERENCES).map((entry) => entry[operation]).filter((rule) => typeof rule === 'function');

/**
 * Give a flagged account its new name.
 *
 * @param {string} id - The account
 * @param {string} username - The checked new name
 * @returns {Object|null} The account's row as it was before, or null when it has no flag to clear
 * @throws {Error} SQLITE_CONSTRAINT_UNIQUE when another account holds the name
 */
const rename = db.transaction((id, username) => {
  const previous = accountRow(id);
  if (!previous || !User.renameFlagged(id, username)) return null;

  for (const rule of functionRules('rename')) rule(previous, { ...previous, username });
  return previous;
}).immediate;

/** Every `table.column` with a foreign key to `users`, read from the live schema. */
const userForeignKeys = () => {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
  return tables.flatMap((table) => db.prepare(`PRAGMA foreign_key_list(${table})`).all()
    .filter((foreign) => foreign.table === 'users')
    .map((foreign) => `${table}.${foreign.from}`));
};

const columnExists = (table, column) =>
  Boolean(db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column));

const count = (table, column, id) =>
  db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`).get(id).n;

/** Refuse two Entries by one author in a Contest that is neither Decided nor canceled, hidden Entries included. */
const refuseSharedContests = (from, into) => {
  const entries = db.prepare(`
    SELECT e.id AS contest, e.title, w.name, w.author_id FROM worlds w
    JOIN events e ON e.id = w.contest_event_id
    WHERE w.author_id IN (?, ?) AND e.results_announced_at IS NULL AND e.cancelled_at IS NULL
    ORDER BY e.starts_at, e.id, w.created_at, w.id
  `).all(from.id, into.id);

  const shared = [...new Set(entries.map((entry) => entry.contest))]
    .map((contest) => entries.filter((entry) => entry.contest === contest))
    .filter((group) => [from, into].every(({ id }) => group.some((entry) => entry.author_id === id)))
    .map((group) => {
      const listings = [from, into].flatMap(({ id, username }) => group
        .filter((entry) => entry.author_id === id)
        .map((entry) => `"${entry.name}" by ${username}`));
      return `"${group[0].title}": ${listings.join(' and ')}`;
    });

  if (shared.length) {
    throw new Error(`Both accounts have an Entry in a Contest that isn't Decided. ${shared.join('; ')}. Withdraw one, then merge again`);
  }
};

/** Remove what a merge made pointless, by the rules of the routes that write it. */
const dropSelfReferences = ({ id }) => ({
  selfFollows: db.prepare('DELETE FROM follows WHERE follower_id = @id AND followed_id = @id').run({ id }).changes,
  // The like route refuses a like on your own listing, and the vote route a vote on your own correction.
  selfLikes: db.prepare(`
    DELETE FROM world_likes WHERE user_id = @id AND world_id IN (SELECT id FROM worlds WHERE author_id = @id)
  `).run({ id }).changes,
  selfVotes: db.prepare(`
    DELETE FROM translation_votes
    WHERE user_id = @id AND correction_id IN (SELECT id FROM translation_corrections WHERE user_id = @id)
  `).run({ id }).changes,
  // The flag route refuses a flag on yourself, and a blocked account holds no pending correction.
  selfFlags: db.prepare('DELETE FROM translation_flags WHERE user_id = @id AND flagged_by = @id').run({ id }).changes,
  blockClosed: TranslationModeration.closeBlockedPending(id)
});

/** Thrown inside the transaction to roll a dry run back. */
class DryRun extends Error {}

const mergeRows = db.transaction((fromId, intoId, dryRun) => {
  const [from, into] = [fromId, intoId].map((id) => {
    const account = accountRow(id);
    if (!account) throw new Error(`Account ${id} no longer exists`);
    return account;
  });

  const unnamed = userForeignKeys().filter((name) => !REFERENCES[name]);
  if (unnamed.length) throw new Error(`No merge rule for: ${unnamed.join(', ')}`);

  const references = Object.entries(REFERENCES)
    .map(([name, { merge: rule }]) => ({ name, rule, table: name.split('.')[0], column: name.split('.')[1] }))
    .filter(({ table, column }) => columnExists(table, column));

  for (const { name, rule, table, column } of references) {
    if (rule === SOLE && count(table, column, from.id) && count(table, column, into.id)) {
      throw new Error(`Both accounts have ${name}; one would be lost`);
    }
  }
  refuseSharedContests(from, into);

  // Measured against what was already broken, so old damage elsewhere does not block a merge.
  const brokenBefore = db.prepare('PRAGMA foreign_key_check').all().length;
  const moved = {};
  const dropped = {};
  const counts = {};

  for (const { name, rule, table, column } of references) {
    if (rule === KEEP) continue;
    if (typeof rule === 'function') {
      Object.assign(counts, rule(from, into));
      continue;
    }

    const before = count(table, column, from.id);
    if (!before) continue;
    const changed = rule === DROP ? 0 : db
      .prepare(`UPDATE OR IGNORE ${table} SET ${column} = ? WHERE ${column} = ?`).run(into.id, from.id).changes;
    if (changed) moved[name] = changed;
    if (before - changed) dropped[name] = before - changed;
  }

  const selfReferences = dropSelfReferences(into);

  // Last, so the rows left on the old account are only the ones this merge meant to drop.
  db.prepare('DELETE FROM users WHERE id = ?').run(from.id);

  const broken = db.prepare('PRAGMA foreign_key_check').all().length - brokenBefore;
  if (broken > 0) throw new Error(`Merge left ${broken} broken references`);

  const result = { from, into, moved, dropped, ...selfReferences, ...counts };
  if (dryRun) throw Object.assign(new DryRun(), { result });
  return result;
}).immediate;

/**
 * Fold one account into another, and delete the old one.
 *
 * A dry run makes every change and rolls it back, so its report is exactly what a real run would do.
 *
 * @param {string} fromId - The account that goes away
 * @param {string} intoId - The account that stays
 * @param {Object} options
 *   `dryRun` — report the merge and change nothing
 * @returns {Object} `{ from, into, moved, dropped, selfFollows, selfLikes, selfVotes, selfFlags, blockClosed,
 *   placements, notices }`; `from` and `into` are the rows as they were read in the transaction
 * @throws {Error} When an account is gone, a foreign key has no rule, or a rule refuses the merge
 */
const merge = (fromId, intoId, { dryRun }) => {
  try {
    return mergeRows(fromId, intoId, dryRun);
  } catch (error) {
    if (!(error instanceof DryRun)) throw error;
    return error.result;
  }
};

/**
 * Erase an account's references and delete the account.
 *
 * @param {string} id - The account
 * @param {Object} options
 *   `keepContent` — true to give its Listings and comments to the Placeholder; without it the caller has
 *   already deleted them
 * @returns {Object|null} The account's row as it was, or null when there is none
 */
const erase = db.transaction((id, { keepContent }) => {
  const account = accountRow(id);
  if (!account) return null;

  for (const rule of functionRules('erase')) rule(account, { keepContent });

  // Last, so the delete rules find only the rows that they are meant to take.
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  return account;
}).immediate;

module.exports = { REFERENCES, rename, merge, erase };
