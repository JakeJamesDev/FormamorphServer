const Translation = require('../models/Translation');
const Review = require('../models/TranslationReview');
const User = require('../models/User');
const { isStaff } = require('../config/roles');
const { sendCodedError } = require('../utils/codedError');
const { normalized, readProposed, sameValue } = require('../utils/translationText');
const {
  languageUnknown, stringUnknown, correctionNotFound, notPending, duplicate, unchanged
} = require('../utils/translationErrors');

const REASON_MAX = 500;
const QUEUE_LIMIT = 100;
const QUEUE_MAX = 500;
const REVIEWABLE = ['draft', 'needs-review'];

/**
 * Read a decision's reason.
 *
 * @returns {{reason: string|null}|{refusal: Object}}
 */
const readReason = (reason, required) => {
  if (reason !== undefined && reason !== null && typeof reason !== 'string') {
    return { refusal: { code: 'DECISION_REASON_INVALID', error: 'The reason must be text.', params: {} } };
  }
  const text = typeof reason === 'string' ? normalized(reason) : '';
  if (required && !text) return { refusal: { code: 'DECISION_REASON_REQUIRED', error: 'Give a reason for the decline.', params: {} } };
  if (text.length > REASON_MAX) {
    return { refusal: { code: 'DECISION_REASON_TOO_LONG', error: `The reason can be at most ${REASON_MAX} characters.`, params: { count: REASON_MAX } } };
  }
  return { reason: text || null };
};

/** The language and string of a route, or the refusal already sent. */
const readString = (req, res) => {
  const { language, namespace, key } = req.params;
  if (!Translation.hasLanguage(language)) {
    languageUnknown(res, language);
    return null;
  }
  const english = Translation.english(namespace, key);
  if (!english) {
    stringUnknown(res, namespace, key);
    return null;
  }
  return { language, namespace, key, english };
};

/** Refuse when the string already has an accepted, not shipped text; true when refused. */
const refuseAccepted = (res, { language, namespace, key }) => {
  const accepted = Translation.accepted(language, namespace, key);
  if (!accepted) return false;
  sendCodedError(res, 409, {
    code: 'STRING_ALREADY_ACCEPTED',
    error: 'This text already has an accepted correction.',
    params: { correctionId: accepted.id, decisionId: Translation.findRow(accepted.id).decision_id }
  });
  return true;
};

const hasText = (body) => Boolean(body) && ('text' in body || 'forms' in body);

/** A pending correction of the route's string, or null. */
const correctionOf = (id, { language, namespace, key }) => {
  const row = typeof id === 'string' ? Translation.findRow(id) : null;
  return row && row.language === language && row.namespace === namespace && row.key === key ? row : null;
};

/** Whether a body's text differs from a correction's, after normalizing; a malformed text counts as different. */
const editsText = (body, row) => {
  const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  if ('forms' in body) return !plain(body.forms) || !sameValue({ forms: body.forms }, JSON.parse(row.value));
  return typeof body.text !== 'string' || !sameValue({ text: body.text }, JSON.parse(row.value));
};

/** Whether an accept submits the reviewer's own text, which the agreement gate checks. */
exports.acceptWritesText = (req) => {
  if (!hasText(req.body)) return false;
  const { correctionId } = req.body;
  if (correctionId === undefined || correctionId === null) return true;
  const row = correctionOf(correctionId, req.params);
  return Boolean(row) && editsText(req.body, row);
};

/**
 * @desc    The review queue of a language
 * @route   GET /api/translations/:language/queue
 * @access  Private (a reviewer of the language, or staff)
 */
