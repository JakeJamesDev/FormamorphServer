const World = require('../models/World');
const User = require('../models/User');
const { STAFF_PROTECTED, canModerate, isAdmin, isStaff } = require('../config/roles');
const { validationResult } = require('express-validator');
const { saveWorldContent, saveThumbnail, deleteWorldContent, deleteThumbnail, getThumbnailBase64 } = require('../utils/fileStorage');
const { DEFAULT_KIND, rulesFor } = require('../config/kinds');
const { kindFromQuery } = require('../utils/kindQuery');
const { placeholderFor } = require('../config/placeholderThumbnails');
const { contentSizeError } = require('../utils/contentSize');
const { CONTENT_SIZE_HEADER } = require('../config/contentSizeHeader');
const { readVrmLicenseMeta, licenseGate, normalizeVrmLicense } = require('../utils/vrmLicenseGate');
const {
  isBundledWorld,
  BUNDLED_WORLD_ERROR,
  isDefaultAvatar,
  DEFAULT_AVATAR_ERROR,
} = require('../utils/bundledFingerprint');
const { v4: uuidv4 } = require('uuid');
const AuditLog = require('../models/AuditLog');
const { flagDeletedListing } = require('./reportController');
const { approveOnRelease } = require('./reviewController');
const Changelog = require('../models/Changelog');
const Event = require('../models/Event');
const { sweepQuarantine } = require('../utils/sweepQuarantine');
const { DEFAULT_QUARANTINE_DAYS, quarantineDays } = require('../config/quarantine');
const { recordSignal, addressHash } = require('../utils/recordSignal');
const Signal = require('../models/Signal');
const Setting = require('../models/Setting');
const AnonymousLike = require('../models/AnonymousLike');
const InstallClaim = require('../models/InstallClaim');
const {
  ANONYMOUS_LIKES, CODES, NO_INSTALL, installIdFrom
} = require('../config/anonymousLikes');
const { addressKeyFor } = require('../utils/addressKey');
const { perReader } = require('../utils/perReader');
const { clientAddress } = require('../utils/clientAddress');
const { browserFamily } = require('../utils/browserFamily');
const { NETWORK_KIND } = require('../config/networkKind');
const { networkClassifier } = require('../utils/networkClassifier');
const { likesMarkers } = require('../utils/likesMarker');
const { avatarUrlFor } = require('../utils/avatarUrl');
const { modelList } = require('../utils/modelList');
const { appVersionOf } = require('../utils/appVersion');
const Dependency = require('../models/Dependency');
const Compatibility = require('../models/Compatibility');
const { judgingContest, contestLockedBody } = require('../utils/judgingContest');
const { submissionFor, reviewEnabled, holdsEdit, pendingFields } = require('../utils/listingReview');
const { MODERATION_STATES, isApproved } = require('../config/listingReview');
const PendingUpdate = require('../models/PendingUpdate');
const MarkPicks = require('../models/MarkPicks');
const { SUPPORTER_ONLY_ERROR, supporterAdmission, tierNotOpenError } = require('../utils/supporterAccess');
const {
  readSchedule, scheduleRefusal, scheduleSnippet, schedulePayload, scheduleOrderRefusal
} = require('../utils/supporterSchedule');
const { processForAccount, clearListingCache } = require('../utils/supporterProcessing');
const { createSupporterListing } = require('../utils/supporterListing');
const { isSupporterOnlyNow, readEndDate, TIMED_KINDS } = require('../utils/supporterWindow');
const { linkedImageRefusal } = require('../utils/linkedImages');
const { formatOf } = require('../utils/contentFormat');
const { refuseNewer } = require('../utils/formatGate');
const { savePendingContent, savePendingThumbnail, deletePendingFile, readPendingContent } = require('../utils/fileStorage');
const {
  idList, dependencyRefusal, compatibilityRefusal, visibilityError, attachRelationships
} = require('../utils/linkedContent');

// Whether two schedules hold the same rows, whatever their order.
const rowsKey = (list) => JSON.stringify([...list].sort((a, b) => a.tier.localeCompare(b.tier)));

// Why an end date can't apply, or null. Only a Mascot or World can be timed, and only while Supporter-only.
const endDateRefusal = (endDate, { supporterOnly, kind }) => {
  if (endDate.error) return endDate.error;
  if (!TIMED_KINDS.includes(kind)) return 'Only a Mascot or a World can have a Supporter-only end date';
  if (!supporterOnly) return 'An end date needs a Supporter-only listing';

  return null;
};

// The 400 body when a world about to go Supporter-only links images, in its live content or in a pending update.
const linkedImagesBeforeFlag = async (world) => {
  if ((world.kind || DEFAULT_KIND) !== 'world') return null;

  const live = linkedImageRefusal((await World.getContent(world.id)).contentData);
  if (live) return live;

  const update = PendingUpdate.findByWorldId(world.id);
  return update && update.content_file ? linkedImageRefusal(await readPendingContent(update.content_file)) : null;
};

/**
 * Write an edit into the listing's pending update instead of onto the listing. The files go to the
 * pending directory; nothing players are served changes.
 *
 * @param {string} worldId - World ID
 * @param {Object} edit - `{ thumbnail, contentData, updateData, dependencies, compatibility }` as the
 *   update route built them
 */
const holdUpdate = async (worldId, { thumbnail, contentData, markPicks, updateData, dependencies, compatibility }) => {
  const fields = {};
  for (const name of PendingUpdate.HELD_FIELDS) {
    if (updateData[name] !== undefined) fields[name] = updateData[name];
  }

  const saved = [];
  try {
    const thumbnailFile = thumbnail ? await savePendingThumbnail(thumbnail) : null;
    if (thumbnailFile) saved.push(thumbnailFile);
    const contentFile = contentData ? await savePendingContent(contentData) : null;
    if (contentFile) saved.push(contentFile);

    if (!thumbnailFile && !contentFile && Object.keys(fields).length === 0
      && dependencies === undefined && compatibility === undefined) return;

    const { replacedFiles } = PendingUpdate.submit(worldId, {
      fields, contentFile, thumbnailFile, dependencies, compatibility, markPicks: MarkPicks.parse(markPicks)
    });
    for (const file of replacedFiles) await deletePendingFile(file);
  } catch (error) {
    for (const file of saved) await deletePendingFile(file);
    throw error;
  }
};

/**
 * Whether this server lets a guest press the heart at all.
 *
 * Rides on the catalog and on a listing so a client knows before the press, rather than finding out by
 * being refused. It says what the server allows and never what this reader may do, so it is the same
 * value for everyone and adds nothing to a response's `Vary`.
 *
 * @returns {boolean} Whether the setting is on
 */
const anonymousLikesEnabled = () => Setting.get(ANONYMOUS_LIKES) === true;

/**
 * The Network Kind to store beside a like given on this request.
 *
 * The address is the one the hash is taken from, so the kind and the hash always describe one network.
 *
 * @param {Object} req - The Express request
 * @param {boolean} liked - Whether the press puts a like on; taking one off stores nothing
 * @returns {string|null} The kind, or null while collection is off or nothing matched
 */
const networkKindOf = (req, liked) =>
  (liked && Setting.get(NETWORK_KIND) === true ? networkClassifier.classify(clientAddress(req)) : null);

/**
 * Fill in `liked` for a guest who named their Install.
 *
 * A signed-in reader's hearts are already filled from their account and are not touched here — the
 * account is the answer for somebody who has one, whatever Install they happen to be on. A guest who
 * sends no Install keeps the flag absent, exactly as they do today: having no account is not a decision
 * against liking anything.
 *
 * An Install that has been claimed answers with its account's likes as well. A Claim moved every mark
 * onto the account, so a person who signs out is looking at hearts that are no longer the Install's —
 * and showing them empty would invite a press the guards then refuse.
 *
 * Reads the whole page in one query per side, so a catalog costs the same however many cards it holds.
 *
 * @param {Object} req - The Express request
 * @param {Array<Object>} worlds - The rows about to be sent, edited in place
 */
const markGuestLikes = (req, worlds) => {
  if (req.user || worlds.length === 0) return;

  const installId = installIdFrom(req);
  if (!installId) return;

  const ids = worlds.map((world) => world.id);
  const byInstall = AnonymousLike.likedAmong(ids, installId);

  const claimedBy = InstallClaim.accountFor(installId);
  const byAccount = claimedBy ? World.likedAmong(ids, claimedBy.id) : new Set();

  for (const world of worlds) world.liked = byInstall.has(world.id) || byAccount.has(world.id);
};

