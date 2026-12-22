const db = require('../config/db');
const Event = require('./Event');
const Message = require('./Message');
const { startBroadcast, endBroadcast, cancelBroadcast, podiumBroadcast } = require('../utils/eventBroadcasts');
const { orderConflict, overlapConflict } = require('../utils/eventWindow');

/**
 * Event transitions: start, end, cancel and announce, and every edit. Each one is a single immediate
 * transaction that reads the Event again, takes the time once, checks the state, then writes. A failure
 * leaves nothing behind.
 */

const refuse = (status, error) => ({ refusal: { status, error } });

/** Post a Notice as the Event's creator, from the team, so staff can edit and recall it. */
const post = (event, fields) => Message.create({
  ...fields,
  senderId: event.created_by || null,
  recipientId: null
});

/** Post the pinned Notice and record it. */
const start = db.transaction((id, now) => {
  const event = Event.findById(id, now);
  if (!event || event.cancelled_at || event.start_message_id || event.state === 'scheduled') return false;

  const message = post(event, startBroadcast(event));
  Event.setMessageId(id, 'start_message_id', message.id);
  return true;
}).immediate;

/**
 * Take the pinned Notice down, and for a Contest post the closing Notice and record it.
 *
 * An Event whose start failed is left alone, so the next sweep does both in order.
 */
const end = db.transaction((id, now) => {
  const event = Event.findById(id, now);
  if (!event || event.state !== 'ended' || !event.start_message_id) return false;

  Message.recall(event.start_message_id);

  if (event.type === 'contest' && !event.end_message_id) {
    const message = post(event, endBroadcast(event));
    Event.setMessageId(id, 'end_message_id', message.id);
  }
  return true;
}).immediate;

/**
 * Call an Event off and release its Entries.
 *
 * An Event with no start Notice posts nothing, because nobody was told about it. The cancel Notice is
 * recorded as the closing Notice.
 *
 * @param {string} id - Event ID
 * @returns {{ event: Object, changed: boolean }|{ refusal: { status: number, error: string } }}
 *   `changed` is false for an Event that was already canceled
 */
const cancel = db.transaction((id) => {
  const now = new Date().toISOString();
  const event = Event.findById(id, now);

  if (!event) return refuse(404, 'Event not found');

  // Checked first, so a second cancel succeeds whatever has happened since.
  if (event.cancelled_at) {
    Event.clearEntries(id);
    return { event, changed: false };
  }

  if (event.results_announced_at) {
    return refuse(409, 'That contest has already announced its results, so it cannot be canceled');
  }
  if (event.type !== 'contest' && event.state === 'ended') {
    return refuse(409, 'That announcement has already ended, so it cannot be canceled');
  }

  Event.cancel(id, now);
  if (event.start_message_id) {
    Message.recall(event.start_message_id);
    const message = post(event, cancelBroadcast(event));
    Event.setMessageId(id, 'end_message_id', message.id);
  }
  Event.clearEntries(id);

  return { event: Event.findById(id, now), changed: true };
}).immediate;

/**
 * Store a Contest's Podium, stamp it Decided and post the results Notice.
 *
 * A Contest that no sweep has reached gets its owed start and end first, so the Notices read in order.
 *
 * @param {string} id - Event ID
 * @param {Function} checkPodium - Takes the Event; returns `{ placements }` or `{ refusal }`
 * @returns {{ event: Object, placements: Array<Object> }|{ refusal: { status: number, error: string } }}
 */
const announce = db.transaction((id, checkPodium) => {
  const now = new Date().toISOString();
  const event = Event.findById(id, now);

  if (!event) return refuse(404, 'Event not found');
  if (event.type !== 'contest') return refuse(400, 'Only a contest has results');
  if (event.results_announced_at) return refuse(409, 'That contest has already announced its results');
  if (event.cancelled_at) return refuse(409, 'That contest was canceled, so it has no results to announce');
  if (event.state !== 'ended') {
    return refuse(409, 'That contest has not ended yet, so its results cannot be announced');
  }

  const podium = checkPodium(event);
  if (podium.refusal) return podium;

  start(id, now);
  end(id, now);

  // Stored before the Notice, because the Notice is written from the stored rows.
  const placements = Event.setPlacements(id, podium.placements);
  const stamped = Event.announceResults(id, now);
  const message = post(stamped, podiumBroadcast(stamped, placements));

  return { event: Event.setMessageId(id, 'results_message_id', message.id), placements };
}).immediate;

