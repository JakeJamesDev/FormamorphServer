import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { createUser } from './helpers.js';

const require = createRequire(import.meta.url);
const { setPatreonClient, resetPatreonClient, listMembers } = require('../src/utils/patreon');
const { reconcilePatreon } = require('../src/utils/reconcilePatreon');
const { buildSummary } = require('../src/utils/summary');
const { entitlement } = require('../src/utils/hostedState');
const PatreonLink = require('../src/models/PatreonLink');
const Setting = require('../src/models/Setting');
const SupporterTotal = require('../src/models/SupporterTotal');
const { TIER_HISTORY } = require('../src/config/tierHistory');

/**
 * Member status counts: the fake client's member list, run through the reconcile, read in the daily Summary.
 * `tier-5` maps to supporter, `tier-10` to supporter_plus, `tier-top` to supporter_top.
 */

const PLEDGE_START = '2025-01-01T00:00:00.000+00:00';
const ZERO = { supporter: 0, supporter_plus: 0, supporter_top: 0 };

let members;
let readFails;

beforeEach(() => {
  members = [];
  readFails = false;
  db.exec('DELETE FROM supporter_totals; DELETE FROM patreon_links');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-11-01T12:00:00.000Z');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  setPatreonClient({
    identify: async () => { throw new Error('not used'); },
    members: async () => {
      if (readFails) throw new Error('Patreon is down');
      return members;
    },
    tierTitles: async () => ({ via: 'campaign', titles: {} })
  });
  Setting.set(TIER_HISTORY, true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetPatreonClient();
});

/** A member as the real client parses it. */
const member = (patreonUserId, tierIds, fields = {}) => ({
  patreonUserId,
  tierIds,
  pledgeStart: PLEDGE_START,
  patronStatus: 'active_patron',
  nextPaymentCents: 500,
  gifted: false,
  nextChargeDate: '2026-12-01T08:00:00.000+00:00',
  ...fields
});
const free = (patreonUserId) => member(patreonUserId, [], { patronStatus: null, nextPaymentCents: null, nextChargeDate: null });
const pendingCancel = (patreonUserId, tierIds, nextChargeDate = '2026-11-20T08:00:00.000+00:00') =>
  member(patreonUserId, tierIds, { nextPaymentCents: 0, nextChargeDate });

const readOn = async (iso) => {
  vi.setSystemTime(iso);
  await reconcilePatreon();
};

const linked = (patreonUserId, tier) => {
  const user = createUser();
  PatreonLink.link({ userId: user.id, patreonUserId, tier, pledgeStart: null, checkedAt: null });
  return user;
};

const supportersOn = (endDay) => buildSummary('daily', { endDay, now: new Date('2026-12-04T09:00:00.000Z') }).patreon.supporters;

