/**
 * The notice a reporter receives when their Report is resolved.
 *
 * Templated here rather than typed per resolution, because the wording is the same every time and a
 * pile-on would otherwise mean writing it once per reporter. What staff do control is the optional note,
 * which is appended — and the sent message stays an ordinary message afterwards, so an admin can edit or
 * recall it through the existing routes.
 *
 * The one thing these deliberately never say is *what was done*. A reporter is owed the outcome; naming
 * the quarantine, the takedown or the suspension would turn every report into a probe of somebody else's
 * moderation record.
 */
const { text, ENGLISH } = require('./serverText');

/** The composer's caps, which these have to respect as much as a hand-written message does. */
const SUBJECT_MAX = 120;
const BODY_MAX = 4000;

const clamp = (value, max) => (value.length <= max ? value : `${value.slice(0, max - 1)}…`);

/** The catalog notice kind a resolution stores. */
const REPORT_NOTICE = 'reportResolved';

/** The opening sentence for an actioned report, one whole sentence per target kind; any other kind reads as content. */
const actionedOpening = (language, targetKind, name) => {
  const named = name !== null;
  switch (targetKind) {
    case 'listing': return named
      ? text(language, 'reportNotice.actioned.named.listing', { name })
      : text(language, 'reportNotice.actioned.unnamed.listing');
    case 'comment': return named
      ? text(language, 'reportNotice.actioned.named.comment', { name })
      : text(language, 'reportNotice.actioned.unnamed.comment');
    case 'profile': return named
      ? text(language, 'reportNotice.actioned.named.profile', { name })
      : text(language, 'reportNotice.actioned.unnamed.profile');
    default: return named
      ? text(language, 'reportNotice.actioned.named.content', { name })
      : text(language, 'reportNotice.actioned.unnamed.content');
  }
};

/** The opening sentence for a dismissed report, one whole sentence per target kind; any other kind reads as content. */
const dismissedOpening = (language, targetKind, name) => {
  const named = name !== null;
  switch (targetKind) {
    case 'listing': return named
      ? text(language, 'reportNotice.dismissed.named.listing', { name })
      : text(language, 'reportNotice.dismissed.unnamed.listing');
    case 'comment': return named
      ? text(language, 'reportNotice.dismissed.named.comment', { name })
      : text(language, 'reportNotice.dismissed.unnamed.comment');
    case 'profile': return named
      ? text(language, 'reportNotice.dismissed.named.profile', { name })
      : text(language, 'reportNotice.dismissed.unnamed.profile');
    default: return named
      ? text(language, 'reportNotice.dismissed.named.content', { name })
      : text(language, 'reportNotice.dismissed.unnamed.content');
  }
};

/**
 * A resolution notice's text in one language.
 *
 * Named from the snapshot rather than from the target, so the notice reads the same after the content is gone.
 *
 * @param {{ outcome: string, targetKind: string, targetName: string|null, note: string|null }} params - Stored values
 * @param {string} language - A catalog language
 * @returns {{ subject: string, body: string }} The text
 */
const renderResolution = ({ outcome, targetKind, targetName, note }, language) => {
  const name = targetName || null;
  const [subject, opening] = outcome === 'actioned'
    ? [text(language, 'reportNotice.actioned.subject'), actionedOpening(language, targetKind, name)]
    : [text(language, 'reportNotice.dismissed.subject'), dismissedOpening(language, targetKind, name)];

  return {
    subject: clamp(subject, SUBJECT_MAX),
    body: clamp([opening, note].filter(Boolean).join('\n\n'), BODY_MAX)
  };
};

/**
 * The message sent to one reporter when the group their report sat in is resolved.
 *
 * @param {Object} report - The report row, for its snapshot
 * @param {string} outcome - `actioned` or `dismissed`
 * @param {string|null} [note] - The staff note, appended when there is one
 * @returns {Object} Composer fields for `Message.create`
 */
const resolutionNotice = (report, outcome, note = null) => {
  const noticeParams = {
    outcome,
    targetKind: report.target_kind,
    targetName: report.target_name || null,
    note: (note && String(note).trim()) || null
  };

  return {
    ...renderResolution(noticeParams, ENGLISH),
    noticeKind: REPORT_NOTICE,
    noticeParams,
    // A resolution is news, not a warning: the reporter did nothing wrong, so the badge stays quiet.
    severity: 'info',
    // Addressed to one person, so the audience question does not arise; `existing` is the plain default.
    scope: 'existing',
    senderAs: 'team'
  };
};

module.exports = { resolutionNotice, renderResolution, REPORT_NOTICE, SUBJECT_MAX, BODY_MAX };
