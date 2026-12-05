const Translation = require('../models/Translation');
const { sendCodedError } = require('../utils/codedError');
const { readSnapshot } = require('../utils/translationSnapshot');
const { normalized, readProposed, readNote, sameValue, textsOf } = require('../utils/translationText');

const STATES = ['draft', 'reviewed', 'needs-review', 'missing'];
const LIST_LIMIT = 100;
const LIST_MAX = 500;

const languageUnknown = (res, language, status = 404) => sendCodedError(res, status, {
  code: 'TRANSLATION_LANGUAGE_UNKNOWN',
  error: `There is no translation language "${language}".`,
  params: { language }
});

const stringUnknown = (res, namespace, key, status = 404) => sendCodedError(res, status, {
  code: 'TRANSLATION_STRING_UNKNOWN',
  error: `There is no text ${namespace}:${key} to correct.`,
  params: { namespace, key }
});

const correctionNotFound = (res) => sendCodedError(res, 404, {
  code: 'CORRECTION_NOT_FOUND', error: 'No correction with that id.', params: {}
});

const notPending = (res, status) => sendCodedError(res, 409, {
  code: 'CORRECTION_NOT_PENDING', error: `The correction is ${status}, not pending.`, params: { status }
});

const matches = (row, query) => [row.key, ...textsOf(row.english), ...(row.current ? textsOf(row.current) : [])]
  .some((text) => normalized(text).toLowerCase().includes(query));

/** A whole number from the query, at most `max`, or the fallback. */
const queryNumber = (asked, fallback, max) => {
  const n = parseInt(asked, 10);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : fallback;
};

/**
 * @desc    Replace the stored strings with a catalog snapshot
 * @route   PUT /api/translations/snapshot
 * @access  Private (staff)
 */
