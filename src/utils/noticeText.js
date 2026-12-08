const { renderClosed, renderCanceled, renderResults, EVENT_NOTICES } = require('./eventBroadcasts');
const { renderResolution, REPORT_NOTICE } = require('./reportNotices');

/** Each stored notice kind and the function that writes it in a language. */
const RENDERERS = {
  [EVENT_NOTICES.closed]: renderClosed,
  [EVENT_NOTICES.canceled]: renderCanceled,
  [EVENT_NOTICES.results]: renderResults,
  [REPORT_NOTICE]: renderResolution
};

/**
 * A message's subject and body for one reader.
 *
 * @param {Object} row - A message row with `subject`, `body`, `notice_kind` and `notice_params`
 * @param {string} language - The reader's catalog language
 * @returns {{ subject: string, body: string }} The catalog text, or the stored text for a literal row
 */
const readerText = (row, language) => {
  const render = row.notice_kind && RENDERERS[row.notice_kind];
  if (!render) return { subject: row.subject, body: row.body };

  return render(JSON.parse(row.notice_params), language);
};

module.exports = { readerText };
