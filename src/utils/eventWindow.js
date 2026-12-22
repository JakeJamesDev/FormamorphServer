const Event = require('../models/Event');

/** The rules a create and an edit share about an Event's window. Each returns `{ status, error }` or null. */

/**
 * Refuse a window that doesn't run forward.
 *
 * @param {Object} window - `{ startsAt, endsAt }`
 * @returns {{ status: number, error: string }|null} The refusal, or null
 */
const orderConflict = ({ startsAt, endsAt }) => (new Date(endsAt) <= new Date(startsAt)
  ? { status: 400, error: 'End must be after start' }
  : null);

/**
 * Refuse a Contest's window that overlaps another Contest's.
 *
 * Takes the whole window that will be stored, so extending a Contest into the next one is caught even
 * though its start never moved.
 *
 * @param {Object} window - `{ startsAt, endsAt }`
 * @param {string} type - The Event type the window belongs to
 * @param {string|null} [excludeId] - The Event being edited
 * @returns {{ status: number, error: string }|null} The refusal, or null
 */
const overlapConflict = ({ startsAt, endsAt }, type, excludeId = null) => {
  if (type !== 'contest') return null;

  const clash = Event.conflictingContest({ startsAt, endsAt, excludeId });
  return clash ? { status: 409, error: `That window overlaps the contest "${clash.title}"` } : null;
};

module.exports = { orderConflict, overlapConflict };