/**
 * Put each listing's Likes Marker reasons on it for a staff reader, as `likes_marker`.
 *
 * Every staff row carries the field, empty when nothing fires, so a client tells "not marked" from a
 * server without markers. A player or guest gets no field at all. Contest entries included: the reasons
 * name no count, and the staff reading them already see the count.
 *
 * @param {Object} req - The Express request
 * @param {Array<Object>} worlds - The rows about to be sent, edited in place
 */
const markLikesMarkers = (req, worlds) => {
  if (!isStaff(req.user) || worlds.length === 0) return;

  const markers = likesMarkers(worlds.map((world) => world.id));
  for (const world of worlds) world.likes_marker = markers.get(world.id).reasons;
};

/**
 * Put a contest entry's account likes on it for a staff reader, as `account_likes`.
 *
 * Judges rank entries by accounts alone; `likes` stays the sum everyone else reads.
 *
 * @param {Object} req - The Express request
 * @param {Array<Object>} worlds - The rows about to be sent, edited in place
 */
const markAccountLikes = (req, worlds) => {
  if (!isStaff(req.user)) return;

  const entries = worlds.filter((world) => world.contest_event_id);
  const counts = World.accountLikeCounts(entries.map((world) => world.id));
  for (const entry of entries) entry.account_likes = counts.get(entry.id) ?? 0;
};

/** One account's like, as both like lists send it. Shared so the audit cannot drift from the plain list. */
const likerRow = (row) => ({
  id: row.id,
  username: row.username,
  avatarUrl: avatarUrlFor(row.avatar_file),
  status: row.status,
  createdAt: row.created_at,
  likedAt: row.liked_at,
  // When a Claim moved this like off an Install, and null when it was given as an account. `likedAt`
  // stays the first press either way, so the pair reads as "liked then, arrived on this account later".
  claimedAt: row.claimed_at || null,
  accountAgeAtLikeSeconds: row.account_age_seconds
});

/**
 * One Anonymous Like's name inside the address grouping.
 *
 * Prefixed because the grouping numbers accounts and marks together, so a node name has to be unique
 * across both. An account id is a bare UUID, which nothing spelled this way can collide with.
 */
const markNode = (mark) => `install:${mark.install_id}`;

/**
 * What both removal routes answer with: what went, and the two numbers the staff screen is showing.
 *
 * The summed count so the listing's number can be redrawn, and the anonymous count so the audit beside
 * it can. Both read after the delete, so they are what a fresh read would say.
 */
const anonymousResult = (worldId, removed) => ({
  removed,
  likes: World.likeCount(worldId),
  anonymous: AnonymousLike.countFor(worldId)
});

/** How much the author's first update buys them. Deliberately the same as the default quarantine. */
const EXTENSION_DAYS = DEFAULT_QUARANTINE_DAYS;

/**
 * Read a prompt's models off a publish body, as an error string or the cleaned list.
 *
 * A kind that has no models ignores the field. On an update an absent field keeps the stored list, which
 * already holds at least one.
 *
 * @param {Object} body - The request body
 * @param {Object} rules - The kind's rules
 * @param {boolean} required - Whether the body must carry the field
 * @returns {{models?: string[], error?: string}} Undefined `models` when there is nothing to write
 */
function modelsField(body, rules, required) {
  if (!rules.requiresModels) return {};
  if (body.models === undefined && !required) return {};

  const { models, error } = modelList(body.models ?? []);
  if (error) return { error };
  if (models.length === 0) return { error: `A ${rules.label.toLowerCase()} must name at least one model it works with` };
  return { models };
}

/**
 * Read an Avatar publish's file once, for the default Avatar check, the gate, and the terms a reader is shown.
 *
 * This is the only kind whose content the server parses. `contentData.vrm` is a data URL of the file's own
 * bytes; the client-sent `contentData.license` is never read here — it is stored verbatim for readers of
 * the content, but both the verdict and the displayed terms are re-derived from the file itself, so a
 * client cannot claim a license the file does not carry.
 *
 * One parse rather than two: an Avatar's bytes run to tens of megabytes, and decoding them twice per
 * publish would be the most expensive thing the route does.
 *
 * @param {Object} contentData - The publish body's content
 * @returns {{error?: Object, license?: Object}} A refusal to return, or the license to store
 */
function readModelContent(contentData) {
  if (!contentData) return {};

  const dataUrl = contentData.vrm;
  const match = typeof dataUrl === 'string' && dataUrl.match(/^data:[^;,]*;base64,(.+)$/);
  if (!match) return { error: { error: 'Avatar content must include a vrm data URL' } };

  const bytes = Buffer.from(match[1], 'base64');
  if (isDefaultAvatar(bytes)) return { error: { error: DEFAULT_AVATAR_ERROR } };

  const meta = readVrmLicenseMeta(bytes);
  const { allowed, failedRequirements } = licenseGate(meta);
  if (!allowed) {
    return { error: { error: 'That Avatar does not have a Permissive License', failedRequirements } };
  }

  return { license: normalizeVrmLicense(meta) };
}

/**
 * Decide whether a publish may carry the contest entry it asked for.
 *
 * The id is named explicitly rather than inferred, so a publish that started while one contest was
 * running and landed after another had taken over is refused outright instead of being quietly entered
 * in the wrong place. One entry per person per contest, and a second one refuses the whole publish —
 * a listing the author only wanted in the contest must not appear outside it as a consolation.
 *
 * @param {string} eventId - The contest named in the body
 * @param {Object} user - The publishing user
 * @returns {Object|null} `{ status, code, error }` on refusal, otherwise null
 */
const contestEntryRefusal = (eventId, user) => {
  const active = Event.activeContest();

  if (!active || active.id !== eventId) {
    return {
      status: 409,
      code: 'CONTEST_NOT_ACTIVE',
      error: 'That contest is not running. Refresh and try again.'
    };
  }

  const existing = World.contestEntryFor(user.id, active.id);
  if (!existing) return null;

  return {
    status: 409,
    code: 'CONTEST_ALREADY_ENTERED',
    error: `You have already entered "${existing.name}" in ${active.title}. Withdraw it first to enter something else.`
  };
};

/**
 * Read the linked-content fields off a publish body and check them against the row they are for.
 *
 * All three are optional and additive: a body that names none of them publishes exactly as before. Checked
 * before any file is written, so a refused id leaves nothing on disk. The kind is the stored row's on an
 * update and the body's on a create, which is why it is passed in rather than read here.
 *
 * @param {Object} body - The request body
 * @param {Object} row - `{ id, kind }` of the listing being written; `id` is null on a create
 * @param {Object} user - Who is publishing
 * @returns {Object} `{ refusal }` with `{ status, body }`, or `{ visibility, sourceIds, worldIds }`, each
 *   undefined when the body did not name it
 */
const linkedContentFields = (body, row, user) => {
  const out = {};

  if (body.visibility !== undefined) {
    const error = visibilityError(body.visibility, row.kind);
    if (error) return { refusal: { status: 400, body: { success: false, error } } };
    out.visibility = body.visibility;
  }

  if (body.requiredDependencies !== undefined) {
    const { ids, error } = idList(body.requiredDependencies, 'requiredDependencies');
    if (error) return { refusal: { status: 400, body: { success: false, error } } };
    const refusal = dependencyRefusal(row, ids, user);
    if (refusal) return { refusal };
    out.sourceIds = ids;
  }

  if (body.compatibleWorlds !== undefined) {
    const { ids, error } = idList(body.compatibleWorlds, 'compatibleWorlds');
    if (error) return { refusal: { status: 400, body: { success: false, error } } };
    const refusal = compatibilityRefusal(row, ids, user);
    if (refusal) return { refusal };
    out.worldIds = ids;
  }

  return out;
};

/**
 * @desc    Get all worlds
 * @route   GET /api/worlds
 * @access  Public
 */
