/** The Summary kinds the builder and `npm run summary` take. Opens no database, so the script checks its flags first. */
const SUMMARY_KINDS = ['bugs'];

/** Each open bug status, by who the bug waits on. */
const BUG_GROUPS = {
  waitsOnUs: ['open', 'confirmed'],
  waitsOnReporter: ['need_info'],
  waitsOnRelease: ['pending_release']
};

/** Feedback keeps no time for a status change, so an ended bug counts as ended when it was last updated. */
const ENDED_BUG_STATUSES = ['resolved', 'wontfix', 'duplicate'];
const ENDED_BUG_DAYS = 7;

module.exports = { SUMMARY_KINDS, BUG_GROUPS, ENDED_BUG_STATUSES, ENDED_BUG_DAYS };
