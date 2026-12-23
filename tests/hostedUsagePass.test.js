import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';

const require = createRequire(import.meta.url);
const { readUsage } = require('../src/utils/hostedUsagePass');
const HostedUsageReport = require('../src/models/HostedUsageReport');

/** The report's single read. The report tests cover its figures; these cover its edges and its match with the Summary. */

const SINCE = '2026-11-05T00:00:00.000Z';
const SPANS = { since: SINCE, week: '2026-11-09T00:00:00.000Z', month: '2026-11-01T00:00:00.000Z', accountDaysFrom: '2026-11-01T00:00:00.000Z' };
/** Every span starts with the range, so the read itself starts there. */
const RANGE_ONLY = { since: SINCE, week: SINCE, month: SINCE, accountDaysFrom: SINCE };
const END = '2026-11-12T00:00:00.000Z';

const call = (fields = {}) => {
  const row = {
    subject: 's1', turn_id: 't1', tier: 'supporter', prompt_type: 'summary', estimated_prompt_tokens: 1, cost_micros: 100,
    started_at: '2026-11-10T12:00:00.000Z', status: 'ok', client_version: '1.0.0', ...fields
  };
  const names = Object.keys(row);
  db.prepare(`INSERT INTO hosted_usage (${names.join(', ')}) VALUES (${names.map((name) => `@${name}`).join(', ')})`).run(row);
};

const quiet = (spans) => readUsage(spans, 5).clients.map((row) => [row.clientVersion, row.turnsWithoutNarration]);

beforeEach(() => {
  db.prepare('DELETE FROM hosted_usage').run();
});

describe('reading the usage rows once', () => {
  it('sums days and tiers as the Summary does', () => {
    for (let index = 0; index < 60; index += 1) {
      call({
        subject: `s${index % 7}`, turn_id: `t${index % 23}`, tier: index % 3 ? 'supporter' : 'supporter_plus', cost_micros: index,
        started_at: new Date(Date.parse('2026-11-02T05:00:00.000Z') + index * 4 * 3_600_000 - (index % 5) * 7_200_000).toISOString(),
        stopped: index % 4 ? 0 : 1, status: index % 6 ? 'ok' : 'open'
      });
    }

    const usage = readUsage(SPANS, 5);

    expect(usage.days.length).toBeGreaterThan(5);
    expect(usage.days).toEqual(HostedUsageReport.days(SPANS.since, END));
    expect(usage.tiers).toHaveLength(2);
    expect(usage.tiers).toEqual(HostedUsageReport.tiers(SPANS.week, END));
  });

  it('leaves out a turn whose narration ran just before the read starts', () => {
    call({ turn_id: 'edge', prompt_type: 'narration', started_at: '2026-11-04T23:59:58.000Z' });
    call({ turn_id: 'edge', started_at: '2026-11-05T00:00:02.000Z' });
    call({ turn_id: 'inside', started_at: '2026-11-05T00:00:03.000Z' });

    expect(quiet(RANGE_ONLY)).toEqual([['1.0.0', 1]]);
  });

  it('keeps two subjects apart when they send the same turn id, on both sides of the edge', () => {
    call({ subject: 's1', turn_id: 'same', prompt_type: 'narration', started_at: '2026-11-04T23:59:58.000Z' });
    call({ subject: 's2', turn_id: 'same', started_at: '2026-11-05T00:00:02.000Z' });
    call({ subject: 's3', turn_id: 'same', prompt_type: 'narration', started_at: '2026-11-05T00:00:03.000Z' });

    expect(quiet(RANGE_ONLY)).toEqual([['1.0.0', 1]]);
  });

  it('counts the month\'s accounts from before the range, and none from the month before', () => {
    const spans = { ...SPANS, accountDaysFrom: '2026-10-31T00:00:00.000Z' };
    call({ subject: 'older', started_at: '2026-10-30T23:59:59.999Z' });
    call({ subject: 'eve', started_at: '2026-10-31T23:59:59.999Z' });
    call({ subject: 'first', started_at: '2026-11-01T00:00:00.000Z' });
    call({ subject: 'first', started_at: '2026-11-01T09:00:00.000Z' });

    // No row is in the range or the week yet.
    expect(readUsage(spans, 5)).toMatchObject({ accountDays: new Map([['2026-10-31', 1], ['2026-11-01', 1]]), monthAccounts: 1, days: [], subjects: [] });

    call({ subject: 'first', started_at: '2026-11-10T12:00:00.000Z' });
    call({ subject: 'late', started_at: '2026-11-10T12:00:01.000Z' });
    const usage = readUsage(spans, 5);

    expect(usage.accountDays).toEqual(new Map([['2026-10-31', 1], ['2026-11-01', 1], ['2026-11-10', 2]]));
    expect(usage.monthAccounts).toBe(2);
    expect(usage.totals).toMatchObject({ calls: 2, accounts: 2 });
  });

  it('reads back to the start of the budget week when the range is shorter', () => {
    call({ started_at: '2026-11-09T00:00:00.000Z' });
    call({ turn_id: 't2', started_at: '2026-11-12T08:00:00.000Z' });

    const usage = readUsage({ ...SPANS, since: '2026-11-12T00:00:00.000Z' }, 5);

    expect(usage.totals.calls).toBe(1);
    expect(usage.subjects).toMatchObject([{ turns: 2, costMicros: 200 }]);
    expect(usage.tiers).toMatchObject([{ turns: 2, costMicros: 200 }]);
  });

  it('takes a subject\'s tier from its latest start time, not its last row', () => {
    call({ tier: 'supporter_plus', started_at: '2026-11-10T12:00:02.000Z' });
    call({ tier: 'supporter', started_at: '2026-11-10T12:00:01.000Z' });

    expect(readUsage(SPANS, 5).subjects).toMatchObject([{ subject: 's1', tier: 'supporter_plus' }]);
  });

  it('gives no allowance spend to a subject with stopped attempts only', () => {
    call({ stopped: 1 });

    expect(readUsage(SPANS, 5).subjects).toMatchObject([{ costMicros: 100, allowanceMicros: null }]);
  });

  it('keeps the later call where two of the slowest tie', () => {
    for (const promptType of ['summary', 'help', 'skill']) call({ prompt_type: promptType, first_token_ms: 500 });

    expect(readUsage(SPANS, 2).slowest.map((row) => row.promptType)).toEqual(['skill', 'help']);
  });
});
