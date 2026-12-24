const HostedUsage = require('../models/HostedUsage');
const HostedUsageReport = require('../models/HostedUsageReport');
const HostedRefusal = require('../models/HostedRefusal');
const FunnelTotal = require('../models/FunnelTotal');
const ActiveInstall = require('../models/ActiveInstall');
const Setting = require('../models/Setting');
const { HOSTED_AI, MICROS_PER_DOLLAR, TIER_KEYS } = require('../config/hostedAi');
const { FUNNEL_STEPS, SETUP_STEPS } = require('../config/funnel');
const { DAY_MS, utcDay } = require('../config/time');
const { weekStart, resetAt } = require('./hostedMeter');
const { entitlement } = require('./hostedState');
const { readUsage } = require('./hostedUsagePass');

const SLOWEST_LIMIT = 5;
const HEAVIEST_LIMIT = 5;

/** Nearest-rank percentile, or null for no values. */
const percentile = (values, share) => {
  if (!values.length) return null;
  // A typed array sorts as numbers with no comparator, in half the time.
  const sorted = Float64Array.from(values).sort();
  return sorted[Math.ceil(share * sorted.length) - 1];
};

/** Output tokens per second after the first token, or null when the call has no such span. */
const tokensPerSecond = ({ outputTokens, durationMs, firstTokenMs }) => {
  const span = durationMs - firstTokenMs;
  return outputTokens > 0 && span > 0 ? (outputTokens * 1000) / span : null;
};

const present = (values) => values.filter((value) => value !== null && value !== undefined);

const sumCounts = (breakdown = []) => breakdown.reduce((sum, row) => sum + row.count, 0);

/** Distinct installs per UTC day, all platforms and versions together. */
const installCounts = (installDays) => new Map([...installDays].map(([day, breakdown]) => [day, sumCounts(breakdown)]));

/**
 * Today, yesterday, this month, and the mean full day of this month. The mean starts at the month's first
 * counted day, so a month that began before counting did is not averaged over empty days.
 */
const activeFigures = (dayCounts, month, today, yesterday, monthStart) => {
  const counted = [...dayCounts.keys()].filter((day) => day >= monthStart && day < today && dayCounts.get(day) > 0).sort();
  let averageDay = null;
  if (counted.length) {
    const first = Date.parse(counted[0]);
    const span = (Date.parse(today) - first) / DAY_MS;
    let total = 0;
    for (let index = 0; index < span; index += 1) total += dayCounts.get(utcDay(new Date(first + index * DAY_MS))) || 0;
    averageDay = total / span;
  }

  return { today: dayCounts.get(today) || 0, yesterday: dayCounts.get(yesterday) || 0, month, averageDay };
};

/** Each platform and version's active installs today, yesterday and this month, most this month first. */
const buildRows = (days, month, today, yesterday) => {
  const builds = new Map();
  const add = (breakdown = [], field) => {
    for (const { platform, version, count } of breakdown) {
      const key = `${platform} ${version}`;
      if (!builds.has(key)) builds.set(key, { platform, version, today: 0, yesterday: 0, month: 0 });
      builds.get(key)[field] = count;
    }
  };
  add(days.get(today), 'today');
  add(days.get(yesterday), 'yesterday');
  add(month, 'month');

  return [...builds.values()].sort((a, b) => b.month - a.month || b.yesterday - a.yesterday || b.today - a.today);
};

/** The UTC days the active figures read: today, yesterday, the month's first day, and the earliest of them. */
const activeSpan = (now) => {
  const today = utcDay(now);
  const yesterday = utcDay(new Date(Date.parse(today) - DAY_MS));
  const monthStart = `${today.slice(0, 7)}-01`;

  return { today, yesterday, monthStart, from: yesterday < monthStart ? yesterday : monthStart };
};

const dayStart = (day) => `${day}T00:00:00.000Z`;

/** Daily and monthly active app installs and Formamorph AI accounts, by UTC calendar month. */
const activeUsers = ({ today, yesterday, monthStart }, usage, installDays) => {
  const installMonth = ActiveInstall.months().get(today.slice(0, 7));

  return {
    installs: activeFigures(installCounts(installDays), sumCounts(installMonth), today, yesterday, monthStart),
    accounts: activeFigures(usage.accountDays, usage.monthAccounts, today, yesterday, monthStart),
    // Released app builds read this list. Newer ones read `installs.builds`.
    builds: buildRows(installDays, installMonth, today, yesterday)
  };
};

