import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { createUser, seedHostedCalls, seedInstalls } from './helpers.js';

const require = createRequire(import.meta.url);
const { buildSummary } = require('../src/utils/summary');
const HostedPause = require('../src/models/HostedPause');
const HostedProviderSpend = require('../src/models/HostedProviderSpend');
const HostedRefusal = require('../src/models/HostedRefusal');
const HostedUsageReport = require('../src/models/HostedUsageReport');
const ActiveInstall = require('../src/models/ActiveInstall');
const Setting = require('../src/models/Setting');
const { HOSTED_AI, MICROS_PER_DOLLAR } = require('../src/config/hostedAi');

const NOW = new Date('2026-12-04T09:00:00.000Z');
const END = '2026-12-03';
const LAST_WEEK = '2026-11-26';
const DAY_BEFORE = '2026-12-02';
const at = (day, time = '12:00:00.000') => `${day}T${time}Z`;

const daily = (options = {}) => buildSummary('daily', { now: NOW, ...options });
const callouts = (code, options) => daily(options).callouts.filter((entry) => entry.code === code);
const calls = (day, count, fields = {}) => seedHostedCalls({ started_at: at(day), ...fields }, count);
const settings = (fields) => Setting.set(HOSTED_AI, fields);

const refusals = (day, code, count, userId = null, promptType = null) => {
  for (let index = 0; index < count; index += 1) {
    HostedRefusal.record({ userId, subject: null, tier: null, code, promptType, at: new Date(at(day)) });
  }
};

const providerDay = (day, providerMicros, recordedMicros) =>
  HostedProviderSpend.record({ day, providerMicros, recordedMicros, readAt: NOW.toISOString() });

beforeEach(() => {
  for (const table of ['hosted_usage', 'hosted_pause', 'hosted_provider_spend', 'hosted_refusals', 'active_install_days', 'active_install_totals']) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
});

