/**
 * The notices an event posts about itself.
 *
 * Templated here rather than typed by an admin, because the wording is the same every time and asking
 * for it at schedule time means an event whose announcement was left blank. What an admin does control
 * is the event's own title, banner line and body, which is what these are built from — and the sent
 * message stays an ordinary message afterwards, so polishing it is the existing edit route.
 *
 * The closing, cancel and results notices store their catalog kind and values, so each reader gets them
 * in their own language. The start notice is the admin's own text.
 */
const { text, ENGLISH } = require('./serverText');

/** The composer's caps, which these have to respect as much as a hand-written message does. */
const SUBJECT_MAX = 120;
const BODY_MAX = 4000;

const clamp = (value, max) => (value.length <= max ? value : `${value.slice(0, max - 1)}…`);

/** The catalog notice kinds these store. */
const EVENT_NOTICES = { closed: 'eventClosed', canceled: 'eventCanceled', results: 'eventResults' };

/** Trimmed and clamped to the composer's caps. */
const fit = ({ subject, body }) => ({
  subject: clamp(subject.trim(), SUBJECT_MAX),
  body: clamp(body.trim(), BODY_MAX)
});

/** Every notice is signed by the team. */
const compose = ({ subject, body, severity = 'info', scope, noticeKind = null, noticeParams = null }) => ({
  ...fit({ subject, body }),
  severity,
  scope,
  senderAs: 'team',
  ...(noticeKind ? { noticeKind, noticeParams } : {})
});

/**
 * The notice posted when an event starts.
 *
 * Pinned: it reaches accounts made after it was posted and cannot be dismissed, which is what makes a
 * running event impossible to miss. It comes down again when the window closes, so nothing outlives it.
 *
 * @param {Object} event - The event row
 * @returns {Object} Composer fields for `Message.create`
 */
const startBroadcast = (event) => compose({
  subject: event.title,
  body: [event.banner_text, event.body].filter(Boolean).join('\n\n'),
  scope: 'pinned'
});

/**
 * The placement rows grouped by place, in the order the places first appear.
 *
 * Grouped rather than written one row at a time, because a per-row line would say "First place:" twice for a
 * tie and read as two results rather than one shared honor.
 *
 * @param {Array<Object>} placements - Placement rows, ordered by place then position
 * @returns {Array<{ place: number, rows: Array<Object> }>} One group per place held, gold first
 */
const byPlace = (placements) => {
  const groups = new Map();
  for (const row of placements) {
    if (!groups.has(row.place)) groups.set(row.place, []);
    groups.get(row.place).push(row);
  }
  return [...groups].map(([place, rows]) => ({ place, rows }));
};

/** One world as a notice names it. */
const worldPhrase = ({ world_name: world, author_name: author }, language) =>
  text(language, 'eventNotice.world', { world, author });

/** One place's whole line, with its worlds already joined. */
const placeLine = (place, worlds, language) => {
  switch (place) {
    case 1: return text(language, 'eventNotice.results.firstPlace', { worlds });
    case 2: return text(language, 'eventNotice.results.secondPlace', { worlds });
    case 3: return text(language, 'eventNotice.results.thirdPlace', { worlds });
    default: throw new Error(`No podium place ${place}`);
  }
};

/**
 * The podium as one line per place, with the worlds that share a place joined on that place's line.
 *
 * @param {Array<Object>} placements - Placement rows (`place`, `world_name`, `author_name`), ordered by place then position
 * @param {string} language - A catalog language
 * @returns {string[]} One line per place held, gold first
 */
const placeLines = (placements, language) => {
  const list = new Intl.ListFormat(language, { type: 'conjunction' });

  return byPlace(placements)
    .map(({ place, rows }) => placeLine(place, list.format(rows.map((row) => worldPhrase(row, language))), language));
};

/** The closing notice's text in one language. */
const renderClosed = ({ title }, language) => fit({
  subject: text(language, 'eventNotice.closed.subject', { title }),
  body: text(language, 'eventNotice.closed.body', { title })
});

/** The cancel notice's text in one language. */
const renderCanceled = ({ title }, language) => fit({
  subject: text(language, 'eventNotice.canceled.subject', { title }),
  body: text(language, 'eventNotice.canceled.body', { title })
});

/** The results notice's text in one language. */
const renderResults = ({ title, placements }, language) => fit({
  subject: text(language, 'eventNotice.results.subject', { title }),
  body: [
    text(language, 'eventNotice.results.lead', { title }),
    placeLines(placements, language).join('\n'),
    text(language, 'eventNotice.results.closing')
  ].join('\n\n')
});

/** A notice whose English is rendered now and whose kind and values are stored for every reader. */
const catalogNotice = (noticeKind, render, noticeParams) => compose({
  ...render(noticeParams, ENGLISH),
  scope: 'new',
  noticeKind,
  noticeParams
});

/**
 * The notice posted when a contest's window closes. Announcements post nothing here — their pin simply
 * comes down.
 *
 * @param {Object} event - The event row
 * @returns {Object} Composer fields for `Message.create`
 */
const endBroadcast = (event) => catalogNotice(EVENT_NOTICES.closed, renderClosed, { title: event.title });

/**
 * The notice posted when a started event is called off. Scope `new` rather than pinned: it is news, not
 * something to keep in front of people.
 *
 * @param {Object} event - The event row
 * @returns {Object} Composer fields for `Message.create`
 */
const cancelBroadcast = (event) => catalogNotice(EVENT_NOTICES.canceled, renderCanceled, { title: event.title });

/**
 * The notice posted when a contest's results are announced.
 *
 * The whole podium in one message rather than one per place, because it is one decision: a reader who
 * sees only gold has to guess whether the rest is coming. Built from the stored snapshots rather than
 * from the listings, so it reads as the archive does, also after a listing is taken down. Each author's account
 * ID goes with the name, so `AccountReferences` can keep the name in step with the Podium.
 *
 * @param {Object} event - The event row
 * @param {Array<Object>} placements - The stored placement rows, gold first
 * @returns {Object} Composer fields for `Message.create`
 */
const podiumBroadcast = (event, placements) => catalogNotice(EVENT_NOTICES.results, renderResults, {
  title: event.title,
  placements: placements.map(({ place, world_name: worldName, author_id: authorId, author_name: authorName }) =>
    ({ place, world_name: worldName, author_id: authorId, author_name: authorName }))
});

module.exports = {
  startBroadcast,
  endBroadcast,
  cancelBroadcast,
  podiumBroadcast,
  renderClosed,
  renderCanceled,
  renderResults,
  byPlace,
  EVENT_NOTICES,
  SUBJECT_MAX,
  BODY_MAX
};
