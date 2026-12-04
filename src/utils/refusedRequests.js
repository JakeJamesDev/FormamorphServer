const RefusedRequest = require('../models/RefusedRequest');
const Setting = require('../models/Setting');
const { isHostedAiPath } = require('../config/hostedAi');
const {
  REFUSED_STATUSES, REFUSED_REQUEST_FLUSH_MS, REFUSED_REQUESTS_SINCE
} = require('../config/refusedRequests');
const { utcDay } = require('../config/time');
const { clientAddress } = require('./clientAddress');
const { networkHash } = require('./recordSignal');
const { noteRefusal, sweepRefusalAlert } = require('./refusalAlert');

/** Counts not yet written, keyed by day and network hash. */
let pending = new Map();

const count = (hash, status) => {
  const day = utcDay(new Date());
  const key = `${day}\n${hash}`;
  let row = pending.get(key);
  if (!row) {
    row = { day, networkHash: hash, ...Object.fromEntries(Object.values(REFUSED_STATUSES).map((figure) => [figure, 0])) };
    pending.set(key, row);
  }
  row[REFUSED_STATUSES[status]] += 1;
};

/** Middleware: counts the response once it is sent. Formamorph AI keeps its own Refusal totals. */
const countRefusedRequests = (req, res, next) => {
  if (!isHostedAiPath(req.path)) {
    res.on('finish', () => {
      if (!REFUSED_STATUSES[res.statusCode]) return;
      const address = clientAddress(req);
      if (!address) return;
      const hash = networkHash(address);
      count(hash, res.statusCode);
      noteRefusal(hash);
    });
  }
  next();
};

/** Write the pending counts and sweep the alert's idle networks. Never throws; a failed write is logged and dropped. */
const flushRefusedRequests = () => {
  sweepRefusalAlert();
  const rows = [...pending.values()];
  pending = new Map();
  if (!rows.length) return;

  try {
    RefusedRequest.add(rows);
  } catch (error) {
    console.error(`Refused-request counts dropped (${rows.length} rows):`, error.message);
  }
};

/**
 * Record the first counting day when absent, then flush every minute.
 *
 * @param {Date} [now]
 * @returns {NodeJS.Timeout} The timer, unref'd
 */
const startRefusedRequestCounter = (now = new Date()) => {
  try {
    if (RefusedRequest.countedSince() === null) Setting.set(REFUSED_REQUESTS_SINCE, utcDay(now));
  } catch (error) {
    console.error('Could not record the first refused-request counting day:', error.message);
  }

  return setInterval(flushRefusedRequests, REFUSED_REQUEST_FLUSH_MS).unref();
};

module.exports = { countRefusedRequests, flushRefusedRequests, startRefusedRequestCounter };
