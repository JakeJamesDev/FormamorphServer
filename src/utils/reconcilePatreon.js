const { hourly } = require('./hourly');
const { listMembers, listPledgeEvents } = require('./patreon');
const { refreshTierNames } = require('./tierNames');
const { alertAdmins } = require('./hostedAlerts');
const db = require('../config/db');
const PatreonLink = require('../models/PatreonLink');
const SupporterTotal = require('../models/SupporterTotal');
const Setting = require('../models/Setting');
const TierChange = require('../models/TierChange');
const { patreonConfigured, tierStateOf } = require('../config/patreon');
const { PLEDGE_CONFIRMED_DAYS } = require('../config/hostedAi');
const { PATREON_RECONCILE_FAILURES, PATREON_HISTORY_READ_DAY } = require('../config/settings');
const { utcDay } = require('../config/time');

/** Consecutive failed hourly reconciles that raise the admin alert. */
const ALERT_AFTER_FAILURES = 3;

/** How long a webhook delivery waits before its read, so a burst shares one. The first delivery starts the wait. */
const READ_WAIT_MS = 5000;

let readInFlight = null;
let readTimer = null;
let readAgain = false;
let historyInFlight = null;

/** Set every link from the list and store the day's supporter and status counts; a failed count keeps the links. */
const setLinksAndCounts = db.transaction((members, readAt) => {
  const set = PatreonLink.setAllTiers((id) => tierStateOf(members.get(id) || null), readAt);
  try {
    SupporterTotal.storeCounts(
      [...members.values()].map((member) => ({ tier: tierStateOf(member).tier, status: member.status })), readAt
    );
  } catch (error) {
    console.error('Supporter count write failed:', error);
  }
  return set;
});

const applyMemberList = async () => {
  const list = await listMembers();
  // A delivery landed during the fetch, so this list may be older than it: the read that follows decides.
  if (readAgain) return null;

  return setLinksAndCounts(new Map(list.map((member) => [member.patreonUserId, member])), new Date().toISOString());
};

/**
 * Set every link's tier from the full campaign member list.
 *
 * The shared read: it neither counts failures nor alerts. A failed read throws and changes no link. A call
 * during a read joins that read.
 *
 * @returns {Promise<number|null>} How many links were set, or null when a delivery during the read voids its list
 */
const refreshLinksFromMembers = () => {
  readInFlight ??= applyMemberList().finally(() => {
    readInFlight = null;
    if (readAgain) {
      readAgain = false;
      requestMemberRead();
    }
  });
  return readInFlight;
};

/** Ask for a read after a webhook delivery; a delivery during a read gets one more. A failed read only logs. */
const requestMemberRead = () => {
  if (!patreonConfigured()) return;
  if (readInFlight) {
    readAgain = true;
    return;
  }
  if (readTimer) return;

  readTimer = setTimeout(() => {
    readTimer = null;
    refreshLinksFromMembers().catch((error) => console.error('Patreon webhook member read failed:', error));
  }, READ_WAIT_MS);
  readTimer.unref();
};

/** The day a read starts on is the day it marks done, so a read across midnight leaves the new day to its own read. */
const readHistory = async () => {
  try {
    const day = utcDay(new Date());
    if (!TierChange.recordingSince() || Setting.get(PATREON_HISTORY_READ_DAY) === day) return;

    const events = await listPledgeEvents();
    if (SupporterTotal.storeEventTotals(events, new Date().toISOString())) Setting.set(PATREON_HISTORY_READ_DAY, day);
  } catch (error) {
    console.error('Patreon history read failed:', error);
  }
};

/**
 * Read the pledge history and store the Pledge event totals, once per UTC day. A call during a read joins it.
 * A failed read only logs, so the next run reads again. No request while `tier_history` is off. Never throws.
 */
const readHistoryOnce = () => {
  historyInFlight ??= readHistory().finally(() => { historyInFlight = null; });
  return historyInFlight;
};

/** Count one failed hourly run, and alert the admins once, on the run that reaches the threshold. */
const recordFailure = async () => {
  const failures = (Setting.get(PATREON_RECONCILE_FAILURES) || 0) + 1;
  Setting.set(PATREON_RECONCILE_FAILURES, failures);
  if (failures !== ALERT_AFTER_FAILURES) return;

  await alertAdmins({
    subject: 'Patreon reconcile is failing',
    body: `The hourly Patreon reconcile has failed ${ALERT_AFTER_FAILURES} times in a row. Supporters keep service until a pledge has gone ${PLEDGE_CONFIRMED_DAYS} days unconfirmed. Check the creator token and Patreon's status.`
  });
};

/**
 * Set every link's tier from the full campaign member list.
 *
 * Run at boot and then hourly, so a webhook that never arrived is repaired within the hour. A link whose
 * member is absent from the list gets no tier and stays linked. A failed read changes no link.
 *
 * The tier names refresh in the same pass, and a failed read of them changes no name.
 *
 * Counts failed runs: the third in a row alerts the admins once, and a success clears the count.
 *
 * After a read that set the links, reads the pledge history once per UTC day. Its failure is not counted.
 *
 * Never throws. A server without Patreon set up does nothing and counts nothing.
 *
 * @returns {Promise<number|null>} How many links were set, or null when nothing ran
 */
const reconcilePatreon = async () => {
  if (!patreonConfigured()) return null;

  await refreshTierNames();

  let set;
  try {
    set = await refreshLinksFromMembers();
    if (Setting.get(PATREON_RECONCILE_FAILURES)) Setting.set(PATREON_RECONCILE_FAILURES, 0);
  } catch (error) {
    console.error('Patreon reconcile failed:', error);
    try {
      await recordFailure();
    } catch (countError) {
      console.error('Patreon reconcile failure count failed:', countError);
    }
    return null;
  }

  if (set !== null) await readHistoryOnce();
  return set;
};

const startPatreonReconciler = () => hourly(reconcilePatreon);

module.exports = {
  ALERT_AFTER_FAILURES, READ_WAIT_MS, reconcilePatreon, refreshLinksFromMembers, requestMemberRead, startPatreonReconciler
};