/** Each key's count over the named days, divided by `divisor`. */
const meanCounts = (dayNames, rowsOf, keyOf, divisor) => {
  const means = new Map();
  for (const day of dayNames) {
    for (const row of rowsOf(day) || []) means.set(keyOf(row), (means.get(keyOf(row)) || 0) + row.count / divisor);
  }

  return means;
};

/**
 * The range's active installs per build and per language, as the mean of its full days since counting began.
 *
 * A mean and not a distinct count: an install's hash changes each month, so no distinct count can cross one.
 */
const installRange = (dayNames, installDays) => {
  const today = dayNames[dayNames.length - 1];
  const firstDay = ActiveInstall.firstDay();
  const fullDays = dayNames.filter((day) => firstDay && day >= firstDay && day < today);
  const languageDays = ActiveInstall.languageDaysSince(dayNames[0]);

  const buildKey = ({ platform, version }) => `${platform} ${version}`;
  const means = meanCounts(fullDays, (day) => installDays.get(day), buildKey, fullDays.length);
  const builds = new Map();
  for (const day of [...fullDays, today]) {
    for (const { platform, version, count } of installDays.get(day) || []) {
      const key = buildKey({ platform, version });
      builds.set(key, { platform, version, today: day === today ? count : 0, averageDay: means.get(key) || 0 });
    }
  }
  const languages = (dimension) => [...meanCounts(fullDays, (day) => languageDays.get(day)?.[dimension], (row) => row.language, fullDays.length)]
    .map(([language, averageDay]) => ({ language, averageDay }))
    .sort((a, b) => b.averageDay - a.averageDay || a.language.localeCompare(b.language));

  return {
    averageDay: fullDays.length ? fullDays.reduce((sum, day) => sum + sumCounts(installDays.get(day)), 0) / fullDays.length : null,
    builds: [...builds.values()].sort((a, b) => b.averageDay - a.averageDay || b.today - a.today),
    languages: { device: languages('device'), ai: languages('ai') }
  };
};

/** Every day of the range, oldest first, so an idle day still takes its place on a chart. */
const dayRows = (dayNames, days, installDays) => {
  const usage = new Map(days.map((row) => [row.day, row]));
  const provider = new Map(HostedUsage.providerDaysSince(dayNames[0]).map((row) => [row.day, row.providerMicros]));
  const installs = installCounts(installDays);
  const firstInstallDay = ActiveInstall.firstDay();

  // A day before counting began has no install count, which is not a count of zero.
  return dayNames.map((day) => ({
    day, calls: 0, turns: 0, accounts: 0, costMicros: 0, ...usage.get(day),
    providerMicros: provider.get(day) ?? null,
    installs: firstInstallDay && day >= firstInstallDay ? installs.get(day) || 0 : null
  }));
};

const promptTypeRow = ({ promptTokens, cachedTokens, timings, ...row }) => ({
  ...row,
  cachedShare: promptTokens > 0 ? cachedTokens / promptTokens : null,
  firstTokenP50Ms: percentile(timings.map((timing) => timing.firstTokenMs), 0.5),
  tokensPerSecondP50: percentile(present(timings.map(tokensPerSecond)), 0.5),
  maxGapP90Ms: percentile(present(timings.map((timing) => timing.maxGapMs)), 0.9)
});

/** Settled cost over reservation, or null with nothing reserved. */
const withRatio = (row) => ({ ...row, ratio: row.reserveMicros > 0 ? row.costMicros / row.reserveMicros : null });

const reservationRows = (promptTypes) => {
  const sum = (field) => promptTypes.reduce((total, row) => total + row[field], 0);

  return {
    overall: withRatio({ calls: sum('calls'), reserveMicros: sum('reserveMicros'), costMicros: sum('costMicros') }),
    promptTypes: promptTypes.map(withRatio)
  };
};

