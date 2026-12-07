import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'crypto';
import { createRequire } from 'module';
import { app, request } from './context.js';
import { createUser, authHeader } from './helpers.js';

const require = createRequire(import.meta.url);
const { setPatreonClient, resetPatreonClient } = require('../src/utils/patreon');
const { reconcilePatreon } = require('../src/utils/reconcilePatreon');
const { buildSummary } = require('../src/utils/summary');
const { sweepRetention } = require('../src/utils/sweepRetention');
const Setting = require('../src/models/Setting');
const SupporterTotal = require('../src/models/SupporterTotal');
const { TIER_HISTORY } = require('../src/config/tierHistory');

/**
 * Supporter counts and Day Close, observed through the weekly Summary and the retention sweep.
 *
 * Recording turns on at `ON`, so 2026-11-02 is the first day Day Close closes. With the end day 2026-11-21
 * the first history week is 2026-11-01 to 2026-11-07.
 */

const SECRET = 'test-webhook-secret';
const ON = '2026-11-01T12:00:00.000Z';
const PLEDGE_START = '2025-01-01T00:00:00.000+00:00';
const NONE = { new: 0, linked: 0, canceled: 0, unlinked: 0, upgraded: 0, downgraded: 0 };
const ZERO = { supporter: 0, supporter_plus: 0, supporter_top: 0 };

let identities;
let members;
let readFails;
let readGate;

