const Feedback = require('../models/Feedback');
const { DAY_MS } = require('../config/time');
const { SUMMARY_KINDS, PERIOD_KINDS, BUG_GROUPS, ENDED_BUG_STATUSES, ENDED_BUG_DAYS } = require('../config/summary');
const { lastFullDay } = require('./summaryPeriods');
const { dailySections } = require('./summaryDaily');
const { weeklySections } = require('./summaryWeekly');

const bugEntry = (row) => ({
  number: row.number,
  title: row.title,
  body: row.body,
  category: row.category,
  status: row.status,
  clientVersion: row.client_version,
  platform: row.platform,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  replies: row.replies
});

/** Every open bug, and the bugs that ended in the 7 days up to the clock. A state section. */
const bugsSection = (now) => {
  const since = new Date(now.getTime() - ENDED_BUG_DAYS * DAY_MS).toISOString();
  const rows = Feedback.bugsByStatus({
    statuses: Object.values(BUG_GROUPS).flat(), recentStatuses: ENDED_BUG_STATUSES, updatedSince: since
  }).map(bugEntry);

  const open = Object.fromEntries(Object.entries(BUG_GROUPS)
    .map(([group, statuses]) => [group, rows.filter((bug) => statuses.includes(bug.status))]));

  return {
    readAt: now.toISOString(),
    open,
    ended: { estimate: true, since, bugs: rows.filter((bug) => ENDED_BUG_STATUSES.includes(bug.status)) }
  };
};

/** Each kind's Callouts and sections. */
const KINDS = {
  daily: dailySections,
  weekly: weeklySections,
  bugs: (_endDay, now) => ({ callouts: [], bugs: bugsSection(now) })
};

/**
 * Build one Summary. Reads the database and writes nothing.
 *
 * @param {string} kind - One of `SUMMARY_KINDS`
 * @param {Object} [options]
 * @param {string} [options.endDay] - The last full UTC day of a period kind, yesterday by default; `bugs` has no period
 * @param {Date} [options.now] - The clock
 * @returns {Object} The Summary, ready for `JSON.stringify`
 */
const buildSummary = (kind, { endDay = null, now = new Date() } = {}) => {
  if (!SUMMARY_KINDS.includes(kind)) throw new Error(`Unknown Summary kind: ${kind}`);

  const day = PERIOD_KINDS.includes(kind) ? endDay || lastFullDay(now) : null;
  const { callouts, ...sections } = KINDS[kind](day, now);

  return { kind, generatedAt: now.toISOString(), endDay: day, callouts, ...sections };
};

module.exports = { buildSummary };