exports.uploadSnapshot = async (req, res, next) => {
  try {
    const read = readSnapshot(req.body);
    if (!read.value) {
      return sendCodedError(res, 400, {
        code: 'TRANSLATION_SNAPSHOT_INVALID', error: `The snapshot is invalid at "${read.path}".`, params: { path: read.path }
      });
    }
    res.status(200).json({ success: true, data: Translation.replaceSnapshot(read.value, req.user.id) });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    The languages of the snapshot, with their draft flag and reviewed share
 * @route   GET /api/translations/languages
 * @access  Public
 */
exports.getLanguages = async (req, res, next) => {
  try {
    const snapshot = Translation.latestSnapshot();
    res.status(200).json({
      success: true,
      release: snapshot ? snapshot.release : null,
      uploadedAt: snapshot ? snapshot.uploadedAt : null,
      data: Translation.languages()
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    The strings of a language, filtered and searched
 * @route   GET /api/translations/:language/strings
 * @access  Public
 */
exports.getStrings = async (req, res, next) => {
  try {
    const { language } = req.params;
    if (!Translation.hasLanguage(language)) return languageUnknown(res, language);

    const { state, pending, q } = req.query;
    if (state !== undefined && !STATES.includes(state)) {
      return sendCodedError(res, 400, {
        code: 'TRANSLATION_STATE_INVALID', error: `"${state}" is not a string state.`, params: { state: String(state) }
      });
    }
    const query = typeof q === 'string' ? normalized(q).toLowerCase() : '';

    const rows = Translation.strings(language).filter((row) => (state === undefined || row.state === state)
      && (pending !== 'true' || row.pending > 0)
      && (!query || matches(row, query)));
    const offset = queryNumber(req.query.offset, 0, Number.MAX_SAFE_INTEGER);
    const limit = queryNumber(req.query.limit, LIST_LIMIT, LIST_MAX) || LIST_LIMIT;
    res.status(200).json({ success: true, total: rows.length, data: rows.slice(offset, offset + limit) });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    One string with its pending corrections, most votes first, and its term list entries
 * @route   GET /api/translations/:language/strings/:namespace/:key
 * @access  Public (a signed-in caller also gets `mine` and `voted`)
 */
exports.getString = async (req, res, next) => {
  try {
    const { language, namespace, key } = req.params;
    if (!Translation.hasLanguage(language)) return languageUnknown(res, language);
    const row = Translation.string(language, namespace, key);
    if (!row) return stringUnknown(res, namespace, key);

    res.status(200).json({
      success: true,
      data: {
        ...row,
        terms: Translation.termsIn(language, row.english),
        corrections: Translation.pendingCorrections(language, namespace, key, req.user?.id)
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Send a correction for one string
 * @route   POST /api/translations/corrections
 * @access  Private
 */
exports.sendCorrection = async (req, res, next) => {
  try {
    const text = (value) => (typeof value === 'string' ? value : '');
    const language = text(req.body?.language);
    const namespace = text(req.body?.namespace);
    const key = text(req.body?.key);
    if (!Translation.hasLanguage(language)) return languageUnknown(res, language, 400);
    const english = Translation.english(namespace, key);
    if (!english) return stringUnknown(res, namespace, key, 400);

    const own = Translation.ownPending(req.user.id, language, namespace, key);
    if (own) {
      return sendCodedError(res, 409, {
        code: 'CORRECTION_ALREADY_PENDING',
        error: 'You already have a pending correction for this text. Withdraw it to send another.',
        params: { correctionId: own.id }
      });
    }

    const note = readNote(req.body.note);
    if (note.refusal) return sendCodedError(res, 400, note.refusal);
    const proposed = readProposed(req.body, english.value, language);
    if (proposed.refusal) return sendCodedError(res, 400, proposed.refusal);

    const current = Translation.current(language, namespace, key);
    if (current && sameValue(proposed.value, current)) {
      return sendCodedError(res, 400, {
        code: 'CORRECTION_UNCHANGED', error: 'The text is the same as the current text.', params: {}
      });
    }
    const twin = Translation.pendingWithValue(language, namespace, key, proposed.value);
    if (twin) {
      return sendCodedError(res, 409, {
        code: 'CORRECTION_DUPLICATE',
        error: 'Someone already sent this text. Vote for it instead.',
        params: { correctionId: twin.id }
      });
    }

    const correction = Translation.create({
      userId: req.user.id, language, namespace, key, value: proposed.value, note: note.note, english
    });
    res.status(201).json({ success: true, data: correction });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Withdraw one of your own pending corrections
 * @route   POST /api/translations/corrections/:id/withdraw
 * @access  Private (the author)
 */
exports.withdrawCorrection = async (req, res, next) => {
  try {
    const row = Translation.findRow(req.params.id);
    if (!row) return correctionNotFound(res);
    if (row.user_id !== req.user.id) {
      return sendCodedError(res, 403, {
        code: 'CORRECTION_NOT_YOURS', error: 'Only the author can withdraw a correction.', params: {}
      });
    }
    if (!Translation.withdraw(row.id)) return notPending(res, Translation.findRow(row.id).status);
    res.status(200).json({ success: true, data: Translation.findForAuthor(row.id) });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Vote for a pending correction, or take the vote back with `voted: false`
 * @route   PUT /api/translations/corrections/:id/vote
 * @access  Private (not the author)
 */
exports.setVote = async (req, res, next) => {
  try {
    const sent = req.body?.voted;
    if (sent !== undefined && typeof sent !== 'boolean') {
      return sendCodedError(res, 400, {
        code: 'CORRECTION_VOTE_INVALID', error: 'Send voted as true or false.', params: {}
      });
    }
    const row = Translation.findRow(req.params.id);
    if (!row) return correctionNotFound(res);
    if (row.user_id === req.user.id) {
      return sendCodedError(res, 403, {
        code: 'CORRECTION_OWN_VOTE', error: 'You cannot vote for your own correction.', params: {}
      });
    }
    if (row.status !== 'pending') return notPending(res, row.status);

    const voted = sent !== false;
    const votes = Translation.setVote(row.id, req.user.id, voted);
    res.status(200).json({ success: true, data: { id: row.id, votes, voted } });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Every correction of the caller except withdrawn ones, newest first
 * @route   GET /api/translations/corrections/mine
 * @access  Private
 */
exports.getMine = async (req, res, next) => {
  try {
    const data = Translation.mine(req.user.id);
    res.status(200).json({ success: true, count: data.length, data });
  } catch (error) {
    next(error);
  }
};
