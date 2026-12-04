const ActiveInstall = require('../models/ActiveInstall');
const Feedback = require('../models/Feedback');
const HostedPause = require('../models/HostedPause');
const HostedProviderSpend = require('../models/HostedProviderSpend');
const HostedRefusal = require('../models/HostedRefusal');
const HostedUsageReport = require('../models/HostedUsageReport');
const Setting = require('../models/Setting');
const { HOSTED_AI, usageRetentionCutoff } = require('../config/hostedAi');
const { MEAN_DAYS } = require('../config/summary');
const { shiftDay, dayStart, daysEnding, meanOf } = require('./summaryPeriods');
const { dailyCallouts } = require('./summaryCallouts');
const { stateSections } = require('./summaryState');

/** The hosted AI figures that take a mean. */
const MEAN_FIELDS = ['calls', 'turns', 'accounts', 'costMicros', 'providerMicros', 'failed'];

/** Each day's active installs, null for a day before counting began. */
const installReader = (from, to) => {
  const days = ActiveInstall.daysSince(from, to);
  const first = ActiveInstall.firstDay();

  return (day) => (first && day >= first ? (days.get(day) || []).reduce((sum, row) => sum + row.count, 0) : null);
};

/** Whether the retention sweep can have deleted rows of a day, which leaves its sums unknown. */
const retentionReader = (now) => {
  const retentionDays = Setting.get(HOSTED_AI)?.retentionDays;
  if (!retentionDays) return () => false;
  const cutoff = usageRetentionCutoff(now, retentionDays);

  return (day) => dayStart(day) < cutoff;
};

/** The figures of each day from `from` to `to`, inclusive. A day with no rows is a real zero. */
const dayReader = (from, to, now) => {
  const since = dayStart(from);
  const before = dayStart(shiftDay(to, 1));
  const usage = new Map(HostedUsageReport.days(since, before).map((row) => [row.day, row]));
  const failures = HostedUsageReport.failureDays(since, before);
  const provider = new Map(HostedProviderSpend.between(from, to).map((row) => [row.day, row.provider_micros]));
  const refusals = HostedRefusal.days(from, to);
  const installs = installReader(from, to);
  const pastRetention = retentionReader(now);
  const bugsFiled = new Map(Feedback.bugsFiledDays(since, before).map((row) => [row.day, row]));

  const usageFigures = (day) => {
    if (pastRetention(day)) return { calls: null, turns: null, accounts: null, costMicros: null, failed: null, failures: null };
    const { calls = 0, turns = 0, accounts = 0, costMicros = 0 } = usage.get(day) || {};
    const causes = failures.filter((row) => row.day === day).map(({ failure, calls: count }) => ({ failure, calls: count }));

    return { calls, turns, accounts, costMicros, failed: causes.reduce((sum, row) => sum + row.calls, 0), failures: causes };
  };

  return (day) => ({
    day,
    activeInstalls: installs(day),
    hostedAi: { ...usageFigures(day), providerMicros: provider.get(day) ?? null },
    refusals: pastRetention(day) ? null : refusals.filter((row) => row.day === day).map(({ code, count, accounts }) => ({ code, count, accounts })),
    paused: Boolean(HostedPause.forDay(day)),
    bugsFiled: { bugs: bugsFiled.get(day)?.bugs ?? 0, crashes: bugsFiled.get(day)?.crashes ?? 0 }
  });
};

/**
 * The `daily` Summary: the end day, the same weekday one week before, and the mean of the 7 days that end on
 * the end day; then the state sections, read at the clock; and the Callouts on both.
 *
 * @param {string} endDay - 'YYYY-MM-DD', a past UTC day
 * @param {Date} now - The clock
 * @returns {{ callouts: Object[], end: Object, weekBefore: Object, mean: Object, patreon: Object|null,
 *   mail: Object|null, storage: Object|null, queues: Object }}
 */
const dailySections = (endDay, now) => {
  const weekBeforeDay = shiftDay(endDay, -7);
  const read = dayReader(weekBeforeDay, endDay, now);
  const end = read(endDay);
  const weekBefore = read(weekBeforeDay);
  const meanDays = daysEnding(endDay, MEAN_DAYS).map(read);
  const state = stateSections(now);

  return {
    callouts: dailyCallouts(end, weekBefore, state),
    end,
    weekBefore,
    mean: {
      from: meanDays[0].day,
      to: endDay,
      activeInstalls: meanOf(meanDays.map((figures) => figures.activeInstalls)),
      hostedAi: Object.fromEntries(MEAN_FIELDS.map((field) => [field, meanOf(meanDays.map((figures) => figures.hostedAi[field]))]))
    },
    ...state
  };
};

module.exports = { dailySections };
