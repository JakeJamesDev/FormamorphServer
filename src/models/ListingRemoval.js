const db = require('../config/db');
const PendingUpdate = require('./PendingUpdate');
const Report = require('./Report');
const {
  deleteWorldContentOrThrow, deleteThumbnailOrThrow, deletePendingFileOrThrow, deleteSupporterFileOrThrow
} = require('../utils/fileStorage');
const { listingCacheFiles } = require('../utils/supporterProcessing');

/**
 * Listing removal module: removes a listing for good, in two halves.
 *
 * The caller writes its audit entry between them, so the entry exists before any file delete can fail.
 */

// Reads the pending files first: the pending update cascades with its listing.
const removeRow = (id) => {
  const pendingFiles = PendingUpdate.filesFor([id]);
  const row = db.prepare('DELETE FROM worlds WHERE id = ? RETURNING *').get(id);
  if (!row) return null;

  Report.flagTargetGone('listing', id);
  Report.flagChildrenGone(id);

  return { row, pendingFiles };
};

/**
 * Remove listings and flag the open Reports on them and on their comments, all or nothing. Runs in its own
 * transaction, or as part of the caller's. Touches no file.
 *
 * @param {string[]} ids - Listing IDs
 * @returns {Object} `{ rows, pendingFiles }`: the rows this call removed, as they were stored, and their
 *   pending updates' files as `{ listingId, fileName }`. A listing that was already gone is in neither.
 */
const removeRows = db.transaction((ids) => {
  // Immediate, because it reads before it writes: a deferred transaction fails at once, with no busy timeout,
  // when the Discord bot holds the write lock. Inside a caller's transaction it is a savepoint either way.
  const removed = ids.map(removeRow).filter(Boolean);

  return {
    rows: removed.map(({ row }) => row),
    pendingFiles: removed.flatMap(({ row, pendingFiles }) => pendingFiles
      .flatMap((update) => [update.content_file, update.thumbnail_file])
      .filter(Boolean)
      .map((fileName) => ({ listingId: row.id, fileName })))
  };
}).immediate;

const removeFile = async (remove, listingId, fileName) => {
  if (!fileName) return;

  try {
    await remove(fileName);
  } catch (error) {
    console.error(`Removed listing ${listingId} but could not delete ${fileName}:`, error);
  }
};

const cachedCopies = async (listingId) => {
  try {
    return await listingCacheFiles(listingId);
  } catch (error) {
    console.error(`Removed listing ${listingId} but could not list its cached copies:`, error);
    return [];
  }
};

/**
 * Delete the files of removed listings. Call it after the commit. Never throws: the listings are gone, so a
 * file that cannot be deleted is logged and the next one is tried.
 *
 * @param {Object} removal - What `removeRows` returned
 */
const removeFiles = async ({ rows, pendingFiles }) => {
  for (const row of rows) {
    await removeFile(deleteWorldContentOrThrow, row.id, row.content_file);
    await removeFile(deleteThumbnailOrThrow, row.id, row.thumbnail_file);
    if (row.supporter_only) {
      for (const fileName of await cachedCopies(row.id)) await removeFile(deleteSupporterFileOrThrow, row.id, fileName);
    }
  }
  for (const { listingId, fileName } of pendingFiles) await removeFile(deletePendingFileOrThrow, listingId, fileName);
};

module.exports = { removeRows, removeFiles };
