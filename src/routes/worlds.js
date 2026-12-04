const express = require('express');
const rateLimit = require('express-rate-limit');
const { check } = require('express-validator');
const { getWorlds, getWorld, getWorldContent, getSupporterContent, setSupporterOnly, createWorld, updateWorld, deleteWorld, setSpoilerStatus, setLikeStatus, setAnonymousLikeStatus, getLikers, getLikersAudit, removeLike, removeAnonymousLikeGroup, removeAnonymousLikes, quarantineWorld, releaseWorld, pinWorld, unpinWorld, withdrawEntry } = require('../controllers/worldController');
const { getComments, createComment } = require('../controllers/commentController');
const { createEntry, updateEntry, deleteEntry } = require('../controllers/changelogController');
const { getDependencies, getDependencyContent, setDependencies, setCompatibility, getAddons, setReviewState } = require('../controllers/relationshipController');
const { protect, staff, admin, optionalAuth } = require('../middleware/auth');
const { requireUploadTerms } = require('../middleware/policy');
const { requireListingEditor } = require('../middleware/listingEditor');
const { refuseBlockedAddress, refuseBlockedNewLike } = require('../middleware/addressBlock');
const { reviewCapOnPublish, reviewCapOnUpdate } = require('../middleware/reviewCap');
const { KINDS, DEFAULT_KIND, rulesFor } = require('../config/kinds');
const { LIKE_WINDOW_MS, LIKE_LIMIT } = require('../config/likeLimit');
const { PUBLISH_WINDOW_MS, PUBLISH_LIMIT, UPDATE_WINDOW_MS, UPDATE_LIMIT, LARGE_BODY_BYTES } = require('../config/publishLimit');
const { COMMENT_WINDOW_MS, COMMENT_LIMIT } = require('../config/commentLimit');
const { clientIpKeyGenerator } = require('../utils/rateLimitKey');
const { accountLimiter } = require('../utils/accountLimiter');

const router = express.Router();

// The budget both like routes share; `config/likeLimit` says why it is one budget on the address.
const likeLimiter = rateLimit({
  windowMs: LIKE_WINDOW_MS,
  limit: LIKE_LIMIT,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: clientIpKeyGenerator,
  message: { success: false, error: 'Too many likes at once. Try again later.' }
});

// World content can be large (up to 100MB); the parser cap sits above that so the thumbnail and
// envelope around a world at the limit are never refused by the parser first.
const largeJson = express.json({ limit: LARGE_BODY_BYTES });
const smallJson = express.json({ limit: '100kb' });

const publishLimiter = accountLimiter(PUBLISH_WINDOW_MS, PUBLISH_LIMIT, 'Too much published at once. Try again later.', { skipStaff: true });
const updateLimiter = accountLimiter(UPDATE_WINDOW_MS, UPDATE_LIMIT, 'Too many updates at once. Try again later.', { skipStaff: true });
const commentLimiter = accountLimiter(COMMENT_WINDOW_MS, COMMENT_LIMIT, 'Too many comments at once. Try again later.', { skipStaff: true });

// Get all worlds
router.get('/', optionalAuth, getWorlds);

// Get single world
router.get('/:id', optionalAuth, getWorld);

// Get world content
router.get('/:id/content', optionalAuth, getWorldContent);

// Supporter-only content, per account. The public route above refuses it; this one serves Supporters, the
// author and staff.
router.get('/:id/supporter-content', protect, getSupporterContent);

// Mark a listing Supporter-only, or clear it (admin only).
router.put('/:id/supporter-only', smallJson, protect, admin, setSupporterOnly);

// Linked content. What a world requires, resolved for whoever can read the world — the one path by which
// an unlisted component reaches the room — and each required source's content through the same door.
router.get('/:id/dependencies', optionalAuth, getDependencies);
router.get('/:id/dependencies/:sourceId/content', optionalAuth, getDependencyContent);
router.put('/:id/dependencies', smallJson, protect, setDependencies);

// What a component is offered for (its author's declaration), what a world is offered (never an unlisted
// component), and the world author's answer to each offer.
router.put('/:id/compatibility', smallJson, protect, setCompatibility);
router.get('/:id/addons', optionalAuth, getAddons);
router.put('/:id/addons/:componentId/review', smallJson, protect, setReviewState);

