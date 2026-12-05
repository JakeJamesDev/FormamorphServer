const express = require('express');
const {
  uploadSnapshot,
  getLanguages,
  getStrings,
  getString,
  sendCorrection,
  withdrawCorrection,
  setVote,
  getMine
} = require('../controllers/translationController');
const { getAgreement, acceptAgreement } = require('../controllers/agreementController');
const { protect, optionalAuth, staff } = require('../middleware/auth');
const {
  acceptWritesText,
  getQueue,
  accept,
  confirm,
  declineString,
  declineCorrection,
  undo,
  getAccepted,
  getReviewers,
  getMyReview,
  giveReviewer,
  removeReviewer
} = require('../controllers/translationReviewController');
const { requireAgreement, requireAgreementWhen } = require('../middleware/agreement');
const { requireReviewer } = require('../middleware/reviewer');
const { accountLimiter } = require('../utils/accountLimiter');
const { refuseBlockedAddress } = require('../middleware/addressBlock');
const { refuseTranslationBlocked, refuseTranslationBlockedWhen } = require('../middleware/translationBlock');
const {
  flag,
  getFlags,
  clearFlags,
  getBlocks,
  block,
  unblock,
  getCreditChoice,
  setCreditChoice,
  getCredits
} = require('../controllers/translationModerationController');

const router = express.Router();

// A snapshot is every string of every language; the rest stay at the server's usual cap.
const smallJson = express.json({ limit: '100kb' });
const snapshotJson = express.json({ limit: '10mb' });

// The Character Mentions number: one person working through a list stays below it.
const sendLimiter = accountLimiter(60 * 60 * 1000, 60, 'Too many corrections at once. Try again later.', {
  code: 'CORRECTION_RATE_LIMITED'
});
// A vote is one tap and is taken back as easily, so it gets a looser budget of its own.
const voteLimiter = accountLimiter(60 * 60 * 1000, 300, 'Too many votes at once. Try again later.', {
  code: 'CORRECTION_VOTE_RATE_LIMITED'
});

// Literal paths first, so none is read as a language.
router.put('/snapshot', protect, staff, snapshotJson, uploadSnapshot);
router.get('/languages', getLanguages);

router.get('/agreement', optionalAuth, getAgreement);
router.post('/agreement/accept', smallJson, protect, acceptAgreement);

router.get('/reviewers', protect, staff, getReviewers);
router.get('/reviewers/mine', protect, getMyReview);
router.put('/reviewers/:language/:userId', protect, staff, giveReviewer);
router.delete('/reviewers/:language/:userId', protect, staff, removeReviewer);

router.get('/flags', protect, staff, getFlags);
router.delete('/flags/:userId', protect, staff, clearFlags);
router.get('/blocks', protect, staff, getBlocks);
router.put('/blocks/:userId', protect, staff, block);
router.delete('/blocks/:userId', protect, staff, unblock);

router.get('/credits/choice', protect, getCreditChoice);
router.put('/credits/choice', smallJson, protect, setCreditChoice);

router.get('/corrections/mine', protect, getMine);
router.get('/corrections/accepted', protect, staff, getAccepted);
// The agreement gate comes before the limiter, so a refused send spends none of the hour's budget.
router.post('/corrections', smallJson, protect, refuseBlockedAddress, refuseTranslationBlocked, requireAgreement, sendLimiter, sendCorrection);
router.post('/corrections/:id/withdraw', protect, withdrawCorrection);
router.put('/corrections/:id/vote', smallJson, protect, refuseTranslationBlocked, voteLimiter, setVote);

router.get('/:language/strings', getStrings);
router.get('/:language/strings/:namespace/:key', optionalAuth, getString);
router.get('/:language/credits', getCredits);

router.get('/:language/queue', protect, requireReviewer, getQueue);
router.post('/:language/strings/:namespace/:key/accept', smallJson, protect, requireReviewer,
  refuseTranslationBlockedWhen(acceptWritesText), requireAgreementWhen(acceptWritesText), accept);
router.post('/:language/strings/:namespace/:key/confirm', smallJson, protect, requireReviewer, confirm);
router.post('/:language/strings/:namespace/:key/decline', smallJson, protect, requireReviewer, declineString);
router.post('/:language/corrections/:id/decline', smallJson, protect, requireReviewer, declineCorrection);
router.post('/:language/decisions/:decisionId/undo', protect, requireReviewer, undo);
router.post('/:language/flags', smallJson, protect, requireReviewer, flag);

module.exports = router;
