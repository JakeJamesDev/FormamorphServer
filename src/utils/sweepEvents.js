const { hourly } = require('./hourly');
const EventTransitions = require('../models/EventTransitions');

/**
 * Run every start and end that is due.
 *
 * Called at boot, on an hourly timer, before the event read routes, and on create. The timer alone would leave a
 * stale banner after downtime, and reading the events is when the state matters.
 */
const sweepEvents = EventTransitions.sweep;

const startEventSweeper = () => hourly(sweepEvents);

module.exports = { sweepEvents, startEventSweeper };
