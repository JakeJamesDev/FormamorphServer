import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { app, request, db } from './context.js';
import { createUser, authHeader, seedHostedCalls } from './helpers.js';

const require = createRequire(import.meta.url);
const { setPatreonClient, resetPatreonClient } = require('../src/utils/patreon');
const { reconcilePatreon } = require('../src/utils/reconcilePatreon');
const { buildSummary } = require('../src/utils/summary');
const { tenureOf } = require('../src/utils/summaryCanceled');
const HostedGrant = require('../src/models/HostedGrant');
const HostedRefusal = require('../src/models/HostedRefusal');
const Setting = require('../src/models/Setting');
const { HOSTED_AI } = require('../src/config/hostedAi');
const { TIER_HISTORY } = require('../src/config/tierHistory');

/**
 * Canceled supporters and the baseline, observed through the weekly Summary.
 *
 * Accounts link through the real flow against a fake Patreon client, and the reconcile reads `members`.
 * Recording turns on at `ON`; the week read is 2026-11-08 to 2026-11-14, every day of it recorded.
 */

const ON = '2026-11-01T12:00:00.000Z';
const OLD_PLEDGE = '2025-01-01T00:00:00.000+00:00';
const END_DAY = '2026-11-14';
const NOW = '2026-11-15T06:00:00.000Z';
const CANCEL = '2026-11-10T10:00:00.000Z';

let identities;
let members;

beforeEach(() => {
  identities = {};
  members = [];
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(ON);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  setPatreonClient({
    identify: async (code) => identities[code],
    members: async () => members,
    tierTitles: async () => ({ via: 'campaign', titles: {} })
  });
  Setting.set(TIER_HISTORY, true);
});

afterEach(async () => {
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetPatreonClient();
  for (const table of ['hosted_usage', 'hosted_refusals', 'hosted_grants']) db.prepare(`DELETE FROM ${table}`).run();
});

const at = (iso) => vi.setSystemTime(iso);

