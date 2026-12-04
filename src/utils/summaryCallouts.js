/** The Callouts on a Summary's figures. `config/summary` holds each limit and minimum. */

const HostedPause = require('../models/HostedPause');
const HostedProviderSpend = require('../models/HostedProviderSpend');
const Setting = require('../models/Setting');
const { HOSTED_AI, MICROS_PER_DOLLAR } = require('../config/hostedAi');
const { CALLOUT_LIMITS: LIMITS } = require('../config/summary');
const { shiftDay } = require('./summaryPeriods');

const callout = (code, value, limit, extra = {}) => ({ code, value, limit, ...extra });

/** The minimum is on the comparison day, so a day that fell to almost nothing still raises. */
const installsDrop = (end, weekBefore) => {
  const { limit, minInstalls } = LIMITS.installsDrop;
  if (end.activeInstalls === null || weekBefore.activeInstalls === null || weekBefore.activeInstalls < minInstalls) return [];
  const drop = (weekBefore.activeInstalls - end.activeInstalls) / weekBefore.activeInstalls;

  return drop > limit ? [callout('installs_drop', drop, limit)] : [];
};

/** Against today's ceiling. An unset ceiling is listed with a null value, so it does not read as a pass. */
const spendNearCeiling = (end) => {
  const { limit } = LIMITS.spendNearCeiling;
  const ceiling = Setting.get(HOSTED_AI)?.dailyCeiling;
  if (!(ceiling > 0)) return [callout('spend_near_ceiling', null, limit)];
  if (end.hostedAi.costMicros === null) return [];
  const share = end.hostedAi.costMicros / Math.round(ceiling * MICROS_PER_DOLLAR);

  return share >= limit ? [callout('spend_near_ceiling', share, limit)] : [];
};

/** The value is when the Pause started. */
const paused = (end) => {
  const pause = HostedPause.forDay(end.day);

  return pause ? [callout('paused', pause.paused_at, null)] : [];
};

/** The day before the end day, because provider figures settle late. Both sums come from the one stored read. */
const spendGap = (end) => {
  const { limit, minRecordedMicros } = LIMITS.spendGap;
  const day = shiftDay(end.day, -1);
  const [row] = HostedProviderSpend.between(day, day);
  if (!row || row.recorded_micros < minRecordedMicros) return [];
  const gap = Math.abs(row.provider_micros - row.recorded_micros) / row.recorded_micros;

  return gap > limit ? [callout('spend_gap', gap, limit)] : [];
};

const failureRate = (end) => {
  const { limit, minCalls } = LIMITS.failureRate;
  const { calls, failed } = end.hostedAi;
  if (calls === null || calls < minCalls) return [];
  const share = failed / calls;

  return share > limit ? [callout('failure_rate', share, limit)] : [];
};

/** One Callout per Refusal code. Its limit is the multiple of the same weekday last week's total. */
const refusalsRise = (end, weekBefore) => {
  const { multiple, minRefusals } = LIMITS.refusalsRise;
  if (!end.refusals || !weekBefore.refusals) return [];
  const earlier = new Map(weekBefore.refusals.map((row) => [row.code, row.count]));

  return end.refusals.flatMap(({ code, count }) => {
    const limit = multiple * (earlier.get(code) || 0);
    return count >= minRefusals && count > limit ? [callout('refusals_rise', count, limit, { refusal: code })] : [];
  });
};

/**
 * The Callouts on the period figures of the `daily` Summary.
 *
 * @param {Object} end - The end day's figures
 * @param {Object} weekBefore - The same weekday one week before
 * @returns {Object[]}
 */
const dailyCallouts = (end, weekBefore) => [
  ...installsDrop(end, weekBefore),
  ...spendNearCeiling(end),
  ...paused(end),
  ...spendGap(end),
  ...failureRate(end),
  ...refusalsRise(end, weekBefore)
];

module.exports = { dailyCallouts };
