const { v4: uuidv4 } = require('uuid');
const db = require('../config/db');
const Changelog = require('./Changelog');
const Compatibility = require('./Compatibility');
const MarkPicks = require('./MarkPicks');
const PendingUpdate = require('./PendingUpdate');
const World = require('./World');
const Dependency = require('./Dependency');
const { isApproved, skipsReview } = require('../config/listingReview');
const { reviewEnabled } = require('../utils/listingReview');
const {
  pendingFilesExist, moveStagedThumbnail, restageThumbnail, moveStagedContent, deleteThumbnail,
  savePendingThumbnail, savePendingContent, deletePendingFile
} = require('../utils/fileStorage');

/** Listing edit module: every edit to an existing listing decides hold or apply here, and ends in the one apply. */

/** Submit's outcomes. */
const APPLIED = 'applied';
const HELD = 'held';
const EMPTY = 'empty';

/** Submit found no listing at its fresh read. */
class ListingGone extends Error {
  constructor(worldId) {
    super(`World ${worldId} not found`);
    this.name = 'ListingGone';
  }
}

/**
 * Whether an edit joins the listing's pending update instead of applying.
 *
 * Only the author's own approved listing holds: when an update already waits, so its approval never
 * overwrites a newer live edit, or when review is on and they do not skip it.
 *
 * @param {Object} world - The listing row
 * @param {Object} user - Who is editing
 * @returns {boolean} True when the edit waits for review
 */
const holds = (world, user) => isApproved(world) && user.id === world.author_id
  && (Boolean(PendingUpdate.findByWorldId(world.id)) || (reviewEnabled() && !skipsReview(user)));

/** The fields a held edit keeps, visibility among them. */
const heldFields = (fields, visibility) => {
  const all = { ...fields, visibility };
  const kept = {};
  for (const name of PendingUpdate.HELD_FIELDS) {
    if (all[name] !== undefined) kept[name] = all[name];
  }
  return kept;
};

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

/**
 * Read the listing again, decide hold or apply, and write: one synchronous section, after the files are staged.
 * The Supporter-only flag, the content target and the replaced thumbnail come from this read.
 */
const settle = db.transaction((worldId, user, {
  fields, thumbnailFile, contentFile, markPicks, visibility, dependencies, compatibility, spoiler, changelog
}) => {
  const listing = World.findById(worldId);
  if (!listing) throw new ListingGone(worldId);
  const held = holds(listing, user);

  // A held edit keeps visibility among its fields; a live one sets it apart.
  const kept = held ? heldFields(fields, visibility) : fields;
  const empty = !thumbnailFile && !contentFile && Object.keys(kept).length === 0
    && (held || visibility === undefined) && dependencies === undefined && compatibility === undefined
    && spoiler === undefined && changelog.length === 0;
  if (empty) return { outcome: EMPTY, held, listing };

  if (held) {
    const { update, replacedFiles } = PendingUpdate.submit(worldId, {
      fields: kept, contentFile, thumbnailFile, dependencies, compatibility, spoiler, markPicks, changelog
    });
    return {
      outcome: HELD, held, listing, replacedFiles, pending: PendingUpdate.payloadFor(listing, update), entries: changelog
    };
  }

  const replacedThumbnail = apply(listing, {
    fields, thumbnailFile, contentFile, markPicks, visibility, dependencies, compatibility, spoiler, changelog
  });
  const entries = changelog.map((op) => (op.op === 'delete' ? null : Changelog.findById(op.id) || null));
  return { outcome: APPLIED, held, listing, replacedThumbnail, entries };
});

const ListingEdit = {
  APPLIED,
  HELD,
  EMPTY,
  ListingGone,
  holds,

  /**
   * What a held side edit answers beside the approved values.
   *
   * @param {string} worldId - World ID
   * @returns {Object} `{ has_pending_update, pending_update }`
   */
  pendingFields: (worldId) => ({
    has_pending_update: true,
    pending_update: PendingUpdate.payloadFor(World.findById(worldId), PendingUpdate.findByWorldId(worldId))
  }),

  /**
   * Hold or apply one Listing edit. The files are staged in the pending directory first; a refusal or a
   * failure leaves no staged file and changes nothing.
   *
   * @param {string} worldId - World ID
   * @param {Object} user - Who is editing
   * @param {Object} edit - `{ fields, thumbnail, contentData, markPicks, visibility, dependencies,
   *   compatibility, spoiler, changelog }`; `thumbnail` and `contentData` as the request sent them, `markPicks` parsed,
   *   `changelog` as `{ op, id?, title?, body?, date? }` operations, a create's id made here
   * @returns {Promise<Object>} `{ outcome, held, listing, world?, pending?, entries? }`: `listing` is the row
   *   the decision read, `world` the new row when applied, `pending` the payload when held, `entries` one per
   *   changelog operation: the stored row (null for a delete) when applied, the sent operation when held
   * @throws {ListingGone} When the listing is gone at the fresh read
   */
  submit: async (worldId, user, {
    fields = {}, thumbnail, contentData, markPicks = [], visibility, dependencies, compatibility, spoiler,
    changelog = []
  }) => {
    const operations = changelog.map((op) => (op.op === 'create' ? { ...op, id: uuidv4() } : op));
    const staged = [];
    let settled;
    try {
      const thumbnailFile = thumbnail ? await savePendingThumbnail(thumbnail) : null;
      if (thumbnailFile) staged.push(thumbnailFile);
      const contentFile = contentData ? await savePendingContent(contentData) : null;
      if (contentFile) staged.push(contentFile);

      settled = settle(worldId, user, {
        fields, thumbnailFile, contentFile, markPicks, visibility, dependencies, compatibility, spoiler,
        changelog: operations
      });
    } catch (error) {
      for (const file of staged) await deletePendingFile(file);
      throw error;
    }

    const { outcome, held, listing, entries } = settled;
    if (outcome === HELD) {
      for (const file of settled.replacedFiles) await deletePendingFile(file);
      return { outcome, held, listing, pending: settled.pending, entries };
    }
    if (outcome === APPLIED) {
      if (settled.replacedThumbnail) await deleteThumbnail(settled.replacedThumbnail);
      return { outcome, held, listing, world: World.findById(worldId), entries };
    }
    return { outcome, held, listing };
  },

  /**
   * The changelog entry ids this editor's edit acts on: the approved ones, plus held creates and minus held
   * deletes when the edit would be held.
   *
   * @param {Object} world - The listing row
   * @param {Object} user - Who is editing
   * @returns {Set<string>} Entry IDs
   */
  changelogEntryIds: (world, user) => {
    const ids = new Set(Changelog.getByWorldId(world.id).map((row) => row.id));
    if (!holds(world, user)) return ids;

    const update = PendingUpdate.findByWorldId(world.id);
    for (const op of update ? update.changelog : []) {
      if (op.op === 'create') ids.add(op.id);
      if (op.op === 'delete') ids.delete(op.id);
    }
    return ids;
  },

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
