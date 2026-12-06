import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { createUser } from './helpers.js';

const require = createRequire(import.meta.url);
const { setPatreonClient, resetPatreonClient } = require('../src/utils/patreon');
const { reconcilePatreon, requestMemberRead, READ_WAIT_MS } = require('../src/utils/reconcilePatreon');
const { buildSummary } = require('../src/utils/summary');
const PatreonLink = require('../src/models/PatreonLink');
const Setting = require('../src/models/Setting');
const SupporterTotal = require('../src/models/SupporterTotal');
const { TIER_HISTORY } = require('../src/config/tierHistory');
const { PATREON_RECONCILE_FAILURES, PATREON_HISTORY_READ_DAY } = require('../src/config/settings');

/**
 * Pledge event totals: the fake client's pledge history, run through the reconcile, read in the Supporter totals
 * and the weekly Summary.
 */

let members;
let events;
let membersFail;
let historyFail;
let memberCalls;
let historyCalls;
let logged;

beforeEach(() => {
  members = [];
  events = [];
  membersFail = false;
  historyFail = false;
  memberCalls = 0;
  historyCalls = 0;
  db.exec('DELETE FROM supporter_totals; DELETE FROM patreon_links');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-11-07T12:00:00.000Z');
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  setPatreonClient({
    identify: async () => { throw new Error('not used'); },
    tierTitles: async () => ({ via: 'campaign', titles: {} }),
    members: async () => {
      memberCalls += 1;
      if (membersFail) throw new Error('Patreon is down');
      return members;
    },
    pledgeHistory: async () => {
      historyCalls += 1;
      if (historyFail) throw new Error('Patreon history is down');
      return events.map((event) => ({ ...event }));
    }
  });
  Setting.set(TIER_HISTORY, true);
  Setting.set(PATREON_HISTORY_READ_DAY, null);
  Setting.set(PATREON_RECONCILE_FAILURES, 0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetPatreonClient();
});

const event = (date, type, paymentStatus = null) => ({ date, type, paymentStatus });

const member = (patreonUserId, tierIds = ['tier-5']) => ({
  patreonUserId,
  tierIds,
  pledgeStart: '2025-01-01T00:00:00.000+00:00',
  patronStatus: 'active_patron',
  nextPaymentCents: 500,
  gifted: false,
  nextChargeDate: '2026-12-01T08:00:00.000+00:00'
});

const readOn = async (iso) => {
  vi.setSystemTime(iso);
  return reconcilePatreon();
};

/** One day's totals, without the range fields, or null when no read covered the day. */
const totalsOn = (day) => {
  const totals = SupporterTotal.eventTotalsBetween(day, day);
  if (!totals) return null;
  const { pledgeStarts, cancelRequests, upgrades, downgrades, declinedCharges } = totals;
  return { pledgeStarts, cancelRequests, upgrades, downgrades, declinedCharges };
};

const ZERO = { pledgeStarts: 0, cancelRequests: 0, upgrades: 0, downgrades: 0, declinedCharges: 0 };

describe('the daily history read', () => {
  it('runs after the first member read of a UTC day, and not again that day', async () => {
    await readOn('2026-11-07T00:05:00.000Z');
    await readOn('2026-11-07T01:05:00.000Z');
    await readOn('2026-11-07T23:59:00.000Z');

    expect(memberCalls).toBe(3);
    expect(historyCalls).toBe(1);

    await readOn('2026-11-08T00:05:00.000Z');
    expect(historyCalls).toBe(2);
  });

  it('logs a failed read, stores nothing, leaves the failure count, and reads again on the next run', async () => {
    events = [event('2026-11-03T05:00:00.000Z', 'pledge_start')];
    historyFail = true;

    for (const hour of ['00', '01', '02']) await readOn(`2026-11-07T${hour}:05:00.000Z`);

    expect(historyCalls).toBe(3);
    expect(Setting.get(PATREON_RECONCILE_FAILURES)).toBe(0);
    expect(totalsOn('2026-11-03')).toBeNull();
    expect(Setting.get(PATREON_HISTORY_READ_DAY)).toBeNull();
    expect(logged.mock.calls.map(String).filter((call) => call.includes('Patreon history is down'))).toHaveLength(3);

    historyFail = false;
    await readOn('2026-11-07T03:05:00.000Z');
    expect(totalsOn('2026-11-03')).toEqual({ ...ZERO, pledgeStarts: 1 });
    await readOn('2026-11-07T04:05:00.000Z');
    expect(historyCalls).toBe(4);
  });

  it('changes no link when it fails', async () => {
    const user = createUser();
    PatreonLink.link({ userId: user.id, patreonUserId: 'p1', tier: null, pledgeStart: null, checkedAt: null });
    members = [member('p1')];
    historyFail = true;

    await expect(readOn('2026-11-07T00:05:00.000Z')).resolves.toBe(1);

    expect(PatreonLink.findByUser(user.id).tier).toBe('supporter');
  });

  it('does not run after a failed member read', async () => {
    membersFail = true;

    await readOn('2026-11-07T00:05:00.000Z');

    expect(historyCalls).toBe(0);
    expect(Setting.get(PATREON_RECONCILE_FAILURES)).toBe(1);
  });

  it('is not started by a webhook member read', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime('2026-11-07T12:00:00.000Z');

    requestMemberRead();
    await vi.advanceTimersByTimeAsync(READ_WAIT_MS);

    expect(memberCalls).toBe(1);
    expect(historyCalls).toBe(0);
  });

  it('does not run after a member read that a webhook delivery voided, and the next run reads it', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime('2026-11-07T12:00:00.000Z');
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    let first = true;
    setPatreonClient({
      identify: async () => { throw new Error('not used'); },
      tierTitles: async () => ({ via: 'campaign', titles: {} }),
      members: async () => {
        memberCalls += 1;
        if (first) { first = false; await held; }
        return members;
      },
      pledgeHistory: async () => { historyCalls += 1; return []; }
    });

    const run = reconcilePatreon();
    await vi.advanceTimersByTimeAsync(0);
    requestMemberRead();
    release();
    await expect(run).resolves.toBeNull();
    expect(historyCalls).toBe(0);

    await vi.advanceTimersByTimeAsync(READ_WAIT_MS);
    expect(memberCalls).toBe(2);
    expect(historyCalls).toBe(0);

    await reconcilePatreon();
    expect(historyCalls).toBe(1);
  });

  it('makes no request and stores nothing while tier_history is off', async () => {
    events = [event('2026-11-03T05:00:00.000Z', 'pledge_start')];
    Setting.set(TIER_HISTORY, false);

    await readOn('2026-11-07T00:05:00.000Z');

    expect(memberCalls).toBe(1);
    expect(historyCalls).toBe(0);
    expect(totalsOn('2026-11-03')).toBeNull();
  });

  it('runs after an hourly run that joined a webhook read', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime('2026-11-07T12:00:00.000Z');
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    setPatreonClient({
      identify: async () => { throw new Error('not used'); },
      tierTitles: async () => ({ via: 'campaign', titles: {} }),
      members: async () => { memberCalls += 1; await held; return members; },
      pledgeHistory: async () => { historyCalls += 1; return []; }
    });

    requestMemberRead();
    await vi.advanceTimersByTimeAsync(READ_WAIT_MS);
    const run = reconcilePatreon();
    await vi.advanceTimersByTimeAsync(0);
    release();
    await run;

    expect(memberCalls).toBe(1);
    expect(historyCalls).toBe(1);
  });

  it('marks the day the read started, so a read across midnight leaves the new day its own read', async () => {
    setPatreonClient({
      identify: async () => { throw new Error('not used'); },
      tierTitles: async () => ({ via: 'campaign', titles: {} }),
      members: async () => members,
      pledgeHistory: async () => {
        historyCalls += 1;
        vi.setSystemTime('2026-11-08T00:00:30.000Z');
        return [];
      }
    });

    await readOn('2026-11-07T23:59:50.000Z');
    expect(Setting.get(PATREON_HISTORY_READ_DAY)).toBe('2026-11-07');

    await readOn('2026-11-08T00:05:00.000Z');
    expect(historyCalls).toBe(2);
  });

  it('stores nothing and marks no read when tier_history turns off during the read', async () => {
    events = [event('2026-11-03T05:00:00.000Z', 'pledge_start')];
    setPatreonClient({
      identify: async () => { throw new Error('not used'); },
      tierTitles: async () => ({ via: 'campaign', titles: {} }),
      members: async () => members,
      pledgeHistory: async () => {
        historyCalls += 1;
        Setting.set(TIER_HISTORY, false);
        return events;
      }
    });

    await readOn('2026-11-07T00:05:00.000Z');
    Setting.set(TIER_HISTORY, true);

    expect(totalsOn('2026-11-03')).toBeNull();
    expect(Setting.get(PATREON_HISTORY_READ_DAY)).toBeNull();
  });
});

