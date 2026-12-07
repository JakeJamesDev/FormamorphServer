const Feedback = require('../models/Feedback');
const HostedPause = require('../models/HostedPause');
const HostedProviderSpend = require('../models/HostedProviderSpend');
const HostedRefusal = require('../models/HostedRefusal');
const HostedUsageReport = require('../models/HostedUsageReport');
const RefusedRequest = require('../models/RefusedRequest');
const SupporterTotal = require('../models/SupporterTotal');
const { TIER_KEYS } = require('../config/patreon');
const { REFUSED_REQUEST_TOP } = require('../config/refusedRequests');
const { MEAN_DAYS } = require('../config/summary');
const { shiftDay, dayStart, daysEnding, meanOf } = require('./summaryPeriods');
const { dailyCallouts } = require('./summaryCallouts');
const { stateSections } = require('./summaryState');
const { installReader, retentionReader } = require('./summaryReaders');

/** The hosted AI figures that take a mean. */
const MEAN_FIELDS = ['calls', 'turns', 'accounts', 'costMicros', 'providerMicros', 'failed'];

/** The figures of each day from `from` to `to`, inclusive. A day with no rows is a real zero. */
const dayReader = (from, to, now) => {
  const since = dayStart(from);
  const before = dayStart(shiftDay(to, 1));
  const usage = new Map(HostedUsageReport.days(since, before).map((row) => [row.day, row]));
  const failures = HostedUsageReport.failureDays(since, before);
  const provider = new Map(HostedProviderSpend.between(from, to).map((row) => [row.day, row.provider_micros]));
  const refusals = HostedRefusal.days(from, to);
  const windowRefusals = HostedRefusal.windowDays(from, to);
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
    windowRefusals: pastRetention(day) ? null : windowRefusals.filter((row) => row.day === day)
      .map(({ promptType, count, accounts }) => ({ promptType, count, accounts })),
    paused: Boolean(HostedPause.forDay(day)),
    bugsFiled: { bugs: bugsFiled.get(day)?.bugs ?? 0, crashes: bugsFiled.get(day)?.crashes ?? 0 }
  });
};

/** The day's highest per-network refused-request totals; null before counting began or past retention. */
const refusedRequests = (day, now) => {
  const since = RefusedRequest.countedSince();
  if (!since || day < since || day < RefusedRequest.cutoffDay(now)) return null;

  return RefusedRequest.top(day, REFUSED_REQUEST_TOP);
};

/** The daily Patreon figures counted per Tier. */
const PER_TIER_FIGURES = ['members', 'linked', 'pendingCancel'];

/** The daily Patreon figures counted over the whole member list. */
const WHOLE_FIGURES = ['declined', 'free'];

/** A day's last member-read counts. */
const supporterFigures = (day) => {
  const counts = SupporterTotal.countsOn(day);
  return {
    day,
    ...Object.fromEntries([...PER_TIER_FIGURES, ...WHOLE_FIGURES].map((figure) => [figure, counts?.[figure] ?? null]))
  };
};

/** The mean of each figure over the days that stored it; per Tier for the per-Tier figures. */
const supporterMean = (days) => ({
  from: days[0].day,
  to: days[days.length - 1].day,
  ...Object.fromEntries(PER_TIER_FIGURES.map((figure) => {
    const stored = days.filter((figures) => figures[figure] !== null);
    return [figure, stored.length
      ? Object.fromEntries(TIER_KEYS.map((tier) => [tier, meanOf(stored.map((figures) => figures[figure][tier]))]))
      : null];
  })),
  ...Object.fromEntries(WHOLE_FIGURES.map((figure) => [figure, meanOf(days.map((figures) => figures[figure]))]))
});

/** The end day's Patreon counts, the same weekday one week before, and the mean of the 7 days. */
const supporterSection = (endDay) => ({
  end: supporterFigures(endDay),
  weekBefore: supporterFigures(shiftDay(endDay, -7)),
  mean: supporterMean(daysEnding(endDay, MEAN_DAYS).map(supporterFigures))
});

/**
 * The `daily` Summary: the end day, the same weekday one week before, and the mean of the 7 days that end on
 * the end day; the end day's refused-request totals; then the state sections, read at the clock, with the
 * end day's Patreon counts in the Patreon section; and the Callouts on both.
 *
 * @param {string} endDay - 'YYYY-MM-DD', a past UTC day
 * @param {Date} now - The clock
 * @returns {{ callouts: Object[], end: Object, refusedRequests: Object[]|null, weekBefore: Object,
 *   mean: Object, patreon: Object|null, mail: Object|null, storage: Object|null, queues: Object }}
 */
const dailySections = (endDay, now) => {
  const weekBeforeDay = shiftDay(endDay, -7);
  const read = dayReader(weekBeforeDay, endDay, now);
  const end = read(endDay);
  const weekBefore = read(weekBeforeDay);
  const meanDays = daysEnding(endDay, MEAN_DAYS).map(read);
  const state = stateSections(now);
  const topRefused = refusedRequests(endDay, now);

  return {
    callouts: dailyCallouts(end, weekBefore, state, topRefused),
    end,
    refusedRequests: topRefused,
    weekBefore,
    mean: {
      from: meanDays[0].day,
      to: endDay,
      activeInstalls: meanOf(meanDays.map((figures) => figures.activeInstalls)),
      hostedAi: Object.fromEntries(MEAN_FIELDS.map((field) => [field, meanOf(meanDays.map((figures) => figures.hostedAi[field]))]))
    },
    ...state,
    patreon: state.patreon && { ...state.patreon, supporters: supporterSection(endDay) }
  };
};

module.exports = { dailySections };
