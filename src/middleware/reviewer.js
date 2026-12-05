const Review = require('../models/TranslationReview');
const { isStaff } = require('../config/roles');
const { sendCodedError } = require('../utils/codedError');

/**
 * Pass a reviewer of the route's `:language`, or staff for any language. Runs after `protect`.
 *
 * @param {Object} req - The Express request
 * @param {Object} res - The Express response
 * @param {Function} next - The next middleware
 */
const requireReviewer = (req, res, next) => {
  try {
    const { language } = req.params;
    if (isStaff(req.user) || Review.isReviewer(req.user.id, language)) return next();

    return sendCodedError(res, 403, {
      code: 'REVIEWER_REQUIRED',
      error: 'Not a reviewer of this language.',
      params: { language }
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = { requireReviewer };