describe('the daily Summary', () => {
  it('has the shared top-level keys, ends yesterday, and covers the same weekday last week and 7 days', () => {
    const summary = daily();

    expect(Object.keys(summary)).toEqual(['kind', 'generatedAt', 'endDay', 'callouts', 'end', 'refusedRequests', 'weekBefore', 'mean', 'patreon', 'mail', 'storage', 'queues']);
    expect(summary).toMatchObject({ kind: 'daily', generatedAt: NOW.toISOString(), endDay: END });
    expect(summary.end.day).toBe(END);
    expect(summary.weekBefore.day).toBe(LAST_WEEK);
    expect(summary.mean).toMatchObject({ from: '2026-11-27', to: END });
  });

  it('takes an earlier end day', () => {
    const summary = daily({ endDay: '2026-11-20' });

    expect(summary).toMatchObject({ endDay: '2026-11-20', end: { day: '2026-11-20' }, weekBefore: { day: '2026-11-13' } });
    expect(summary.mean).toMatchObject({ from: '2026-11-14', to: '2026-11-20' });
  });

  it('sums the day’s calls, turns, accounts, spend, failures, refusals, installs, provider spend, and Pause', () => {
    const user = createUser();
    calls(END, 2, { turn_id: 'one-turn', cost_micros: 100 });
    calls(END, 1, { subject: 'subject-b', cost_micros: 300, status: 'error', failure: 'idle_limit' });
    calls(END, 2, { cost_micros: 0, status: 'error', failure: 'upstream_status' });
    calls(END, 1, { cost_micros: 0, status: 'swept' });
    refusals(END, 'budget_exhausted', 3, user.id);
    providerDay(END, 650, 600);
    seedInstalls(END, 4);
    HostedPause.start(END, at(END, '20:00:00.000'));

    expect(daily().end).toEqual({
      day: END,
      activeInstalls: 4,
      hostedAi: {
        calls: 6, turns: 5, accounts: 2, costMicros: 500, providerMicros: 650, failed: 3,
        failures: [{ failure: 'upstream_status', calls: 2 }, { failure: 'idle_limit', calls: 1 }]
      },
      refusals: [{ code: 'budget_exhausted', count: 3, accounts: 1 }],
      windowRefusals: [],
      paused: true,
      bugsFiled: { bugs: 0, crashes: 0 }
    });
  });

  it('never counts rows from today or from after the end day', () => {
    const end = '2026-12-01';
    for (const day of ['2026-12-02', '2026-12-04']) {
      calls(day, 5, { status: 'error', failure: 'idle_limit' });
      refusals(day, 'budget_exhausted', 30);
      providerDay(day, 9_000_000, 1_000_000);
      seedInstalls(day, 7);
      HostedPause.start(day, at(day));
    }
    seedInstalls(end, 1);

    const summary = daily({ endDay: end });

    expect(summary.end).toMatchObject({
      activeInstalls: 1, refusals: [], paused: false,
      hostedAi: { calls: 0, costMicros: 0, failed: 0, providerMicros: null }
    });
    expect(summary.mean.activeInstalls).toBe(1);
    expect(summary.mean.hostedAi).toMatchObject({ calls: 0, costMicros: 0, providerMicros: null });
    // `spend_gap` reads the day before the end day, which holds nothing here.
    expect(summary.callouts.map((entry) => entry.code)).toEqual(['spend_near_ceiling', 'refused_requests_high']);
    expect(summary.callouts.map((entry) => entry.value)).toEqual([null, null]);
  });

  it('lists the day’s window refusals by prompt type, none as null, and no other code', () => {
    const user = createUser();
    refusals(END, 'window_exceeded', 3, user.id, 'narration');
    refusals(END, 'window_exceeded', 1, null, 'narration');
    refusals(END, 'window_exceeded', 2, user.id, 'help');
    refusals(END, 'window_exceeded', 1, user.id);
    refusals(END, 'budget_exhausted', 4, user.id);
    refusals(LAST_WEEK, 'window_exceeded', 5, user.id, 'thinking');

    const summary = daily();

    expect(summary.end.windowRefusals).toEqual([
      { promptType: null, count: 1, accounts: 1 },
      { promptType: 'help', count: 2, accounts: 1 },
      { promptType: 'narration', count: 4, accounts: 1 }
    ]);
    expect(summary.weekBefore.windowRefusals).toEqual([{ promptType: 'thinking', count: 5, accounts: 1 }]);
  });

  it('reads a day nobody called as zero, and counts it in the mean', () => {
    calls(END, 7);

    const summary = daily();

    expect(summary.weekBefore.hostedAi).toEqual({
      calls: 0, turns: 0, accounts: 0, costMicros: 0, failed: 0, failures: [], providerMicros: null
    });
    expect(summary.weekBefore.refusals).toEqual([]);
    expect(summary.mean.hostedAi).toMatchObject({ calls: 1, turns: 1, costMicros: 100, failed: 0 });
  });

  it('reads a day older than the usage retention cutoff as null, and leaves it out of the mean', () => {
    // The cutoff is 09:00 on 2026-11-27, so that day is already part swept.
    settings({ retentionDays: 7 });
    calls('2026-11-27', 50);
    calls(END, 12);
    refusals(LAST_WEEK, 'budget_exhausted', 1);

    const summary = daily();

    expect(summary.weekBefore.hostedAi).toMatchObject({ calls: null, turns: null, accounts: null, costMicros: null, failed: null, failures: null });
    expect(summary.weekBefore.refusals).toBeNull();
    expect(summary.weekBefore.windowRefusals).toBeNull();
    expect(summary.mean.hostedAi.calls).toBe(2);
  });

  it('reads installs before counting began as null, and a later day with none as zero', () => {
    seedInstalls('2026-11-30', 8);

    const summary = daily();

    expect(summary.weekBefore.activeInstalls).toBeNull();
    expect(summary.end.activeInstalls).toBe(0);
    expect(summary.mean.activeInstalls).toBe(2);
  });

  it('means a figure over its measured days only, and is null with none', () => {
    providerDay('2026-11-29', 100, 100);
    providerDay(END, 300, 300);

    const { mean } = daily();

    expect(mean.hostedAi.providerMicros).toBe(200);
    expect(mean.activeInstalls).toBeNull();
  });

  it('reads closed install days from their totals', () => {
    db.prepare("INSERT INTO active_install_totals (kind, period, platform, version, count) VALUES ('day', ?, 'windows', '3.10.0', 12)").run(LAST_WEEK);

    expect(daily().weekBefore.activeInstalls).toBe(12);
  });

  it('names no account, subject, turn, or username', () => {
    const user = createUser({ username: 'daily-private-name' });
    calls(END, 60, { subject: 'private-subject-id', user_id: user.id, turn_id: 'private-turn-id', status: 'error', failure: 'idle_limit' });
    refusals(END, 'budget_exhausted', 25, user.id);
    HostedPause.start(END, at(END));

    const json = JSON.stringify(daily());

    for (const trace of ['private-subject-id', 'private-turn-id', user.id, 'daily-private-name']) {
      expect(json).not.toContain(trace);
    }
  });

  it('writes nothing', () => {
    settings({ dailyCeiling: 1 });
    calls(END, 1, { cost_micros: 5 * MICROS_PER_DOLLAR });
    const before = db.prepare('SELECT total_changes() AS changes').get().changes;

    daily();

    expect(db.prepare('SELECT total_changes() AS changes').get().changes).toBe(before);
  });
});

