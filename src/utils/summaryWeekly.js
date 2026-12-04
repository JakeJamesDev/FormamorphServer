const TierChange = require('../models/TierChange');
const { utcDay } = require('../config/time');
const { WEEK_DAYS } = require('../config/summary');
const { CHANGE_KINDS } = require('../config/tierHistory');
const { shiftDay, dayStart, recordedFromIn, weeksEnding } = require('./summaryPeriods');
const { netChanges } = require('./tierChanges');
const { trendSections } = require('./summaryTrends');
const { weeklyCallouts } = require('./summaryCallouts');

/**
 * The first day whose Tier changes are all on record: the first full UTC day after recording was turned on,
 * and no day the retention sweep can have touched. Null while recording is off.
 */
const firstRecordedDay = (now) => {
  const since = TierChange.recordingSince();
  if (!since) return null;

  const cutoff = TierChange.cutoff(now);
  const cutoffDay = utcDay(new Date(cutoff));
  const kept = dayStart(cutoffDay) < cutoff ? shiftDay(cutoffDay, 1) : cutoffDay;
  const turnedOn = shiftDay(utcDay(new Date(since)), 1);

  return kept > turnedOn ? kept : turnedOn;
};

/** The week's net Tier changes per kind and per Tier, or null with no recorded day in it. */
const tierChangesOf = ({ from, to }, firstDay) => {
  const recordedFrom = recordedFromIn({ from, to }, firstDay);
  if (!recordedFrom) return null;

  const changes = netChanges(TierChange.between(dayStart(recordedFrom), dayStart(shiftDay(to, 1))));
  const counts = Object.fromEntries(CHANGE_KINDS.map((kind) => [kind, 0]));
  const byPair = new Map();

  for (const { kind, tierBefore, tierAfter } of changes) {
    counts[kind] += 1;
    const key = `${kind}:${tierBefore}:${tierAfter}`;
    const entry = byPair.get(key) || { kind, tierBefore, tierAfter, count: 0 };
    entry.count += 1;
    byPair.set(key, entry);
  }

  const byTier = [...byPair.values()].sort((a, b) => CHANGE_KINDS.indexOf(a.kind) - CHANGE_KINDS.indexOf(b.kind)
    || String(a.tierBefore).localeCompare(String(b.tierBefore)) || String(a.tierAfter).localeCompare(String(b.tierAfter)));

  return { from, to, recordedFrom, counts, byTier };
};

/**
 * The period sections of the `weekly` Summary: the 7 days that end on the end day against the 7 before.
 *
 * @param {string} endDay - 'YYYY-MM-DD', a past UTC day
 * @param {Date} now - The clock
 * @returns {{ callouts: Object[], tierChanges: { week: Object|null, weekBefore: Object|null },
 *   activeInstalls: Object, builds: Object, funnel: Object, hostedAi: Object }}
 */
const weeklySections = (endDay, now) => {
  const weeks = weeksEnding(endDay, WEEK_DAYS);
  const firstDay = firstRecordedDay(now);
  const tierChanges = { week: tierChangesOf(weeks.week, firstDay), weekBefore: tierChangesOf(weeks.weekBefore, firstDay) };

  return {
    callouts: weeklyCallouts(tierChanges),
    tierChanges,
    ...trendSections(weeks, now)
  };
};

module.exports = { weeklySections };
