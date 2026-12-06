import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'crypto';
import { createRequire } from 'module';
import { app, request, db } from './context.js';
import { createUser, authHeader, seedHostedCalls } from './helpers.js';

const require = createRequire(import.meta.url);
const { setPatreonClient, resetPatreonClient } = require('../src/utils/patreon');
const { reconcilePatreon } = require('../src/utils/reconcilePatreon');
const { buildSummary } = require('../src/utils/summary');
const { eraseUser } = require('../src/utils/eraseUser');
const { mergeUsers } = require('../src/utils/mergeUsers');
const { entitlement } = require('../src/utils/hostedState');
const Setting = require('../src/models/Setting');
const { HOSTED_AI } = require('../src/config/hostedAi');
const { TIER_HISTORY } = require('../src/config/tierHistory');

/**
 * The Member status on each Patreon link, observed through the weekly Summary's pending cancels.
 *
 * Accounts link through the real flow against a fake Patreon client whose members carry the raw status fields.
 * Recording turns on at `ON`; the week read is 2026-11-08 to 2026-11-14. Only the unlink and erasure tests read
 * the link table.
 */

const ON = '2026-11-01T12:00:00.000Z';
const OLD_PLEDGE = '2025-01-01T00:00:00.000+00:00';
const END_DAY = '2026-11-14';
const NOW = '2026-11-15T06:00:00.000Z';
const ENDS = '2026-11-20T08:00:00.000+00:00';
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
  for (const table of ['hosted_usage', 'hosted_refusals', 'hosted_grants']) db.prepare(`DELETE FROM ${table}`).run();
});

const at = (iso) => vi.setSystemTime(iso);

/** Put a member on the list with the raw client fields, an active paying patron unless `fields` says otherwise. */
const listShows = (patreonUserId, tierIds, fields = {}) => {
  members = members.filter((m) => m.patreonUserId !== patreonUserId);
  if (tierIds) {
    members.push({
      patreonUserId, tierIds, pledgeStart: OLD_PLEDGE, patronStatus: 'active_patron', nextPaymentCents: 500,
      gifted: false, nextChargeDate: '2026-12-01T08:00:00.000+00:00', ...fields
    });
  }
};

const cancels = (nextChargeDate = ENDS) => ({ nextPaymentCents: 0, nextChargeDate });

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

/** A linked supporter from `ON`, as the list shows it at link time. */
const supporter = async (patreonUserId, tierIds = ['tier-5'], fields = {}, user = createUser()) => {
  listShows(patreonUserId, tierIds, fields);
  expect((await link(user, patreonUserId)).status).toBe(200);
  return user;
};

const readAt = async (iso) => {
  at(iso);
  await reconcilePatreon();
};

const weekly = (now = NOW) => buildSummary('weekly', { endDay: END_DAY, now: new Date(now) });
const section = () => weekly().pendingCancels;
const labels = () => section().entries.map((entry) => entry.label);