exports.getWorlds = async (req, res, next) => {
  try {
    // Extract query parameters
    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 10;
    const search = req.query.search || '';
    const model = typeof req.query.model === 'string' ? req.query.model : '';
    const tags = req.query.tags || '';
    const searchByAuthor = req.query.searchByAuthor === 'true';
    const sort = req.query.sort || 'created_at';
    const order = req.query.order || 'desc';
    // Absent `kind` means a client that predates the column — it must keep seeing worlds only.
    const { kind, error } = kindFromQuery(req);
    if (error) {
      return res.status(400).json({ success: false, error });
    }

    // Anything whose deadline passed is deleted before the catalog is read, so a missed timer tick can
    // never show a listing that should be gone. Cheap when there is nothing due.
    await sweepQuarantine();

    // Get worlds
    const result = World.getAll({
      page,
      limit,
      search,
      tags,
      searchByAuthor,
      sort,
      order,
      kind,
      model,
      viewer: req.user || null
    });

    markGuestLikes(req, result.worlds);
    markLikesMarkers(req, result.worlds);
    markAccountLikes(req, result.worlds);

    // The catalog reads differently for every reader — liked marks, an author's own quarantined
    // listings, and staff markers — so it is one reader's to hold, and it is only ever held against a
    // revalidation. A guest's marks come from the Install header, so a cache keyed on the token alone
    // would hand one guest's hearts to another.
    perReader(res, { byInstall: true });

    res.status(200).json({
      success: true,
      count: result.worlds.length,
      pagination: result.pagination,
      total: result.total,
      anonymousLikes: anonymousLikesEnabled(),
      data: result.worlds
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Get single world
 * @route   GET /api/worlds/:id
 * @access  Public
 */
exports.getWorld = async (req, res, next) => {
  try {
    // Extract query parameters for comments
    const page = parseInt(req.query.commentsPage, 10) || 1;
    const limit = parseInt(req.query.commentsLimit, 10) || 5;
    const includeComments = req.query.includeComments === 'true';
    
    // A quarantined or unapproved listing is as absent as a deleted one to everyone but its author and the
    // staff — same 404, so its existence is not something the room can probe for. Checked on the stored
    // row, because the payload below leaves out the review columns for a player.
    const row = World.findById(req.params.id);
    if (!row || !World.isVisibleTo(row, req.user)) {
      return res.status(404).json({
        success: false,
        error: 'World not found'
      });
    }

    // Get world with or without comments based on query parameter
    const world = includeComments
      ? World.findByIdWithAuthorAndComments(req.params.id, { page, limit }, req.user)
      : World.findByIdWithAuthor(req.params.id, req.user);

    // Opt-in like the comments embed, and for the same reason: this row is what the catalog serves for
    // every card on a page, and a changelog only an open listing ever reads would ride along with all of
    // them. Attached here rather than as a `findByIdWith…` variant so it composes with the comments flag
    // instead of needing a method per combination.
    if (req.query.includeChangelog === 'true') {
      world.changelog = Changelog.getByWorldId(world.id);
    }

    // Always, not opt-in: what a world requires is part of what the world is, and the client that opens
    // one needs it to know what a download will install.
    attachRelationships(world, req.user);

    // The details modal asks for the changelog and shows the art from `/thumbnails/`, so it skips the
    // inlined copy, which is most of this response.
    if (req.query.includeChangelog !== 'true') {
      world.thumbnail = await getThumbnailBase64(world.thumbnail_file);
      delete world.thumbnail_file;
    }

    markGuestLikes(req, [world]);
    markLikesMarkers(req, [world]);

    // A contest entry's count and a staff marker differ per reader, as the catalog's hearts do.
    perReader(res, { byInstall: true });

    res.status(200).json({
      success: true,
      anonymousLikes: anonymousLikesEnabled(),
      data: world
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Get world content
 * @route   GET /api/worlds/:id/content
 * @access  Public
 */
exports.getWorldContent = async (req, res, next) => {
  try {
    // Checked before the download is counted: a quarantined listing is out of circulation, and a refused
    // download that still bumped the counter would be a lie in the other direction.
    const row = World.findById(req.params.id);
    if (!row || !World.isVisibleTo(row, req.user)) {
      return res.status(404).json({
        success: false,
        error: 'World not found'
      });
    }

    if (isSupporterOnlyNow(row)) {
      return res.status(403).json({ success: false, error: SUPPORTER_ONLY_ERROR });
    }

    if (refuseNewer(req, res, row)) return;

    // Increment download count
    World.incrementDownloads(req.params.id);

    // Get world with content
    const world = await World.getContent(req.params.id, req.user);

    if (!world) {
      return res.status(404).json({
        success: false,
        error: 'World not found'
      });
    }

    perReader(res);
    // Serialized here, once, so the stated size is the size of the string sent.
    const body = JSON.stringify({ success: true, data: world });
    res.set(CONTENT_SIZE_HEADER, String(Buffer.byteLength(body)));
    res.status(200).type('json').send(body);
  } catch (error) {
    next(error);
  }
};

/**
 * A Supporter-only listing's content, run through the per-account processing step. Served to a qualifying
 * Supporter, and to the listing's author and staff, whatever their tier.
 *
 * @desc    Get Supporter-only content
 * @route   GET /api/worlds/:id/supporter-content
 * @access  Private (Supporter, Supporter+, the author, staff)
 */
exports.getSupporterContent = async (req, res, next) => {
  try {
    const row = World.findById(req.params.id);
    if (!row || !isSupporterOnlyNow(row) || !World.isVisibleTo(row, req.user)) {
      return res.status(404).json({ success: false, error: 'World not found' });
    }

    const admission = supporterAdmission(req.user, row, World.scheduleRows(row.id));
    if (!admission.ok) {
      if (!admission.requiredTier) return res.status(403).json({ success: false, error: SUPPORTER_ONLY_ERROR });

      return res.status(403).json({
        success: false,
        error: tierNotOpenError(admission),
        requiredTier: admission.requiredTier,
        opensAt: admission.opensAt
      });
    }

    if (refuseNewer(req, res, row)) return;

    World.incrementDownloads(row.id);
    const world = await World.getContent(row.id, req.user);
    world.contentData = await processForAccount({
      userId: req.user.id, listing: row, content: world.contentData, picks: MarkPicks.get(row.id)
    });

    perReader(res);
    res.status(200).json({ success: true, data: world });
  } catch (error) {
    next(error);
  }
};

/**
 * Mark a listing Supporter-only, or clear it. Staff only; the listing's content moves with the flag.
 *
 * @desc    Set a listing's Supporter-only flag
 * @route   PUT /api/worlds/:id/supporter-only
 * @access  Private/Staff
 */
exports.setSupporterOnly = async (req, res, next) => {
  try {
    const { supporterOnly } = req.body;
    if (typeof supporterOnly !== 'boolean') {
      return res.status(400).json({ success: false, error: 'supporterOnly must be a boolean' });
    }

    const world = World.findById(req.params.id);
    if (!world) {
      return res.status(404).json({ success: false, error: 'World not found' });
    }

    const endDate = readEndDate(req.body);
    if (endDate.provided) {
      const refusal = endDateRefusal(endDate, { supporterOnly, kind: world.kind || DEFAULT_KIND });
      if (refusal) return res.status(400).json({ success: false, error: refusal });
    }
    const schedule = readSchedule(req.body);
    if (schedule.provided) {
      const refusal = scheduleRefusal(schedule, { supporterOnly, kind: world.kind || DEFAULT_KIND });
      if (refusal) return res.status(400).json({ success: false, error: refusal });
    }

    const audit = (action, snippet = null) => AuditLog.tryRecord({
      action,
      actor: req.user,
      targetUser: world.author_id === req.user.id ? null : User.findById(world.author_id),
      targetKind: world.kind || 'world',
      targetName: world.name,
      targetId: world.id,
      snippet
    });
    const untilSnippet = (until) => until || 'none';

    let until = isSupporterOnlyNow(world) ? world.supporter_until : null;
    let rows = [];
    if (supporterOnly) {
      const fresh = !isSupporterOnlyNow(world);
      const before = fresh ? [] : World.scheduleRows(world.id);
      // A `null` schedule clears the rows and leaves the public date alone.
      const nextUntil = schedule.provided && !schedule.clear ? schedule.until : endDate.until;
      const nextRows = schedule.provided ? schedule.rows : before;
      const dateChanged = (schedule.provided && !schedule.clear) || endDate.provided;

      // A new public date can still strand a stage that opens after it.
      const stranded = !schedule.provided && endDate.provided && !fresh
        ? scheduleOrderRefusal(nextRows, nextUntil || null)
        : null;
      if (stranded) return res.status(400).json({ success: false, error: stranded });

      if (fresh) {
        const linkedImages = await linkedImagesBeforeFlag(world);
        if (linkedImages) return res.status(400).json(linkedImages);

        // A listing past its end date that the sweep has not cleared yet starts a fresh window here.
        until = nextUntil || null;
        rows = nextRows;
        World.setSupporterOnly(world.id, true, { until, scheduleRows: rows });
        audit('listing_supporter_only');
        if (until) audit('listing_supporter_until', untilSnippet(until));
        if (schedule.provided && !schedule.clear) audit('listing_supporter_schedule', scheduleSnippet(rows, until));
      } else {
        rows = nextRows;
        const untilChanged = dateChanged && (nextUntil || null) !== (world.supporter_until || null);
        const rowsChanged = schedule.provided && rowsKey(rows) !== rowsKey(before);
        if (untilChanged) until = nextUntil || null;

        if (untilChanged || rowsChanged) {
          World.setScheduleWindow(world.id, rows, untilChanged ? until : undefined);
        }
        if (untilChanged) audit('listing_supporter_until', untilSnippet(until));
        if (rowsChanged) audit('listing_supporter_schedule', scheduleSnippet(rows, until));
      }
    } else if (world.supporter_only) {
      // Opens the listing and records the expiry, as the sweep would have.
      World.expireSupporterOnly(world.id);
      await clearListingCache(world.id);
      audit('listing_supporter_only_cleared');
    }

    res.status(200).json({
      success: true,
      data: {
        id: world.id,
        supporterOnly,
        ...(supporterOnly && until ? { supporterUntil: until } : {}),
        ...(supporterOnly && rows.length > 0 ? { supporterSchedule: schedulePayload(rows) } : {})
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Create new world
 * @route   POST /api/worlds
 * @access  Private
 */
exports.createWorld = async (req, res, next) => {
  try {
    // Check for validation errors
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array()
      });
    }

    // Check if user is suspended
    if (req.user.status === 'suspended') {
      return res.status(403).json({
        success: false,
        error: 'Suspended users cannot upload worlds'
      });
    }

    // Extract data from request body. `contestEventId` rides top level rather than inside `contentData`:
    // entering is what the publisher is doing, not part of the world they are publishing, and putting it
    // in the content would change the shape of every exported file for a flag the game never reads.
    const { name, description, thumbnail, contentData, contestEventId, supporterOnly = false } = req.body;

    const kind = req.body.kind || DEFAULT_KIND;
    const rules = rulesFor(kind);

    if (typeof supporterOnly !== 'boolean') {
      return res.status(400).json({ success: false, error: 'supporterOnly must be a boolean' });
    }
    const endDate = readEndDate(req.body);
    const schedule = readSchedule(req.body);
    if ((supporterOnly || endDate.provided || schedule.provided) && !isAdmin(req.user)) {
      return res.status(403).json({ success: false, error: 'Only an admin can publish Supporter-only content' });
    }
    if (supporterOnly && contestEventId) {
      return res.status(400).json({ success: false, error: 'A Supporter-only listing cannot be entered in a contest' });
    }
    if (endDate.provided) {
      const refusal = endDateRefusal(endDate, { supporterOnly, kind });
      if (refusal) return res.status(400).json({ success: false, error: refusal });
    }
    if (schedule.provided) {
      const refusal = scheduleRefusal(schedule, { supporterOnly, kind });
      if (refusal) return res.status(400).json({ success: false, error: refusal });
    }

    if (contestEventId && !rules.canEnterContest) {
      return res.status(400).json({
        success: false,
        code: 'CONTEST_KIND_REFUSED',
        error: `A ${rules.label.toLowerCase()} cannot be entered in a contest`
      });
    }

    if (contestEventId) {
      const refusal = contestEntryRefusal(contestEventId, req.user);
      if (refusal) {
        return res.status(refusal.status).json({ success: false, code: refusal.code, error: refusal.error });
      }
    }

    // Extract tags from contentData.worldOverview (preferred), then worldOverview, then a direct tags field
    let tags;
    if (contentData && contentData.worldOverview && contentData.worldOverview.tags !== undefined) {
      tags = contentData.worldOverview.tags;
    } else if (req.body.worldOverview && req.body.worldOverview.tags !== undefined) {
      tags = req.body.worldOverview.tags;
    } else if (req.body.tags !== undefined) {
      tags = req.body.tags;
    }

    // Validate required fields
    if (!name || !contentData) {
      return res.status(400).json({ success: false, message: 'Name and content data are required' });
    }

    // Size is capped per kind: a world may legitimately carry 100MB of base64 art, a lorebook may not.
    const tooLarge = contentSizeError(contentData, rules);
    if (tooLarge) {
      return res.status(400).json({ success: false, error: tooLarge });
    }

    const { models, error: modelsError } = modelsField(req.body, rules, true);
    if (modelsError) {
      return res.status(400).json({ success: false, error: modelsError });
    }

    // After the size cap, so the one pass over the content is over bounded content.
    if (kind === 'world' && isBundledWorld(contentData)) {
      return res.status(400).json({ success: false, error: BUNDLED_WORLD_ERROR });
    }

    const linkedImages = supporterOnly && kind === 'world' ? linkedImageRefusal(contentData) : null;
    if (linkedImages) return res.status(400).json(linkedImages);

    // Held from the gate's own parse, so the terms a reader is shown are stored without decoding the
    // file a second time.
    let modelLicense = null;
    if (kind === 'model') {
      const { error: gateError, license } = readModelContent(contentData);
      if (gateError) {
        return res.status(400).json({ success: false, ...gateError });
      }
      modelLicense = license;
    }

    const linked = linkedContentFields(req.body, { id: null, kind }, req.user);
    if (linked.refusal) {
      return res.status(linked.refusal.status).json(linked.refusal.body);
    }

    // Generate UUID for the world
    const worldId = uuidv4();

    try {
      // A kind that can't promise an image falls back to its stand-in art, routed through the same save
      // path so the row owns its own copy and per-row deletion still applies.
      const thumbnailSource = thumbnail || placeholderFor(kind);
      const thumbnailFile = await saveThumbnail(thumbnailSource);

      // Save content to file
      const contentFile = await saveWorldContent(worldId, contentData, { supporterOnly });

      const submission = submissionFor(req.user);

      const row = {
        id: worldId,
        name,
        // `description` is NOT NULL; an empty string satisfies it for the kinds that have none to give,
        // which avoids a table rebuild on a live database just to relax the constraint.
        description: description || '',
        author_id: req.user.id,
        tags,
        kind,
        model_license: modelLicense ? JSON.stringify(modelLicense) : null,
        contest_event_id: contestEventId || null,
        visibility: linked.visibility,
        models,
        app_version: rules.stampsAppVersion ? appVersionOf(contentData) : null,
        format: formatOf(kind, contentData),
        placeholder: !thumbnail && Boolean(rules.flagsPlaceholder),
        ...submission.columns
      };
      // Supporter-only from the first committed row: the content above went straight to the private area.
      if (supporterOnly) {
        const until = (schedule.provided ? schedule.until : endDate.until) || null;
        const scheduleRows = schedule.provided ? schedule.rows : [];
        await createSupporterListing(row, contentFile, thumbnailFile, req.user, { until, scheduleRows });
        if (schedule.provided && !schedule.clear) {
          AuditLog.tryRecord({
            action: 'listing_supporter_schedule',
            actor: req.user,
            targetKind: kind,
            targetName: name,
            targetId: worldId,
            snippet: scheduleSnippet(scheduleRows, until)
          });
        }
      }
      else World.create(row, contentFile, thumbnailFile);

      // Any world can be marked Supporter-only later, so every world keeps its picks.
      if (kind === 'world') MarkPicks.set(worldId, MarkPicks.parse(req.body.markPicks));

      if (submission.autoApproved) {
        AuditLog.tryRecord({
          action: 'listing_auto_approved',
          actor: req.user,
          targetKind: kind,
          targetName: name,
          targetId: worldId
        });
      }

      // Declared in the same publish, so a world and what it requires appear together rather than a world
      // appearing first with nothing behind it.
      if (linked.sourceIds) Dependency.replaceFor(worldId, linked.sourceIds);
      if (linked.worldIds) Compatibility.replaceFor(worldId, linked.worldIds);

      recordSignal(req, req.user.id, 'publish');

      // Get full world data for response
      const fullWorld = attachRelationships(await World.getContent(worldId, req.user), req.user);
      if (fullWorld.supporter_only) delete fullWorld.contentData;

      res.status(201).json({
        success: true,
        data: fullWorld
      });
    } catch (error) {
      // If the error is related to content size, return a 400 error
      if (error.message && error.message.includes('exceeds maximum size')) {
        return res.status(400).json({
          success: false,
          error: error.message
        });
      }
      throw error;
    }
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Update world
 * @route   PUT /api/worlds/:id
 * @access  Private
 */
exports.updateWorld = async (req, res, next) => {
  try {
    // Check for validation errors
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array()
      });
    }

    // Get world
    let world = World.findById(req.params.id);

    if (!world) {
      return res.status(404).json({
        success: false,
        error: 'World not found'
      });
    }

    // Check if user is suspended and not an admin
    if (req.user.status === 'suspended' && !isAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: 'Suspended users cannot update worlds'
      });
    }

    // Check if user is world owner or admin
    if (world.author_id !== req.user.id && !canModerate(req.user, User.findById(world.author_id))) {
      return res.status(403).json({
        success: false,
        error: 'Not authorized to update this world'
      });
    }

    // An entry stops being editable when its contest stops taking entries, and starts again the moment the
    // results are announced. Judging something that can be rewritten underneath the judges is not judging it.
    //
    // Staff go through, as they do everywhere: moderation always wins, and the audit trail is what
    // accounts for it. Only the content is held — the spoiler flag, comments, likes and deleting the
    // whole thing all stay open, because none of them change the work being judged.
    const judging = judgingContest(world);
    if (judging && !canModerate(req.user, User.findById(world.author_id))) {
      return res.status(409).json(contestLockedBody(judging));
    }

    // Held from before the write: `World.update` returns the new row, and the extension has to know
    // whether this episode had already used its grace.
    const quarantinedBefore = world.quarantined_at ? world : null;
    const rejectedBefore = world.moderation_state === MODERATION_STATES.REJECTED;

    // Extract data from request body
    const { name, description, thumbnail, contentData } = req.body;

    // The stored row's kind is authoritative and immutable — a listing cannot turn from a world into a
    // character. Without this, a PUT naming someone's world writes character content into it while the row
    // still reads `kind='world'`: the catalog lists it as a world and the client migrates a character as
    // one. The client only ever offers same-kind targets, but that's a UI convention, not a rule.
    const kind = world.kind || DEFAULT_KIND;
    if (req.body.kind && req.body.kind !== kind) {
      return res.status(400).json({
        success: false,
        error: `Cannot change a ${kind} listing into a ${req.body.kind}`
      });
    }

    // Same ceiling as create: the cap belongs to the row, not to the path that wrote it.
    const tooLarge = contentSizeError(contentData, rulesFor(kind));
    if (tooLarge) {
      return res.status(400).json({ success: false, error: tooLarge });
    }

    const { models, error: modelsError } = modelsField(req.body, rulesFor(kind), false);
    if (modelsError) {
      return res.status(400).json({ success: false, error: modelsError });
    }

    if (kind === 'world' && isBundledWorld(contentData)) {
      return res.status(400).json({ success: false, error: BUNDLED_WORLD_ERROR });
    }

    const linkedImages = isSupporterOnlyNow(world) && kind === 'world' && contentData ? linkedImageRefusal(contentData) : null;
    if (linkedImages) return res.status(400).json(linkedImages);

    let modelLicense = null;
    if (kind === 'model' && contentData) {
      const { error: gateError, license } = readModelContent(contentData);
      if (gateError) {
        return res.status(400).json({ success: false, ...gateError });
      }
      modelLicense = license;
    }

    const linked = linkedContentFields(req.body, world, req.user);
    if (linked.refusal) {
      return res.status(linked.refusal.status).json(linked.refusal.body);
    }

    // Extract tags from contentData.worldOverview (preferred), then worldOverview, then a direct tags field
    let tags;
    if (req.body.contentData && req.body.contentData.worldOverview && req.body.contentData.worldOverview.tags !== undefined) {
      tags = req.body.contentData.worldOverview.tags;
    } else if (req.body.worldOverview && req.body.worldOverview.tags !== undefined) {
      tags = req.body.worldOverview.tags;
    } else if (req.body.tags !== undefined) {
      tags = req.body.tags;
    }

    // Prepare update data
    const updateData = {};
    if (name) updateData.name = name;
    if (description !== undefined) updateData.description = description;
    if (tags !== undefined) updateData.tags = tags; // Include tags if provided
    // Re-derived from the replacement file, so a re-export's terms replace the ones on screen. An update
    // that sends no content leaves the stored terms alone, because the file behind them has not changed.
    if (modelLicense) updateData.model_license = JSON.stringify(modelLicense);
    if (models) updateData.models = JSON.stringify(models);
    if (rulesFor(kind).stampsAppVersion && contentData) updateData.app_version = appVersionOf(contentData);
    if (contentData) updateData.format = formatOf(kind, contentData);

    // On an approved listing, the author's edit waits for a mod unless they skip review. Once an update
    // waits, every edit of theirs joins it, so its approval never overwrites a newer live edit.
    const holds = holdsEdit(world, req.user);
    const autoApproved = isApproved(world) && req.user.id === world.author_id && !holds && reviewEnabled();

    try {
      if (holds) {
        await holdUpdate(world.id, {
          thumbnail,
          contentData,
          markPicks: kind === 'world' ? req.body.markPicks : undefined,
          updateData: { ...updateData, visibility: linked.visibility },
          dependencies: linked.sourceIds,
          compatibility: linked.worldIds
        });
      } else {
        // If thumbnail is provided, update it
        if (thumbnail) {
          // Delete old thumbnail
          if (world.thumbnail_file) {
            await deleteThumbnail(world.thumbnail_file);
          }

          // Save new thumbnail
          const thumbnailFile = await saveThumbnail(thumbnail);
          updateData.thumbnail_file = thumbnailFile;
          updateData.placeholder = 0;
        }

        // If content data is provided, update it
        if (contentData) {
          // Save new content
          await saveWorldContent(world.id, contentData, { supporterOnly: Boolean(world.supporter_only) });
          // The picks belong to the content: new content replaces them, or clears them when none come.
          if (kind === 'world') MarkPicks.set(world.id, MarkPicks.parse(req.body.markPicks));
        }
      }

      if (!holds) {
        // Neither declaration touches the row: visibility changes nothing a downloader receives, and a
        // compatibility offer is about somebody else's world. A changed dependency set does, so it counts
        // toward the revision bump below.
        if (linked.visibility) World.setVisibility(world.id, linked.visibility);
        if (linked.worldIds) Compatibility.replaceFor(world.id, linked.worldIds);
        const dependenciesChanged = linked.sourceIds ? Dependency.replaceFor(world.id, linked.sourceIds) : false;

        // Update world in database. New content alone is an update too — it is the whole of what a
        // downloader receives — so the row's date and revision move with it even when no field changed.
        if (contentData || dependenciesChanged || Object.keys(updateData).length > 0) {
          world = World.update(req.params.id, updateData);
        }
      }

      if (autoApproved) {
        AuditLog.tryRecord({
          action: 'listing_auto_approved',
          actor: req.user,
          targetKind: world.kind || 'world',
          targetName: world.name,
          targetId: world.id
        });
      }

      // The author's fix sends a rejected listing back to the queue, whatever the setting or their trust:
      // only a mod clears a rejection.
      if (rejectedBefore && req.user.id === world.author_id) World.resubmit(req.params.id);

      // An update to a quarantined listing is the author answering the notice, so it goes in the log —
      // and the first one buys them more time, counted from the deadline they already had. Only the
      // first: the point is that somebody who fixes it on day six is not deleted on day seven, not that
      // editing repeatedly buys forever. An admin's own edit is not the author answering, so it neither
      // logs nor extends.
      if (quarantinedBefore && req.user.id === quarantinedBefore.author_id) {
        const extended = World.extendQuarantine(req.params.id, EXTENSION_DAYS);
        const grantedNow = Boolean(extended && extended.quarantine_extended && !quarantinedBefore.quarantine_extended);

        AuditLog.tryRecord({
          action: 'quarantine_updated',
          actor: req.user,
          targetKind: quarantinedBefore.kind || 'world',
          targetName: quarantinedBefore.name,
          snippet: grantedNow
            ? `Deadline extended by ${EXTENSION_DAYS} days to ${extended.quarantine_expires_at}`
            : 'Updated again; the deadline had already been extended'
        });
      }

      // An edit is filed under `publish` rather than an event of its own: both are the author putting work
      // in front of the room, and a vocabulary that splits them buys nothing a ring could be caught by.
      recordSignal(req, req.user.id, 'publish');

      // Get full world data for response
      const fullWorld = attachRelationships(await World.getContent(req.params.id, req.user), req.user);

      // Supporter-only content leaves only through the gated route, watermarked and scrambled.
      if (fullWorld.supporter_only) delete fullWorld.contentData;

      res.status(200).json({
        success: true,
        data: fullWorld
      });
    } catch (error) {
      // If the error is related to content size, return a 400 error
      if (error.message && error.message.includes('exceeds maximum size')) {
        return res.status(400).json({
          success: false,
          error: error.message
        });
      }
      throw error;
    }
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Set world spoiler status
 * @route   PUT /api/worlds/:id/spoiler
 * @access  Private (world owner or admin only)
 */
/**
 * Like a listing, or take the like back.
 *
 * A like says somebody was glad they downloaded something, which is the thing the download counter cannot
 * tell you — plenty of people try a world and never finish it. So it is per account and revocable, where
 * a download is an anonymous tally that only ever goes up.
 *
 * Answers with the state and the new count together, the way following does, so the heart and the number
 * beside it can never disagree about what just happened.
 *
 * @desc    Set whether the signed-in account likes a listing
 * @route   PUT /api/worlds/:id/like
 * @access  Private
 */
exports.setLikeStatus = async (req, res, next) => {
  try {
    const world = World.findById(req.params.id);

    // A quarantined listing is as absent as a deleted one to everyone but its author and the staff — and
    // nobody can like what they cannot see.
    if (!world || !World.isVisibleTo(world, req.user)) {
      return res.status(404).json({ success: false, error: 'World not found' });
    }

    // Liking your own work would make the count say something about how many listings somebody has rather
    // than how many people liked them, the same reason following yourself is refused.
    if (world.author_id === req.user.id) {
      return res.status(400).json({ success: false, error: 'You cannot like your own listing' });
    }

    const { liked } = req.body;
    if (typeof liked !== 'boolean') {
      return res.status(400).json({ success: false, error: 'Liked must be a boolean value' });
    }

    World.setLike(world.id, req.user.id, liked, networkKindOf(req, liked));

    // Recorded whichever way the heart went. The Signal is about the account acting from an address, and a
    // ring that could clear its trail by unliking would be a ring this table could not see.
    recordSignal(req, req.user.id, 'like');

    res.status(200).json({
      success: true,
      data: World.likeReply(world.id, liked, req.user)
    });
  } catch (error) {
    next(error);
  }
};

/**
 * What this route answers when the account behind the Install already Likes the listing.
 *
 * The listing genuinely is liked, so `liked: true` is the truth whichever way the heart was pressed, and
 * a request with no token must never be able to take an account's Like off. Signing out is not a second
 * heart. The count is read after the caller has removed the Install's own mark, so it is the number the
 * room is left with.
 *
 * @param {string} worldId - The listing
 * @returns {Object} The body to send with a 200
 */
const accountAlreadyLikes = (worldId) => ({
  success: true,
  code: CODES.ACCOUNT_ALREADY_LIKED,
  data: World.likeReply(worldId, true)
});

/**
 * Take this Install's mark off a listing on a clear press, ahead of every guard, and answer when one
 * was there to take.
 *
 * The privacy text promises that pressing the heart again removes an Anonymous Like. The guards below
 * answer the state of the server now, and a mark was given under the state of the server then: an
 * operator switches the feature off, a listing goes unlisted or into quarantine, and each of those
 * would otherwise hold a mark in place with no way left to reach it.
 *
 * A pass-through, never a refusal. It needs all three of a well-formed Install, a clear press, and a
 * stored mark; anything short of that answers null and the request goes on through the order below. So
 * the switch stays un-probeable: a malformed header reaches no mark and is still answered by the switch.
 *
 * @param {Object} req - The Express request
 * @returns {Object|null} The body to send, or null when this is not a clear that reached a mark
 */
const answerForClearedMark = (req) => {
  if (req.body?.liked !== false) return null;

  const installId = installIdFrom(req);
  if (!installId) return null;

  const worldId = req.params.id;
  if (!AnonymousLike.clear(worldId, installId)) return null;

  // An account Like behind this Install is not this route's to remove, so the heart stays filled and the
  // guard below answers for it. The mark is gone either way, and the count is read after it went.
  const claimedBy = InstallClaim.accountFor(installId);
  if (claimedBy && World.hasLiked(worldId, claimedBy.id)) return accountAlreadyLikes(worldId);

  return { success: true, data: World.likeReply(worldId, false) };
};

/**
 * Set or clear an Anonymous Like, for somebody who has not signed in.
 *
 * The heart used to send a guest to sign-in, and most of them stopped there — so a listing somebody was
 * glad they downloaded looked unloved. This is the same press with somewhere to land: a mark against the
 * Install, added into the same number an account Like is added into.
 *
 * Takes no token at all. A token that arrives anyway changes nothing, because the mark belongs to the
 * Install and the account route is what a signed-in client uses.
 *
 * Every refusal carries a code as well as its wording. The client picks a different message for each —
 * a switched-off server sends the guest to sign-in as it always did, and a listing that has gone quiet
 * needs no message — and a code lets the wording change without changing what the client does. 400 is
 * kept for a request that is malformed and 403 for a press this Install may not make, so a client can
 * tell a bug of its own from a rule it has met.
 *
 * Three of those rules come from the account that claimed this Install, if one ever did. Signing out
 * does not leave an account's rules behind: what an Install may do is what its account may do.
 *
 * @desc    Set whether this Install likes a listing
 * @route   PUT /api/worlds/:id/anonymous-like
 * @access  Public
 */
exports.setAnonymousLikeStatus = async (req, res, next) => {
  try {
    // Before the guards, because it is answering a press made before they were as they are now. Silent
    // unless it finds a mark to remove, so the order below is what every other request still meets.
    const cleared = answerForClearedMark(req);
    if (cleared) return res.status(200).json(cleared);

    // First of the guards, and before anything else is read: the switch is the operator's emergency
    // stop, and what else might be wrong with a request is not something a switched-off server answers.
    if (!anonymousLikesEnabled()) {
      return res.status(403).json({
        success: false,
        code: CODES.OFF,
        error: 'Liking without an account is switched off on this server'
      });
    }

    // As the room sees it, with no viewer: this route has no account behind it, so a quarantined or
    // unlisted listing is as absent here as a deleted one.
    const world = World.findById(req.params.id);
    if (!World.isVisibleTo(world, null)) {
      return res.status(404).json({ success: false, code: CODES.NOT_VISIBLE, error: 'World not found' });
    }

    const installId = installIdFrom(req);
    if (!installId) return res.status(400).json(NO_INSTALL);

    const { liked } = req.body;
    if (typeof liked !== 'boolean') {
      return res.status(400).json({
        success: false,
        code: CODES.BAD_LIKED,
        error: 'Liked must be a boolean value'
      });
    }

    const claimedBy = InstallClaim.accountFor(installId);

    // Both of these answer a like press only. A clear press takes a mark off and lowers a count, which
    // neither rule exists to prevent — and the privacy text promises that pressing the heart again
    // removes an Anonymous Like, which a suspension must not quietly break. Such a mark can exist: an
    // Install may be claimed, then like again while signed out, and only then be suspended.
    if (liked && claimedBy?.status === 'suspended') {
      return res.status(403).json({
        success: false,
        code: CODES.ACCOUNT_SUSPENDED,
        error: 'The account this app was last signed in to cannot like listings'
      });
    }

    if (liked && claimedBy?.id === world.author_id) {
      return res.status(403).json({
        success: false,
        code: CODES.ACCOUNT_OWN_LISTING,
        error: 'You cannot like your own listing'
      });
    }

    // Not a refusal, and the one guard that answers a clear press too — a clear that found a mark was
    // answered above, and one that found none arrives here for the same reading of the listing.
    //
    // The mark goes whichever way the heart was pressed. Once the account holds the Like, a mark from
    // its own Install is the same person counted a second time, and leaving it there would both inflate
    // the listing and leave a mark the person has no way to remove — the account route cannot see it.
    // A like press is the half that reaches a mark here; the clear half is the early answer's.
    if (claimedBy && World.hasLiked(world.id, claimedBy.id)) {
      AnonymousLike.clear(world.id, installId);

      return res.status(200).json(accountAlreadyLikes(world.id));
    }

    // Where the mark came from, in the form a Signal holds it: the address is hashed with the same salt
    // and never stored, and the browser family is the same coarse tiebreaker. The hash is what the cap
    // counts; the like itself needs neither.
    const hash = addressHash(clientAddress(req));

    // Last of the refusals, and only on the way in: taking a like back is never refused, and an Install
    // does not count against itself, so pressing again is as free as pressing the first time.
    //
    // 403 rather than 429, though the route's own limiter also answers 429 here. This is not "slow
    // down": waiting changes nothing, and a client backing off a 429 would retry a press that can
    // never land.
    if (liked && !AnonymousLike.addressHasRoom(world.id, hash, installId)) {
      return res.status(403).json({
        success: false,
        code: CODES.ADDRESS_CAP,
        error: 'This address has already liked this listing as many times as it can without an account'
      });
    }

    AnonymousLike.set(world.id, installId, liked, {
      addressHash: hash,
      browserFamily: browserFamily(req.headers['user-agent']),
      networkKind: networkKindOf(req, liked)
    });

    res.status(200).json({
      success: true,
      data: World.likeReply(world.id, liked)
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Who liked a listing, newest like first, with how old each account was when it did.
 *
 * Staff only, and refused to the listing's own author: their count stays a count and nothing more. The
 * age is here so a fresh account that liked the day it was made stands out without date math.
 *
 * @desc    List the accounts that liked a listing
 * @route   GET /api/worlds/:id/likes
 * @access  Private/Staff
 */
exports.getLikers = async (req, res, next) => {
  try {
    // As stored, not as the room sees it: a quarantined listing still answers, since hiding a listing
    // must not hide the evidence of how it was liked.
    const world = World.findById(req.params.id);
    if (!world) {
      return res.status(404).json({ success: false, error: 'World not found' });
    }

    const { total, rows } = World.likers(world.id);

    // The number under the rows is the account total; the room's number is higher by this. Without it a
    // staff member reading a listing with four rows and a count of forty has no idea where forty is from.
    res.status(200).json({
      success: true,
      data: { total, rows: rows.map(likerRow), anonymous: AnonymousLike.countFor(world.id) }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * The likes on a listing with the Signals behind them read across.
 *
 * The plain list already says how old each account was when it liked, which is half of what tells a
 * popular listing from an inflated one. This is the other half: which of these accounts acted from the
 * same address as each other, and which acted from the author's. Four accounts made minutes apart from
 * one place, all liking one contest entry, is the shape this is for.
 *
 * A separate route rather than a field on the list, so the plain list stays cheap and staff-only data
 * stays off it. Reading it is routine staff work and writes no audit entry. `models/Signal.sharedAddressGroups`
 * explains what a group means. Nothing here acts — the removal routes beside it are what staff act with.
 *
 * Anonymous Likes are on the same screen and in the same grouping. They are half the number a listing
 * shows, so an audit that read only the account side would miss a flood entirely — and with no account
 * behind one, the address it came from is the only thing that can link it to anything. A mark joins a
 * group through its hash. A mark the retention sweep has emptied is listed and joins nothing, because
 * past ninety days the server no longer knows where it came from.
 *
 * Staff see neither the hash nor the Install id. `utils/addressKey` says what they get instead and why.
 *
 * The summary under the rows is the listing's Likes Marker, from `utils/likesMarker`: its flagged share
 * and its Bursts over the last ninety days, and which reasons fire.
 *
 * @desc    List the likes on a listing, account and anonymous, grouped by shared network address
 * @route   GET /api/worlds/:id/likes/audit
 * @access  Private/Staff
 */
exports.getLikersAudit = async (req, res, next) => {
  try {
    const world = World.findById(req.params.id);
    if (!world) {
      return res.status(404).json({ success: false, error: 'World not found' });
    }

    const { total, rows } = World.likers(world.id);
    const marks = AnonymousLike.auditRows(world.id, World.LIKE_LIST_LIMIT);
    const { groupOf, linkedToTarget } = Signal.sharedAddressGroups(
      rows.map((row) => row.id),
      world.author_id,
      marks.map((mark) => ({ id: markNode(mark), hash: mark.address_hash }))
    );

    res.status(200).json({
      success: true,
      data: {
        total,
        rows: rows.map((row) => ({
          ...likerRow(row),
          networkKind: row.network_kind,
          groupId: groupOf.get(row.id) ?? null,
          linkedToAuthor: linkedToTarget.has(row.id)
        })),
        anonymous: AnonymousLike.countFor(world.id),
        anonymousRows: marks.map((mark) => ({
          likedAt: mark.created_at,
          browserFamily: mark.browser_family,
          networkKind: mark.network_kind,
          groupId: groupOf.get(markNode(mark)) ?? null,
          linkedToAuthor: linkedToTarget.has(markNode(mark)),
          addressKey: addressKeyFor(world.id, mark.address_hash)
        })),
        summary: { windowDays: Signal.RETENTION_DAYS, ...likesMarkers([world.id]).get(world.id) }
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Both ways of taking Anonymous Likes off a listing, which differ only in what they take.
 *
 * Written once because the four steps around the delete are the part worth keeping identical: staff do
 * not moderate each other, the log records corrections rather than attempts, and both numbers the screen
 * is showing come back either way.
 *
 * The author stands where the liker stands on the account removal. There is no account behind a mark to
 * protect, and the listing the marks are on is another staff member's work when its author is one.
 *
 * @param {Object} route - `{ action, take, describe }`: the audit action, what to delete, and how the
 *   entry says how much went. Nothing reaching the log names an address — the hash behind a group is the
 *   one thing here that would follow a person from listing to listing.
 * @returns {Function} An Express handler
 */
const removeMarks = ({ action, take, describe }) => async (req, res, next) => {
  try {
    const world = World.findById(req.params.id);
    if (!world) {
      return res.status(404).json({ success: false, error: 'World not found' });
    }

    const author = User.findById(world.author_id);
    if (!canModerate(req.user, author)) {
      return res.status(403).json({ success: false, error: STAFF_PROTECTED });
    }

    const removed = take(world, req);

    if (removed > 0) {
      AuditLog.tryRecord({
        action,
        actor: req.user,
        targetUser: world.author_id === req.user.id ? null : author,
        targetKind: world.kind || 'world',
        targetName: world.name,
        snippet: describe(removed)
      });
    }

    res.status(200).json({ success: true, data: anonymousResult(world.id, removed) });
  } catch (error) {
    next(error);
  }
};

/** How much went, for a log entry somebody reads. */
const marksRemoved = (count) => `Removed ${count} Anonymous ${count === 1 ? 'Like' : 'Likes'}`;

/**
 * Take one address's Anonymous Likes off a listing.
 *
 * The narrow half of the pair, and the one staff should reach for: a group that came from one place goes
 * and the marks around it stay. A group the audit drew across two addresses takes two presses, because
 * what is removable is an address rather than a drawing — the group is what the screen shows, the address
 * is what the rows have in common.
 *
 * A key that matches nothing removes nothing and says so, rather than answering 404: a group somebody
 * else removed a moment ago is gone rather than missing.
 *
 * @desc    Remove one address group's Anonymous Likes from a listing
 * @route   DELETE /api/worlds/:id/anonymous-likes/address/:addressKey
 * @access  Private/Staff
 */
exports.removeAnonymousLikeGroup = removeMarks({
  action: 'anonymous_likes_removed',
  take: (world, req) => AnonymousLike.removeByAddressKey(world.id, req.params.addressKey),
  describe: (removed) => `${marksRemoved(removed)} from one address`
});

/**
 * Take every Anonymous Like off a listing.
 *
 * The blunt half, for the flood the address grouping can no longer see. Once the retention sweep has
 * emptied a mark's hash there is no address left to name it by, so a months-old flood has nothing the
 * narrow route can act on. Staff keep a way to clear it; the account Likes are untouched.
 *
 * @desc    Remove every Anonymous Like from a listing
 * @route   DELETE /api/worlds/:id/anonymous-likes
 * @access  Private/Staff
 */
exports.removeAnonymousLikes = removeMarks({
  action: 'anonymous_likes_cleared',
  take: (world) => AnonymousLike.removeAll(world.id),
  describe: marksRemoved
});

/**
 * Take one account's like off a listing. The public count drops on the next read: it is counted per
 * query, so there is no cache to clear.
 *
 * @desc    Remove one account's like from a listing
 * @route   DELETE /api/worlds/:id/likes/:userId
 * @access  Private/Staff
 */
exports.removeLike = async (req, res, next) => {
  try {
    const world = World.findById(req.params.id);
    if (!world) {
      return res.status(404).json({ success: false, error: 'World not found' });
    }

    const liker = User.findById(req.params.userId);
    if (!liker) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }

    // Checked before the "nothing to remove" answer: whether a staff account liked something is not a
    // moderator's to learn by probing.
    if (!canModerate(req.user, liker)) {
      return res.status(403).json({ success: false, error: STAFF_PROTECTED });
    }

    // Logged only when a row went: the log records corrections, not attempts.
    if (World.removeLike(world.id, liker.id)) {
      AuditLog.tryRecord({
        action: 'like_removed',
        actor: req.user,
        targetUser: liker.id === req.user.id ? null : liker,
        targetKind: world.kind || 'world',
        targetName: world.name
      });
    }

    res.status(200).json({ success: true, data: { likes: World.likeCount(world.id) } });
  } catch (error) {
    next(error);
  }
};

exports.setSpoilerStatus = async (req, res, next) => {
  try {
    // Check for validation errors
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array()
      });
    }

    // Get world
    let world = World.findById(req.params.id);

    if (!world) {
      return res.status(404).json({
        success: false,
        error: 'World not found'
      });
    }

    // Check if user is world owner or admin
    if (world.author_id !== req.user.id && !canModerate(req.user, User.findById(world.author_id))) {
      return res.status(403).json({
        success: false,
        error: 'Not authorized to update this world'
      });
    }

    // Extract spoiler status from request body
    const { spoiler } = req.body;

    // Validate spoiler is a boolean
    if (typeof spoiler !== 'boolean') {
      return res.status(400).json({
        success: false,
        error: 'Spoiler must be a boolean value'
      });
    }

    if (holdsEdit(world, req.user)) {
      PendingUpdate.submit(world.id, { spoiler });
      return res.status(200).json({
        success: true,
        data: { id: world.id, name: world.name, spoiler: world.spoiler === 1, ...pendingFields(world.id) }
      });
    }

    // Update world spoiler status without updating the updated_at timestamp
    world = World.updateSpoilerStatus(req.params.id, spoiler);

    // Convert spoiler back to boolean for response
    world.spoiler = world.spoiler === 1;

    res.status(200).json({
      success: true,
      data: {
        id: world.id,
        name: world.name,
        spoiler: world.spoiler
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Put a listing into quarantine: out of the catalog, and deleted when the deadline passes
 * @route   PUT /api/worlds/:id/quarantine
 * @access  Private/Admin
 */
exports.quarantineWorld = async (req, res, next) => {
  try {
    const world = World.findById(req.params.id);
    if (!world) {
      return res.status(404).json({ success: false, error: 'World not found' });
    }

    // Staff moderate the room, not each other. Checked here rather than left to the route's `staff` gate:
    // a quarantine deletes the listing when its deadline passes, so without this a moderator could
    // destroy another moderator's — or an administrator's — work on a timer.
    if (!canModerate(req.user, User.findById(world.author_id))) {
      return res.status(403).json({ success: false, error: STAFF_PROTECTED });
    }

    const length = quarantineDays(req.body.days);
    if (length.error) {
      return res.status(400).json({ success: false, error: length.error });
    }

    const quarantined = World.quarantine(world.id, length.days);
    const author = world.author_id === req.user.id ? null : User.findById(world.author_id);

    AuditLog.tryRecord({
      action: 'listing_quarantined',
      actor: req.user,
      targetUser: author,
      targetKind: world.kind || 'world',
      targetName: world.name,
      snippet: `Deleted on ${quarantined.quarantine_expires_at} unless released`
    });

    res.status(200).json({
      success: true,
      data: {
        id: quarantined.id,
        quarantinedAt: quarantined.quarantined_at,
        quarantineExpiresAt: quarantined.quarantine_expires_at,
        quarantineExtended: Boolean(quarantined.quarantine_extended)
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Lift a quarantine, returning the listing to the catalog
 * @route   DELETE /api/worlds/:id/quarantine
 * @access  Private/Admin
 */
exports.releaseWorld = async (req, res, next) => {
  try {
    const world = World.findById(req.params.id);
    if (!world) {
      return res.status(404).json({ success: false, error: 'World not found' });
    }
    if (!canModerate(req.user, User.findById(world.author_id))) {
      return res.status(403).json({ success: false, error: STAFF_PROTECTED });
    }

    if (!world.quarantined_at) {
      return res.status(400).json({ success: false, error: 'This is not quarantined' });
    }

    // Releasing a rejected listing approves it, so it lands in the catalog rather than outside every list.
    if (world.moderation_state === MODERATION_STATES.REJECTED) return approveOnRelease(req, res, world);

    World.release(world.id);
    const author = world.author_id === req.user.id ? null : User.findById(world.author_id);

    AuditLog.tryRecord({
      action: 'quarantine_released',
      actor: req.user,
      targetUser: author,
      targetKind: world.kind || 'world',
      targetName: world.name
    });

    res.status(200).json({ success: true, data: {} });
  } catch (error) {
    next(error);
  }
};

/**
 * Record a Pin or Unpin by staff. Pinning harms no author, so there is no staff-protection check.
 */
const setPin = (pinned) => async (req, res, next) => {
  try {
    const world = World.findById(req.params.id);
    if (!world) {
      return res.status(404).json({ success: false, error: 'World not found' });
    }

    // Unpinning an unpinned listing is a no-op, so it leaves no audit entry.
    const changed = pinned || Boolean(world.pinned_at);
    const updated = pinned ? World.pin(world.id) : World.unpin(world.id);

    if (changed) {
      AuditLog.tryRecord({
        action: pinned ? 'listing_pinned' : 'listing_unpinned',
        actor: req.user,
        targetUser: world.author_id === req.user.id ? null : User.findById(world.author_id),
        targetKind: world.kind || 'world',
        targetName: world.name
      });
    }

    res.status(200).json({ success: true, data: { id: updated.id, pinnedAt: updated.pinned_at } });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Pin a listing so it shows first, or move its pin to the top
 * @route   PUT /api/worlds/:id/pin
 * @access  Private/Staff
 */
exports.pinWorld = setPin(true);

/**
 * @desc    Remove a listing's pin
 * @route   DELETE /api/worlds/:id/pin
 * @access  Private/Staff
 */
exports.unpinWorld = setPin(false);

/**
 * Take a listing out of the contest it was entered in.
 *
 * Owner-or-moderator, which is where entry moderation comes from: staff pulling an entry that should not
 * be in the running is the same act as its author changing their mind, and both are worth a log line.
 * Always audited, because the schema keeps no record of a withdrawal — the flag simply goes.
 *
 * The one refusal is a listing that placed. The announcement has gone out and the archive names it; taking
 * it back would leave a hole in the podium. Deleting the listing is still the author's.
 *
 * @desc    Withdraw a listing from its contest
 * @route   DELETE /api/worlds/:id/contest
 * @access  Private (owner or staff)
 */
exports.withdrawEntry = async (req, res, next) => {
  try {
    const world = World.findById(req.params.id);

    if (!world) {
      return res.status(404).json({ success: false, error: 'World not found' });
    }

    if (world.author_id !== req.user.id && !canModerate(req.user, User.findById(world.author_id))) {
      return res.status(403).json({ success: false, error: 'Not authorized to update this world' });
    }

    if (!world.contest_event_id) {
      return res.status(400).json({ success: false, error: 'That listing is not entered in a contest' });
    }

    const event = Event.findById(world.contest_event_id);
    const placed = Event.placements(world.contest_event_id)
      .some((placement) => placement.world_id === world.id);
    if (placed) {
      return res.status(409).json({
        success: false,
        code: 'CONTEST_PLACED',
        error: 'A world that placed cannot be withdrawn. Delete the listing if you want it gone.'
      });
    }

    World.withdrawFromContest(world.id);

    // Logged whoever did it, and self-withdrawal names no target — the delete precedent. There is nothing
    // else anywhere that says this listing was ever entered.
    AuditLog.tryRecord({
      action: 'entry_withdrawn',
      actor: req.user,
      targetUser: world.author_id === req.user.id ? null : User.findById(world.author_id),
      targetKind: world.kind || 'world',
      targetName: world.name,
      snippet: event ? event.title : world.contest_event_id
    });

    res.status(200).json({ success: true, data: { id: world.id, contestEventId: null } });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Delete world
 * @route   DELETE /api/worlds/:id
 * @access  Private
 */
exports.deleteWorld = async (req, res, next) => {
  try {
    // Get world
    const world = World.findById(req.params.id);

    if (!world) {
      return res.status(404).json({
        success: false,
        error: 'World not found'
      });
    }

    // Check if user is world owner or admin
    if (world.author_id !== req.user.id && !canModerate(req.user, User.findById(world.author_id))) {
      return res.status(403).json({
        success: false,
        error: 'Not authorized to delete this world'
      });
    }

    // Delete content file
    if (world.content_file) {
      await deleteWorldContent(world.content_file);
    }

    // Delete thumbnail file
    if (world.thumbnail_file) {
      await deleteThumbnail(world.thumbnail_file);
    }

    // Read before the row goes: the pending update cascades with it.
    const pendingFiles = PendingUpdate.filesFor([world.id]);

    // Delete world from database
    World.delete(req.params.id);
    await PendingUpdate.deleteFiles(pendingFiles);
    if (world.supporter_only) await clearListingCache(world.id);

    // An author taking their own listing down neither punishes nor absolves them: any open report on it
    // stays open, flagged, leaning on the snapshot to say what was there. A staff takedown is a
    // moderation act they will resolve, so only the author's own removal needs saying.
    //
    // Reports on its *comments* are flagged too: the thread cascaded away with the listing, so without
    // this they would sit in the queue looking live and pointing at a listing that is gone.
    if (world.author_id === req.user.id) flagDeletedListing(world.id);

    // Logged whoever did it: an author tidying up and an admin taking something down are the same
    // disappearance to anyone asking where it went, and the entry says which it was.
    AuditLog.tryRecord({
      action: 'listing_deleted',
      actor: req.user,
      targetUser: world.author_id === req.user.id ? null : User.findById(world.author_id),
      targetKind: world.kind || 'world',
      targetName: world.name,
      snippet: world.description
    });

    res.status(200).json({
      success: true,
      data: {}
    });
  } catch (error) {
    next(error);
  }
};