exports.getQueue = async (req, res, next) => {
  try {
    const { language } = req.params;
    if (!Translation.hasLanguage(language)) return languageUnknown(res, language);
    const rows = Review.queue(language);
    const number = (asked, fallback, max) => {
      const n = parseInt(asked, 10);
      return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : fallback;
    };
    const offset = number(req.query.offset, 0, Number.MAX_SAFE_INTEGER);
    const limit = number(req.query.limit, QUEUE_LIMIT, QUEUE_MAX) || QUEUE_LIMIT;
    res.status(200).json({ success: true, total: rows.length, data: rows.slice(offset, offset + limit) });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Accept one text for a string: a pending correction, as written or edited, or the reviewer's own text
 * @route   POST /api/translations/:language/strings/:namespace/:key/accept
 * @access  Private (a reviewer of the language, or staff); own or edited text needs the agreement
 */
exports.accept = async (req, res, next) => {
  try {
    const string = readString(req, res);
    if (!string) return undefined;
    const body = req.body || {};
    const reason = readReason(body.reason, false);
    if (reason.refusal) return sendCodedError(res, 400, reason.refusal);

    let row = null;
    if (body.correctionId !== undefined && body.correctionId !== null) {
      row = correctionOf(body.correctionId, string);
      if (!row) return correctionNotFound(res);
      if (row.status !== 'pending') return notPending(res, row.status);
    }
    if (refuseAccepted(res, string)) return undefined;

    const written = hasText(body);
    const proposed = readProposed(written || !row ? body : JSON.parse(row.value), string.english.value, string.language);
    if (proposed.refusal) return sendCodedError(res, 400, proposed.refusal);
    const edited = Boolean(row) && written && editsText(body, row);

    if (!row || edited) {
      const current = Translation.current(string.language, string.namespace, string.key);
      if (current && sameValue(proposed.value, current)) return unchanged(res);
    }
    if (!row) {
      const twin = Translation.pendingWithValue(string.language, string.namespace, string.key, proposed.value);
      if (twin) return duplicate(res, twin.id);
    }

    const data = Review.accept({
      ...string, row, value: proposed.value, edited, authorId: req.user.id, by: req.user.id, reason: reason.reason
    });
    res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    "Shown text is right": accept the current text of a draft or stale string
 * @route   POST /api/translations/:language/strings/:namespace/:key/confirm
 * @access  Private (a reviewer of the language, or staff)
 */
exports.confirm = async (req, res, next) => {
  try {
    const string = readString(req, res);
    if (!string) return undefined;
    const reason = readReason(req.body?.reason, false);
    if (reason.refusal) return sendCodedError(res, 400, reason.refusal);

    const { state } = Translation.string(string.language, string.namespace, string.key);
    if (!REVIEWABLE.includes(state)) {
      return sendCodedError(res, 409, {
        code: 'STRING_NOT_REVIEWABLE',
        error: 'Only a draft or a text marked for review can be confirmed.',
        params: { state: state || 'source' }
      });
    }
    if (refuseAccepted(res, string)) return undefined;

    const value = Translation.current(string.language, string.namespace, string.key);
    const data = Review.accept({
      ...string, row: null, value, edited: false, authorId: null, by: req.user.id, reason: reason.reason
    });
    res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Decline every pending correction of a string
 * @route   POST /api/translations/:language/strings/:namespace/:key/decline
 * @access  Private (a reviewer of the language, or staff)
 */
exports.declineString = async (req, res, next) => {
  try {
    const string = readString(req, res);
    if (!string) return undefined;
    const reason = readReason(req.body?.reason, true);
    if (reason.refusal) return sendCodedError(res, 400, reason.refusal);
    const { pending } = Translation.string(string.language, string.namespace, string.key);
    if (!pending) {
      return sendCodedError(res, 409, { code: 'STRING_NOTHING_PENDING', error: 'This text has no pending correction.', params: {} });
    }

    const data = Review.decline({ ...string, reason: reason.reason, by: req.user.id });
    res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Decline one pending correction
 * @route   POST /api/translations/:language/corrections/:id/decline
 * @access  Private (a reviewer of the language, or staff)
 */
exports.declineCorrection = async (req, res, next) => {
  try {
    const row = Translation.findRow(req.params.id);
    if (!row || row.language !== req.params.language) return correctionNotFound(res);
    const reason = readReason(req.body?.reason, true);
    if (reason.refusal) return sendCodedError(res, 400, reason.refusal);
    if (row.status !== 'pending') return notPending(res, row.status);

    const data = Review.decline({ language: row.language, namespace: row.namespace, key: row.key, row, reason: reason.reason, by: req.user.id });
    res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Undo a decision that is not in a release: your own, or any as staff
 * @route   POST /api/translations/:language/decisions/:decisionId/undo
 * @access  Private (a reviewer of the language, or staff)
 */
exports.undo = async (req, res, next) => {
  try {
    const { language, decisionId } = req.params;
    const rows = Review.decisionRows(decisionId, language);
    if (!rows.length) {
      return sendCodedError(res, 404, { code: 'DECISION_NOT_FOUND', error: 'No decision with that id.', params: {} });
    }
    if (rows.some((row) => row.status === 'shipped')) {
      return sendCodedError(res, 409, { code: 'DECISION_SHIPPED', error: 'This decision is in a release already.', params: {} });
    }
    if (!isStaff(req.user) && rows.some((row) => row.decided_by !== req.user.id)) {
      return sendCodedError(res, 403, { code: 'DECISION_NOT_YOURS', error: 'This decision is another reviewer\'s.', params: {} });
    }

    res.status(200).json({ success: true, data: Review.undo(decisionId, rows) });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Every accepted correction not yet in a release: what the export reads
 * @route   GET /api/translations/corrections/accepted
 * @access  Private (staff)
 */
exports.getAccepted = async (req, res, next) => {
  try {
    const data = Review.acceptedNotShipped();
    res.status(200).json({ success: true, count: data.length, data });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Every reviewer, by language
 * @route   GET /api/translations/reviewers
 * @access  Private (staff)
 */
exports.getReviewers = async (req, res, next) => {
  try {
    res.status(200).json({ success: true, data: Review.reviewers() });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    The languages the caller reviews, and whether staff passes every language
 * @route   GET /api/translations/reviewers/mine
 * @access  Private
 */
exports.getMyReview = async (req, res, next) => {
  try {
    res.status(200).json({ success: true, data: { staff: isStaff(req.user), languages: Review.languagesOf(req.user.id) } });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Give an account the reviewer role for a language
 * @route   PUT /api/translations/reviewers/:language/:userId
 * @access  Private (staff)
 */
exports.giveReviewer = async (req, res, next) => {
  try {
    const { language, userId } = req.params;
    if (!Translation.hasLanguage(language)) return languageUnknown(res, language);
    if (!User.findById(userId)) {
      return sendCodedError(res, 404, { code: 'REVIEWER_ACCOUNT_UNKNOWN', error: 'No account with that id.', params: { userId } });
    }
    res.status(200).json({ success: true, data: Review.give(userId, language, req.user.id) });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Remove an account's reviewer role for a language
 * @route   DELETE /api/translations/reviewers/:language/:userId
 * @access  Private (staff)
 */
exports.removeReviewer = async (req, res, next) => {
  try {
    const { language, userId } = req.params;
    res.status(200).json({ success: true, data: { language, userId, removed: Review.remove(userId, language) } });
  } catch (error) {
    next(error);
  }
};
