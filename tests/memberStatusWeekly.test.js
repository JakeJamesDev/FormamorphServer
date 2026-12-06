import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { createUser } from './helpers.js';

const require = createRequire(import.meta.url);
const { setPatreonClient, resetPatreonClient } = require('../src/utils/patreon');
const { reconcilePatreon } = require('../src/utils/reconcilePatreon');
const { buildSummary } = require('../src/utils/summary');
const PatreonLink = require('../src/models/PatreonLink');
const Setting = require('../src/models/Setting');
const { TIER_HISTORY } = require('../src/config/tierHistory');

/**
 * Member status counts in the weekly Summary: the fake client's member list, run through the reconcile, read in
 * `supporters.week` and `supporters.weekBefore`. `tier-5` maps to supporter, `tier-10` to supporter_plus.
 * With the end day 2026-11-10 the week is 2026-11-04 to 2026-11-10 and the week before 2026-10-28 to 2026-11-03.
 */

const PLEDGE_START = '2025-01-01T00:00:00.000+00:00';
const ZERO = { supporter: 0, supporter_plus: 0, supporter_top: 0 };
const END = '2026-11-10';

let members;

beforeEach(() => {
  members = [];
  db.exec('DELETE FROM supporter_totals; DELETE FROM patreon_links');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-10-20T12:00:00.000Z');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  setPatreonClient({
    identify: async () => { throw new Error('not used'); },
    members: async () => members,
    tierTitles: async () => ({ via: 'campaign', titles: {} })
  });
  Setting.set(TIER_HISTORY, true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetPatreonClient();
});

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
const pendingCancel = (patreonUserId, tierIds) => member(patreonUserId, tierIds, { nextPaymentCents: 0 });

const readOn = async (iso) => {
  vi.setSystemTime(iso);
  await reconcilePatreon();
};

const weekly = () => buildSummary('weekly', { endDay: END, now: new Date('2026-11-11T06:00:00.000Z') });

describe('member status counts in the weekly Summary', () => {
  it('gives the status counts at the end of both weeks, from each week\'s last stored day', async () => {
    members = [pendingCancel('c1', ['tier-5']), free('u1')];
    await readOn('2026-11-02T10:00:00.000Z');
    members = [pendingCancel('c1', ['tier-5']), pendingCancel('c2', ['tier-10']), free('u1'), free('u2'),
      member('d1', [], { patronStatus: 'declined_patron' }), member('f1', [], { patronStatus: 'former_patron' })];
    await readOn('2026-11-08T10:00:00.000Z');
    members = [pendingCancel('c1', ['tier-5']), pendingCancel('c2', ['tier-10']), pendingCancel('c3', ['tier-5']),
      free('u1'), member('f1', [], { patronStatus: 'former_patron' }), member('f2', [], { patronStatus: 'former_patron' })];
    await readOn('2026-11-09T10:00:00.000Z');

    const { supporters } = weekly();
    expect(supporters.week).toEqual({
      day: '2026-11-09',
      members: { ...ZERO, supporter: 2, supporter_plus: 1 },
      linked: ZERO,
      pendingCancel: { ...ZERO, supporter: 2, supporter_plus: 1 },
      declined: 0,
      former: 2,
      free: 1
    });
    expect(supporters.weekBefore).toEqual({
      day: '2026-11-02',
      members: { ...ZERO, supporter: 1 },
      linked: ZERO,
      pendingCancel: { ...ZERO, supporter: 1 },
      declined: 0,
      former: 0,
      free: 1
    });
  });

  it('keeps the members and linked counts per Tier as they are beside the status counts', async () => {
    const user = createUser();
    PatreonLink.link({ userId: user.id, patreonUserId: 'a1', tier: 'supporter', pledgeStart: null, checkedAt: null });
    members = [member('a1', ['tier-5']), member('a2', ['tier-10'])];
    await readOn('2026-11-05T10:00:00.000Z');

    expect(weekly().supporters.week).toMatchObject({
      day: '2026-11-05',
      members: { ...ZERO, supporter: 1, supporter_plus: 1 },
      linked: { ...ZERO, supporter: 1 }
    });
  });

  it('reads null, never zeros, for a week with no stored day', async () => {
    members = [pendingCancel('c1', ['tier-5'])];
    await readOn('2026-11-05T10:00:00.000Z');

    const { supporters } = weekly();
    expect(supporters.week).not.toBeNull();
    expect(supporters.weekBefore).toBeNull();
  });

  it('reads null status counts for a last stored day from before the status counts', async () => {
    members = [free('u1')];
    await readOn('2026-11-05T10:00:00.000Z');
    // A day stored before the status counts has members and linked rows only.
    db.exec("DELETE FROM supporter_totals WHERE name LIKE 'status:%'");

    expect(weekly().supporters.week).toEqual({
      day: '2026-11-05', members: ZERO, linked: ZERO, pendingCancel: null, declined: null, former: null, free: null
    });
  });

  it('names no account, Patreon user, or username in the weekly JSON', async () => {
    const user = createUser();
    PatreonLink.link({ userId: user.id, patreonUserId: 'patreon-secret-id', tier: 'supporter', pledgeStart: null, checkedAt: null });
    members = [pendingCancel('patreon-secret-id', ['tier-5']), free('u1')];
    await readOn('2026-11-05T10:00:00.000Z');

    const json = JSON.stringify(weekly().supporters);
    for (const value of ['patreon-secret-id', user.id, user.username]) expect(json).not.toContain(value);
  });
});
