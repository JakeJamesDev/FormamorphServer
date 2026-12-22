const db = require('../config/db');
const AccountReferences = require('../models/AccountReferences');
const AuditLog = require('../models/AuditLog');
const { PLACEHOLDER_ID } = require('../config/accountDeletion');
const { deleteAvatar, deletePendingFile } = require('./fileStorage');
const PendingUpdate = require('../models/PendingUpdate');
const Report = require('../models/Report');
const { removeRows, removeFiles } = require('../models/ListingRemoval');
const { clearAccountCache } = require('./supporterProcessing');
const { MODERATION_STATES } = require('../config/listingReview');

/**
 * Every row change, in one transaction, handing back the files the caller must remove afterwards.
 *
 * Nothing in here is async, which is what makes the transaction a transaction. Immediate, so it waits for
 * the Discord bot's write lock instead of failing.
 */
const eraseRows = db.transaction((id, removeContent, requestedAt) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  // The owner can sign in between the sweep's read and this write, which cancels the request.
  if (!user || (requestedAt && user.deletion_requested_at !== requestedAt)) return null;

  const worlds = db.prepare('SELECT id, moderation_state FROM worlds WHERE author_id = ?').all(user.id);
  const comments = db.prepare('SELECT id FROM comments WHERE author_id = ?').all(user.id);

  // Kept work is only what a mod approved: a listing still waiting or rejected goes, and so does every
  // pending update, so nothing unreviewed goes live after the account is gone.
  const removed = removeContent ? worlds : worlds.filter((world) => world.moderation_state !== MODERATION_STATES.APPROVED);
  // Before the pending update cleanup below, or the removal finds no pending files.
  const listingRemoval = removeRows(removed.map((world) => world.id));

  const pendingFiles = PendingUpdate.filesFor(worlds.map((world) => world.id))
    .flatMap((update) => [update.content_file, update.thumbnail_file])
    .filter(Boolean);
  db.prepare('DELETE FROM pending_updates WHERE world_id IN (SELECT id FROM worlds WHERE author_id = ?)').run(user.id);
  db.prepare('DELETE FROM world_mark_picks WHERE held = 1 AND world_id IN (SELECT id FROM worlds WHERE author_id = ?)').run(user.id);

  if (removeContent) {
    for (const { id } of comments) Report.flagTargetGone('comment', id);

    // Their comments on listings that are staying: each of those listings has to lose the count with them,
    // since the total is stored on the row rather than counted at read time.
    db.prepare(`
      UPDATE worlds
      SET comment_count = MAX(0, comment_count - (
        SELECT COUNT(*) FROM comments c WHERE c.world_id = worlds.id AND c.author_id = @author
      ))
      WHERE id IN (SELECT world_id FROM comments WHERE author_id = @author)
    `).run({ author: user.id });

    db.prepare('DELETE FROM comments WHERE author_id = ?').run(user.id);
  }

  AccountReferences.erase(user.id, { keepContent: !removeContent });

  return {
    username: user.username,
    worlds: worlds.length,
    comments: comments.length,
    listingRemoval,
    pendingFiles,
    avatarFile: user.avatar_file || null
  };
}).immediate;

/**
 * Delete files, logging a failure instead of raising it.
 *
 * Every caller runs after the transaction has committed, so the account is already gone and there is
 * nothing left to retry. Raising here would only turn a finished erasure into a reported failure, and the
 * cost of carrying on is a file nothing points at.
 *
 * @param {Function} remove - The remover for this kind of file
 * @param {string[]} files - The stored filenames
 * @param {string} username - Whose erasure this was, for the log line
 */
const removeQuietly = async (remove, files, username) => {
  for (const file of files) {
    try {
      await remove(file);
    } catch (error) {
      console.error(`Erased ${username} but could not delete ${file}:`, error);
    }
  }
};

/**
 * Erase one account, either taking its published work with it or leaving that work behind a placeholder.
 *
 * The one erasure there is. The sweeper calls it when a grace period runs out and `deleteUser.js` calls it
 * from a shell, so an account ends the same way whoever ends it.
 *
 * Rows change in a single transaction and files are removed only after it commits. The order is the point:
 * the database is either wholly erased or untouched, and the worst a failed unlink leaves behind is a file
 * nothing points at.
 *
 * @param {Object} user - The account's row; only `id` is read, the rest comes from a read in the transaction
 * @param {Object} [options]
 *   `removeContent` — true to delete their listings and comments, false to reassign both to the placeholder
 *   `requestedAt` — the deletion request that made the account due; omit for an erasure with no request
 * @returns {Promise<Object|null>} `{ username, removedContent, worlds, comments }`, counted before the
 *   erasure, or null when the account is gone or that request no longer stands
 * @throws {Error} When asked to erase the reserved account, or when the row work fails
 */
const eraseUser = async (user, { removeContent = false, requestedAt } = {}) => {
  if (user.id === PLACEHOLDER_ID) {
    throw new Error('The reserved placeholder account cannot be erased');
  }

  const erased = eraseRows(user.id, removeContent, requestedAt);
  if (!erased) return null;

  // The moment the transaction commits the account is gone, so the entry saying so is written before
  // anything that could fail. A trail that only records the erasures whose files happened to unlink is
  // worse than no trail, because it reads as complete.
  AuditLog.tryRecord({
    action: 'account_deleted',
    actor: null,
    targetUser: { id: user.id, username: erased.username },
    targetKind: 'account',
    targetName: erased.username,
    snippet: removeContent ? 'content deleted' : 'content kept'
  });

  // Past the commit, so nothing here can undo it.
  await removeFiles(erased.listingRemoval);
  await removeQuietly(deletePendingFile, erased.pendingFiles, erased.username);
  await removeQuietly(deleteAvatar, erased.avatarFile ? [erased.avatarFile] : [], erased.username);
  await removeQuietly(clearAccountCache, [user.id], erased.username);

  return {
    username: erased.username,
    removedContent: removeContent,
    worlds: erased.worlds,
    comments: erased.comments
  };
};

module.exports = { eraseUser };
