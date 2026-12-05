const db = require('../config/db');
const AuditLog = require('../models/AuditLog');
const { PLACEHOLDER_ID, PLACEHOLDER_USERNAME } = require('../config/accountDeletion');
const { deleteWorldContent, deleteThumbnail, deleteAvatar, deletePendingFile } = require('./fileStorage');
const PendingUpdate = require('../models/PendingUpdate');
const HostedUsage = require('../models/HostedUsage');
const HostedRefusal = require('../models/HostedRefusal');
const CorefContribution = require('../models/CorefContribution');
const PatreonLink = require('../models/PatreonLink');
const TranslationModeration = require('../models/TranslationModeration');
const { clearListingCache, clearAccountCache } = require('./supporterProcessing');
const { MODERATION_STATES } = require('../config/listingReview');

/**
 * Every row change, in one transaction, handing back the files the caller must remove afterwards.
 *
 * Nothing in here is async, which is what makes the transaction a transaction.
 */
const eraseRows = db.transaction((user, removeContent) => {
  const worlds = db
    .prepare('SELECT id, content_file, thumbnail_file, moderation_state, supporter_only FROM worlds WHERE author_id = ?')
    .all(user.id);
  const comments = db
    .prepare('SELECT COUNT(*) AS count FROM comments WHERE author_id = ?')
    .get(user.id).count;

  const contentFiles = [];
  const thumbnailFiles = [];
  const pendingFiles = [];
  const supporterListingIds = [];

  // Kept work is only what a mod approved: a listing still waiting or rejected goes, and so does every
  // pending update, so nothing unreviewed goes live after the account is gone.
  const removed = removeContent ? worlds : worlds.filter((world) => world.moderation_state !== MODERATION_STATES.APPROVED);
  for (const world of removed) {
    if (world.content_file) contentFiles.push(world.content_file);
    if (world.thumbnail_file) thumbnailFiles.push(world.thumbnail_file);
    if (world.supporter_only) supporterListingIds.push(world.id);
  }
  for (const update of PendingUpdate.filesFor(worlds.map((world) => world.id))) {
    if (update.content_file) pendingFiles.push(update.content_file);
    if (update.thumbnail_file) pendingFiles.push(update.thumbnail_file);
  }
  db.prepare('DELETE FROM pending_updates WHERE world_id IN (SELECT id FROM worlds WHERE author_id = ?)').run(user.id);
  db.prepare('DELETE FROM world_mark_picks WHERE held = 1 AND world_id IN (SELECT id FROM worlds WHERE author_id = ?)').run(user.id);

  if (removeContent) {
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
    // Their own listings, and with them the comments, likes and changelog entries that cascade.
    db.prepare('DELETE FROM worlds WHERE author_id = ?').run(user.id);
  } else {
    db.prepare(`DELETE FROM worlds WHERE author_id = ? AND moderation_state <> '${MODERATION_STATES.APPROVED}'`).run(user.id);

    // The work stays where it is and only the name behind it changes. Both columns are NOT NULL, which is
    // why there is a reserved row to point them at rather than a null.
    db.prepare('UPDATE worlds SET author_id = ? WHERE author_id = ?').run(PLACEHOLDER_ID, user.id);
    db.prepare('UPDATE comments SET author_id = ? WHERE author_id = ?').run(PLACEHOLDER_ID, user.id);
  }

  // A podium stores the author's name rather than joining it, so that name outlives the account unless it
  // is replaced here. Both paths do it: a placement is an archive either way, and the point of erasing an
  // account is that its name is gone from everywhere the room can read.
  db.prepare('UPDATE event_placements SET author_name = ? WHERE author_name = ?')
    .run(PLACEHOLDER_USERNAME, user.username);

  // Formamorph AI usage stays with its spend subject, so the week and the day keep their sums.
  HostedUsage.forgetUser(user.id);
  HostedRefusal.forgetUser(user.id);

  // Accepted corrections stay in the corpus with the account set null (Character Mentions spec Q15, Q37).
  CorefContribution.dropUnaccepted(user.id);
  // Accepted translation text stays with no author; the rest of the person's corrections go (Translation Corrections spec Q19).
  TranslationModeration.forgetUser(user.id);

  // Through the model, not the cascade, so the Tier change is stored as an unlink.
  PatreonLink.unlink(user.id);

  // Last, so every reference to it has already gone or moved. Likes, follows, policy answers, Signals,
  // message state and votes cascade from here; feedback and reports are set null and stay readable.
  db.prepare('DELETE FROM users WHERE id = ?').run(user.id);

  return {
    worlds: worlds.length,
    comments,
    contentFiles,
    thumbnailFiles,
    pendingFiles,
    supporterListingIds,
    avatarFile: user.avatar_file || null
  };
});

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
 * @param {Object} user - The whole user row; `id`, `username` and `avatar_file` are read
 * @param {Object} [options]
 *   `removeContent` — true to delete their listings and comments, false to reassign both to the placeholder
 * @returns {Promise<Object>} `{ username, removedContent, worlds, comments }`, counted before the erasure
 * @throws {Error} When asked to erase the reserved account, or when the row work fails
 */
const eraseUser = async (user, { removeContent = false } = {}) => {
  if (user.id === PLACEHOLDER_ID) {
    throw new Error('The reserved placeholder account cannot be erased');
  }

  const erased = eraseRows(user, removeContent);

  // The moment the transaction commits the account is gone, so the entry saying so is written before
  // anything that could fail. A trail that only records the erasures whose files happened to unlink is
  // worse than no trail, because it reads as complete.
  AuditLog.tryRecord({
    action: 'account_deleted',
    actor: null,
    targetUser: { id: user.id, username: user.username },
    targetKind: 'account',
    targetName: user.username,
    snippet: removeContent ? 'content deleted' : 'content kept'
  });

  // Past the commit, so nothing here can undo it.
  await removeQuietly(deleteWorldContent, erased.contentFiles, user.username);
  await removeQuietly(deleteThumbnail, erased.thumbnailFiles, user.username);
  await removeQuietly(deletePendingFile, erased.pendingFiles, user.username);
  await removeQuietly(deleteAvatar, erased.avatarFile ? [erased.avatarFile] : [], user.username);
  // The account's own cached copies, and every copy of a listing that went with it.
  await removeQuietly(clearListingCache, erased.supporterListingIds, user.username);
  await removeQuietly(clearAccountCache, [user.id], user.username);

  return {
    username: user.username,
    removedContent: removeContent,
    worlds: erased.worlds,
    comments: erased.comments
  };
};

module.exports = { eraseUser };
