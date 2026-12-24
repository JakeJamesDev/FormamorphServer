/** The trend sections of the `weekly` Summary: active installs, Builds, the offer funnel, the setup steps, and Formamorph AI per Tier. */

const ActiveInstall = require('../models/ActiveInstall');
const FunnelTotal = require('../models/FunnelTotal');
const HostedUsageReport = require('../models/HostedUsageReport');
const { TIER_KEYS } = require('../config/hostedAi');
const { FUNNEL_STEP_PARTS, SETUP_STEP_PARTS } = require('../config/funnel');
const { SUMMARY_MONTHS } = require('../config/summary');
const { shiftDay, dayStart, daysIn, recordedFromIn, monthEnd, meanOf } = require('./summaryPeriods');
const { buildDayReader, installReader, retentionReader } = require('./summaryReaders');

const sumCounts = (rows) => rows.reduce((sum, row) => sum + row.count, 0);

/** Each day's active installs and their mean over the measured days. */
const installWeek = (range, read) => {
  const rows = daysIn(range).map((day) => ({ day, activeInstalls: read(day) }));

  return { ...range, days: rows, meanDaily: meanOf(rows.map((row) => row.activeInstalls)) };
};

/**
 * The end day's month and every stored earlier month, newest first. The end day's month counts up to the end
 * day only, and is null before counting began or when it closed with days after the end day.
 */
const monthRows = (endDay) => {
  const current = endDay.slice(0, 7);
  const first = ActiveInstall.firstDay();
  const earlier = [...ActiveInstall.months()]
    .filter(([month]) => month < current)
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([month, breakdown]) => ({ month, through: monthEnd(month), activeInstalls: sumCounts(breakdown) }));

  return [
    { month: current, through: endDay, activeInstalls: first && first <= endDay ? ActiveInstall.monthThrough(endDay) : null },
    ...earlier
  ].slice(0, SUMMARY_MONTHS);
};

/** Mean daily active installs per platform and version over the measured days, or null with none. */
const buildWeek = (range, read) => {
  const measured = daysIn(range).map(read).filter((rows) => rows !== null);
  if (!measured.length) return null;

  const builds = new Map();
  for (const { platform, version, count } of measured.flat()) {
    const key = `${platform} ${version}`;
    const entry = builds.get(key) || { platform, version, total: 0 };
    entry.total += count;
    builds.set(key, entry);
  }

  return [...builds.values()]
    .map(({ platform, version, total }) => ({ platform, version, meanDaily: total / measured.length }))
    .sort((a, b) => b.meanDaily - a.meanDaily || a.platform.localeCompare(b.platform) || a.version.localeCompare(b.version));
};

/** Reads a week's count for each of these steps, or null for a week before the first stored day of any of them. */
const stepWeek = (parts) => {
  const firstDay = FunnelTotal.firstDay(parts.map(({ name }) => name));

  return ({ from, to }) => {
    const recordedFrom = recordedFromIn({ from, to }, firstDay);
    if (!recordedFrom) return null;

    const counts = FunnelTotal.sumsBetween(recordedFrom, to);

    return {
      from, to, recordedFrom,
      steps: parts.map(({ name, source, step }) => ({ source, step, count: counts.get(name) || 0 }))
    };
  };
};

/** Spend, turns, and active accounts per Tier, or null when the retention sweep can have deleted rows of the week. */
const usageWeek = ({ from, to }, pastRetention) => {
  if (pastRetention(from)) return null;
  const usage = new Map(HostedUsageReport.tiers(dayStart(from), dayStart(shiftDay(to, 1))).map((row) => [row.tier, row]));

  return {
    from, to,
    tiers: TIER_KEYS.map((tier) => ({
      tier,
      costMicros: usage.get(tier)?.costMicros || 0,
      turns: usage.get(tier)?.turns || 0,
      accounts: usage.get(tier)?.active || 0
    }))
  };
};

/**
 * @param {{ week: Object, weekBefore: Object }} weeks - Each `{ from, to }`
 * @param {Date} now - The clock
 * @returns {{ activeInstalls: Object, builds: Object, funnel: Object, setupSteps: Object, hostedAi: Object }}
 */
const trendSections = ({ week, weekBefore }, now) => {
  const installs = installReader(weekBefore.from, week.to);
  const builds = buildDayReader(weekBefore.from, week.to);
  const pastRetention = retentionReader(now);
  const both = (read) => ({ week: read(week), weekBefore: read(weekBefore) });

  return {
    activeInstalls: { ...both((range) => installWeek(range, installs)), months: monthRows(week.to) },
    builds: both((range) => buildWeek(range, builds)),
    funnel: both(stepWeek(FUNNEL_STEP_PARTS)),
    setupSteps: both(stepWeek(SETUP_STEP_PARTS)),
    hostedAi: both((range) => usageWeek(range, pastRetention))
  };
};

module.exports = { trendSections };
