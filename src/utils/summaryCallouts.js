/** The Callouts on a Summary's figures. `config/summary` holds each limit and minimum. */

const HostedPause = require('../models/HostedPause');
const HostedProviderSpend = require('../models/HostedProviderSpend');
const Setting = require('../models/Setting');
const { HOSTED_AI, MICROS_PER_DOLLAR } = require('../config/hostedAi');
const { CALLOUT_LIMITS: LIMITS } = require('../config/summary');
const { ALERT_LEVELS } = require('../config/storage');
const { REFUSAL_ALERT_LEVEL } = require('../config/refusalAlert');
const { ALERT_AFTER_FAILURES } = require('./reconcilePatreon');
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

const crashReports = (end) => {
  const { limit } = LIMITS.crashReports;
  return end.bugsFiled.crashes >= limit ? [callout('crash_reports', end.bugsFiled.crashes, limit)] : [];
};

/** Raised at the failure count that sends the admin alert. */
const reconcileFailing = ({ patreon }) =>
  (patreon && patreon.reconcileFailures >= ALERT_AFTER_FAILURES
    ? [callout('reconcile_failing', patreon.reconcileFailures, ALERT_AFTER_FAILURES)] : []);

const pledgeUnconfirmedNear = ({ patreon }) => {
  const { limitDays } = LIMITS.pledgeUnconfirmedNear;
  const days = patreon?.oldestUnconfirmedDays ?? null;

  return days !== null && days >= limitDays ? [callout('pledge_unconfirmed_near', days, limitDays)] : [];
};

/** One Callout per rate at its alert limit or above, named in `rate`. A rate has a level only when measured. */
const mailRateCallouts = ({ mail }) => {
  if (!mail) return [];
  return ['bounce', 'complaint'].flatMap((name) => (mail[name].level
    ? [callout('mail_rates', mail[name].rate, mail[name].limits.alert, { rate: name })] : []));
};

/** One Callout per disk at the storage alert's first level or above, named in `disk`. */
const diskLevel = ({ storage }) => {
  const [limit] = ALERT_LEVELS;
  return (storage?.disks || []).flatMap((disk) => (disk.usedFraction >= limit
    ? [callout('disk_level', disk.usedFraction, limit, { disk: disk.id })] : []));
};

/** One Callout for the day's highest network, against the alert level's count. Unset, it is listed with a null value. */
const refusedRequestsHigh = (refusedRequests) => {
  const level = Setting.get(REFUSAL_ALERT_LEVEL);
  if (!level) return [callout('refused_requests_high', null, null)];
  if (refusedRequests === null) return [];
  const value = refusedRequests[0]?.total ?? 0;

  return value > level.count ? [callout('refused_requests_high', value, level.count)] : [];
};

/**
 * The Callouts of the `daily` Summary.
 *
 * @param {Object} end - The end day's figures
 * @param {Object} weekBefore - The same weekday one week before
 * @param {Object} state - The state sections
 * @param {Object[]|null} refusedRequests - The end day's highest per-network refused-request totals
 * @returns {Object[]}
 */
const dailyCallouts = (end, weekBefore, state, refusedRequests) => [
  ...installsDrop(end, weekBefore),
  ...spendNearCeiling(end),
  ...paused(end),
  ...spendGap(end),
  ...failureRate(end),
  ...refusalsRise(end, weekBefore),
  ...crashReports(end),
  ...reconcileFailing(state),
  ...pledgeUnconfirmedNear(state),
  ...mailRateCallouts(state),
  ...diskLevel(state),
  ...refusedRequestsHigh(refusedRequests)
];

/** Only against an earlier week recorded from its first day: a few recorded days against seven would raise falsely. */
const cancellationsRise = ({ week, weekBefore }) => {
  const { multiple, minCancellations } = LIMITS.cancellationsRise;
  if (!week || !weekBefore || weekBefore.recordedFrom !== weekBefore.from) return [];
  const { canceled } = week.counts;
  const limit = multiple * weekBefore.counts.canceled;

  return canceled >= minCancellations && canceled > limit ? [callout('cancellations_rise', canceled, limit)] : [];
};

/** A null week raises nothing. A partly covered week still compares: a missing tail only undercounts. */
const eventsRise = (code, key, { minEvents, multiple }, { week, weekBefore }) => {
  if (!week || !weekBefore) return [];
  const count = week[key];
  const limit = multiple * weekBefore[key];

  return count >= minEvents && count > limit ? [callout(code, count, limit)] : [];
};

const pledgeEventCallouts = (pledgeEvents) => [
  ...eventsRise('cancel_requests_rise', 'cancelRequests', LIMITS.cancelRequestsRise, pledgeEvents),
  ...eventsRise('declined_charges_rise', 'declinedCharges', LIMITS.declinedChargesRise, pledgeEvents)
];

/**
 * The Callouts of the `weekly` Summary.
 *
 * @param {Object} tierChanges - Both weeks' Tier changes, each null with no recorded day
 * @param {Object} pledgeEvents - Both weeks' Pledge event totals, each null when no read covered the week
 * @returns {Object[]}
 */
const weeklyCallouts = (tierChanges, pledgeEvents) => [...cancellationsRise(tierChanges), ...pledgeEventCallouts(pledgeEvents)];

module.exports = { dailyCallouts, weeklyCallouts };
