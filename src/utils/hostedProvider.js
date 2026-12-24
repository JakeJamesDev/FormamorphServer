const Setting = require('../models/Setting');
const HostedProviderSpend = require('../models/HostedProviderSpend');
const { hourly } = require('./hourly');
const { alertAdmins } = require('./hostedAlerts');
const { utcDay, daySpend } = require('./hostedPause');
const {
  HOSTED_AI, HOSTED_BALANCE_ALERTED, MICROS_PER_DOLLAR, balanceUrl, usageUrl, upstreamKey
} = require('../config/hostedAi');
const { DAY_MS } = require('../config/time');

/**
 * The provider account behind Formamorph AI, read with the server key: its balance, and its spend per UTC day.
 *
 * Both endpoints come from the environment. A job with no URL, key or threshold skips its run.
 */

/** Complete days every run reads again, so a late provider figure or a late settle corrects them. */
const REREAD_DAYS = 2;

/** The account balance in dollars. */
const readBalance = async () => {
  const response = await fetch(balanceUrl(), { method: 'POST', headers: { 'x-api-key': upstreamKey() } });
  if (!response.ok) throw new Error(`The balance read answered ${response.status}`);
  const balance = Number.parseFloat((await response.json())?.usd_balance);
  if (!Number.isFinite(balance)) throw new Error('The balance reply has no usd_balance');

  return balance;
};

/**
 * Read the balance and alert the admins once when it is below the threshold. A reading at or above the
 * threshold re-arms the alert.
 *
 * Never throws: this runs on a timer nobody is watching.
 *
 * @returns {Promise<number|null>} The balance in dollars, or null when the run was skipped or failed
 */
const checkProviderBalance = async () => {
  try {
    const threshold = (Setting.get(HOSTED_AI) || {}).balanceThreshold;
    if (typeof threshold !== 'number' || !balanceUrl() || !upstreamKey()) return null;

    const balance = await readBalance();
    const alerted = Setting.get(HOSTED_BALANCE_ALERTED) === true;
    if (balance >= threshold) {
      if (alerted) Setting.set(HOSTED_BALANCE_ALERTED, false);
    } else if (!alerted) {
      Setting.set(HOSTED_BALANCE_ALERTED, true);
      await alertAdmins({
        subject: 'Formamorph AI provider balance is low',
        body: `The provider account balance is $${balance.toFixed(2)}, below the alert threshold. Top it up before it runs out.`
      });
    }

    return balance;
  } catch (error) {
    console.error('Provider balance check failed:', error.message);
    return null;
  }
};

/** Each UTC day from `fromDay` to `toDay`, inclusive. */
const daysBetween = (fromDay, toDay) => {
  const days = [];
  for (let time = Date.parse(fromDay); time <= Date.parse(toDay); time += DAY_MS) days.push(utcDay(new Date(time)));
  return days;
};

/** The provider's spend on one UTC day, in micro-dollars. Throws when it has no figure for the day. */
const readDaySpend = async (day) => {
  const url = new URL(usageUrl());
  url.searchParams.set('from', day);
  url.searchParams.set('to', day);
  url.searchParams.set('group_by', 'day');
  const response = await fetch(url, { headers: { Authorization: `Bearer ${upstreamKey()}` } });
  if (!response.ok) throw new Error(`The usage read answered ${response.status}`);
  const reply = await response.json();
  if (!Array.isArray(reply?.byDay)) throw new Error('The usage reply has no byDay');
  // An empty day is a real zero only when its figures are in.
  if (!reply.byDay.length && reply.source?.missingRollupDays?.includes(day)) throw new Error('The usage reply has no figure yet');

  const dollars = reply.byDay.reduce((sum, entry) => {
    if (typeof entry?.date !== 'string' || typeof entry.netCostUsd !== 'number') throw new Error('A usage day is malformed');
    return entry.date.slice(0, 10) === day ? sum + entry.netCostUsd : sum;
  }, 0);
  return Math.round(dollars * MICROS_PER_DOLLAR);
};

/**
 * Store the provider's spend for every complete UTC day missing since the first stored one, and the last two
 * again, beside the day's recorded sum. With nothing stored, it reads the last two.
 *
 * One request per day: the provider fails a whole range when one day in it is not ready. A day that fails
 * keeps what is stored, and the next run asks for it again.
 *
 * Never throws: this runs on a timer nobody is watching.
 *
 * @param {Date} [now] - The instant to measure from, for tests
 * @returns {Promise<number>} Days stored
 */
const recordProviderSpend = async (now = new Date()) => {
  try {
    if (!usageUrl() || !upstreamKey()) return 0;

    const yesterday = utcDay(new Date(now.getTime() - DAY_MS));
    const reread = utcDay(new Date(now.getTime() - REREAD_DAYS * DAY_MS));
    const stored = HostedProviderSpend.days();
    const have = new Set(stored);
    const from = stored.length && stored[0] < reread ? stored[0] : reread;
    const days = daysBetween(from, yesterday).filter((day) => day >= reread || !have.has(day));

    const readAt = now.toISOString();
    const failures = [];
    for (const day of days) {
      try {
        const providerMicros = await readDaySpend(day);
        HostedProviderSpend.record({ day, providerMicros, recordedMicros: daySpend(day), readAt });
      } catch (error) {
        failures.push(`${day}: ${error.message}`);
      }
    }
    if (failures.length) console.error('Provider spend read failed:', failures.join('; '));

    return days.length - failures.length;
  } catch (error) {
    console.error('Provider spend read failed:', error.message);
    return 0;
  }
};

/** Check the balance, then store the provider's spend. */
const monitorProvider = async () => {
  await checkProviderBalance();
  await recordProviderSpend();
};

const startHostedMonitors = () => hourly(monitorProvider);

module.exports = { checkProviderBalance, recordProviderSpend, monitorProvider, startHostedMonitors };
