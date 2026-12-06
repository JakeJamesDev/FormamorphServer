const Changelog = require('../models/Changelog');
const World = require('../models/World');
const User = require('../models/User');
const PendingUpdate = require('../models/PendingUpdate');
const { canModerate, isAdmin } = require('../config/roles');
const { holds: holdsEdit, pendingFields } = require('../models/ListingEdit');
const { v4: uuidv4 } = require('uuid');

/** An entry's title: long enough for "New for v2 — the drowned quarter", short enough to stay one line. */
const TITLE_MAX = 120;

/** The body, matching what a comment holds — the same editor writes both. */
const BODY_MAX = 4000;

const { MAX_ENTRIES } = Changelog;

/** The author's date, day granularity. Checked as a shape and then as a real calendar date. */
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Whether a string is a calendar date that exists.
 *
 * The pattern alone accepts `2026-02-31`; round-tripping it through Date catches what the regex cannot,
 * because an impossible day comes back as a different one.
 *
 * @param {string} value - The candidate
 * @returns {boolean} Whether it names a real day
 */
const isCalendarDate = (value) => {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false;

  const parsed = new Date(`${value}T00:00:00.000Z`);

  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

/**
 * The listing a changelog request is about, or the refusal to answer instead.
 *
 * Reads follow the listing exactly as comments do: quarantined, it is as absent as a deleted one to
 * everyone but its author and the staff, and the same 404 means the room cannot probe for it either way.
 * Writing is the author's, or a moderator's who may reach them.
 *
 * Deliberately silent about the contest lock: an entry being judged still takes changelog entries, the way
 * it still takes comments and likes. None of them change the work in front of the judges.
 *
 * @param {Object} req - The request
 * @returns {Object} `{ world }`, or `{ refusal: { status, error } }`
 */
const resolveListing = (req) => {
  const world = World.findById(req.params.worldId);

  if (!world || !World.isVisibleTo(world, req.user)) {
    return { refusal: { status: 404, error: 'World not found' } };
  }

  if (req.user.status === 'suspended' && !isAdmin(req.user)) {
    return { refusal: { status: 403, error: 'Suspended users cannot change a changelog' } };
  }

  if (world.author_id !== req.user.id && !canModerate(req.user, User.findById(world.author_id))) {
    return { refusal: { status: 403, error: 'Not authorized to change this changelog' } };
  }

  return { world };
};

/**
 * The authored fields off a request body, or the first thing wrong with them.
 *
 * @param {Object} body - The request body
 * @returns {Object} `{ entry }`, or `{ error }`
 */
const readEntry = (body) => {
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const entryBody = typeof body.body === 'string' ? body.body.trim() : '';
  const date = typeof body.date === 'string' ? body.date.trim() : '';

  if (!title) return { error: 'A title is required' };
  if (title.length > TITLE_MAX) return { error: `Title cannot exceed ${TITLE_MAX} characters` };
  if (!entryBody) return { error: 'A body is required' };
  if (entryBody.length > BODY_MAX) return { error: `Body cannot exceed ${BODY_MAX} characters` };
  if (!isCalendarDate(date)) return { error: 'Date must be a calendar date (YYYY-MM-DD)' };

  return { entry: { title, body: entryBody, entry_date: date } };
};

/**
 * The entry ids a listing will carry once its pending update applies: the approved entries, plus held
 * creates, minus held deletes.
 *
 * @param {string} worldId - World ID
 * @returns {Set<string>} Entry IDs
 */
const entryIdsAfterUpdate = (worldId) => {
  const ids = new Set(Changelog.getByWorldId(worldId).map((row) => row.id));
  const update = PendingUpdate.findByWorldId(worldId);
  for (const op of update ? update.changelog : []) {
    if (op.op === 'create') ids.add(op.id);
    if (op.op === 'delete') ids.delete(op.id);
  }
  return ids;
};

/**
 * Whether an entry belongs to this listing. Matched against the listing in the path as well as its own id:
 * an entry id alone would let one listing's route address another's row. A held edit also reaches entries
 * its pending update created.
 *
 * @param {string} worldId - World ID
 * @param {string} entryId - Entry ID
 * @param {boolean} holds - Whether the edit joins the pending update
 * @returns {boolean} True when the entry is there to change
 */
const entryExists = (worldId, entryId, holds) => {
  if (holds) return entryIdsAfterUpdate(worldId).has(entryId);
  const existing = Changelog.findById(entryId);
  return Boolean(existing) && existing.world_id === worldId;
};

/**
 * Append one changelog operation to the listing's pending update.
 *
 * @param {string} worldId - World ID
 * @param {string} op - `create`, `edit` or `delete`
 * @param {string} id - Entry ID
 * @param {Object} [entry] - `{ title, body, entry_date }` for a create or an edit
 */
const holdOperation = (worldId, op, id, entry = null) => {
  const fields = entry ? { title: entry.title, body: entry.body, date: entry.entry_date } : {};
  PendingUpdate.submit(worldId, { changelog: [{ op, id, ...fields }] });
};

/** An entry only a held create made, as answered: no approved row stands behind it yet. */
const heldEntry = (worldId, id, entry) => ({ id, world_id: worldId, ...entry, pending: true });

/**
 * @desc    Add a changelog entry to a listing
 * @route   POST /api/worlds/:worldId/changelog
 * @access  Private (the listing's author, or a moderator who may reach them)
 */
exports.createEntry = async (req, res, next) => {
  try {
    const { world, refusal } = resolveListing(req);
    if (refusal) return res.status(refusal.status).json({ success: false, error: refusal.error });

    const { entry, error } = readEntry(req.body);
    if (error) return res.status(400).json({ success: false, error });

    const holds = holdsEdit(world, req.user);
    const count = holds ? entryIdsAfterUpdate(world.id).size : Changelog.countFor(world.id);
    if (count >= MAX_ENTRIES) {
      return res.status(400).json({
        success: false,
        error: `A changelog holds at most ${MAX_ENTRIES} entries. Delete one to add another.`
      });
    }

    if (holds) {
      const id = uuidv4();
      holdOperation(world.id, 'create', id, entry);
      return res.status(201).json({ success: true, data: heldEntry(world.id, id, entry) });
    }

    res.status(201).json({ success: true, data: Changelog.create({ world_id: world.id, ...entry }) });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Rewrite a changelog entry
 * @route   PUT /api/worlds/:worldId/changelog/:entryId
 * @access  Private (the listing's author, or a moderator who may reach them)
 */
exports.updateEntry = async (req, res, next) => {
  try {
    const { world, refusal } = resolveListing(req);
    if (refusal) return res.status(refusal.status).json({ success: false, error: refusal.error });

    const holds = holdsEdit(world, req.user);
    if (!entryExists(world.id, req.params.entryId, holds)) {
      return res.status(404).json({ success: false, error: 'Changelog entry not found' });
    }

    const { entry, error } = readEntry(req.body);
    if (error) return res.status(400).json({ success: false, error });

    if (holds) {
      holdOperation(world.id, 'edit', req.params.entryId, entry);
      const approved = Changelog.findById(req.params.entryId) || heldEntry(world.id, req.params.entryId, entry);
      return res.status(200).json({ success: true, data: { ...approved, ...pendingFields(world.id) } });
    }

    res.status(200).json({ success: true, data: Changelog.update(req.params.entryId, entry) });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Delete a changelog entry
 * @route   DELETE /api/worlds/:worldId/changelog/:entryId
 * @access  Private (the listing's author, or a moderator who may reach them)
 */
exports.deleteEntry = async (req, res, next) => {
  try {
    const { world, refusal } = resolveListing(req);
    if (refusal) return res.status(refusal.status).json({ success: false, error: refusal.error });

    const holds = holdsEdit(world, req.user);
    if (!entryExists(world.id, req.params.entryId, holds)) {
      return res.status(404).json({ success: false, error: 'Changelog entry not found' });
    }

    if (holds) {
      holdOperation(world.id, 'delete', req.params.entryId);
      return res.status(200).json({ success: true, data: pendingFields(world.id) });
    }

    Changelog.delete(req.params.entryId);
    res.status(200).json({ success: true, data: {} });
  } catch (error) {
    next(error);
  }
};
