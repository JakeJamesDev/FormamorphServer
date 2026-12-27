const { hourly } = require('./hourly');
const World = require('../models/World');
const AuditLog = require('../models/AuditLog');
const SupporterOnlyWindow = require('../models/SupporterOnlyWindow');

/**
 * End every Supporter-only window whose end date has passed, and write its audit entries.
 *
 * Access is already exact without this, because the read-time helper checks the date. A missed tick only
 * keeps the listing's pin, and keeps it out of Hidden Gems. A second run finds nothing due.
 *
 * Never throws: it runs on a timer nobody watches.
 *
 * @param {number} [now] - Epoch milliseconds, for tests
 * @returns {Promise<number>} How many listings it finished
 */
const sweepSupporterExpiry = async (now = Date.now()) => {
  let finished = 0;

  try {
    for (const world of World.dueSupporterExpiries(now)) {
      try {
        // The list is old by now: an earlier cleanup waited, and staff may have acted on this one.
        const ended = SupporterOnlyWindow.end(world.id, { now });
        if (!ended) continue;

        // Before the cleanup, so the entries exist whatever happens to the copies.
        for (const entry of ended.entries) AuditLog.tryRecord(entry);
        await SupporterOnlyWindow.clearCachedCopies(world.id);
        finished += 1;
      } catch (error) {
        console.error(`Failed to finish the Supporter-only window of ${world.id}:`, error);
      }
    }
  } catch (error) {
    console.error('Supporter expiry sweep failed:', error);
  }

  return finished;
};

const startSupporterExpirySweeper = () => hourly(sweepSupporterExpiry);

module.exports = { sweepSupporterExpiry, startSupporterExpirySweeper };
