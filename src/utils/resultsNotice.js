const { renderResults, EVENT_NOTICES } = require('./eventBroadcasts');
const { ENGLISH } = require('./serverText');

/**
 * Author names in sent results Notices.
 *
 * A Notice with stored values is found by the account IDs in them. A Notice that staff edited is plain text. It is
 * found through the account's Places, and only the exact phrase of each Place changes in it.
 *
 * Every function takes its connection, because a schema step runs before the models can open one. None marks a
 * Notice as edited or touches who read it.
 */

const NAME_CHAR = '[\\p{L}\\p{M}\\p{N}_]';
/** Where a whole name starts and ends, read from the characters around it: a flagged name can hold any character. */
const NAME_START = `(?<!${NAME_CHAR}-?)`;
const NAME_END = `(?!-?${NAME_CHAR})`;

/** A pattern for any of the texts. The longest is tried first, so a text never matches the start of a longer one. */
const anyOf = (texts) => [...texts]
  .sort((a, b) => b.length - a.length)
  .map((text) => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'))
  .join('|');

/** How the English results Notice names a Place. Fixed here: a text that was sent doesn't follow the catalog. */
const phrase = (world, author) => `${world} by ${author}`;

/** The text with each `Listing by author` phrase of the given Places under the new name. */
const renameInPhrases = (text, podium, places, name) => {
  const changing = new Set(places.map((place) => phrase(place.world_name, place.author_name)));
  const [worlds, authors] = ['world_name', 'author_name'].map((column) => anyOf(podium.map((place) => place[column])));
  const phrases = new RegExp(`${phrase(`(${worlds})`, `(?:${authors})`)}${NAME_END}`, 'gu');
  return text.replace(phrases, (found, world) => (changing.has(found) ? phrase(world, name) : found));
};

/** Whether the whole name stands in the text, apart from where it is part of one of the longer texts. */
const holdsName = (text, name, longer) => {
  const texts = longer.filter((other) => other.length > name.length && other.includes(name));
  return [...text.matchAll(new RegExp(`${NAME_START}(?:${anyOf([name, ...texts])})${NAME_END}`, 'gu'))]
    .some(([found]) => found === name);
};

/** Change one Contest's plain-text results Notice. Returns 1 when that changed it, or 0. */
const changePlainText = (database, eventId, places, { name, oldNames }) => {
  const notice = database.prepare(`
    SELECT m.id, m.subject, m.body FROM events e JOIN messages m ON m.id = e.results_message_id
    WHERE e.id = ? AND m.notice_kind IS NULL
  `).get(eventId);
  if (!notice) return 0;

  const podium = database.prepare('SELECT world_name, author_name FROM event_placements WHERE event_id = ?').all(eventId);
  const [subject, body] = [notice.subject, notice.body].map((text) => renameInPhrases(text, podium, places, name));

  const gone = new Set([...places.map((place) => place.author_name), ...oldNames]);
  gone.delete(name);
  const known = [name, ...podium.flatMap((place) => [place.author_name, place.world_name])];
  if ([...gone].some((old) => [subject, body].some((text) => holdsName(text, old, known)))) {
    console.warn(`Results Notice ${notice.id} of Event ${eventId} can still hold an account's old name.`);
  }

  if (subject === notice.subject && body === notice.body) return 0;
  return database.prepare('UPDATE messages SET subject = ?, body = ? WHERE id = ?').run(subject, body, notice.id).changes;
};

/**
 * Change the author of some Places in the plain-text results Notices of their Contests. Call it before the
 * Places change.
 *
 * Logs each Notice that still holds an old name, without the name.
 *
 * @param {Object} database - The connection
 * @param {Array<Object>} places - The Places whose author changes, as stored
 * @param {Object} options
 *   `name` — the new name
 *   `oldNames` — names to look for afterwards, besides the ones on the Places
 * @returns {number} How many Notices changed
 */
const changePlainTexts = (database, places, { name, oldNames = [] }) => {
  let changed = 0;
  for (const eventId of new Set(places.map((place) => place.event_id))) {
    changed += changePlainText(database, eventId, places.filter((place) => place.event_id === eventId), { name, oldNames });
  }
  return changed;
};

/** Store a Notice's values, and its English text to match. */
const storeValues = (database, id, params) => {
  const { subject, body } = renderResults(params, ENGLISH);
  return database.prepare('UPDATE messages SET subject = ?, body = ?, notice_params = ? WHERE id = ?')
    .run(subject, body, JSON.stringify(params), id).changes;
};

/** Every results Notice with stored values, as `{ id, params }`. */
const noticesWithValues = (database) => database
  .prepare('SELECT id, notice_params FROM messages WHERE notice_kind = ?').all(EVENT_NOTICES.results)
  .map(({ id, notice_params: params }) => ({ id, params: JSON.parse(params) }));

/**
 * Show another account in place of this one in every results Notice, or the same one under its new name. Call it
 * before the account's Places change: a plain text holds the names that they hold.
 *
 * @param {Object} database - The connection
 * @param {{ id: string, username: string }} from - The account as it was
 * @param {{ id: string, username: string }} to - The account to show
 * @returns {number} How many Notices changed
 */
const changeAuthor = (database, from, to) => {
  let changed = 0;

  for (const { id, params } of noticesWithValues(database)) {
    if (!params.placements.some((entry) => entry.author_id === from.id)) continue;
    const placements = params.placements.map((entry) =>
      (entry.author_id === from.id ? { ...entry, author_id: to.id, author_name: to.username } : entry));
    changed += storeValues(database, id, { ...params, placements });
  }

  const places = database.prepare('SELECT event_id, world_name, author_name FROM event_placements WHERE author_id = ?').all(from.id);
  return changed + changePlainTexts(database, places, { name: to.username, oldNames: [from.username] });
};

module.exports = { changeAuthor, changePlainTexts, storeValues, noticesWithValues, holdsName };
