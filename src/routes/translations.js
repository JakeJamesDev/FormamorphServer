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
const { requireAgreement } = require('../middleware/agreement');
const { accountLimiter } = require('../utils/accountLimiter');
const { refuseBlockedAddress } = require('../middleware/addressBlock');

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

router.get('/corrections/mine', protect, getMine);
// The agreement gate comes before the limiter, so a refused send spends none of the hour's budget.
router.post('/corrections', smallJson, protect, refuseBlockedAddress, requireAgreement, sendLimiter, sendCorrection);
router.post('/corrections/:id/withdraw', protect, withdrawCorrection);
router.put('/corrections/:id/vote', smallJson, protect, voteLimiter, setVote);

router.get('/:language/strings', getStrings);
router.get('/:language/strings/:namespace/:key', optionalAuth, getString);

module.exports = router;
