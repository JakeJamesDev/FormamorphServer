/**
 * Refused-request counts: per network hash and UTC day, one figure per refusing status.
 */

/** The statuses that count, and the figure each adds to. */
const REFUSED_STATUSES = Object.freeze({ 401: 'unauthorized', 403: 'forbidden', 404: 'notFound', 429: 'tooMany' });

/** How many past days of rows are kept. A row holds a whole day and goes a day after its last one, so 28 keeps every count under the policy's 30 days. */
const REFUSED_REQUEST_RETENTION_DAYS = 28;

/** How often the in-memory counts are written. */
const REFUSED_REQUEST_FLUSH_MS = 60 * 1000;

/** How many networks the daily Summary lists. */
const REFUSED_REQUEST_TOP = 5;

/** Internal: the first UTC day the counter ran, written once. */
const REFUSED_REQUESTS_SINCE = 'refused_requests_since';

module.exports = {
  REFUSED_STATUSES,
  REFUSED_REQUEST_RETENTION_DAYS,
  REFUSED_REQUEST_FLUSH_MS,
  REFUSED_REQUEST_TOP,
  REFUSED_REQUESTS_SINCE
};
