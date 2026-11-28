const User = require('../models/User');
const AddressBlock = require('../models/AddressBlock');
const AuditLog = require('../models/AuditLog');
const { STAFF_PROTECTED, canModerate } = require('../config/roles');

const NO_PAUSE = { count: 0, expiresAt: null };

/** The account's active pause as the admin user list carries it. */
const pauseOf = (userId) => AddressBlock.forAccounts([userId]).get(userId) || NO_PAUSE;

/**
 * Pause signup, feedback and reports from every network this account used in the last week.
 *
 * @desc    Pause this account's recent networks
 * @route   PUT /api/users/:id/address-block
 * @access  Private/Staff
 */
exports.blockAddresses = async (req, res, next) => {
  try {
    const user = User.findById(req.params.id);
    if (!user) return res.status(404).json({ success: false, error: 'User not found' });
    if (!canModerate(req.user, user)) return res.status(403).json({ success: false, error: STAFF_PROTECTED });

    const days = req.body && req.body.days !== undefined ? req.body.days : AddressBlock.DEFAULT_DAYS;
    if (!Number.isInteger(days) || days < 1 || days > AddressBlock.MAX_DAYS) {
      return res.status(400).json({ success: false, error: `Days must be a whole number from 1 to ${AddressBlock.MAX_DAYS}` });
    }

    const { count } = AddressBlock.blockFromAccount({ sourceUserId: user.id, createdBy: req.user.id, days });
    if (count === 0) {
      return res.status(409).json({
        success: false,
        code: 'NO_RECENT_SIGNALS',
        error: `This account has no Signals from the last ${AddressBlock.SOURCE_DAYS} days`
      });
    }

    AuditLog.tryRecord({
      action: 'addresses_blocked',
      actor: req.user,
      targetUser: user,
      targetKind: 'account',
      targetName: user.username,
      snippet: `${count} ${count === 1 ? 'network' : 'networks'} for ${days} ${days === 1 ? 'day' : 'days'}`
    });

    res.status(200).json({ success: true, data: pauseOf(user.id) });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    End every pause placed from this account
 * @route   DELETE /api/users/:id/address-block
 * @access  Private/Staff
 */
exports.liftAddressBlock = async (req, res, next) => {
  try {
    const user = User.findById(req.params.id);
    if (!user) return res.status(404).json({ success: false, error: 'User not found' });

    const lifted = AddressBlock.liftForAccount({ sourceUserId: user.id, liftedBy: req.user.id });
    if (lifted > 0) {
      AuditLog.tryRecord({
        action: 'address_block_lifted',
        actor: req.user,
        targetUser: user,
        targetKind: 'account',
        targetName: user.username
      });
    }

    res.status(200).json({ success: true, data: pauseOf(user.id) });
  } catch (error) {
    next(error);
  }
};

/**
 * Every active pause, including those whose source account is gone.
 *
 * @desc    List active address pauses
 * @route   GET /api/address-pauses
 * @access  Private/Staff
 */
exports.listPauses = async (req, res, next) => {
  try {
    res.status(200).json({ success: true, data: AddressBlock.listActive() });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    End one address pause
 * @route   DELETE /api/address-pauses/:id
 * @access  Private/Staff
 */
exports.liftPause = async (req, res, next) => {
  try {
    const pause = AddressBlock.findActive(req.params.id);
    if (!pause) return res.status(404).json({ success: false, error: 'Pause not found' });

    AddressBlock.liftPause({ pauseId: req.params.id, liftedBy: req.user.id });

    const source = pause.sourceUserId ? User.findById(pause.sourceUserId) : null;
    AuditLog.tryRecord({
      action: 'address_block_lifted',
      actor: req.user,
      targetUser: source || null,
      targetKind: 'account',
      targetName: source ? source.username : null
    });

    res.status(200).json({ success: true });
  } catch (error) {
    next(error);
  }
};
