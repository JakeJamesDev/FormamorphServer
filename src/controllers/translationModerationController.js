const Translation = require('../models/Translation');
const Moderation = require('../models/TranslationModeration');
const User = require('../models/User');
const { sendCodedError } = require('../utils/codedError');
const { readNote } = require('../utils/translationText');
const { languageUnknown, accountUnknown } = require('../utils/translationErrors');

/**
 * @desc    Flag a person who sent corrections in the language, with an optional note
 * @route   POST /api/translations/:language/flags
 * @access  Private (a reviewer of the language, or staff)
 */
exports.flag = async (req, res, next) => {
  try {
    const { language } = req.params;
    if (!Translation.hasLanguage(language)) return languageUnknown(res, language);
    const userId = typeof req.body?.userId === 'string' ? req.body.userId : '';
    if (userId === req.user.id) {
      return sendCodedError(res, 400, { code: 'FLAG_SELF', error: 'You cannot flag yourself.', params: {} });
    }
    if (!User.findById(userId)) return accountUnknown(res, 'FLAG_ACCOUNT_UNKNOWN', userId);
    if (!Moderation.hasCorrectionIn(userId, language)) {
      return sendCodedError(res, 409, {
        code: 'FLAG_NO_CORRECTION', error: 'This person sent no correction in this language.', params: { userId, language }
      });
    }
    const note = readNote(req.body.note);
    if (note.refusal) return sendCodedError(res, 400, note.refusal);

    res.status(200).json({ success: true, data: Moderation.flag({ userId, language, by: req.user.id, note: note.note }) });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Every flagged person with their flags, block and corrections
 * @route   GET /api/translations/flags
 * @access  Private (staff)
 */
exports.getFlags = async (req, res, next) => {
  try {
    const data = Moderation.flagged();
    res.status(200).json({ success: true, count: data.length, data });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Clear every flag on a person
 * @route   DELETE /api/translations/flags/:userId
 * @access  Private (staff)
 */
exports.clearFlags = async (req, res, next) => {
  try {
    const { userId } = req.params;
    res.status(200).json({ success: true, data: { userId, cleared: Moderation.clearFlags(userId) } });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Every account blocked from sending corrections
 * @route   GET /api/translations/blocks
 * @access  Private (staff)
 */
exports.getBlocks = async (req, res, next) => {
  try {
    res.status(200).json({ success: true, data: Moderation.blocks() });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Block a person from sending corrections, and close their pending ones
 * @route   PUT /api/translations/blocks/:userId
 * @access  Private (staff)
 */
exports.block = async (req, res, next) => {
  try {
    const { userId } = req.params;
    const user = User.findById(userId);
    if (!user) return accountUnknown(res, 'BLOCK_ACCOUNT_UNKNOWN', userId);
    const { block, closed } = Moderation.block(userId, req.user.id);
    res.status(200).json({ success: true, data: { user: { id: user.id, username: user.username }, ...block, closed } });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Give a blocked person back the right to send corrections; closed ones stay closed
 * @route   DELETE /api/translations/blocks/:userId
 * @access  Private (staff)
 */
exports.unblock = async (req, res, next) => {
  try {
    const { userId } = req.params;
    res.status(200).json({ success: true, data: { userId, unblocked: Moderation.unblock(userId) } });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Whether the caller's name shows in the credits
 * @route   GET /api/translations/credits/choice
 * @access  Private
 */
exports.getCreditChoice = async (req, res, next) => {
  try {
    res.status(200).json({ success: true, data: { show: Moderation.creditShown(req.user.id) } });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Show or hide the caller's name in the credits
 * @route   PUT /api/translations/credits/choice
 * @access  Private
 */
exports.setCreditChoice = async (req, res, next) => {
  try {
    const { show } = req.body || {};
    if (typeof show !== 'boolean') {
      return sendCodedError(res, 400, { code: 'CREDIT_CHOICE_INVALID', error: 'Send show as true or false.', params: {} });
    }
    res.status(200).json({ success: true, data: { show: Moderation.setCreditShown(req.user.id, show) } });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    The names credited in a language
 * @route   GET /api/translations/:language/credits
 * @access  Public
 */
exports.getCredits = async (req, res, next) => {
  try {
    const { language } = req.params;
    if (!Translation.hasLanguage(language)) return languageUnknown(res, language);
    const data = Moderation.credits(language).map((username) => ({ username }));
    res.status(200).json({ success: true, count: data.length, data });
  } catch (error) {
    next(error);
  }
};
