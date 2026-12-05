const Moderation = require('../models/TranslationModeration');
const { sendCodedError } = require('../utils/codedError');

/**
 * Refuse a request from an account that staff blocked from sending translation text or votes. Runs after `protect`.
 *
 * @param {Object} req - The Express request
 * @param {Object} res - The Express response
 * @param {Function} next - The next middleware
 */
const refuseTranslationBlocked = (req, res, next) => {
  try {
    if (!Moderation.isBlocked(req.user.id)) return next();
    return sendCodedError(res, 403, {
      code: 'CORRECTION_BLOCKED',
      error: 'You can no longer send corrections.',
      params: {}
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * The block check for a request that submits text only sometimes.
 *
 * @param {Function} writesText - `(req) => boolean`: whether this request submits the caller's own text
 * @returns {Function} The middleware
 */
const refuseTranslationBlockedWhen = (writesText) => (req, res, next) => {
  try {
    return writesText(req) ? refuseTranslationBlocked(req, res, next) : next();
  } catch (error) {
    return next(error);
  }
};

module.exports = { refuseTranslationBlocked, refuseTranslationBlockedWhen };