describe('the bounded reads behind it', () => {
  it('stop at their end, so a late row is never even read', () => {
    for (const day of [END, '2026-12-04']) {
      calls(day, 1, { status: 'error', failure: 'idle_limit' });
      refusals(day, 'budget_exhausted', 1);
      seedInstalls(day, 1);
    }
    db.prepare("INSERT INTO active_install_totals (kind, period, platform, version, count) VALUES ('day', '2026-12-05', 'windows', '3.10.0', 1)").run();
    const range = [at(END, '00:00:00.000'), at('2026-12-04', '00:00:00.000')];

    expect(HostedUsageReport.days(...range).map((row) => row.day)).toEqual([END]);
    expect(HostedUsageReport.failureDays(...range).map((row) => row.day)).toEqual([END]);
    expect(HostedRefusal.days(END, END).map((row) => row.day)).toEqual([END]);
    expect([...ActiveInstall.daysSince(END, END).keys()]).toEqual([END]);
  });
});

describe('installs_drop', () => {
  const installs = (lastWeek, end) => {
    seedInstalls(LAST_WEEK, lastWeek);
    seedInstalls(END, end);
    return callouts('installs_drop');
  };

  it('raises nothing at a 20% drop', () => {
    expect(installs(100, 80)).toEqual([]);
  });

  it('is raised just past 20%, with the drop and the limit', () => {
    expect(installs(100, 79)).toEqual([{ code: 'installs_drop', value: 0.21, limit: 0.2 }]);
  });

  it('raises nothing below the limit', () => {
    expect(installs(100, 90)).toEqual([]);
  });

  it('raises nothing under 100 installs last week', () => {
    expect(installs(99, 1)).toEqual([]);
  });

  it('is raised for a day that fell under the minimum', () => {
    expect(installs(500, 50)).toMatchObject([{ value: 0.9 }]);
  });

  it('is raised for a day with none at all', () => {
    expect(installs(100, 0)).toMatchObject([{ value: 1 }]);
  });

  it('raises nothing with no comparison value', () => {
    seedInstalls(END, 1);

    expect(callouts('installs_drop')).toEqual([]);
  });
});

describe('spend_near_ceiling', () => {
  const spend = (micros) => {
    settings({ dailyCeiling: 10 });
    calls(END, 1, { cost_micros: micros });
    return callouts('spend_near_ceiling');
  };

  it('is raised when the day reached 80% of the ceiling', () => {
    expect(spend(8 * MICROS_PER_DOLLAR)).toEqual([{ code: 'spend_near_ceiling', value: 0.8, limit: 0.8 }]);
  });

  it('is raised at exactly 80% of a ceiling with no exact float product', () => {
    settings({ dailyCeiling: 4.03 });
    calls(END, 1, { cost_micros: 3_224_000 });

    expect(callouts('spend_near_ceiling')).toMatchObject([{ value: 0.8 }]);
  });

  it('raises nothing below it', () => {
    expect(spend(8 * MICROS_PER_DOLLAR - 1)).toEqual([]);
  });

  it('is listed with a null value when no ceiling is set, on an idle day too', () => {
    expect(callouts('spend_near_ceiling')).toEqual([{ code: 'spend_near_ceiling', value: null, limit: 0.8 }]);
  });

  it('raises nothing for a day whose spend is past retention', () => {
    settings({ dailyCeiling: 10, retentionDays: 7 });

    expect(callouts('spend_near_ceiling', { endDay: '2026-11-20' })).toEqual([]);
  });
});