describe('Pledge event totals', () => {
  it('count each kind per UTC day, zero inside the covered range, and null outside it', async () => {
    events = [
      event('2026-11-03T05:00:00.000Z', 'pledge_start'),
      event('2026-11-03T23:59:59.000Z', 'subscription', 'Declined'),
      event('2026-11-03T12:00:00.000Z', 'subscription', 'Paid'),
      event('2026-11-05T09:00:00.000Z', 'pledge_delete'),
      event('2026-11-05T09:00:00.000Z', 'pledge_upgrade'),
      event('2026-11-05T09:00:00.000Z', 'pledge_downgrade'),
      event('2026-11-05T10:00:00.000Z', 'a_type_patreon_adds_later', 'Declined'),
      event('2026-11-05T20:00:00.000-05:00', 'pledge_delete'),
      event('not a date', 'pledge_start')
    ];

    await readOn('2026-11-07T12:00:00.000Z');

    expect(totalsOn('2026-11-02')).toBeNull();
    expect(totalsOn('2026-11-03')).toEqual({ ...ZERO, pledgeStarts: 1, declinedCharges: 1 });
    expect(totalsOn('2026-11-04')).toEqual(ZERO);
    expect(totalsOn('2026-11-05')).toEqual({ ...ZERO, cancelRequests: 1, upgrades: 1, downgrades: 1, declinedCharges: 1 });
    expect(totalsOn('2026-11-06')).toEqual({ ...ZERO, cancelRequests: 1 });
    expect(totalsOn('2026-11-07')).toEqual(ZERO);
    expect(totalsOn('2026-11-08')).toBeNull();
  });

  it('rewrite every covered day on each read, today included', async () => {
    events = [event('2026-11-03T05:00:00.000Z', 'pledge_start'), event('2026-11-07T05:00:00.000Z', 'pledge_start')];
    await readOn('2026-11-07T12:00:00.000Z');
    expect(totalsOn('2026-11-03')).toEqual({ ...ZERO, pledgeStarts: 1 });

    events = [
      event('2026-11-03T05:00:00.000Z', 'pledge_delete'),
      event('2026-11-08T01:00:00.000Z', 'pledge_upgrade')
    ];
    await readOn('2026-11-08T02:00:00.000Z');

    expect(totalsOn('2026-11-03')).toEqual({ ...ZERO, cancelRequests: 1 });
    expect(totalsOn('2026-11-07')).toEqual(ZERO);
    expect(totalsOn('2026-11-08')).toEqual({ ...ZERO, upgrades: 1 });
  });

  it('read null before the first event after Patreon drops the earliest one, and for every day with no event', async () => {
    events = [event('2026-11-01T05:00:00.000Z', 'pledge_start'), event('2026-11-04T05:00:00.000Z', 'pledge_delete')];
    await readOn('2026-11-07T12:00:00.000Z');
    expect(totalsOn('2026-11-01')).toEqual({ ...ZERO, pledgeStarts: 1 });

    events = [event('2026-11-04T05:00:00.000Z', 'pledge_delete')];
    await readOn('2026-11-08T02:00:00.000Z');
    expect(totalsOn('2026-11-01')).toBeNull();
    expect(totalsOn('2026-11-03')).toBeNull();
    expect(totalsOn('2026-11-04')).toEqual({ ...ZERO, cancelRequests: 1 });

    events = [];
    await readOn('2026-11-09T02:00:00.000Z');
    expect(SupporterTotal.eventTotalsBetween('2026-01-01', '2026-11-09')).toBeNull();
  });

  it('fill every past day on the first read of a server with no stored totals', async () => {
    events = [event('2023-02-14T10:00:00.000Z', 'pledge_start'), event('2024-06-01T10:00:00.000Z', 'pledge_delete')];

    await readOn('2026-11-07T12:00:00.000Z');

    expect(totalsOn('2023-02-13')).toBeNull();
    expect(totalsOn('2023-02-14')).toEqual({ ...ZERO, pledgeStarts: 1 });
    expect(totalsOn('2024-06-01')).toEqual({ ...ZERO, cancelRequests: 1 });
    expect(SupporterTotal.eventTotalsBetween('2023-01-01', '2026-11-07'))
      .toMatchObject({ coveredFrom: '2023-02-14', coveredThrough: '2026-11-07', pledgeStarts: 1, cancelRequests: 1 });
  });
});