const listShows = (patreonUserId, tierIds, pledgeStart = OLD_PLEDGE) => {
  members = members.filter((m) => m.patreonUserId !== patreonUserId);
  if (tierIds) members.push({ patreonUserId, tierIds, pledgeStart });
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

const unlink = (user) => request(app).delete('/api/users/me/patreon').set(authHeader(user));

/** A linked supporter from `ON`. */
const supporter = async (patreonUserId, tierIds = ['tier-5'], pledgeStart = OLD_PLEDGE, user = createUser()) => {
  listShows(patreonUserId, tierIds, pledgeStart);
  expect((await link(user, patreonUserId)).status).toBe(200);
  return user;
};

/** Drop `patreonUserId` from the member list at `iso` and reconcile. */
const cancelAt = async (patreonUserId, iso) => {
  at(iso);
  listShows(patreonUserId, null);
  await reconcilePatreon();
};

const calls = (subject, startedAt, fields = {}, count = 1) => seedHostedCalls({ subject, started_at: startedAt, ...fields }, count);
const refused = (subject, iso, code, count = 1) => {
  for (let index = 0; index < count; index += 1) HostedRefusal.record({ userId: null, subject, tier: null, code, at: new Date(iso) });
};

const budgets = (tiers) => Setting.set(HOSTED_AI, { tiers });
const section = (endDay = END_DAY, now = NOW) => buildSummary('weekly', { endDay, now: new Date(now) }).canceledSupporters;

describe('a canceled entry', () => {
  it('holds the 14 days of use before the change and none outside them', async () => {
    budgets({ supporter_plus: { window: 'week', budget: 5, turnCost: 0.1 } });
    await supporter('p1', ['tier-10'], '2026-09-15T00:00:00.000+00:00');

    calls('p1', '2026-10-27T10:00:00.000Z', { turn_id: 't1', cost_micros: 1_500_000, first_token_ms: 100, client_version: '3.9.0' });
    calls('p1', '2026-11-01T09:00:00.000Z', { turn_id: 't1', cost_micros: 500_000, first_token_ms: 300, client_version: '3.9.0' });
    calls('p1', '2026-11-05T09:00:00.000Z', { cost_micros: 0, status: 'error', failure: 'upstream_timeout', client_version: '3.10.0' });
    calls('p1', '2026-11-10T09:59:00.000Z', { cost_micros: 0, status: 'error', failure: 'rate_limited' });
    // Day 15 before the change, the change day after it, and the day after.
    calls('p1', '2026-10-27T09:59:00.000Z', { cost_micros: 9_000_000, status: 'error', failure: 'early', first_token_ms: 9000 });
    calls('p1', '2026-11-10T11:00:00.000Z', { cost_micros: 9_000_000, client_version: '9.9.9', first_token_ms: 9000 });
    calls('p1', '2026-11-11T12:00:00.000Z', { cost_micros: 9_000_000, client_version: '9.9.9', first_token_ms: 9000 });
    refused('p1', '2026-10-27T03:00:00.000Z', 'turn_cap', 2);
    refused('p1', '2026-11-10T08:00:00.000Z', 'parallel_limit');
    refused('p1', '2026-10-26T12:00:00.000Z', 'turn_cap', 5);
    refused('p1', '2026-11-11T12:00:00.000Z', 'turn_cap', 5);
    refused(null, '2026-11-09T12:00:00.000Z', 'pledge_unconfirmed', 3);
    refused(null, '2026-11-07T12:00:00.000Z', 'pledge_unconfirmed', 4);

    await cancelAt('p1', CANCEL);

    expect(section()).toEqual({
      count: 1,
      refusalsWithoutSubject: 3,
      entries: [{
        label: 'c1',
        tier: 'supporter_plus',
        tierAtCancel: 'supporter_plus',
        tenure: '1_to_3_months',
        changeDay: '2026-11-10',
        liveGrant: false,
        use: {
          activeDays: 4,
          turns: 3,
          calls: 4,
          failed: 2,
          failures: [{ failure: 'rate_limited', calls: 1 }, { failure: 'upstream_timeout', calls: 1 }],
          refusals: [{ code: 'parallel_limit', count: 1 }, { code: 'turn_cap', count: 2 }],
          firstTokenMedianMs: 200,
          budgetShare: 0.2,
          lastActiveDay: '2026-11-10',
          lastClientVersion: '3.10.0'
        }
      }],
      baseline: expect.any(Object)
    });
  });

  it('labels entries in the order of their change, gives each a tenure range, and leaves out an unlink', async () => {
    budgets({ supporter: { window: 'week', budget: 0, turnCost: 0.1 } });
    await supporter('long');
    await supporter('fresh', ['tier-5'], '2026-10-20T00:00:00.000+00:00');
    await supporter('mid', ['tier-top'], '2026-05-01T00:00:00.000+00:00');
    await supporter('blank', ['tier-5'], null);
    const leaver = await supporter('leaver');

    await cancelAt('mid', '2026-11-09T10:00:00.000Z');
    await cancelAt('fresh', '2026-11-11T10:00:00.000Z');
    await cancelAt('long', '2026-11-12T10:00:00.000Z');
    await cancelAt('blank', '2026-11-13T10:00:00.000Z');
    at('2026-11-13T11:00:00.000Z');
    expect((await unlink(leaver)).status).toBe(200);

    const { count, entries } = section();
    expect(count).toBe(4);
    expect(entries.map(({ label, tier, tenure, changeDay }) => ({ label, tier, tenure, changeDay }))).toEqual([
      { label: 'c1', tier: 'supporter_top', tenure: '3_to_12_months', changeDay: '2026-11-09' },
      { label: 'c2', tier: 'supporter', tenure: 'under_1_month', changeDay: '2026-11-11' },
      { label: 'c3', tier: 'supporter', tenure: 'over_12_months', changeDay: '2026-11-12' },
      { label: 'c4', tier: 'supporter', tenure: 'unknown', changeDay: '2026-11-13' }
    ]);
    // A budget of zero and a Tier with no budget both read as no budget set.
    expect(entries.map((entry) => entry.use.budgetShare)).toEqual([null, null, null, null]);
  });

  it('says when the linked account holds a live Grant, and null once the link is gone', async () => {
    const granted = await supporter('g1');
    const ended = await supporter('g2');
    const gone = await supporter('g3');
    HostedGrant.create({ userId: granted.id, tier: 'supporter', endsAt: '2026-12-31T00:00:00.000Z', createdBy: granted.id });
    HostedGrant.create({ userId: ended.id, tier: 'supporter', endsAt: '2026-11-12T00:00:00.000Z', createdBy: ended.id });

    await cancelAt('g1', '2026-11-09T10:00:00.000Z');
    await cancelAt('g2', '2026-11-09T11:00:00.000Z');
    await cancelAt('g3', '2026-11-09T12:00:00.000Z');
    at('2026-11-14T10:00:00.000Z');
    expect((await unlink(gone)).status).toBe(200);

    expect(section().entries.map((entry) => entry.liveGrant)).toEqual([true, false, null]);
  });

  it('names the net Tier and the Tier held at the cancel, and counts refusals through the change day', async () => {
    budgets({ supporter: { window: 'week', budget: 1, turnCost: 0.1 }, supporter_plus: { window: 'week', budget: 4, turnCost: 0.1 } });
    await supporter('mover', ['tier-10']);
    calls('mover', '2026-11-08T09:00:00.000Z', { cost_micros: 500_000 });
    refused('mover', '2026-11-12T00:00:00.000Z', 'budget_exhausted');

    at('2026-11-09T10:00:00.000Z');
    listShows('mover', ['tier-5']);
    await reconcilePatreon();
    await cancelAt('mover', '2026-11-12T00:00:00.000Z');

    const [entry] = section().entries;
    expect(entry).toMatchObject({ tier: 'supporter_plus', tierAtCancel: 'supporter', changeDay: '2026-11-12' });
    // $0.5 of 2 × $1, the budget of the Tier held at the cancel.
    expect(entry.use.budgetShare).toBe(0.25);
    expect(entry.use.refusals).toEqual([{ code: 'budget_exhausted', count: 1 }]);
  });

  it('holds no account id, Patreon user ID, username, turn id, pledge date, or time of day', async () => {
    const user = await supporter('patreon-subject-77', ['tier-5'], '2026-08-03T00:00:00.000+00:00',
      createUser({ email: 'leaver@example.test' }));
    const stayer = await supporter('patreon-subject-88');
    calls('patreon-subject-77', '2026-11-02T09:00:00.000Z', { turn_id: 'turn-id-4242', user_id: user.id });
    calls('patreon-subject-88', '2026-11-02T09:00:00.000Z', { turn_id: 'turn-id-4343', user_id: stayer.id });
    await cancelAt('patreon-subject-77', '2026-11-10T13:37:00.000Z');

    const summary = buildSummary('weekly', { endDay: END_DAY, now: new Date(NOW) });
    const json = JSON.stringify(summary);
    expect(summary.canceledSupporters.count).toBe(1);
    expect(summary.canceledSupporters.baseline.subjects).toBe(1);
    for (const value of ['patreon-subject-77', 'patreon-subject-88', user.id, user.username, stayer.id, stayer.username,
      'turn-id-4242', 'turn-id-4343', 'leaver@example.test', '2026-08-03', '2025-01-01', '13:37', '09:00']) expect(json).not.toContain(value);
  });
});

describe('the baseline', () => {
  it('takes medians over the subjects that kept a Tier and made a call, and counts the ones that made none', async () => {
    budgets({ supporter: { window: 'week', budget: 1, turnCost: 0.1 }, supporter_plus: { window: 'week', budget: 2, turnCost: 0.1 } });
    await supporter('kept');
    await supporter('idle');
    await supporter('upgrader');
    await supporter('canceler');
    const unlinker = await supporter('unlinker');
    await supporter('flapper');

    // Each call costs a tenth of a dollar.
    calls('kept', '2026-11-03T09:00:00.000Z', { cost_micros: 100_000, first_token_ms: 100, client_version: '3.10.0' });
    calls('kept', '2026-11-13T09:00:00.000Z', { cost_micros: 100_000, status: 'error', failure: 'upstream_timeout', client_version: '3.10.0' });
    refused('kept', '2026-11-04T09:00:00.000Z', 'turn_cap', 4);
    calls('upgrader', '2026-11-14T09:00:00.000Z', { cost_micros: 400_000, first_token_ms: 300, client_version: '3.9.0' }, 3);
    // Outside the 14 days before the week's end.
    calls('idle', '2026-10-31T23:00:00.000Z', {}, 5);
    calls('kept', '2026-11-15T01:00:00.000Z', {}, 5);
    // Left out of the baseline: a cancel, an unlink, a flap to no Tier, and a link inside the week.
    for (const subject of ['canceler', 'unlinker', 'flapper', 'newcomer']) calls(subject, '2026-11-12T09:00:00.000Z', {}, 9);

    at('2026-11-09T10:00:00.000Z');
    listShows('upgrader', ['tier-10']);
    await reconcilePatreon();
    await cancelAt('canceler', '2026-11-09T11:00:00.000Z');
    await cancelAt('flapper', '2026-11-10T11:00:00.000Z');
    listShows('flapper', ['tier-5']);
    at('2026-11-10T12:00:00.000Z');
    await reconcilePatreon();
    at('2026-11-11T10:00:00.000Z');
    expect((await unlink(unlinker)).status).toBe(200);
    await supporter('newcomer');

    expect(section().baseline).toEqual({
      subjects: 2,
      noCalls: 1,
      activeDays: 1.5,
      turns: 2.5,
      calls: 2.5,
      failed: 0.5,
      failures: [{ failure: 'upstream_timeout', calls: 0.5 }],
      refusals: [{ code: 'turn_cap', count: 2 }],
      firstTokenMedianMs: 200,
      // kept: $0.2 of 2 × $1; upgrader: $1.2 of 2 × $2.
      budgetShare: (0.1 + 0.3) / 2,
      daysSinceLastActive: 0.5,
      clientVersions: [{ version: '3.10.0', subjects: 1 }, { version: '3.9.0', subjects: 1 }]
    });
  });

  it('is null for a week recorded only in part, and the figures are null past the usage retention', async () => {
    await supporter('p1');
    calls('p1', '2026-11-03T09:00:00.000Z');
    await cancelAt('p1', '2026-11-05T10:00:00.000Z');

    const partial = section('2026-11-07', '2026-11-08T06:00:00.000Z');
    expect(partial.count).toBe(1);
    expect(partial.entries[0].use.calls).toBe(1);
    expect(partial.baseline).toBeNull();

    Setting.set(HOSTED_AI, { retentionDays: 7 });
    const retained = section('2026-11-07', '2026-11-08T06:00:00.000Z');
    expect(retained.entries[0].use).toBeNull();
    expect(retained.refusalsWithoutSubject).toBeNull();
  });

  it('is null when its 14 days start before the usage retention cutoff', async () => {
    await supporter('p1');
    calls('p1', '2026-11-13T09:00:00.000Z');
    Setting.set(HOSTED_AI, { retentionDays: 10 });

    expect(section().baseline).toBeNull();
    Setting.set(HOSTED_AI, { retentionDays: 15 });
    expect(section().baseline).toMatchObject({ subjects: 1, calls: 1 });
  });

  it('is null with recording off', () => {
    Setting.set(TIER_HISTORY, false);
    expect(section()).toBeNull();
  });
});

describe('the tenure range', () => {
  it.each([
    ['2026-11-01T00:00:00.000Z', '2026-11-30T23:59:59.999Z', 'under_1_month'],
    ['2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', '1_to_3_months'],
    ['2026-01-31T00:00:00.000Z', '2026-02-28T00:00:00.000Z', '1_to_3_months'],
    ['2026-01-31T00:00:00.000Z', '2026-02-27T23:59:59.999Z', 'under_1_month'],
    ['2026-09-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', '3_to_12_months'],
    ['2025-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'over_12_months'],
    ['2025-12-01T00:00:00.000Z', '2026-11-30T23:59:59.999Z', '3_to_12_months'],
    [null, '2026-12-01T00:00:00.000Z', 'unknown'],
    ['2026-12-02T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'unknown']
  ])('from %s to %s is %s', (pledgeStart, changedAt, range) => {
    expect(tenureOf(pledgeStart, changedAt)).toBe(range);
  });
});