describe('a pending cancel entry', () => {
  it('holds the Tier, tenure, Paid-through day, and the 14 days of use before the week ends', async () => {
    Setting.set(HOSTED_AI, { tiers: { supporter_plus: { window: 'week', budget: 5, turnCost: 0.1 } } });
    await supporter('p1', ['tier-10'], { pledgeStart: '2026-09-15T00:00:00.000+00:00' });

    seedHostedCalls({ subject: 'p1', started_at: '2026-11-01T00:00:00.000Z', turn_id: 't1', cost_micros: 1_500_000,
      first_token_ms: 100, client_version: '3.9.0' });
    seedHostedCalls({ subject: 'p1', started_at: '2026-11-14T23:59:00.000Z', cost_micros: 0, status: 'error',
      failure: 'upstream_timeout', client_version: '3.10.0' });
    // Before the 14 days, and after the week.
    seedHostedCalls({ subject: 'p1', started_at: '2026-10-31T23:59:00.000Z', cost_micros: 9_000_000 });
    seedHostedCalls({ subject: 'p1', started_at: '2026-11-15T01:00:00.000Z', cost_micros: 9_000_000 });

    listShows('p1', ['tier-10'], { pledgeStart: '2026-09-15T00:00:00.000+00:00', ...cancels() });
    await readAt('2026-11-10T10:00:00.000Z');

    expect(section()).toEqual({
      count: 1,
      entries: [{
        label: 'p1',
        tier: 'supporter_plus',
        tenure: '1_to_3_months',
        paidThroughDay: '2026-11-20',
        use: {
          activeDays: 2,
          turns: 2,
          calls: 2,
          failed: 1,
          failures: [{ failure: 'upstream_timeout', calls: 1 }],
          refusals: [],
          firstTokenMedianMs: 100,
          budgetShare: 0.15,
          lastActiveDay: '2026-11-14',
          lastClientVersion: '3.10.0'
        }
      }]
    });
  });

  it('measures tenure to the end of the end day, not to the build time', async () => {
    await supporter('p1', ['tier-5'], { ...cancels(), pledgeStart: '2026-10-15T03:00:00.000Z' });

    expect(section().entries[0].tenure).toBe('under_1_month');
  });

  it('changes no Tier: no Tier change row, and the supporter keeps Formamorph AI', async () => {
    const user = await supporter('p1');
    const entitled = entitlement(user.id);

    listShows('p1', ['tier-5'], cancels());
    await readAt('2026-11-10T10:00:00.000Z');

    const summary = weekly();
    expect(summary.pendingCancels.count).toBe(1);
    expect(summary.tierChanges.week.counts).toEqual(NONE);
    expect(summary.canceledSupporters.count).toBe(0);
    expect(entitlement(user.id)).toEqual(entitled);
    expect(entitled.tier).toBe('supporter');
  });

  it('lists only pending cancels, by Paid-through day then pledge start, with a null Tier where none maps', async () => {
    await supporter('late', ['tier-5'], cancels('2026-11-28T08:00:00.000+00:00'));
    await supporter('early', ['tier-top'], cancels('2026-11-18T23:30:00.000-05:00'));
    await supporter('newer', ['tier-5'], { ...cancels('2026-11-20T01:00:00.000Z'), pledgeStart: '2026-10-01T00:00:00.000Z' });
    await supporter('older', ['tier-5'], { ...cancels('2026-11-20T20:00:00.000Z'), pledgeStart: '2026-02-01T00:00:00.000Z' });
    await supporter('unmapped', ['tier-unknown'], cancels('2026-11-30T08:00:00.000+00:00'));
    await supporter('active', ['tier-5']);
    await supporter('gifted', ['tier-5'], { nextPaymentCents: 0, gifted: true });
    await supporter('declined', ['tier-5'], { patronStatus: 'declined_patron' });
    await supporter('former', [], { patronStatus: 'former_patron' });
    await supporter('free', [], { patronStatus: null });

    const { count, entries } = section();
    expect(count).toBe(5);
    expect(entries.map(({ label, tier, tenure, paidThroughDay }) => ({ label, tier, tenure, paidThroughDay }))).toEqual([
      // 23:30 at UTC-5 is the next UTC day.
      { label: 'p1', tier: 'supporter_top', tenure: 'over_12_months', paidThroughDay: '2026-11-19' },
      // Same day: `older` pledged first.
      { label: 'p2', tier: 'supporter', tenure: '3_to_12_months', paidThroughDay: '2026-11-20' },
      { label: 'p3', tier: 'supporter', tenure: '1_to_3_months', paidThroughDay: '2026-11-20' },
      { label: 'p4', tier: 'supporter', tenure: 'over_12_months', paidThroughDay: '2026-11-28' },
      { label: 'p5', tier: null, tenure: 'unknown', paidThroughDay: '2026-11-30' }
    ]);
  });

  it('holds no account id, Patreon user ID, username, pledge date, or time of day', async () => {
    const user = await supporter('patreon-subject-77', ['tier-5'],
      { ...cancels('2026-11-20T13:37:00.000+00:00'), pledgeStart: '2026-08-03T00:00:00.000+00:00' },
      createUser({ email: 'leaver@example.test' }));
    seedHostedCalls({ subject: 'patreon-subject-77', started_at: '2026-11-02T09:00:00.000Z', turn_id: 'turn-id-4242', user_id: user.id });

    const summary = weekly();
    expect(summary.pendingCancels.count).toBe(1);
    const json = JSON.stringify(summary.pendingCancels);
    for (const value of ['patreon-subject-77', user.id, user.username, 'leaver@example.test', 'turn-id-4242',
      '2026-08-03', '13:37']) expect(json).not.toContain(value);
    expect(summary.pendingCancels.entries[0].paidThroughDay).toBe('2026-11-20');
  });
});

