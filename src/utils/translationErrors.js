const { sendCodedError } = require('./codedError');

/** The coded refusals that more than one translation controller sends: one sentence per code. */

const languageUnknown = (res, language, status = 404) => sendCodedError(res, status, {
  code: 'TRANSLATION_LANGUAGE_UNKNOWN',
  error: `There is no translation language "${language}".`,
  params: { language }
});

const stringUnknown = (res, namespace, key, status = 404) => sendCodedError(res, status, {
  code: 'TRANSLATION_STRING_UNKNOWN',
  error: `There is no text ${namespace}:${key}.`,
  params: { namespace, key }
});

const correctionNotFound = (res) => sendCodedError(res, 404, {
  code: 'CORRECTION_NOT_FOUND', error: 'No correction with that id.', params: {}
});

const notPending = (res, status) => sendCodedError(res, 409, {
  code: 'CORRECTION_NOT_PENDING', error: `The correction is ${status}, not pending.`, params: { status }
});

const duplicate = (res, correctionId) => sendCodedError(res, 409, {
  code: 'CORRECTION_DUPLICATE', error: 'This text was already sent.', params: { correctionId }
});

const unchanged = (res) => sendCodedError(res, 400, {
  code: 'CORRECTION_UNCHANGED', error: 'The text is the same as the current text.', params: {}
});

const accountUnknown = (res, code, userId) => sendCodedError(res, 404, {
  code, error: 'No account with that id.', params: { userId }
});

module.exports = { languageUnknown, stringUnknown, correctionNotFound, notPending, duplicate, unchanged, accountUnknown };
