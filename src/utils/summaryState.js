/** The state sections of the `daily` Summary: the server as it is at the clock. They ignore the end day. */

const PatreonLink = require('../models/PatreonLink');
const PendingUpdate = require('../models/PendingUpdate');
const Report = require('../models/Report');
const Setting = require('../models/Setting');
const World = require('../models/World');
const { patreonConfigured } = require('../config/patreon');
const { PATREON_RECONCILE_FAILURES } = require('../config/settings');
const { DAY_MS } = require('../config/time');
const { mailRates } = require('./mailHealth');
const { storedDisks } = require('./storageCheck');

/** The reconcile's failures in a row, and how long the oldest tiered link has gone unconfirmed. Null without Patreon. */
const patreonSection = (now) => {
  if (!patreonConfigured()) return null;
  const oldest = PatreonLink.oldestTieredCheck();

  return {
    readAt: now.toISOString(),
    reconcileFailures: Setting.get(PATREON_RECONCILE_FAILURES) || 0,
    // Floored to a tenth of a day, so no exact check time leaves the server and no age rounds up past a limit.
    oldestUnconfirmedDays: oldest ? Math.floor(((now.getTime() - Date.parse(oldest)) / DAY_MS) * 10) / 10 : null
  };
};

const mailSection = (now) => {
  const rates = mailRates(now);
  return rates && { readAt: now.toISOString(), ...rates };
};

/** As the last storage check stored it, so `readAt` is that check's time. */
const storageSection = (now) => {
  const stored = storedDisks(now);
  return stored && { readAt: stored.measuredAt, disks: stored.disks };
};

const queuesSection = (now) => ({
  readAt: now.toISOString(),
  reportTargets: Report.openGroupCount(),
  pendingListings: World.reviewQueueCount(),
  pendingUpdates: PendingUpdate.count()
});

/**
 * @param {Date} now - The clock
 * @returns {{ patreon: Object|null, mail: Object|null, storage: Object|null, queues: Object }}
 */
const stateSections = (now) => ({
  patreon: patreonSection(now),
  mail: mailSection(now),
  storage: storageSection(now),
  queues: queuesSection(now)
});

module.exports = { stateSections };
