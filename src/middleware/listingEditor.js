const World = require('../models/World');
const { canEditListing } = require('../config/roles');

/**
 * Refuse an update by a caller who may not edit the listing, before the body parse. Mount after `protect`.
 * Leaves the row on `req.listing`.
 *
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next function
 */
exports.requireListingEditor = (req, res, next) => {
  const world = World.findById(req.params.id);

  if (!world) {
    return res.status(404).json({ success: false, error: 'World not found' });
  }

  if (!canEditListing(req.user, world)) {
    return res.status(403).json({ success: false, error: 'Not authorized to update this world' });
  }

  req.listing = world;
  return next();
};