const minuteOf = (instant) => Math.floor(new Date(instant).getTime() / 60000);

/**
 * What an edit would store, or why it is refused.
 *
 * @param {string} id - Event ID
 * @param {Object} fields - The normalized patch, as `Event.update` takes it, plus an optional `type`
 * @param {string} now - The instant to check against
 * @returns {{ event: Object, changes: Object }|{ refusal: { status: number, error: string } }}
 *   `event` is the row before the edit
 */
const planEdit = (id, fields, now) => {
  const event = Event.findById(id, now);

  if (!event) return refuse(404, 'Event not found');
  if (event.cancelled_at) return refuse(409, 'A canceled event cannot be changed');
  // The type decides which rules apply and what a client shows. A new Event is the answer.
  if (fields.type && fields.type !== event.type) return refuse(400, 'An event type cannot be changed');

  const started = event.state !== 'scheduled';
  if (started && fields.startsAt && fields.startsAt !== event.starts_at) {
    return refuse(400, 'A started event cannot have its start moved');
  }

  // The form's field has no seconds, so an end in the stored minute is the stored end sent back.
  const endMoved = Boolean(fields.endsAt) && minuteOf(fields.endsAt) !== minuteOf(event.ends_at);
  if (endMoved && event.state === 'ended') return refuse(400, 'An ended event cannot have its end moved');

  const window = {
    startsAt: fields.startsAt || event.starts_at,
    endsAt: endMoved ? fields.endsAt : event.ends_at
  };
  const misordered = orderConflict(window);
  if (misordered) return { refusal: misordered };

  // A past end closes a started Event now, so no Entry is dated after it.
  if (endMoved && started && new Date(window.endsAt) <= new Date(now)) window.endsAt = now;

  const overlap = overlapConflict(window, event.type, id);
  if (overlap) return { refusal: overlap };

  return { event, changes: fields.endsAt ? { ...fields, endsAt: window.endsAt } : fields };
};

/**
 * Whether an edit would be accepted right now, for a caller with a Poster to save before the edit.
 *
 * @param {string} id - Event ID
 * @param {Object} fields - As `edit` takes them
 * @returns {{ status: number, error: string }|null} The refusal, or null
 */
const checkEdit = (id, fields) => planEdit(id, fields, new Date().toISOString()).refusal ?? null;

/**
 * Check an edit again and store it. It posts, recalls and re-sends nothing: an end moved to now is closed
 * by the next sweep, and a sent Notice is corrected through the message edit route.
 *
 * @param {string} id - Event ID
 * @param {Object} fields - The normalized patch, as `Event.update` takes it, plus an optional `type`
 * @returns {{ event: Object, replacedPoster: string|null }|{ refusal: { status: number, error: string } }}
 *   `replacedPoster` is the file this write stopped using
 */
const edit = db.transaction((id, fields) => {
  const { event, changes, refusal } = planEdit(id, fields, new Date().toISOString());
  if (refusal) return { refusal };

  return {
    event: Event.update(id, changes),
    replacedPoster: fields.posterImage === undefined ? null : event.poster_image
  };
}).immediate;

/**
 * Run every start and end whose moment has passed. Starts run first, so an Event whose whole window
 * passed while the server was down still starts and then ends.
 *
 * Never throws: it runs on a timer and in front of requests about something else.
 *
 * @param {string} [now] - The instant to compare deadlines against, for tests
 * @returns {Promise<{started: number, ended: number}>} How many Events each transition moved
 */
const sweep = async (now = undefined) => {
  const moved = { started: 0, ended: 0 };

  try {
    for (const { id } of Event.dueToStart(now)) {
      try {
        if (start(id, now)) moved.started += 1;
      } catch (error) {
        console.error(`Failed to start event ${id}:`, error);
      }
    }

    for (const { id } of Event.dueToEnd(now)) {
      try {
        if (end(id, now)) moved.ended += 1;
      } catch (error) {
        console.error(`Failed to end event ${id}:`, error);
      }
    }
  } catch (error) {
    console.error('Event sweep failed:', error);
  }

  return moved;
};

module.exports = { sweep, cancel, announce, checkEdit, edit };