/** Each subject's share of its tier's weekly budget, null where the tier has no budget set. */
const withBudgetShare = (subjects) => {
  const tiers = Setting.get(HOSTED_AI)?.tiers || {};

  return subjects.map((row) => {
    const budget = tiers[row.tier]?.budget;
    return { ...row, budgetShare: budget && row.allowanceMicros !== null ? row.allowanceMicros / (budget * MICROS_PER_DOLLAR) : null };
  });
};

const tierRows = (tiers, subjects, now) => {
  const entitled = new Map();
  for (const userId of HostedUsageReport.entitledCandidates(now.toISOString())) {
    const tier = entitlement(userId, now)?.tier;
    if (tier) entitled.set(tier, (entitled.get(tier) || 0) + 1);
  }
  const usage = new Map(tiers.map((row) => [row.tier, row]));

  return TIER_KEYS.map((tier) => {
    const own = present(subjects.filter((row) => row.tier === tier).map((row) => row.budgetShare));
    return {
      tier,
      entitled: entitled.get(tier) || 0,
      active: usage.get(tier)?.active || 0,
      turns: usage.get(tier)?.turns || 0,
      costMicros: usage.get(tier)?.costMicros || 0,
      topBudgetShare: own.length ? Math.max(...own) : null
    };
  });
};

/**
 * The admin usage report for the last `days` UTC days, today included. Tiers and the heaviest accounts cover
 * the current budget week instead, so they match the budget share beside them.
 *
 * Holds sums and call timings only. No account, subject or turn id leaves here.
 *
 * @param {number} days - Days in the range
 * @param {Date} [now] - The instant, for tests
 * @returns {Object}
 */
const buildUsageReport = (days, now = new Date()) => {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const since = new Date(today - (days - 1) * DAY_MS).toISOString();
  const dayNames = Array.from({ length: days }, (_, index) => new Date(today - (days - 1 - index) * DAY_MS).toISOString().slice(0, 10));
  const week = weekStart(now);
  const span = activeSpan(now);
  const usage = readUsage({ since, week, month: dayStart(span.monthStart), accountDaysFrom: dayStart(span.from) }, SLOWEST_LIMIT);
  const subjects = withBudgetShare(usage.subjects);
  const installDays = ActiveInstall.daysSince(span.from < dayNames[0] ? span.from : dayNames[0]);
  const dayList = dayRows(dayNames, usage.days, installDays);
  const { promptTokens, cachedTokens, ...totals } = usage.totals;
  const stepSums = FunnelTotal.sumsSince(dayNames[0]);
  const stepRows = (names) => names.map((step) => ({ step, count: stepSums.get(step) || 0 }));

  return {
    since,
    week: { since: week, resetAt: resetAt(now), accounts: subjects.length },
    activeUsers: activeUsers(span, usage, installDays),
    installs: installRange(dayNames, installDays),
    totals: {
      ...totals,
      providerMicros: dayList.reduce((sum, day) => sum + (day.providerMicros || 0), 0),
      cachedShare: promptTokens > 0 ? cachedTokens / promptTokens : null
    },
    days: dayList,
    promptTypes: usage.promptTypes.map(promptTypeRow),
    endings: usage.endings,
    failures: usage.failures,
    tiers: tierRows(usage.tiers, subjects, now),
    slowest: usage.slowest.map(({ startedAt, promptType, firstTokenMs, maxGapMs, status, failure, outputTokens, durationMs }) => ({
      startedAt, promptType, firstTokenMs, maxGapMs, status, failure,
      tokensPerSecond: firstTokenMs === null ? null : tokensPerSecond({ outputTokens, durationMs, firstTokenMs })
    })),
    heaviest: subjects.slice(0, HEAVIEST_LIMIT).map(({ tier, turns, costMicros, budgetShare }) => ({
      tier, turns, costMicros, budgetShare
    })),
    reservations: reservationRows(usage.reservations),
    clients: usage.clients,
    offer: stepRows(FUNNEL_STEPS),
    setupSteps: stepRows(SETUP_STEPS),
    refusals: {
      days: HostedRefusal.days(dayNames[0]),
      tiers: HostedRefusal.tiers(dayNames[0]),
      budgetExhaustedAccounts: HostedRefusal.accountsSince(dayNames[0], 'budget_exhausted')
    }
  };
};

module.exports = { buildUsageReport };
