import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';

const require = createRequire(import.meta.url);
const { buildSummary } = require('../src/utils/summary');
const { networkHash } = require('../src/utils/recordSignal');
const RefusedRequest = require('../src/models/RefusedRequest');
const HostedRefusal = require('../src/models/HostedRefusal');
const Setting = require('../src/models/Setting');
const { REFUSED_REQUESTS_SINCE } = require('../src/config/refusedRequests');
const { REFUSAL_ALERT_LEVEL } = require('../src/config/refusalAlert');

/**
 * `refusedRequests` in the daily Summary, from rows seeded for a past day.
 */

const NOW = new Date('2026-12-04T09:00:00.000Z');
const END = '2026-12-03';

const daily = (options = {}) => buildSummary('daily', { now: NOW, ...options });
const address = (index) => `198.51.100.${index}`;

const seed = (day, index, { unauthorized = 0, forbidden = 0, notFound = 0, tooMany = 0 }) =>
  RefusedRequest.add([{ day, networkHash: networkHash(address(index)), unauthorized, forbidden, notFound, tooMany }]);

const countingSince = (day) => Setting.set(REFUSED_REQUESTS_SINCE, day);

beforeEach(() => {
  db.prepare('DELETE FROM hosted_refusals').run();
  db.prepare('DELETE FROM settings WHERE key = ?').run(REFUSAL_ALERT_LEVEL);
});

describe('refusedRequests in the daily Summary', () => {
  it('lists the five highest per-network totals of the end day, each with its four figures', () => {
    countingSince('2026-11-20');
    seed(END, 1, { notFound: 40 });
    seed(END, 2, { unauthorized: 3, forbidden: 5, notFound: 7, tooMany: 11 });
    seed(END, 3, { forbidden: 1 });
    seed(END, 4, { tooMany: 9 });
    seed(END, 5, { unauthorized: 2 });
    seed(END, 6, { notFound: 4 });
    seed('2026-12-02', 7, { notFound: 500 });

    expect(daily().refusedRequests).toEqual([
      { total: 40, unauthorized: 0, forbidden: 0, notFound: 40, tooMany: 0 },
      { total: 26, unauthorized: 3, forbidden: 5, notFound: 7, tooMany: 11 },
      { total: 9, unauthorized: 0, forbidden: 0, notFound: 0, tooMany: 9 },
      { total: 4, unauthorized: 0, forbidden: 0, notFound: 4, tooMany: 0 },
      { total: 2, unauthorized: 2, forbidden: 0, notFound: 0, tooMany: 0 }
    ]);
  });

  it('is an empty list for a counted day with no refused request', () => {
    countingSince(END);
    seed('2026-12-02', 1, { notFound: 3 });

    expect(daily().refusedRequests).toEqual([]);
  });

  it('is null before the first counting day', () => {
    seed('2026-12-02', 1, { notFound: 3 });
    expect(daily({ endDay: '2026-12-02' }).refusedRequests).toBeNull();

    countingSince(END);
    expect(daily({ endDay: '2026-12-02' }).refusedRequests).toBeNull();
    expect(daily().refusedRequests).toEqual([]);
  });

  it('is null for a day past retention, the days the sweep deletes', () => {
    countingSince('2026-10-01');
    seed('2026-11-05', 1, { notFound: 3 });
    seed('2026-11-06', 1, { notFound: 5 });

    expect(daily({ endDay: '2026-11-05' }).refusedRequests).toBeNull();
    expect(daily({ endDay: '2026-11-06' }).refusedRequests).toEqual([
      { total: 5, unauthorized: 0, forbidden: 0, notFound: 5, tooMany: 0 }
    ]);
  });

  it('holds no network hash anywhere in the Summary', () => {
    countingSince('2026-11-20');
    seed(END, 1, { notFound: 2 });
    seed(END, 2, { notFound: 2 });

    const json = JSON.stringify(daily());

    expect(db.prepare('SELECT COUNT(*) FROM refused_requests').pluck().get()).toBe(2);
    expect(json).not.toContain(networkHash(address(1)));
    expect(json).not.toContain(networkHash(address(2)));
    expect(json).not.toContain(address(1));
  });

  it('leaves the existing refusals key as it was', () => {
    countingSince('2026-11-20');
    seed(END, 1, { notFound: 2 });
    HostedRefusal.record({ userId: null, subject: null, tier: null, code: 'budget_exhausted', at: new Date(`${END}T12:00:00.000Z`) });

    expect(daily().end.refusals).toEqual([{ code: 'budget_exhausted', count: 1, accounts: 0 }]);
  });

  it('breaks a tie between equal totals by the stored hash', () => {
    countingSince('2026-11-20');
    const tied = [1, 2, 3].map((index) => ({ index, hash: networkHash(address(index)) }));
    tied.forEach(({ index }) => seed(END, index, { notFound: index, tooMany: 4 - index }));
    const order = [...tied].sort((a, b) => (a.hash < b.hash ? -1 : 1)).map(({ index }) => index);

    expect(daily().refusedRequests.map((entry) => entry.notFound)).toEqual(order);
  });
});

describe('the refused_requests_high Callout', () => {
  const high = (options) => daily(options).callouts.filter((entry) => entry.code === 'refused_requests_high');
  const setLevel = (count) => Setting.set(REFUSAL_ALERT_LEVEL, { count, windowMinutes: 10 });

  it('is listed with a null value while the level is not set', () => {
    countingSince('2026-11-20');
    seed(END, 1, { notFound: 500 });

    expect(high()).toEqual([{ code: 'refused_requests_high', value: null, limit: null }]);
  });

  it('is raised when the highest total is more than the level count, not when under or equal', () => {
    countingSince('2026-11-20');
    setLevel(10);
    seed(END, 1, { notFound: 4, forbidden: 5 });
    seed(END, 2, { notFound: 3 });
    expect(high()).toEqual([]);

    seed(END, 1, { forbidden: 1 });
    expect(high()).toEqual([]);

    seed(END, 1, { tooMany: 1 });
    expect(high()).toEqual([{ code: 'refused_requests_high', value: 11, limit: 10 }]);
  });

  it('is one Callout for the day, however many networks are over', () => {
    countingSince('2026-11-20');
    setLevel(10);
    [1, 2, 3].forEach((index) => seed(END, index, { notFound: 20 + index }));

    expect(high()).toEqual([{ code: 'refused_requests_high', value: 23, limit: 10 }]);
  });

  it('is not raised on a counted day with none refused, nor on a day not counted', () => {
    setLevel(1);
    seed('2026-12-02', 1, { notFound: 50 });
    expect(high({ endDay: '2026-12-02' })).toEqual([]);

    countingSince(END);
    expect(high()).toEqual([]);
  });
});
