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
const { holdsName } = require('./resultsNotice');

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
 * Named from the stored values rather than from the target, so the notice still reads after the content is gone.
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

/**
 * Take an erased account's name out of the Notices sent to the people who reported its profile. A Notice that
 * staff edited is plain text, where only the exact phrase changes.
 *
 * None is marked as edited, and nobody's read or dismissed state changes. Logs each plain-text Notice that can
 * still hold the name, without the name.
 *
 * @param {Object} database - The connection
 * @param {string} accountId - The account that is erased
 */
const unnameProfile = (database, accountId) => {
  const reports = database.prepare(`
    SELECT DISTINCT reporter_id, target_name FROM reports
    WHERE target_kind = 'profile' AND target_author_id = ?
      AND reporter_id IS NOT NULL AND target_name IS NOT NULL
  `).all(accountId);
  const sentTo = database.prepare(`
    SELECT id, subject, body, notice_kind, notice_params, edited_at FROM messages
    WHERE recipient_id = ? AND (notice_kind = ? OR notice_kind IS NULL)
  `);
  const store = database.prepare('UPDATE messages SET subject = ?, body = ?, notice_params = ? WHERE id = ?');
  const rewrite = database.prepare('UPDATE messages SET subject = ?, body = ? WHERE id = ?');

  for (const { reporter_id: reporterId, target_name: name } of reports) {
    for (const notice of sentTo.all(reporterId, REPORT_NOTICE)) {
      if (notice.notice_kind) {
        const params = JSON.parse(notice.notice_params);
        if (params.targetKind !== 'profile' || params.targetName !== name) continue;
        const unnamed = { ...params, targetName: null };
        const { subject, body } = renderResolution(unnamed, ENGLISH);
        store.run(subject, body, JSON.stringify(unnamed), notice.id);
        continue;
      }

      // Fixed here: a text that was sent doesn't follow the catalog.
      const texts = [notice.subject, notice.body].map((old) => old.replaceAll(`the profile "${name}"`, 'a profile'));
      const changed = texts[0] !== notice.subject || texts[1] !== notice.body;
      if (changed) rewrite.run(...texts, notice.id);
      // A reworded Notice is an edited one, so an unedited staff message without the phrase is not logged.
      if ((changed || notice.edited_at) && texts.some((kept) => holdsName(kept, name, []))) {
        console.warn(`Notice ${notice.id} can still hold an erased account's name.`);
      }
    }
  }
};

module.exports = { resolutionNotice, renderResolution, unnameProfile, REPORT_NOTICE, SUBJECT_MAX, BODY_MAX };
