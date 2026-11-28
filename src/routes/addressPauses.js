const express = require('express');
const { listPauses, liftPause } = require('../controllers/addressBlockController');
const { protect, staff } = require('../middleware/auth');

const router = express.Router();

// Every active address pause, and ending one by its id (staff only). The per-account routes are on users.
router.get('/', protect, staff, listPauses);
router.delete('/:id', protect, staff, liftPause);

module.exports = router;
