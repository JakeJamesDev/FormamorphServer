import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'crypto';
import { createRequire } from 'module';
import { app, request, db } from './context.js';
import { createUser, authHeader } from './helpers.js';

const require = createRequire(import.meta.url);
const { setPatreonClient, resetPatreonClient } = require('../src/utils/patreon');
const { reconcilePatreon } = require('../src/utils/reconcilePatreon');
const { buildSummary } = require('../src/utils/summary');
const { sweepRetention } = require('../src/utils/sweepRetention');
const { mergeUsers } = require('../src/utils/mergeUsers');
const deleteUser = require('../src/utils/deleteUser');
const Setting = require('../src/models/Setting');
const { TIER_HISTORY, TIER_HISTORY_SINCE } = require('../src/config/tierHistory');

/**
 * Tier changes, observed through the weekly Summary and the retention sweep.
 *
 * Accounts link through the real flow against a fake Patreon client. `members` is the campaign member list
 * every read sees. Recording turns on at `ON`, so 2026-11-02 is the first recorded day, and the week of
 * 2026-11-07 is the one the tests read unless they say otherwise.
 */

const SECRET = 'test-webhook-secret';
const ON = '2026-11-01T12:00:00.000Z';
const PLEDGE_START = '2025-01-01T00:00:00.000+00:00';
const END_DAY = '2026-11-07';
const NOW = '2026-11-08T06:00:00.000Z';
const NONE = { new: 0, linked: 0, canceled: 0, unlinked: 0, upgraded: 0, downgraded: 0 };

let identities;
let members;
let readFails;

beforeEach(() => {
  identities = {};
  members = [];
  readFails = false;
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(ON);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  setPatreonClient({
    identify: async (code) => identities[code],
    members: async () => {
      if (readFails) throw new Error('Patreon is down');
      return members;
    },
    tierTitles: async () => ({ via: 'campaign', titles: {} })
  });
  Setting.set(TIER_HISTORY, true);
});

afterEach(async () => {
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetPatreonClient();
});

const at = (iso) => vi.setSystemTime(iso);

/** Make the member list show `patreonUserId` with these tiers, or drop it with none. */
const listShows = (patreonUserId, tierIds) => {
  members = members.filter((m) => m.patreonUserId !== patreonUserId);
  if (tierIds) members.push({ patreonUserId, tierIds, pledgeStart: PLEDGE_START });
};

/** Link `user` to `patreonUserId` through start, approve, and confirm. */
const link = async (user, patreonUserId) => {
  const started = await request(app).post('/api/users/me/patreon/link').set(authHeader(user));
  const state = new URL(started.body.data.url).searchParams.get('state');
  const code = `code-${patreonUserId}-${user.id}`;
  identities[code] = patreonUserId;
  const back = await request(app).get('/api/patreon/callback').query({ code, state });
  const token = new URL(back.headers.location).searchParams.get('token');
  return request(app).post('/api/users/me/patreon/confirm').set(authHeader(user)).send({ token });
};

const unlink = (user) => request(app).delete('/api/users/me/patreon').set(authHeader(user));

/** Deliver a signed member ending for `patreonUserId`, as Patreon sends one. */
const deliverEnding = (patreonUserId) => {
  const body = JSON.stringify({
    data: {
      attributes: { patron_status: 'former_patron', pledge_relationship_start: PLEDGE_START },
      id: `member-${patreonUserId}`,
      relationships: { user: { data: { id: patreonUserId, type: 'user' } }, currently_entitled_tiers: { data: [] } },
      type: 'member'
    }
  });
  return request(app).post('/api/patreon/webhook').set('Content-Type', 'application/json')
    .set('X-Patreon-Event', 'members:pledge:delete')
    .set('X-Patreon-Signature', crypto.createHmac('md5', SECRET).update(body).digest('hex'))
    .send(body);
};

const weekly = (endDay = END_DAY, now = NOW) => buildSummary('weekly', { endDay, now: new Date(now) });
const week = (endDay, now) => weekly(endDay, now).tierChanges.week;

/** A linked supporter before the first recorded day. */
const supporter = async (patreonUserId, tierIds = ['tier-5']) => {
  const user = createUser();
  listShows(patreonUserId, tierIds);
  expect((await link(user, patreonUserId)).status).toBe(200);
  return user;
};

