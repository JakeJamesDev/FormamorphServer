const { hourly } = require('./hourly');
const Event = require('../models/Event');
const Message = require('../models/Message');
const EventTransitions = require('../models/EventTransitions');
const { podiumBroadcast } = require('./eventBroadcasts');

/**
 * Announce a contest's results: post the notice and record it.
 *
 * It has no deadline to be due at, because somebody decides, so nothing sweeps for it.
 *
 * @param {Object} event - The event row, with the podium already stored
 * @param {Array<Object>} placements - The stored placement rows, gold first
 * @returns {Object|undefined} The updated event row
 */
const announceResults = (event, placements) => {
  const message = Message.create({
    ...podiumBroadcast(event, placements),
    senderId: event.created_by || null,
    recipientId: null
  });

  return Event.setMessageId(event.id, 'results_message_id', message.id);
};

/**
 * Run every start and end that is due.
 *
 * Called at boot, on an hourly timer, before the event read routes, and on create. The timer alone would leave a
 * stale banner after downtime, and reading the events is when the state matters.
 */
const sweepEvents = EventTransitions.sweep;

const startEventSweeper = () => hourly(sweepEvents);

module.exports = { sweepEvents, startEventSweeper, announceResults };
