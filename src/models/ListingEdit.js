const db = require('../config/db');
const Changelog = require('./Changelog');
const Compatibility = require('./Compatibility');
const MarkPicks = require('./MarkPicks');
const PendingUpdate = require('./PendingUpdate');
const World = require('./World');
const Dependency = require('./Dependency');
const {
  pendingFilesExist, moveStagedThumbnail, restageThumbnail, moveStagedContent, deleteThumbnail
} = require('../utils/fileStorage');

/** Listing edit module: the one apply of a Listing edit, and the approval of a Pending update through it. */

/** The ids that still name a listing. A listing deleted while the edit waited drops out. */
const existingIds = (ids) => {
  const exists = db.prepare('SELECT 1 FROM worlds WHERE id = ?');
  return ids.filter((id) => exists.get(id));
};

/**
 * Replay changelog operations in order. A create past the cap is skipped; an edit or delete whose entry
 * is gone changes nothing. An op only ever names this listing's entries: the routes check that.
 *
 * @param {string} worldId - World ID
 * @param {Array<Object>} ops - `{ op, id, title?, body?, date? }` in call order
 */
const replayChangelog = (worldId, ops) => {
  for (const op of ops) {
    if (op.op === 'create') {
      if (Changelog.countFor(worldId) >= Changelog.MAX_ENTRIES) continue;
      Changelog.create({ id: op.id, world_id: worldId, title: op.title, body: op.body, entry_date: op.date });
    }
    if (op.op === 'edit') Changelog.update(op.id, { title: op.title, body: op.body, entry_date: op.date });
    if (op.op === 'delete') Changelog.delete(op.id);
  }
};

/**
 * Move the staged files live: the thumbnail first, the content last because it overwrites. A failed
 * content move returns the thumbnail to its staged name, so the rollback leaves both files where they were.
 */
const moveFiles = (world, { thumbnailFile, contentFile }) => {
  if (thumbnailFile) moveStagedThumbnail(thumbnailFile);
  if (!contentFile) return;

  try {
    moveStagedContent(contentFile, world.content_file || `${world.id}.json`, Boolean(world.supporter_only));
  } catch (error) {
    if (thumbnailFile) {
      try {
        restageThumbnail(thumbnailFile);
      } catch (moveBackError) {
        console.error(`Could not return the staged thumbnail ${thumbnailFile} of ${world.id}:`, moveBackError);
      }
    }
    throw error;
  }
};

/**
 * Apply one Listing edit, rows and files, in one transaction. The files are already staged in the pending
 * directory. Only what a download installs raises the Revision, at most once.
 *
 * @param {Object} world - The listing row, read in the same synchronous section
 * @param {Object} edit - `{ fields, thumbnailFile, contentFile, markPicks, visibility, dependencies,
 *   compatibility, spoiler, changelog }`; `markPicks` applies only with `contentFile`
 * @returns {string|null} The replaced thumbnail, for the caller to delete after the commit
 */
const apply = db.transaction((world, {
  fields = {}, thumbnailFile = null, contentFile = null, markPicks = [], visibility, dependencies,
  compatibility, spoiler, changelog = []
}) => {
  const worldId = world.id;
  const data = { ...fields };
  if (thumbnailFile) {
    data.thumbnail_file = thumbnailFile;
    data.placeholder = 0;
  }

  const dependenciesChanged = dependencies ? Dependency.replaceFor(worldId, existingIds(dependencies)) : false;
  if (Object.keys(data).length > 0 || contentFile || dependenciesChanged) World.update(worldId, data);
  if (contentFile) MarkPicks.set(worldId, markPicks);
  if (visibility !== undefined) World.setVisibility(worldId, visibility);
  if (spoiler !== undefined && spoiler !== null) World.updateSpoilerStatus(worldId, spoiler);
  if (compatibility) Compatibility.replaceFor(worldId, existingIds(compatibility));
  replayChangelog(worldId, changelog);
  moveFiles(world, { thumbnailFile, contentFile });

  return thumbnailFile && world.thumbnail_file ? world.thumbnail_file : null;
});

const ListingEdit = {
  /**
   * Apply the Pending update on a listing. A failure leaves the update waiting with its held files.
   *
   * @param {string} worldId - World ID
   * @returns {Promise<Object|null>} The updated world row, or null when no update waited
   */
  approve: async (worldId) => {
    const applied = db.transaction(() => {
      const waiting = PendingUpdate.findByWorldId(worldId);
      if (!waiting) return null;
      // Checked before the claim, so a lost held file fails before any file moves.
      if (!pendingFilesExist(waiting)) throw new Error(`The held files of the update to ${worldId} are missing`);

      const update = PendingUpdate.claim(worldId);
      if (!update) return null;

      // The picks belong to the content: held content brings its picks, or clears the live ones.
      let markPicks = [];
      if (update.content_file) {
        markPicks = MarkPicks.get(worldId, { held: true });
        MarkPicks.discardHeld(worldId);
      }

      const { visibility, ...fields } = update.fields;
      const replacedThumbnail = apply(World.findById(worldId), {
        fields,
        thumbnailFile: update.thumbnail_file,
        contentFile: update.content_file,
        markPicks,
        visibility,
        dependencies: update.dependencies,
        compatibility: update.compatibility,
        spoiler: update.spoiler,
        changelog: update.changelog
      });
      return { replacedThumbnail };
    })();

    if (!applied) return null;
    if (applied.replacedThumbnail) await deleteThumbnail(applied.replacedThumbnail);

    return World.findById(worldId);
  }
};

module.exports = ListingEdit;