describe('the member list', () => {
  it('counts a member who leaves the list as one canceled', async () => {
    await supporter('p1');
    at('2026-11-03T10:00:00.000Z');
    listShows('p1', null);
    await reconcilePatreon();
    at('2026-11-03T11:00:00.000Z');
    await reconcilePatreon();

    expect(week().counts).toEqual({ ...NONE, canceled: 1 });
    expect(week().byTier).toEqual([{ kind: 'canceled', tierBefore: 'supporter', tierAfter: null, count: 1 }]);
  });

  it('adds nothing for a reconcile that changes nothing, run twice', async () => {
    await supporter('p1');
    at('2026-11-03T10:00:00.000Z');
    await reconcilePatreon();
    at('2026-11-03T11:00:00.000Z');
    await reconcilePatreon();

    expect(week()).toMatchObject({ counts: NONE, byTier: [] });
    // Only the link stored a row, so only it is there to delete once all are past 30 days.
    expect(sweepRetention('2026-12-10T00:00:00.000Z').tierChanges).toBe(1);
  });

  it('counts a move up as upgraded and a move down as downgraded', async () => {
    await supporter('p1', ['tier-5']);
    await supporter('p2', ['tier-top']);
    at('2026-11-04T10:00:00.000Z');
    listShows('p1', ['tier-10']);
    listShows('p2', ['tier-10']);
    await reconcilePatreon();

    expect(week().counts).toEqual({ ...NONE, upgraded: 1, downgraded: 1 });
    expect(week().byTier).toEqual([
      { kind: 'upgraded', tierBefore: 'supporter', tierAfter: 'supporter_plus', count: 1 },
      { kind: 'downgraded', tierBefore: 'supporter_top', tierAfter: 'supporter_plus', count: 1 }
    ]);
  });

  it('counts a new pledge from a linked free member as new', async () => {
    await supporter('p1', []);
    at('2026-11-04T10:00:00.000Z');
    listShows('p1', ['tier-5']);
    await reconcilePatreon();

    expect(week().counts).toEqual({ ...NONE, new: 1 });
  });

  it('counts the net change per subject: up then down in one week is nothing', async () => {
    await supporter('p1', ['tier-5']);
    at('2026-11-03T10:00:00.000Z');
    listShows('p1', ['tier-10']);
    await reconcilePatreon();
    at('2026-11-05T10:00:00.000Z');
    listShows('p1', ['tier-5']);
    await reconcilePatreon();

    expect(week().counts).toEqual(NONE);
  });
});

describe('an ending webhook', () => {
  it('counts nothing in the week when the next read reverses it across midnight', async () => {
    await supporter('p1');
    at('2026-11-03T23:59:58.000Z');
    expect((await deliverEnding('p1')).status).toBe(200);
    await vi.runAllTimersAsync();

    // The ending alone fell on 11-03, so a week that ends there sees it; the full week nets it away.
    expect(week('2026-11-03').counts).toEqual({ ...NONE, canceled: 1 });
    expect(week().counts).toEqual(NONE);
  });

  it('counts one canceled when the next read agrees', async () => {
    await supporter('p1');
    at('2026-11-03T10:00:00.000Z');
    listShows('p1', null);
    await deliverEnding('p1');
    await vi.runAllTimersAsync();

    expect(week().counts).toEqual({ ...NONE, canceled: 1 });
  });
});

describe('links', () => {
  it('counts a first link with a Tier as linked', async () => {
    at('2026-11-03T10:00:00.000Z');
    await supporter('p1');

    expect(week().counts).toEqual({ ...NONE, linked: 1 });
  });

  it('counts a link whose first read failed as linked once the next reconcile sets it', async () => {
    at('2026-11-03T10:00:00.000Z');
    const user = createUser();
    listShows('p1', ['tier-5']);
    readFails = true;
    expect((await link(user, 'p1')).status).toBe(200);
    readFails = false;
    at('2026-11-06T10:00:00.000Z');
    await reconcilePatreon();

    expect(week().counts).toEqual({ ...NONE, linked: 1 });
  });

  it('counts an unlink as unlinked', async () => {
    const user = await supporter('p1');
    at('2026-11-03T10:00:00.000Z');
    expect((await unlink(user)).status).toBe(200);

    expect(week().counts).toEqual({ ...NONE, unlinked: 1 });
  });

  it('counts the erasure of a linked supporter as unlinked', async () => {
    const user = await supporter('p1');
    at('2026-11-03T10:00:00.000Z');
    expect((await deleteUser(user.username)).success).toBe(true);

    expect(week().counts).toEqual({ ...NONE, unlinked: 1 });
  });

  it('counts nothing for a Patreon user who moves to another account', async () => {
    const first = await supporter('p1');
    const second = createUser();
    at('2026-11-03T10:00:00.000Z');
    await unlink(first);
    expect((await link(second, 'p1')).status).toBe(200);

    expect(week().counts).toEqual(NONE);
  });

  it('counts the old subject as unlinked when an account links another Patreon user', async () => {
    const user = await supporter('p1', ['tier-5']);
    at('2026-11-03T10:00:00.000Z');
    listShows('p2', ['tier-10']);
    expect((await link(user, 'p2')).status).toBe(200);

    expect(week().counts).toEqual({ ...NONE, unlinked: 1, linked: 1 });
    expect(week().byTier).toEqual([
      { kind: 'linked', tierBefore: null, tierAfter: 'supporter_plus', count: 1 },
      { kind: 'unlinked', tierBefore: 'supporter', tierAfter: null, count: 1 }
    ]);
  });

  it('takes the cause of the last change: a member who moves accounts and then leaves is canceled', async () => {
    const first = await supporter('p1');
    const second = createUser();
    at('2026-11-03T10:00:00.000Z');
    await unlink(first);
    at('2026-11-04T10:00:00.000Z');
    expect((await link(second, 'p1')).status).toBe(200);
    at('2026-11-05T10:00:00.000Z');
    listShows('p1', null);
    await reconcilePatreon();

    expect(week().counts).toEqual({ ...NONE, canceled: 1 });
  });

  it('counts nothing for an account merge', async () => {
    const spare = await supporter('p1');
    const main = createUser();
    at('2026-11-03T10:00:00.000Z');
    await mergeUsers(spare.username, main.username, { dryRun: false });
    await reconcilePatreon();

    expect(week().counts).toEqual(NONE);
  });
});

