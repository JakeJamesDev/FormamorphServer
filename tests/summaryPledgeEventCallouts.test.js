import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';

const require = createRequire(import.meta.url);
const { setPatreonClient, resetPatreonClient } = require('../src/utils/patreon');
const { reconcilePatreon } = require('../src/utils/reconcilePatreon');
const { buildSummary } = require('../src/utils/summary');
const Setting = require('../src/models/Setting');
const { TIER_HISTORY } = require('../src/config/tierHistory');
const { PATREON_RECONCILE_FAILURES, PATREON_HISTORY_READ_DAY } = require('../src/config/settings');

/** `cancel_requests_rise` and `declined_charges_rise`: seeded through the reconcile, read in the weekly Summary. */

const NOW = new Date('2026-11-10T09:00:00.000Z');
const WEEK_BEFORE_DAY = '2026-10-28';
const WEEK_DAY = '2026-11-04';

let events;

beforeEach(() => {
  events = [];
  db.exec('DELETE FROM supporter_totals; DELETE FROM patreon_links');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  setPatreonClient({
    identify: async () => { throw new Error('not used'); },
    tierTitles: async () => ({ via: 'campaign', titles: {} }),
    members: async () => [],
    pledgeHistory: async () => events.map((event) => ({ ...event }))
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

const KINDS = {
  cancel: (day) => ({ date: `${day}T10:00:00.000Z`, type: 'pledge_delete', paymentStatus: null }),
  declined: (day) => ({ date: `${day}T10:00:00.000Z`, type: 'subscription', paymentStatus: 'Declined' })
};

/** An early event makes both weeks covered, so a week with none is a recorded zero. */
const seed = (kind, earlier, current, readAt = '2026-11-09T12:00:00.000Z') => {
  events = [
    { date: '2026-10-01T10:00:00.000Z', type: 'pledge_start', paymentStatus: null },
    ...Array.from({ length: earlier }, () => KINDS[kind](WEEK_BEFORE_DAY)),
    ...Array.from({ length: current }, () => KINDS[kind](WEEK_DAY))
  ];
  vi.setSystemTime(readAt);
  return reconcilePatreon();
};

const calloutsOf = async (kind, earlier, current, readAt) => {
  await seed(kind, earlier, current, readAt);
  return buildSummary('weekly', { endDay: '2026-11-08', now: NOW }).callouts;
};

describe.each([
  ['cancel', 'cancel_requests_rise'],
  ['declined', 'declined_charges_rise']
])('%s: %s', (kind, code) => {
  it('raises more than twice the week before, with the count as value and twice the earlier as limit', async () => {
    expect(await calloutsOf(kind, 2, 5)).toEqual([{ code, value: 5, limit: 4 }]);
  });

  it('raises nothing at exactly twice', async () => {
    expect(await calloutsOf(kind, 2, 4)).toEqual([]);
  });

  it('raises nothing below twice', async () => {
    expect(await calloutsOf(kind, 3, 5)).toEqual([]);
  });

  it('raises at the minimum of 3 after a week with none', async () => {
    expect(await calloutsOf(kind, 0, 3)).toEqual([{ code, value: 3, limit: 0 }]);
  });

  it('raises nothing at 2 events against 0', async () => {
    expect(await calloutsOf(kind, 0, 2)).toEqual([]);
  });

  it('raises nothing when the earlier week is null', async () => {
    events = [KINDS[kind](WEEK_DAY), KINDS[kind](WEEK_DAY), KINDS[kind](WEEK_DAY), KINDS[kind](WEEK_DAY)];
    vi.setSystemTime('2026-11-09T12:00:00.000Z');
    await reconcilePatreon();

    const summary = buildSummary('weekly', { endDay: '2026-11-08', now: NOW });

    expect(summary.pledgeEvents.weekBefore).toBeNull();
    expect(summary.callouts).toEqual([]);
  });

  it('raises nothing when the week is null', async () => {
    vi.setSystemTime('2026-11-09T12:00:00.000Z');
    await reconcilePatreon();

    const summary = buildSummary('weekly', { endDay: '2026-11-08', now: NOW });

    expect(summary.pledgeEvents.week).toBeNull();
    expect(summary.callouts).toEqual([]);
  });

  it('still raises when the last read ended inside the week and the count is over the limit', async () => {
    const summaryCallouts = await calloutsOf(kind, 1, 5, '2026-11-06T12:00:00.000Z');
    const { pledgeEvents } = buildSummary('weekly', { endDay: '2026-11-08', now: NOW });

    expect(pledgeEvents.week.coveredThrough).toBe('2026-11-06');
    expect(summaryCallouts).toEqual([{ code, value: 5, limit: 2 }]);
  });
});

describe('both Callouts', () => {
  it('raise together, each on its own count', async () => {
    events = [
      { date: '2026-10-01T10:00:00.000Z', type: 'pledge_start', paymentStatus: null },
      KINDS.cancel(WEEK_BEFORE_DAY),
      ...Array.from({ length: 3 }, () => KINDS.cancel(WEEK_DAY)),
      KINDS.declined(WEEK_BEFORE_DAY),
      ...Array.from({ length: 4 }, () => KINDS.declined(WEEK_DAY))
    ];
    vi.setSystemTime('2026-11-09T12:00:00.000Z');
    await reconcilePatreon();

    expect(buildSummary('weekly', { endDay: '2026-11-08', now: NOW }).callouts).toEqual([
      { code: 'cancel_requests_rise', value: 3, limit: 2 },
      { code: 'declined_charges_rise', value: 4, limit: 2 }
    ]);
  });
});
