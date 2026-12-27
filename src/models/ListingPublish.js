const { v4: uuidv4 } = require('uuid');
const db = require('../config/db');
const Compatibility = require('./Compatibility');
const Dependency = require('./Dependency');
const MarkPicks = require('./MarkPicks');
const SupporterOnlyWindow = require('./SupporterOnlyWindow');
const World = require('./World');
const { rulesFor } = require('../config/kinds');
const { placeholderFor } = require('../config/placeholderThumbnails');
const { contestEntryRefusal } = require('../utils/contestEntry');
const { submissionFor } = require('../utils/listingReview');
const {
  contentFileFor, saveThumbnail, saveWorldContent, deleteThumbnailOrThrow, deleteWorldContentOrThrow
} = require('../utils/fileStorage');

/** Listing publish module: stores a new listing complete, or stores nothing of it. */

/** Open a new listing's window and pin it. The content is already private, so no file moves. */
const openPinned = (id, supporter) => {
  const { refusal, entries } = SupporterOnlyWindow.turnOn(id, supporter);
  // The callers refuse this before they save a file, so here it only has to roll the publish back.
  if (refusal) throw new Error(refusal);
  World.pin(id);

  const [turnedOn, ...rest] = entries;
  return [turnedOn, { ...turnedOn, action: 'listing_pinned' }, ...rest];
};

/**
 * Store everything but the files. Immediate, because it reads before it writes: it waits for the Discord
 * bot's write lock instead of failing.
 */
const store = db.transaction((id, {
  author, fields, markPicks, dependencies, compatibleWorlds, contestEventId, supporter
}, { thumbnailFile, contentFile }) => {
  const refusal = contestEventId ? contestEntryRefusal(contestEventId, author) : null;
  if (refusal) return { refusal };

  const { columns, autoApproved } = submissionFor(author);
  const row = { ...fields, ...columns, id, author_id: author.id, contest_event_id: contestEventId };
  World.create(row, contentFile, thumbnailFile);
  const entries = supporter ? openPinned(id, supporter) : [];
  // Any World can be marked Supporter-only later, so every World keeps its picks.
  if (fields.kind === 'world') MarkPicks.set(id, markPicks);
  Dependency.replaceFor(id, World.existingIds(dependencies));
  Compatibility.replaceFor(id, World.existingIds(compatibleWorlds));

  return { row: World.findById(id), autoApproved, entries };
}).immediate;

const removeFile = async (remove, id, fileName) => {
  if (!fileName) return;

  try {
    await remove(fileName);
  } catch (error) {
    console.error(`Listing ${id} was not published, but could not delete ${fileName}:`, error);
  }
};

/**
 * Publish a new listing. The caller has already checked permissions and content. It writes the returned audit
 * entries under its own actor, then its own. A failure or a refusal leaves no row and no file.
 *
 * @param {Object} listing
 * @param {Object} listing.author - The publishing account
 * @param {Object} listing.fields - `World.create` columns: `name`, `description`, `kind`, and the optional
 *   `tags`, `visibility`, `models`, `model_license`, `app_version` and `format`
 * @param {string} [listing.thumbnail] - A data URL; the kind's stand-in image when absent
 * @param {Object} listing.content - The content to store
 * @param {Array<Object>} [listing.markPicks] - From `MarkPicks.parse`; only a World stores them
 * @param {string[]} [listing.dependencies] - Required dependencies; one deleted during the save is left out
 * @param {string[]} [listing.compatibleWorlds] - Compatible Worlds; the same rule
 * @param {string|null} [listing.contestEventId] - The contest to enter
 * @param {Object|null} [listing.supporter] - `{ until, scheduleRows }`, both optional, for a Supporter-only,
 *   pinned listing
 * @returns {Promise<Object>} `{ row, autoApproved, entries }`, or `{ refusal: { status, body } }` from the
 *   contest rules. `entries` holds the audit entries of the window and the pin, in order
 */
const publishListing = async ({
  author, fields, thumbnail, content, markPicks = [], dependencies = [], compatibleWorlds = [], contestEventId = null,
  supporter = null
}) => {
  const id = uuidv4();
  const { kind } = fields;
  let thumbnailFile = null;
  let contentFile = null;
  const discardFiles = async () => {
    await removeFile(deleteThumbnailOrThrow, id, thumbnailFile);
    await removeFile(deleteWorldContentOrThrow, id, contentFile);
  };

  let result;
  try {
    // A stand-in goes through the same save, so the row owns its own copy.
    thumbnailFile = await saveThumbnail(thumbnail || placeholderFor(kind));
    // Named before the write, so a partial file is deleted too.
    contentFile = contentFileFor(id);
    await saveWorldContent(id, content, { supporterOnly: Boolean(supporter) });

    const placeholder = !thumbnail && Boolean(rulesFor(kind).flagsPlaceholder);
    result = store(id, {
      author, fields: { ...fields, placeholder }, markPicks, dependencies, compatibleWorlds, contestEventId, supporter
    }, { thumbnailFile, contentFile });
  } catch (error) {
    await discardFiles();
    throw error;
  }

  if (result.refusal) await discardFiles();
  return result;
};

module.exports = { publishListing };