describe('member status counts', () => {
  it('count each Member status rule, per Tier for pending cancels, in the daily Summary', async () => {
    linked('a1', 'supporter');
    members = [
      member('a1', ['tier-5']),
      pendingCancel('c1', ['tier-5']),
      pendingCancel('c2', ['tier-10']),
      pendingCancel('c3', ['tier-unmapped']),
      member('g1', ['tier-top'], { nextPaymentCents: 0, gifted: true }),
      member('d1', [], { patronStatus: 'declined_patron', nextPaymentCents: 0 }),
      member('f1', [], { patronStatus: 'former_patron', nextPaymentCents: 0 }),
      member('f2', [], { patronStatus: 'former_patron', nextPaymentCents: 0 }),
      free('u1'),
      free('u2'),
      free('u3')
    ];
    await readOn('2026-11-05T10:00:00.000Z');

    expect(supportersOn('2026-11-05').end).toEqual({
      day: '2026-11-05',
      members: { supporter: 2, supporter_plus: 1, supporter_top: 1 },
      linked: { ...ZERO, supporter: 1 },
      pendingCancel: { ...ZERO, supporter: 1, supporter_plus: 1 },
      declined: 1,
      free: 3
    });
    expect(SupporterTotal.countsOn('2026-11-05').former).toBe(2);
  });

  it('give a pending cancel its next charge date as the Paid-through date, and every other status none', async () => {
    members = [
      pendingCancel('c1', ['tier-5'], '2026-11-20T08:00:00.000+00:00'),
      member('a1', ['tier-5']),
      member('g1', ['tier-5'], { nextPaymentCents: 0, gifted: true }),
      member('d1', [], { patronStatus: 'declined_patron' }),
      member('f1', [], { patronStatus: 'former_patron' }),
      free('u1')
    ];

    const read = await listMembers();

    expect(read.map(({ patreonUserId, status, paidThrough }) => ({ patreonUserId, status, paidThrough }))).toEqual([
      { patreonUserId: 'c1', status: 'pending_cancel', paidThrough: '2026-11-20T08:00:00.000+00:00' },
      { patreonUserId: 'a1', status: 'active', paidThrough: null },
      { patreonUserId: 'g1', status: 'active', paidThrough: null },
      { patreonUserId: 'd1', status: 'declined', paidThrough: null },
      { patreonUserId: 'f1', status: 'former', paidThrough: null },
      { patreonUserId: 'u1', status: 'free', paidThrough: null }
    ]);
    expect(read.every((parsed) => !('nextPaymentCents' in parsed))).toBe(true);
  });

  it('keep the last read of a day', async () => {
    members = [pendingCancel('c1', ['tier-5']), free('u1')];
    await readOn('2026-11-05T10:00:00.000Z');
    members = [member('c1', ['tier-5']), free('u1'), free('u2')];
    await readOn('2026-11-05T11:00:00.000Z');

    expect(supportersOn('2026-11-05').end).toMatchObject({ pendingCancel: ZERO, free: 2 });
  });

  it('store nothing for a failed read, or while tier_history is off', async () => {
    members = [pendingCancel('c1', ['tier-5'])];
    readFails = true;
    await readOn('2026-11-05T10:00:00.000Z');
    readFails = false;
    Setting.set(TIER_HISTORY, false);
    await readOn('2026-11-06T10:00:00.000Z');
    Setting.set(TIER_HISTORY, true);

    for (const day of ['2026-11-05', '2026-11-06']) {
      expect(supportersOn(day).end).toEqual({
        day, members: null, linked: null, pendingCancel: null, declined: null, free: null
      });
    }
  });

  it('read beside the same weekday last week, with the mean of the days that stored counts', async () => {
    members = [pendingCancel('c1', ['tier-5']), free('u1')];
    await readOn('2026-11-03T10:00:00.000Z');
    members = [pendingCancel('c1', ['tier-5']), pendingCancel('c2', ['tier-5']), free('u1'), free('u2'), free('u3')];
    await readOn('2026-11-08T10:00:00.000Z');
    members = [pendingCancel('c1', ['tier-5']), pendingCancel('c2', ['tier-10']), member('d1', [], { patronStatus: 'declined_patron' })];
    await readOn('2026-11-10T10:00:00.000Z');

    const { end, weekBefore, mean } = supportersOn('2026-11-10');

    expect(end).toMatchObject({ pendingCancel: { ...ZERO, supporter: 1, supporter_plus: 1 }, declined: 1, free: 0 });
    expect(weekBefore).toMatchObject({ day: '2026-11-03', pendingCancel: { ...ZERO, supporter: 1 }, declined: 0, free: 1 });
    // 2026-11-04 to 2026-11-10: only the 8th and the 10th stored counts.
    expect(mean).toEqual({
      from: '2026-11-04',
      to: '2026-11-10',
      members: { supporter: 1.5, supporter_plus: 0.5, supporter_top: 0 },
      linked: ZERO,
      pendingCancel: { supporter: 1.5, supporter_plus: 0.5, supporter_top: 0 },
      declined: 0.5,
      free: 1.5
    });
  });

  it('read null for a week with no stored count, never zero', () => {
    const { weekBefore, mean } = supportersOn('2026-11-10');

    expect(weekBefore).toMatchObject({ members: null, pendingCancel: null, declined: null, free: null });
    expect(mean).toMatchObject({ members: null, linked: null, pendingCancel: null, declined: null, free: null });
  });

  it('read null status counts on a day stored before they were counted', () => {
    const insert = db.prepare('INSERT INTO supporter_totals (day, name, count) VALUES (?, ?, ?)');
    for (const [name, count] of [['members:supporter', 4], ['members:supporter_plus', 1], ['members:supporter_top', 0],
      ['linked:supporter', 2], ['linked:supporter_plus', 0], ['linked:supporter_top', 0]]) insert.run('2026-11-05', name, count);

    expect(supportersOn('2026-11-05').end).toEqual({
      day: '2026-11-05',
      members: { supporter: 4, supporter_plus: 1, supporter_top: 0 },
      linked: { ...ZERO, supporter: 2 },
      pendingCancel: null,
      declined: null,
      free: null
    });
  });

  it('keep the next payment amount out of the stored counts and the Summary', async () => {
    members = [member('a1', ['tier-5'], { nextPaymentCents: 98765 })];
    await readOn('2026-11-05T10:00:00.000Z');

    const counts = db.prepare('SELECT name, count FROM supporter_totals').all();
    expect(counts.some(({ name, count }) => /pay|amount|cents/i.test(name) || count === 98765)).toBe(false);
    const summary = JSON.stringify(buildSummary('daily', { endDay: '2026-11-05', now: new Date('2026-11-06T06:00:00.000Z') }));
    expect(summary).not.toMatch(/98765|nextPayment|will_pay/);
  });

  it('change no Tier, entitlement, or checked_at from the list without the status fields', async () => {
    const statusList = [
      member('a1', ['tier-5']),
      pendingCancel('c1', ['tier-10']),
      member('g1', ['tier-top'], { nextPaymentCents: 0, gifted: true }),
      member('d1', ['tier-5'], { patronStatus: 'declined_patron' }),
      member('f1', ['tier-5'], { patronStatus: 'former_patron' }),
      free('u1')
    ];
    const plainList = statusList.map(({ patreonUserId, tierIds, pledgeStart }) => ({ patreonUserId, tierIds, pledgeStart }));
    const users = ['a1', 'c1', 'g1', 'd1', 'f1', 'u1', 'gone'].map((id) => linked(id, 'supporter'));
    const linkRows = () => db.prepare(`
      SELECT patreon_user_id, tier, pledge_start, checked_at FROM patreon_links ORDER BY patreon_user_id
    `).all();
    const entitlements = () => users.map((user) => entitlement(user.id));

    members = plainList;
    await readOn('2026-11-05T10:00:00.000Z');
    const plain = { links: linkRows(), entitled: entitlements() };
    members = statusList;
    await readOn('2026-11-05T10:00:00.000Z');

    expect({ links: linkRows(), entitled: entitlements() }).toEqual(plain);
    expect(plain.links.find((row) => row.patreon_user_id === 'c1')).toMatchObject({ tier: 'supporter_plus' });
  });
});
