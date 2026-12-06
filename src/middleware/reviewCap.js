const World = require('../models/World');
const PendingUpdate = require('../models/PendingUpdate');
const { isStaff } = require('../config/roles');
const { MODERATION_STATES, skipsReview } = require('../config/listingReview');
const { LARGE_BODY_BYTES, REVIEW_CAP_MB, REVIEW_CAP_BYTES } = require('../config/publishLimit');
const { reviewEnabled } = require('../utils/listingReview');
const ListingEdit = require('../models/ListingEdit');
const { listingFileBytes, pendingFileBytes } = require('../utils/fileStorage');
const { sendCodedError } = require('../utils/codedError');

/** The review cap, checked before the body parse from the declared length. */

const REVIEW_FULL = {
  code: 'REVIEW_FULL',
  error: `Your work waiting for review would pass ${REVIEW_CAP_MB} MB. Try again after a decision.`,
  params: { capMb: REVIEW_CAP_MB }
};

/** Bytes an account holds in review now. */
const heldBytes = (userId) => World.pendingFilesOfAuthor(userId).reduce((sum, row) => sum + listingFileBytes(row), 0)
  + PendingUpdate.filesOfAuthor(userId).reduce((sum, row) => sum + pendingFileBytes(row), 0);

const declaredBytes = (req) => {
  const header = req.headers['content-length'];
  return /^\d+$/.test(header ?? '') ? Number(header) : LARGE_BODY_BYTES;
};

const refuseOverCap = (req, res, next, replacedBytes) => {
  if (heldBytes(req.user.id) - replacedBytes + declaredBytes(req) > REVIEW_CAP_BYTES) {
    return sendCodedError(res, 429, REVIEW_FULL);
  }
  return next();
};

/** Publish: a new listing waits when review is on and the account, staff included, does not skip it. */
exports.reviewCapOnPublish = (req, res, next) => {
  if (!reviewEnabled() || skipsReview(req.user)) return next();
  return refuseOverCap(req, res, next, 0);
};

/** Bytes an author's edit replaces in review, or null when the edit does not wait. Read from the row. */
const replacedByEdit = (world, user) => {
  if (world.moderation_state === MODERATION_STATES.PENDING) return listingFileBytes(world);
  // A Resubmission: its files come back into review and the edit replaces them, so the two cancel.
  if (world.moderation_state === MODERATION_STATES.REJECTED) return 0;
  if (!ListingEdit.holds(world, user)) return null;
  const update = PendingUpdate.findByWorldId(world.id);
  return update ? pendingFileBytes(update) : 0;
};

/** Update: mount after `requireListingEditor`, which leaves the row on `req.listing`. Past staff, the caller is its author. */
exports.reviewCapOnUpdate = (req, res, next) => {
  if (isStaff(req.user)) return next();
  const replaced = replacedByEdit(req.listing, req.user);
  return replaced === null ? next() : refuseOverCap(req, res, next, replaced);
};