beforeEach(() => {
  identities = {};
  members = [];
  readFails = false;
  readGate = null;
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(ON);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  setPatreonClient({
    identify: async (code) => identities[code],
    members: async () => {
      if (readGate) await readGate;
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

const listShows = (patreonUserId, tierIds) => {
  members = members.filter((m) => m.patreonUserId !== patreonUserId);
  if (tierIds) members.push({ patreonUserId, tierIds, pledgeStart: PLEDGE_START });
};

const link = async (user, patreonUserId) => {
  const started = await request(app).post('/api/users/me/patreon/link').set(authHeader(user));
  const state = new URL(started.body.data.url).searchParams.get('state');
  const code = `code-${patreonUserId}-${user.id}`;
  identities[code] = patreonUserId;
  const back = await request(app).get('/api/patreon/callback').query({ code, state });
  const token = new URL(back.headers.location).searchParams.get('token');
  return request(app).post('/api/users/me/patreon/confirm').set(authHeader(user)).send({ token });
};

const supporter = async (patreonUserId, tierIds = ['tier-5']) => {
  const user = createUser();
  listShows(patreonUserId, tierIds);
  expect((await link(user, patreonUserId)).status).toBe(200);
  return user;
};

const deliver = (event, patreonUserId) => {
  const body = JSON.stringify({
    data: {
      attributes: { patron_status: 'former_patron', pledge_relationship_start: PLEDGE_START },
      id: `member-${patreonUserId}`,
      relationships: { user: { data: { id: patreonUserId, type: 'user' } }, currently_entitled_tiers: { data: [] } },
      type: 'member'
    }
  });
  return request(app).post('/api/patreon/webhook').set('Content-Type', 'application/json')
    .set('X-Patreon-Event', event)
    .set('X-Patreon-Signature', crypto.createHmac('md5', SECRET).update(body).digest('hex'))
    .send(body);
};

const weekly = (endDay, now) => buildSummary('weekly', { endDay, now: new Date(now) });
const supportersOf = (endDay) => weekly(endDay, `${endDay}T23:59:59.999Z`).supporters.week;

describe('supporter counts', () => {
  it('stores members and linked accounts per Tier, under mapped Tiers only', async () => {
    await supporter('p1', ['tier-5']);
    listShows('p2', ['tier-10']);
    listShows('p3', ['tier-unmapped']);
    at('2026-11-05T10:00:00.000Z');
    await reconcilePatreon();

    expect(supportersOf('2026-11-05')).toEqual({
      day: '2026-11-05',
      members: { ...ZERO, supporter: 1, supporter_plus: 1 },
      linked: { ...ZERO, supporter: 1 },
      pendingCancel: ZERO, declined: 0, former: 0, free: 3
    });
  });

  it('keeps the last read of a day', async () => {
    await supporter('p1', ['tier-5']);
    at('2026-11-05T10:00:00.000Z');
    await reconcilePatreon();
    at('2026-11-05T11:00:00.000Z');
    listShows('p1', ['tier-top']);
    await reconcilePatreon();

    expect(supportersOf('2026-11-05')).toMatchObject({
      members: { ...ZERO, supporter_top: 1 }, linked: { ...ZERO, supporter_top: 1 }
    });
  });

  it('stores counts from a webhook read', async () => {
    await supporter('p1', ['tier-5']);
    at('2026-11-05T10:00:00.000Z');
    listShows('p1', ['tier-10']);
    expect((await deliver('members:pledge:update', 'p1')).status).toBe(200);
    await vi.runAllTimersAsync();

    expect(supportersOf('2026-11-05')).toMatchObject({ day: '2026-11-05', linked: { ...ZERO, supporter_plus: 1 } });
  });

  it('stores nothing for a failed read, so the week takes its last day with counts', async () => {
    await supporter('p1', ['tier-5']);
    at('2026-11-05T10:00:00.000Z');
    await reconcilePatreon();
    at('2026-11-06T10:00:00.000Z');
    readFails = true;
    listShows('p1', null);
    await reconcilePatreon();

    expect(supportersOf('2026-11-06')).toMatchObject({ day: '2026-11-05', members: { ...ZERO, supporter: 1 } });
  });

  it('stores nothing for a read that a later delivery voids', async () => {
    await supporter('p1', ['tier-5']);
    at('2026-11-05T10:00:00.000Z');
    let open;
    readGate = new Promise((resolve) => { open = resolve; });
    const read = reconcilePatreon();
    await vi.advanceTimersByTimeAsync(0);
    expect((await deliver('members:pledge:update', 'p1')).status).toBe(200);
    readGate = null;
    open();
    await read;
    // The follow-up read fails, so the day keeps no count.
    readFails = true;
    await vi.runAllTimersAsync();

    expect(supportersOf('2026-11-05')).toBeNull();
  });

  it('stores counts on the day recording was turned on', async () => {
    await supporter('p1', ['tier-5']);
    await reconcilePatreon();

    expect(supportersOf('2026-11-01')).toMatchObject({ day: '2026-11-01', linked: { ...ZERO, supporter: 1 } });
  });

  it('keeps the link writes when the count write fails', async () => {
    await supporter('p1', ['tier-5']);
    vi.spyOn(SupporterTotal, 'storeCounts').mockImplementation(() => { throw new Error('disk full'); });
    at('2026-11-03T10:00:00.000Z');
    listShows('p1', null);
    await reconcilePatreon();

    const summary = weekly('2026-11-07', '2026-11-08T06:00:00.000Z');
    expect(summary.tierChanges.week.counts).toEqual({ ...NONE, canceled: 1 });
    expect(summary.supporters.week).toBeNull();
  });

  it('is null for a week with no stored count', () => {
    expect(weekly('2026-11-07', '2026-11-08T06:00:00.000Z').supporters).toEqual({ week: null, weekBefore: null });
  });

  it('stores nothing while tier_history is off', async () => {
    await supporter('p1', ['tier-5']);
    Setting.set(TIER_HISTORY, false);
    at('2026-11-05T10:00:00.000Z');
    await reconcilePatreon();
    Setting.set(TIER_HISTORY, true);

    expect(supportersOf('2026-11-05')).toBeNull();
  });

  it('gives the counts at the end of both weeks', async () => {
    await supporter('p1', ['tier-5']);
    at('2026-11-03T10:00:00.000Z');
    await reconcilePatreon();
    at('2026-11-09T10:00:00.000Z');
    listShows('p1', ['tier-10']);
    await reconcilePatreon();

    const { supporters } = weekly('2026-11-10', '2026-11-11T06:00:00.000Z');
    expect(supporters.week).toMatchObject({ day: '2026-11-09', linked: { ...ZERO, supporter_plus: 1 } });
    expect(supporters.weekBefore).toMatchObject({ day: '2026-11-03', linked: { ...ZERO, supporter: 1 } });
  });
});

describe('Day Close', () => {
  const END = '2026-11-21';
  const firstHistoryWeek = (now = '2026-11-22T06:00:00.000Z') => weekly(END, now).history[0];

  it('closes each past day once, in order, and not the day recording was turned on', async () => {
    await supporter('p1');
    at('2026-11-01T20:00:00.000Z');
    listShows('p1', null);
    await reconcilePatreon();

    expect(sweepRetention('2026-11-01T21:00:00.000Z').days).toBe(0);
    expect(sweepRetention('2026-11-02T01:00:00.000Z').days).toBe(0);
    expect(sweepRetention('2026-11-03T01:00:00.000Z').days).toBe(1);
    expect(sweepRetention('2026-11-03T02:00:00.000Z').days).toBe(0);

    // The cancel on the day recording was turned on is not counted; the closed day with no change is zero.
    expect(firstHistoryWeek()).toMatchObject({ from: '2026-11-01', to: '2026-11-07', closedDays: 1, counts: NONE, byTier: [] });
  });

  it('closes each missed day after several days with no run, and gives the same totals run twice', async () => {
    await supporter('p1');
    await supporter('p2', ['tier-top']);
    at('2026-11-03T10:00:00.000Z');
    listShows('p1', null);
    listShows('p2', ['tier-10']);
    await reconcilePatreon();

    expect(sweepRetention('2026-11-08T01:00:00.000Z').days).toBe(6);
    const once = firstHistoryWeek();
    expect(sweepRetention('2026-11-08T02:00:00.000Z').days).toBe(0);

    expect(firstHistoryWeek()).toEqual(once);
    expect(once).toMatchObject({ closedDays: 6, counts: { ...NONE, canceled: 1, downgraded: 1 } });
    expect(once.byTier).toEqual([
      { kind: 'canceled', tierBefore: 'supporter', tierAfter: null, count: 1 },
      { kind: 'downgraded', tierBefore: 'supporter_top', tierAfter: 'supporter_plus', count: 1 }
    ]);
  });

  it('counts the net change per subject per day, with the cause of the last change', async () => {
    await supporter('p1');
    at('2026-11-03T10:00:00.000Z');
    listShows('p1', ['tier-10']);
    await reconcilePatreon();
    at('2026-11-03T11:00:00.000Z');
    listShows('p1', ['tier-5']);
    await reconcilePatreon();
    // An ending late on 11-04 that the next read reverses after midnight: one canceled and one new.
    at('2026-11-04T23:59:58.000Z');
    await deliver('members:pledge:delete', 'p1');
    await vi.runAllTimersAsync();

    sweepRetention('2026-11-08T01:00:00.000Z');
    expect(firstHistoryWeek().counts).toEqual({ ...NONE, canceled: 1, new: 1 });
  });

  it('leaves a day older than the Tier change retention open, so it reads null', async () => {
    await supporter('p1');
    at('2026-11-03T10:00:00.000Z');
    listShows('p1', null);
    await reconcilePatreon();

    // The first sweep runs after 40 days: the cutoff is 2026-11-10, so 11-02 to 11-09 stay open.
    expect(sweepRetention('2026-12-10T00:00:00.000Z').days).toBe(30);
    const { history } = weekly('2026-11-30', '2026-12-10T06:00:00.000Z');
    expect(history[0]).toMatchObject({ from: '2026-11-10', to: '2026-11-16', closedDays: 7 });
    expect(history[1]).toBeNull();
  });

  it('does not close the day it is turned on again', async () => {
    at('2026-11-04T10:00:00.000Z');
    const admin = createUser({ accountType: 'admin' });
    const turn = (value) => request(app).put('/api/settings/tier_history').set(authHeader(admin)).send({ value });
    expect((await turn(false)).status).toBe(200);
    at('2026-11-05T10:00:00.000Z');
    expect((await turn(true)).status).toBe(200);

    expect(sweepRetention('2026-11-08T01:00:00.000Z').days).toBe(2);
    expect(firstHistoryWeek()).toMatchObject({ closedDays: 2 });
  });

  it('shows a week that was not recorded as null, and closes nothing while tier_history is off', () => {
    Setting.set(TIER_HISTORY, false);
    expect(sweepRetention('2026-11-08T01:00:00.000Z').days).toBe(0);
    Setting.set(TIER_HISTORY, true);

    const { history } = weekly(END, '2026-11-22T06:00:00.000Z');
    expect(history).toHaveLength(12);
    expect(history.every((week) => week === null)).toBe(true);
  });

  it('lists 12 weeks before the two weeks, newest first, with each week\'s last supporter counts', async () => {
    await supporter('p1');
    at('2026-11-06T10:00:00.000Z');
    await reconcilePatreon();
    sweepRetention('2026-11-15T01:00:00.000Z');

    const { history } = weekly('2026-11-28', '2026-11-29T06:00:00.000Z');
    expect(history[0]).toMatchObject({ from: '2026-11-08', to: '2026-11-14', closedDays: 7, supporters: null });
    expect(history[1]).toMatchObject({
      from: '2026-11-01', to: '2026-11-07', closedDays: 6,
      supporters: { day: '2026-11-06', members: { ...ZERO, supporter: 1 }, linked: { ...ZERO, supporter: 1 } }
    });
    expect(history[2]).toBeNull();
  });

  it('keeps the totals when the sweep deletes the Tier change rows behind them', async () => {
    await supporter('p1');
    at('2026-11-03T10:00:00.000Z');
    listShows('p1', null);
    await reconcilePatreon();
    sweepRetention('2026-11-08T01:00:00.000Z');

    expect(sweepRetention('2026-12-10T00:00:00.000Z').tierChanges).toBe(2);
    expect(firstHistoryWeek('2026-12-10T06:00:00.000Z').counts).toEqual({ ...NONE, canceled: 1 });
  });

  it('holds no Spend subject, account id, or pledge date', async () => {
    const user = await supporter('patreon-subject-77');
    at('2026-11-03T10:00:00.000Z');
    listShows('patreon-subject-77', null);
    await reconcilePatreon();
    sweepRetention('2026-11-08T01:00:00.000Z');

    const json = JSON.stringify(weekly(END, '2026-11-22T06:00:00.000Z'));
    expect(firstHistoryWeek().counts.canceled).toBe(1);
    for (const value of ['patreon-subject-77', user.id, user.username, '2025-01-01']) expect(json).not.toContain(value);
  });
});