// Create new world. Sign-in, terms, the address pause, the budget and the review cap come before the parser,
// so a refused request never costs a large parse.
router.post(
  '/',
  protect,
  requireUploadTerms,
  refuseBlockedAddress,
  publishLimiter,
  reviewCapOnPublish,
  largeJson,
  [
    check('name', 'Name is required').not().isEmpty(),
    check('name', 'Name cannot exceed 100 characters').isLength({ max: 100 }),
    check('contentData', 'Content data is required').not().isEmpty(),
    check('kind', `Kind must be one of: ${KINDS.join(', ')}`).optional().isIn(KINDS),
    // Which contest this publish is entering, if any. Whether that contest will take it is the
    // controller's question; all this says is that an id arrived rather than an object.
    check('contestEventId', 'Contest event ID must be a string').optional().isString(),
    // Worlds must still supply a description and a thumbnail; characters and dictionaries have no such
    // fields to give, so the controller fills an empty description and placeholder art (see config/kinds).
    check('description').custom((value, { req }) => {
      if (rulesFor(req.body.kind || DEFAULT_KIND).requiresDescription && !value) {
        throw new Error('Description is required');
      }
      return true;
    }),
    check('thumbnail').custom((value, { req }) => {
      if (rulesFor(req.body.kind || DEFAULT_KIND).requiresThumbnail && !value) {
        throw new Error('Thumbnail is required');
      }
      return true;
    })
  ],
  createWorld
);

// Update world. Sign-in, terms, the address pause, the budget, the right to edit and the review cap come
// before the parser.
router.put(
  '/:id',
  protect,
  requireUploadTerms,
  refuseBlockedAddress,
  updateLimiter,
  requireListingEditor,
  reviewCapOnUpdate,
  largeJson,
  [
    check('name', 'Name cannot exceed 100 characters').optional().isLength({ max: 100 })
  ],
  updateWorld
);

// Set world spoiler status
router.put(
  '/:id/spoiler',
  smallJson,
  [
    check('spoiler', 'Spoiler must be a boolean value').isBoolean()
  ],
  protect,
  setSpoilerStatus
);

// Like a listing, or take it back. Two routes and one budget: an account's like, and a guest's mark
// against the copy of the app they are holding. Both are revocable and countable, unlike the download
// tally, and the room is shown their sum. A paused network can take a like back but not give one.
router.put('/:id/like', smallJson, likeLimiter, protect, refuseBlockedNewLike, setLikeStatus);
router.put('/:id/anonymous-like', smallJson, likeLimiter, refuseBlockedNewLike, setAnonymousLikeStatus);

// Who liked it, and taking one of those likes off (staff only). The public count is a count and nothing
// more; the names behind it are the team's, for telling a popular listing from an inflated one.
router.get('/:id/likes', protect, staff, getLikers);
router.delete('/:id/likes/:userId', protect, staff, removeLike);

// The same likes with the addresses behind them read across, account and anonymous together: who liked
// from the same address as whom, and who from the author's. Its own route because it is the expensive
// half, and counting the likes on a listing should not pay for the grouping.
router.get('/:id/likes/audit', protect, staff, getLikersAudit);

// Taking the guest half of the number off: one address's marks, or all of them. By address rather than
// by Install, because an address is what the audit groups by and what inflation arrives from. All of
// them is for a flood whose addresses retention has already taken.
router.delete('/:id/anonymous-likes/address/:addressKey', protect, staff, removeAnonymousLikeGroup);
router.delete('/:id/anonymous-likes', protect, staff, removeAnonymousLikes);

// Delete world
// Quarantine a listing, or lift one (staff only). Out of the catalog for everyone but its author, and
// deleted when the deadline passes unless somebody releases it first.
router.put('/:id/quarantine', smallJson, protect, staff, quarantineWorld);
router.delete('/:id/quarantine', protect, staff, releaseWorld);
router.put('/:id/pin', smallJson, protect, staff, pinWorld);
router.delete('/:id/pin', protect, staff, unpinWorld);

// Take a listing out of the contest it was entered in. Withdraw-only, and DELETE rather than a flag:
// there is no "enter this existing listing" to be the other half of, since entering happens at publish.
router.delete('/:id/contest', protect, withdrawEntry);

router.delete('/:id', protect, deleteWorld);

// Comment routes
// Get all comments for a world
router.get('/:worldId/comments', optionalAuth, getComments);

// Create new comment for a world. Sign-in, the address pause and the budget come before the parser.
router.post(
  '/:worldId/comments',
  protect,
  refuseBlockedAddress,
  commentLimiter,
  smallJson,
  [
    // Trimmed before it is checked and before it is stored: without this a body of spaces passes
    // `isEmpty` and blanks the comment.
    check('content', 'Content is required').trim().not().isEmpty(),
    check('content', 'Content cannot exceed 4000 characters').isLength({ max: 4000 })
  ],
  createComment
);

// Listing Changelog routes. Sub-resources of the listing, because an entry has no meaning apart from the
// listing it describes — unlike a comment, which is addressed by its own id so a thread can be moderated
// without knowing where it sits.
//
// No GET: the changelog is read as part of the listing (`?includeChangelog=true`), so a viewer opening a
// details window fetches it in the same breath as everything else the window shows.
router.post('/:worldId/changelog', smallJson, protect, createEntry);
router.put('/:worldId/changelog/:entryId', smallJson, protect, updateEntry);
router.delete('/:worldId/changelog/:entryId', protect, deleteEntry);

module.exports = router;