describe('the stored status', () => {
  it('comes from the read at link time, and a failed link-time read stores none', async () => {
    await supporter('p1', ['tier-5'], cancels());
    readFails = true;
    await supporter('p2', ['tier-5'], cancels());

    expect(labels()).toEqual(['p1']);
  });

  it('is written while tier_history is off', async () => {
    Setting.set(TIER_HISTORY, false);
    await supporter('p1', ['tier-5'], cancels());
    Setting.set(TIER_HISTORY, true);

    expect(labels()).toEqual(['p1']);
  });

  it('keeps through a failed read and clears when the member leaves the list', async () => {
    await supporter('p1');
    listShows('p1', ['tier-5'], cancels());
    await readAt('2026-11-09T10:00:00.000Z');
    expect(labels()).toEqual(['p1']);

    readFails = true;
    await readAt('2026-11-10T10:00:00.000Z');
    expect(labels()).toEqual(['p1']);

    readFails = false;
    listShows('p1', null);
    await readAt('2026-11-11T10:00:00.000Z');
    expect(section()).toEqual({ count: 0, entries: [] });
  });

  it('follows the member back to active', async () => {
    await supporter('p1', ['tier-5'], cancels());
    listShows('p1', ['tier-5']);
    await readAt('2026-11-10T10:00:00.000Z');

    expect(section().count).toBe(0);
  });

  it('clears on a webhook ending', async () => {
    await supporter('p1', ['tier-5'], cancels());
    const body = JSON.stringify({ data: { id: 'member-p1', type: 'member', attributes: {},
      relationships: { user: { data: { id: 'p1', type: 'user' } } } } });
    const signature = crypto.createHmac('md5', process.env.PATREON_WEBHOOK_SECRET).update(body).digest('hex');
    readFails = true;

    const res = await request(app).post('/api/patreon/webhook').set('Content-Type', 'application/json')
      .set('X-Patreon-Event', 'members:pledge:delete').set('X-Patreon-Signature', signature).send(body);

    expect(res.status).toBe(200);
    expect(section().count).toBe(0);
  });
});

describe('the section', () => {
  it('is null with recording off', async () => {
    await supporter('p1', ['tier-5'], cancels());
    Setting.set(TIER_HISTORY, false);

    expect(section()).toBeNull();
  });

  it('reads null use when the 14 days start before the usage retention cutoff', async () => {
    await supporter('p1', ['tier-5'], cancels());
    Setting.set(HOSTED_AI, { retentionDays: 10 });

    expect(section().entries[0].use).toBeNull();
    Setting.set(HOSTED_AI, { retentionDays: 15 });
    expect(section().entries[0].use).toMatchObject({ calls: 0 });
  });
});

describe('leaving', () => {
  const fieldsOf = (patreonUserId) => db.prepare(`
    SELECT member_status, paid_through FROM patreon_links WHERE patreon_user_id = ?
  `).get(patreonUserId);
  const storedFields = () => db.prepare(`
    SELECT COUNT(*) FROM patreon_links WHERE member_status IS NOT NULL OR paid_through IS NOT NULL
  `).pluck().get();

  it('removes both fields with the row on unlink', async () => {
    const user = await supporter('p1', ['tier-5'], cancels());
    expect(fieldsOf('p1')).toEqual({ member_status: 'pending_cancel', paid_through: '2026-11-20' });

    expect((await unlink(user)).status).toBe(200);

    expect(fieldsOf('p1')).toBeUndefined();
    expect(storedFields()).toBe(0);
  });

  it('removes both fields with the row on erasure', async () => {
    const user = await supporter('p1', ['tier-5'], cancels());
    expect(fieldsOf('p1')).toEqual({ member_status: 'pending_cancel', paid_through: '2026-11-20' });

    await eraseUser(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id));

    expect(fieldsOf('p1')).toBeUndefined();
    expect(storedFields()).toBe(0);
  });

  it('keeps the fields of the kept link through an account merge', async () => {
    const main = createUser();
    const spare = await supporter('p1', ['tier-5'], cancels());

    await mergeUsers(spare.username, main.username, { dryRun: false });

    expect(section().entries.map(({ label, paidThroughDay }) => ({ label, paidThroughDay })))
      .toEqual([{ label: 'p1', paidThroughDay: '2026-11-20' }]);
  });
});
