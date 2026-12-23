const { MICROS_PER_DOLLAR } = require('./hostedAi');

/** The Summary kinds the builder and `npm run summary` take. Opens no database, so the script checks its flags first. */
const SUMMARY_KINDS = ['daily', 'weekly', 'bugs'];

/** The kinds with an end day, which `--until` sets. */
const PERIOD_KINDS = ['daily', 'weekly'];

/** The days, ending on the end day, behind a `daily` mean. */
const MEAN_DAYS = 7;

/** The days in each week a `weekly` Summary compares. */
const WEEK_DAYS = 7;

/** The most calendar months of active installs in a `weekly` Summary. */
const SUMMARY_MONTHS = 12;

/** The weeks of Day Close totals a `weekly` Summary lists before its two weeks. */
const HISTORY_WEEKS = 12;

/** The days of use before a cancel that its entry covers, and before the week's end for the baseline. */
const USE_DAYS = 14;

/** Tenure ranges, each up to its months, exclusive; a longer tenure is `over_12_months`. Wide on purpose: a date could name a supporter. */
const TENURE_RANGES = [
  { range: 'under_1_month', months: 1 },
  { range: '1_to_3_months', months: 3 },
  { range: '3_to_12_months', months: 12 }
];

/** Each Callout's limit and the fewest events behind it. Starting values; tune them here. */
const CALLOUT_LIMITS = {
  installsDrop: { limit: 0.2, minInstalls: 100 },
  spendNearCeiling: { limit: 0.8 },
  spendGap: { limit: 0.1, minRecordedMicros: MICROS_PER_DOLLAR },
  failureRate: { limit: 0.05, minCalls: 50 },
  refusalsRise: { multiple: 2, minRefusals: 20 },
  pledgeUnconfirmedNear: { limitDays: 3 },
  crashReports: { limit: 2 },
  cancellationsRise: { multiple: 2, minCancellations: 3 },
  cancelRequestsRise: { multiple: 2, minEvents: 3 },
  declinedChargesRise: { multiple: 2, minEvents: 3 },
  // Above one client that polls a refused route all day, about 1,730.
  refusedRequestsHigh: { limit: 2000 }
};

/** Each open bug status, by who the bug waits on. */
const BUG_GROUPS = {
  waitsOnUs: ['open', 'confirmed'],
  waitsOnReporter: ['need_info'],
  waitsOnRelease: ['pending_release']
};

/** Feedback keeps no time for a status change, so an ended bug counts as ended when it was last updated. */
const ENDED_BUG_STATUSES = ['resolved', 'wontfix', 'duplicate'];
const ENDED_BUG_DAYS = 7;

module.exports = {
  SUMMARY_KINDS, PERIOD_KINDS, MEAN_DAYS, WEEK_DAYS, SUMMARY_MONTHS, HISTORY_WEEKS, USE_DAYS, TENURE_RANGES, CALLOUT_LIMITS, BUG_GROUPS,
  ENDED_BUG_STATUSES, ENDED_BUG_DAYS
};