describe('the weekly Summary', () => {
  const NOW = new Date('2026-11-10T09:00:00.000Z');
  const weekly = (endDay) => buildSummary('weekly', { endDay, now: NOW });

  beforeEach(async () => {
    events = [
      event('2026-03-10T10:00:00.000Z', 'pledge_delete'),
      event('2026-10-28T10:00:00.000Z', 'pledge_delete'),
      event('2026-10-30T10:00:00.000Z', 'pledge_start'),
      event('2026-11-02T10:00:00.000Z', 'pledge_start'),
      event('2026-11-03T10:00:00.000Z', 'pledge_start'),
      event('2026-11-03T10:00:00.000Z', 'pledge_delete'),
      event('2026-11-04T10:00:00.000Z', 'pledge_delete'),
      event('2026-11-08T23:00:00.000Z', 'pledge_delete'),
      event('2026-11-05T10:00:00.000Z', 'pledge_upgrade'),
      event('2026-11-06T10:00:00.000Z', 'pledge_downgrade'),
      event('2026-11-06T10:00:00.000Z', 'subscription', 'Declined'),
      event('2026-11-07T10:00:00.000Z', 'subscription', 'Declined'),
      event('2026-11-07T10:00:00.000Z', 'subscription', 'Paid'),
      event('2026-11-09T10:00:00.000Z', 'pledge_delete')
    ];
    await readOn('2026-11-09T12:00:00.000Z');
  });

  it("has the week's totals against the week before", () => {
    const { pledgeEvents } = weekly('2026-11-08');

    expect(pledgeEvents.week).toEqual({
      from: '2026-11-02', to: '2026-11-08', coveredFrom: '2026-11-02', coveredThrough: '2026-11-08',
      pledgeStarts: 2, cancelRequests: 3, upgrades: 1, downgrades: 1, declinedCharges: 2
    });
    expect(pledgeEvents.weekBefore).toEqual({
      from: '2026-10-26', to: '2026-11-01', coveredFrom: '2026-10-26', coveredThrough: '2026-11-01',
      ...ZERO, pledgeStarts: 1, cancelRequests: 1
    });
  });

  it('has cancel requests per month through the end day, null before the first event', () => {
    const { months } = weekly('2026-11-08').pledgeEvents;

    expect(months).toHaveLength(12);
    expect(months.slice(0, 2)).toEqual([
      { month: '2026-11', through: '2026-11-08', cancelRequests: 3 },
      { month: '2026-10', through: '2026-10-31', cancelRequests: 1 }
    ]);
    expect(months.find((row) => row.month === '2026-03')).toEqual({ month: '2026-03', through: '2026-03-31', cancelRequests: 1 });
    expect(months.find((row) => row.month === '2026-04').cancelRequests).toBe(0);
    expect(months.at(-1)).toEqual({ month: '2025-12', through: '2025-12-31', cancelRequests: null });
  });

  it('reads a week before the first event as null, never zero', () => {
    const { pledgeEvents } = weekly('2026-03-01');

    expect(pledgeEvents.week).toBeNull();
    expect(pledgeEvents.weekBefore).toBeNull();
  });

  it('holds no account id, Patreon user ID, or username', async () => {
    const user = createUser();
    PatreonLink.link({ userId: user.id, patreonUserId: 'patreon-user-5521', tier: 'supporter', pledgeStart: null, checkedAt: null });
    members = [member('patreon-user-5521')];
    Setting.set(PATREON_HISTORY_READ_DAY, null);
    await readOn('2026-11-09T13:00:00.000Z');

    const json = JSON.stringify(weekly('2026-11-08'));
    for (const secret of [user.id, user.username, 'patreon-user-5521']) expect(json).not.toContain(String(secret));
  });
});