describe('the tier_history setting', () => {
  it('is off by default, and the weekly section is null while it is off', async () => {
    db.exec('DELETE FROM settings');
    expect(Setting.get(TIER_HISTORY)).toBe(false);
    expect(weekly().tierChanges).toEqual({ week: null, weekBefore: null });

    const admin = createUser({ accountType: 'admin' });
    const res = await request(app).put('/api/settings/tier_history').set(authHeader(admin)).send({ value: true });
    expect(res.status).toBe(200);
    expect(week()).toMatchObject({ from: '2026-11-01', recordedFrom: '2026-11-02' });
  });

  it('does not count the day it was turned on', async () => {
    await supporter('p1');
    at('2026-11-01T20:00:00.000Z');
    listShows('p1', null);
    await reconcilePatreon();

    expect(week().counts).toEqual(NONE);
  });

  it('keeps the time when on is saved again, and clears it when turned off', () => {
    at('2026-11-05T10:00:00.000Z');
    Setting.set(TIER_HISTORY, true);
    expect(week().recordedFrom).toBe('2026-11-02');

    Setting.set(TIER_HISTORY, false);
    expect(weekly().tierChanges.week).toBeNull();
    expect(Setting.get(TIER_HISTORY_SINCE)).toBeNull();

    Setting.set(TIER_HISTORY, true);
    expect(week().recordedFrom).toBe('2026-11-06');
  });

  it('stores nothing while it is off', async () => {
    await supporter('p1');
    Setting.set(TIER_HISTORY, false);
    at('2026-11-03T10:00:00.000Z');
    listShows('p1', null);
    await reconcilePatreon();

    // Rows from 11-01 and 11-03 are past 30 days here; only stored rows can be counted.
    expect(sweepRetention('2026-12-10T00:00:00.000Z').tierChanges).toBe(1);
  });
});

describe('the weekly section', () => {
  it('is null for a week with no recorded day, and names the first recorded day of a partial week', () => {
    const summary = weekly();

    expect(summary.tierChanges.weekBefore).toBeNull();
    expect(summary.tierChanges.week).toMatchObject({ from: '2026-11-01', to: '2026-11-07', recordedFrom: '2026-11-02' });
  });

  it('covers the 7 days to the end day and the 7 before, and leaves out the days after', async () => {
    await supporter('p1', ['tier-5']);
    await supporter('p2', ['tier-5']);
    at('2026-11-05T10:00:00.000Z');
    listShows('p1', null);
    await reconcilePatreon();
    at('2026-11-12T10:00:00.000Z');
    listShows('p2', null);
    await reconcilePatreon();

    const summary = weekly('2026-11-11', '2026-11-13T06:00:00.000Z');
    expect(summary.tierChanges.week).toMatchObject({ from: '2026-11-05', to: '2026-11-11', counts: { ...NONE, canceled: 1 } });
    expect(summary.tierChanges.weekBefore).toMatchObject({ from: '2026-10-29', to: '2026-11-04', counts: NONE });
  });

  it('reads a day past the 30-day row retention as not recorded', () => {
    expect(weekly(END_DAY, '2026-12-05T06:00:00.000Z').tierChanges.week).toMatchObject({ recordedFrom: '2026-11-06' });
    expect(weekly(END_DAY, '2026-12-09T06:00:00.000Z').tierChanges.week).toBeNull();
  });

  it('holds no Spend subject, account id, or pledge date', async () => {
    const user = await supporter('patreon-subject-77');
    at('2026-11-03T10:00:00.000Z');
    listShows('patreon-subject-77', null);
    await reconcilePatreon();

    const json = JSON.stringify(weekly());
    expect(week().counts.canceled).toBe(1);
    for (const value of ['patreon-subject-77', user.id, user.username, '2025-01-01']) expect(json).not.toContain(value);
  });
});

describe('the retention sweep', () => {
  it('deletes only Tier change rows past 30 days and returns the count', async () => {
    await supporter('p1');
    await supporter('p2');
    at('2026-11-03T10:00:00.000Z');
    listShows('p1', null);
    await reconcilePatreon();
    at('2026-11-20T10:00:00.000Z');
    listShows('p2', null);
    await reconcilePatreon();

    // The two links on 11-01 and the cancel on 11-03 are past 30 days; the cancel on 11-20 is not.
    expect(sweepRetention('2026-12-04T00:00:00.000Z').tierChanges).toBe(3);
    expect(sweepRetention('2026-12-04T00:00:00.000Z').tierChanges).toBe(0);
    expect(week('2026-11-21', '2026-12-04T00:00:00.000Z').counts).toEqual({ ...NONE, canceled: 1 });
  });
});
