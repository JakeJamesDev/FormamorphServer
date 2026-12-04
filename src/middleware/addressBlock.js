const AddressBlock = require('../models/AddressBlock');
const { addressHash, networkHash } = require('../utils/recordSignal');
const { clientAddress } = require('../utils/clientAddress');
const { isStaff } = require('../config/roles');

/**
 * Refuse a request whose address or network staff have paused. Staff accounts pass.
 *
 * The address hash still matches pauses placed from Signals written before networks were recorded.
 *
 * @param {Object} req - The Express request
 * @param {Object} res - The Express response
 * @param {Function} next - The next middleware
 */
const refuseBlockedAddress = (req, res, next) => {
  if (req.user && isStaff(req.user)) return next();

  const address = clientAddress(req);
  const until = AddressBlock.activeUntil([addressHash(address), networkHash(address)]);
  if (!until) return next();

  return res.status(403).json({
    success: false,
    code: 'ADDRESS_BLOCKED',
    until,
    error: 'Some actions from your network are paused. Try again later.'
  });
};

/**
 * Refuse a new like from a paused network. Any other press passes, so a take-back is never refused.
 *
 * @param {Object} req - The Express request, after the body parser
 * @param {Object} res - The Express response
 * @param {Function} next - The next middleware
 */
const refuseBlockedNewLike = (req, res, next) => {
  if (req.body?.liked !== true) return next();
  return refuseBlockedAddress(req, res, next);
};

module.exports = { refuseBlockedAddress, refuseBlockedNewLike };
