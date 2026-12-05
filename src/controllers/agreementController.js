const Agreement = require('../models/Agreement');
const { sendCodedError } = require('../utils/codedError');

const dto = (userId) => ({
  ...Agreement.current(),
  acceptance: userId ? Agreement.acceptanceOf(userId) : null
});

/**
 * @desc    The contributor agreement, its version, and the caller's newest acceptance
 * @route   GET /api/translations/agreement
 * @access  Public (a signed-in caller also gets `acceptance`)
 */
exports.getAgreement = async (req, res, next) => {
  try {
    res.status(200).json({ success: true, data: dto(req.user?.id) });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Accept the current contributor agreement
 * @route   POST /api/translations/agreement/accept
 * @access  Private
 */
exports.acceptAgreement = async (req, res, next) => {
  try {
    const agreement = Agreement.current();
    const { version, bodyHash } = agreement;
    if (req.body?.version !== version) {
      return sendCodedError(res, 409, {
        code: 'AGREEMENT_VERSION_OUTDATED',
        error: `The contributor agreement is at version ${version}. Read it again to accept.`,
        params: { version }
      });
    }
    if (req.body.bodyHash !== bodyHash) {
      return sendCodedError(res, 409, {
        code: 'AGREEMENT_TEXT_CHANGED',
        error: 'The text of the contributor agreement changed. Read it again to accept.',
        params: { version }
      });
    }

    Agreement.accept(req.user.id, agreement);
    res.status(200).json({ success: true, data: dto(req.user.id) });
  } catch (error) {
    next(error);
  }
};
