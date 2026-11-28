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
    error: 'New accounts, feedback and reports from your network are paused. Try again later.'
  });
};

module.exports = { refuseBlockedAddress };
