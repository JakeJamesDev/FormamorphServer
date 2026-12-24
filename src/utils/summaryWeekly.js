const TierChange = require('../models/TierChange');
const SupporterTotal = require('../models/SupporterTotal');
const { utcDay } = require('../config/time');
const { WEEK_DAYS, HISTORY_WEEKS, SUMMARY_MONTHS } = require('../config/summary');
const { CHANGE_KINDS } = require('../config/tierHistory');
const { shiftDay, dayStart, recordedFromIn, weeksEnding, monthEnd, monthBefore } = require('./summaryPeriods');
const { netChanges } = require('./tierChanges');
const { trendSections } = require('./summaryTrends');
const { weeklyCallouts } = require('./summaryCallouts');
const { canceledSupportersOf, pendingCancelsOf } = require('./summaryCanceled');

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

/** Counts per kind and per kind and Tier pair, from `{ kind, tierBefore, tierAfter, count }` entries. */
const tally = (entries) => {
  const counts = Object.fromEntries(CHANGE_KINDS.map((kind) => [kind, 0]));
  const byPair = new Map();

  for (const { kind, tierBefore, tierAfter, count } of entries) {
    counts[kind] += count;
    const key = `${kind}:${tierBefore}:${tierAfter}`;
    const entry = byPair.get(key) || { kind, tierBefore, tierAfter, count: 0 };
    entry.count += count;
    byPair.set(key, entry);
  }

  const byTier = [...byPair.values()].sort((a, b) => CHANGE_KINDS.indexOf(a.kind) - CHANGE_KINDS.indexOf(b.kind)
    || String(a.tierBefore).localeCompare(String(b.tierBefore)) || String(a.tierAfter).localeCompare(String(b.tierAfter)));

  return { counts, byTier };
};

/** The week's net Tier changes per kind and per Tier, or null with no recorded day in it. */
const tierChangesOf = ({ from, to }, firstDay) => {
  const recordedFrom = recordedFromIn({ from, to }, firstDay);
  if (!recordedFrom) return null;

  const changes = netChanges(TierChange.between(dayStart(recordedFrom), dayStart(shiftDay(to, 1))));

  return { from, to, recordedFrom, ...tally(changes.map((change) => ({ ...change, count: 1 }))) };
};

/** A week of Day Close totals and its last supporter counts, or null with no closed day in it. */
const historyWeekOf = ({ from, to }) => {
  const { closedDays, changes } = SupporterTotal.closedBetween(from, to);
  if (!closedDays) return null;

  return { from, to, closedDays, ...tally(changes), supporters: SupporterTotal.lastCountsBetween(from, to) };
};

/**
 * Cancel requests per month: the end day's month through the end day, then each earlier month, newest first.
 * A month no history read covered is null.
 */
const cancelRequestMonths = (endDay) => Array.from({ length: SUMMARY_MONTHS }, (_, index) => {
  const month = monthBefore(endDay.slice(0, 7), index);
  const through = index === 0 ? endDay : monthEnd(month);
  return { month, through, cancelRequests: SupporterTotal.eventTotalsBetween(`${month}-01`, through)?.cancelRequests ?? null };
});

/**
 * The period sections of the `weekly` Summary: the 7 days that end on the end day against the 7 before.
 *
 * @param {string} endDay - 'YYYY-MM-DD', a past UTC day
 * @param {Date} now - The clock
 * @returns {{ callouts: Object[], tierChanges: { week: Object|null, weekBefore: Object|null },
 *   supporters: { week: Object|null, weekBefore: Object|null }, history: Array<Object|null>,
 *   pledgeEvents: { week: Object|null, weekBefore: Object|null, months: Object[] },
 *   activeInstalls: Object, builds: Object, funnel: Object, setupSteps: Object, hostedAi: Object, canceledSupporters: Object|null,
 *   pendingCancels: Object|null }}
 */
const weeklySections = (endDay, now) => {
  const weeks = weeksEnding(endDay, WEEK_DAYS);
  const firstDay = firstRecordedDay(now);
  const tierChanges = { week: tierChangesOf(weeks.week, firstDay), weekBefore: tierChangesOf(weeks.weekBefore, firstDay) };
  const history = Array.from({ length: HISTORY_WEEKS }, (_, index) =>
    historyWeekOf(weeksEnding(shiftDay(endDay, -WEEK_DAYS * (index + 2)), WEEK_DAYS).week));

  const pledgeEvents = {
    week: SupporterTotal.eventTotalsBetween(weeks.week.from, weeks.week.to),
    weekBefore: SupporterTotal.eventTotalsBetween(weeks.weekBefore.from, weeks.weekBefore.to)
  };

  return {
    callouts: weeklyCallouts(tierChanges, pledgeEvents),
    tierChanges,
    supporters: {
      week: SupporterTotal.lastCountsBetween(weeks.week.from, weeks.week.to),
      weekBefore: SupporterTotal.lastCountsBetween(weeks.weekBefore.from, weeks.weekBefore.to)
    },
    history,
    pledgeEvents: { ...pledgeEvents, months: cancelRequestMonths(endDay) },
    canceledSupporters: canceledSupportersOf(weeks.week, firstDay, now),
    pendingCancels: pendingCancelsOf(weeks.week, firstDay, now),
    ...trendSections(weeks, now)
  };
};

module.exports = { weeklySections };
