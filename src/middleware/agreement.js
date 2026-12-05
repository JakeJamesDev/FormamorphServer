const Agreement = require('../models/Agreement');
const { sendCodedError } = require('../utils/codedError');

/**
 * Refuse a request that submits a person's own text until they accept the current contributor agreement.
 * Staff has no exemption.
 *
 * @param {Object} req - The Express request, after `protect`
 * @param {Object} res - The Express response
 * @param {Function} next - The next middleware
 */
const requireAgreement = (req, res, next) => {
  try {
    if (Agreement.hasAccepted(req.user.id)) return next();

    return sendCodedError(res, 403, {
      code: 'AGREEMENT_REQUIRED',
      error: 'Accept the contributor agreement before you send text.',
      params: { version: Agreement.current().version }
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * The agreement gate for a request that submits text only sometimes.
 *
 * @param {Function} writesText - `(req) => boolean`: whether this request submits the caller's own text
 * @returns {Function} The middleware
 */
const requireAgreementWhen = (writesText) => (req, res, next) => {
  try {
    return writesText(req) ? requireAgreement(req, res, next) : next();
  } catch (error) {
    return next(error);
  }
};

module.exports = { requireAgreement, requireAgreementWhen };
