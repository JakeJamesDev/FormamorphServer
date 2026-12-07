const express = require('express');
const {
  getUsers, getMe, getMyWorlds, getUserWorlds, updateUserStatus,
  setMyAvatar, removeMyAvatar, removeUserAvatar, getUserProfile, getUserProfileByUsername,
  followUser, unfollowUser, getFollowing, getNotifications, getNotificationCount,
  getUserLikes, clearUserLikes, getLinkedAccounts, claimAnonymousLikes, trustUser, untrustUser,
  revokeSupporterAccess, restoreSupporterAccess, setMyLanguage
} = require('../controllers/userController');
const {
  startPatreonLink, confirmPatreonLink, getPatreonStatus, setPatreonFlair, unlinkPatreon
} = require('../controllers/patreonController');
const { getMailHistory, clearEmailMarker } = require('../controllers/mailHistoryController');
const { blockAddresses, liftAddressBlock } = require('../controllers/addressBlockController');
const { protect, admin, staff, optionalAuth } = require('../middleware/auth');

const router = express.Router();

// Parsed per route rather than for the whole group: an avatar arrives as a base64 image, which does not
// fit the cap the rest of this router's bodies are held to. Only routes taking a body get a parser.
const smallJson = express.json({ limit: '100kb' });
const avatarJson = express.json({ limit: '2mb' });

// Get all users (staff only)
router.get('/', protect, staff, getUsers);

// Get current user profile
router.get('/me', protect, getMe);

// Get worlds created by current user
router.get('/me/worlds', protect, getMyWorlds);

// Who the signed-in account follows, and what they have been up to. Ahead of the `/:id` routes below,
// or `me` is read as somebody's ID.
router.get('/me/following', protect, getFollowing);
router.get('/me/notifications', protect, getNotifications);
router.get('/me/notifications/unread-count', protect, getNotificationCount);

// Set or remove the current user's profile image. Ahead of the `/:id` routes below, or `me` is read as
// somebody's ID.
router.put('/me/avatar', avatarJson, protect, setMyAvatar);
router.delete('/me/avatar', protect, removeMyAvatar);

// Report the UI Language as the Account Language. Ahead of the `/:id` routes, like the rest of `/me`.
router.put('/me/language', smallJson, protect, setMyLanguage);

// Take the hearts this Install pressed while signed out. POST rather than PUT: it is not a state the
// caller sets and could set again to the same effect, it is a move, and it reports how much it moved.
// The Install arrives in the header the guest route reads, so there is no body at all.
//
// On `/me` and ahead of the `/:id` routes, like the rest: an account may only ever claim for itself.
router.post('/me/anonymous-likes/claim', protect, claimAnonymousLikes);

// The caller's own Patreon link. The callback that finishes a link is on `/api/patreon`.
router.get('/me/patreon', protect, getPatreonStatus);
router.post('/me/patreon/link', protect, startPatreonLink);
router.post('/me/patreon/confirm', smallJson, protect, confirmPatreonLink);
router.patch('/me/patreon', smallJson, protect, setPatreonFlair);
router.delete('/me/patreon', protect, unlinkPatreon);

// The same profile, found by the name a shared `formamorph.ai/u/<username>` link carries. Grouped with
// the literal-prefix routes above so a later `/:id/by-username/...` cannot swallow it.
router.get('/by-username/:username/profile', optionalAuth, getUserProfileByUsername);

// A user's public face: what a stranger sees when they click a name in a thread or on a listing.
// `optionalAuth` so a signed-in reader also learns whether they already follow them.
router.get('/:id/profile', optionalAuth, getUserProfile);

// Follow an account, or stop
router.put('/:id/follow', protect, followUser);
router.delete('/:id/follow', protect, unfollowUser);

// What a specific user has published. `optionalAuth` so a quarantined listing still reaches its own
// author and the staff — the room never sees it either way.
router.get('/:id/worlds', optionalAuth, getUserWorlds);

// Remove a user's profile image (staff only)
router.delete('/:id/avatar', protect, staff, removeUserAvatar);

// What an account has liked, and clearing all of it (staff only). One account liking a whole cluster
// from one author is the shape a throwaway account leaves, and this is where it shows.
router.get('/:id/likes', protect, staff, getUserLikes);
router.delete('/:id/likes', protect, staff, clearUserLikes);

// Which other accounts share an address with this one (staff only). Every call is written to the audit
// log: linkage data is the one record that says where a person was, so reading it is accountable too.
router.get('/:id/linked', protect, staff, getLinkedAccounts);

// Pause signup, feedback and reports from this account's recent networks, or end its pauses (staff only).
router.put('/:id/address-block', smallJson, protect, staff, blockAddresses);
router.delete('/:id/address-block', protect, staff, liftAddressBlock);

// One account's mail and address marker, and clearing the marker (staff only).
router.get('/:id/mail-history', protect, staff, getMailHistory);
router.delete('/:id/email-marker', protect, staff, clearEmailMarker);

// Suspend or reinstate an account (staff only). The same route also changes what somebody *is*, which
// is an administrator's alone — enforced in the controller, since one body can carry both.
router.put('/:id/status', smallJson, protect, staff, updateUserStatus);

// Make an account a trusted author, or stop (admin only).
router.put('/:id/trust', protect, admin, trustUser);
router.delete('/:id/trust', protect, admin, untrustUser);

// Take one account's access to Supporter content away, or give it back (staff only). The account and its
// Supporter Flair stay as they are.
router.put('/:id/supporter-content-access', protect, staff, revokeSupporterAccess);
router.delete('/:id/supporter-content-access', protect, staff, restoreSupporterAccess);

module.exports = router;