describe('paused', () => {
  it('is raised with the time the Pause started, a lifted one included', () => {
    HostedPause.start(END, at(END, '18:30:00.000'));
    HostedPause.lift(END, at(END, '19:00:00.000'), createUser().id);

    expect(callouts('paused')).toEqual([{ code: 'paused', value: at(END, '18:30:00.000'), limit: null }]);
  });

  it('raises nothing for a Pause on another day', () => {
    HostedPause.start(DAY_BEFORE, at(DAY_BEFORE));

    expect(callouts('paused')).toEqual([]);
  });
});

describe('spend_gap', () => {
  const gap = (providerMicros, recordedMicros, day = DAY_BEFORE) => {
    providerDay(day, providerMicros, recordedMicros);
    return callouts('spend_gap');
  };

  it('raises nothing at a 10% difference', () => {
    expect(gap(1_100_000, 1_000_000)).toEqual([]);
  });

  it('is raised just past 10%, in either direction', () => {
    expect(gap(1_110_000, 1_000_000)).toEqual([{ code: 'spend_gap', value: 0.11, limit: 0.1 }]);
    expect(gap(890_000, 1_000_000)).toEqual([{ code: 'spend_gap', value: 0.11, limit: 0.1 }]);
  });

  it('raises nothing below the limit', () => {
    expect(gap(1_050_000, 1_000_000)).toEqual([]);
  });

  it('raises nothing under $1 recorded', () => {
    expect(gap(9_000_000, 999_999)).toEqual([]);
  });

  it('compares the day before the end day, never the end day', () => {
    expect(gap(9_000_000, 1_000_000, END)).toEqual([]);
  });

  it('compares the two sums of the stored read, not the usage rows', () => {
    calls(DAY_BEFORE, 1, { cost_micros: 9_000_000 });

    expect(gap(1_000_000, 1_000_000)).toEqual([]);
  });
});

describe('failure_rate', () => {
  const rate = (total, failed) => {
    calls(END, total - failed);
    calls(END, failed, { status: 'error', failure: 'idle_limit' });
    return callouts('failure_rate');
  };

  it('raises nothing at 5%', () => {
    expect(rate(60, 3)).toEqual([]);
  });

  it('is raised just past 5%', () => {
    expect(rate(50, 3)).toEqual([{ code: 'failure_rate', value: 0.06, limit: 0.05 }]);
  });

  it('raises nothing below the limit', () => {
    expect(rate(100, 4)).toEqual([]);
  });

  it('raises nothing under 50 calls', () => {
    expect(rate(49, 49)).toEqual([]);
  });
});

describe('refusals_rise', () => {
  const rise = (lastWeek, end) => {
    refusals(LAST_WEEK, 'budget_exhausted', lastWeek);
    refusals(END, 'budget_exhausted', end);
    return callouts('refusals_rise');
  };

  it('raises nothing at twice last week', () => {
    expect(rise(15, 30)).toEqual([]);
  });

  it('is raised just past twice, with the count, the limit, and the code', () => {
    expect(rise(15, 31)).toEqual([{ code: 'refusals_rise', value: 31, limit: 30, refusal: 'budget_exhausted' }]);
  });

  it('raises nothing below the limit', () => {
    expect(rise(15, 25)).toEqual([]);
  });

  it('raises nothing under 20 refusals', () => {
    expect(rise(1, 19)).toEqual([]);
  });

  it('is raised at 20 with none last week', () => {
    expect(rise(0, 20)).toMatchObject([{ value: 20, limit: 0 }]);
  });

  it('judges each code on its own', () => {
    refusals(LAST_WEEK, 'budget_exhausted', 40);
    refusals(END, 'budget_exhausted', 30);
    refusals(END, 'too_many_requests', 21);

    expect(callouts('refusals_rise')).toEqual([{ code: 'refusals_rise', value: 21, limit: 0, refusal: 'too_many_requests' }]);
  });

  it('raises nothing when last week is past retention', () => {
    settings({ retentionDays: 7 });

    expect(rise(0, 50)).toEqual([]);
  });
});
