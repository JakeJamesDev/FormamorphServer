import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { createUser, seedHostedCalls, seedInstalls } from './helpers.js';

const require = createRequire(import.meta.url);
const { buildSummary } = require('../src/utils/summary');
const ActiveInstall = require('../src/models/ActiveInstall');
const FunnelTotal = require('../src/models/FunnelTotal');
const Setting = require('../src/models/Setting');
const TierChange = require('../src/models/TierChange');
const { HOSTED_AI } = require('../src/config/hostedAi');
const { TIER_HISTORY } = require('../src/config/tierHistory');

/** The `weekly` Summary's trends. The week is 11-27 to 12-03, and the week before is 11-20 to 11-26. */

const NOW = new Date('2026-12-04T09:00:00.000Z');
const END = '2026-12-03';
const TODAY = '2026-12-04';
const at = (day, time = '12:00:00.000') => `${day}T${time}Z`;

const weekly = (options = {}) => buildSummary('weekly', { now: NOW, ...options });

const install = (day, hash, platform = 'windows', version = '3.10.0') =>
  db.prepare('INSERT INTO active_install_days (day, hash, platform, version) VALUES (?, ?, ?, ?)').run(day, hash, platform, version);

const funnel = (day, step, count = 1) => {
  for (let index = 0; index < count; index += 1) FunnelTotal.increment(day, step);
};

const calls = (day, count, fields = {}, time) => seedHostedCalls({ started_at: at(day, time), ...fields }, count);

const recordingFrom = (iso) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(iso);
  Setting.set(TIER_HISTORY, true);
  vi.useRealTimers();
};

const cancel = (day, count) => {
  for (let index = 0; index < count; index += 1) {
    TierChange.record({
      subject: `patron-${day}-${index}`, tierBefore: 'supporter', tierAfter: null,
      pledgeStartBefore: '2025-01-01T00:00:00.000Z', cause: 'patreon', at: at(day)
    });
  }
};

beforeEach(() => {
  for (const table of ['hosted_usage', 'funnel_totals', 'active_install_days', 'active_install_totals',
    'active_install_language_totals', 'tier_changes']) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
});

afterEach(() => {
  vi.useRealTimers();
});

describe('active installs', () => {
  it('gives each day and the mean of measured days, with null before counting and zero after it', () => {
    seedInstalls('2026-11-24', 6);
    seedInstalls('2026-11-26', 3);
    seedInstalls('2026-11-27', 14);

    const { week, weekBefore } = weekly().activeInstalls;

    expect(weekBefore.days.map((row) => row.activeInstalls)).toEqual([null, null, null, null, 6, 0, 3]);
    expect(weekBefore).toMatchObject({ from: '2026-11-20', to: '2026-11-26', meanDaily: 3 });
    expect(week.days.map((row) => row.activeInstalls)).toEqual([14, 0, 0, 0, 0, 0, 0]);
    expect(week).toMatchObject({ from: '2026-11-27', to: END, meanDaily: 2 });
  });

  it('is null for a week and a month before counting began', () => {
    seedInstalls('2026-12-01', 1);

    const section = weekly({ endDay: '2026-11-20' }).activeInstalls;

    expect(section.week.meanDaily).toBeNull();
    expect(section.week.days.every((row) => row.activeInstalls === null)).toBe(true);
    expect(section.months).toEqual([{ month: '2026-11', through: '2026-11-20', activeInstalls: null }]);
  });

  it('counts a live month once per install up to the end day, then each earlier month, newest first', () => {
    install('2026-10-05', 'old');
    install('2026-11-10', 'a');
    install('2026-11-11', 'a');
    install('2026-11-12', 'b');
    install('2026-12-01', 'c');
    install(END, 'c');
    install(TODAY, 'd');

    expect(weekly().activeInstalls.months).toEqual([
      { month: '2026-12', through: END, activeInstalls: 1 },
      { month: '2026-11', through: '2026-11-30', activeInstalls: 2 },
      { month: '2026-10', through: '2026-10-31', activeInstalls: 1 }
    ]);
    expect(weekly({ endDay: '2026-11-11' }).activeInstalls.months[0])
      .toEqual({ month: '2026-11', through: '2026-11-11', activeInstalls: 1 });
  });

  it('reads a closed month, and gives null when it counted a day after the end day', () => {
    install('2026-11-10', 'a');
    install('2026-11-18', 'b');
    ActiveInstall.closeMonthsBefore('2026-12');

    expect(weekly({ endDay: '2026-11-15' }).activeInstalls.months[0])
      .toEqual({ month: '2026-11', through: '2026-11-15', activeInstalls: null });
    expect(weekly({ endDay: '2026-11-18' }).activeInstalls.months[0])
      .toEqual({ month: '2026-11', through: '2026-11-18', activeInstalls: 2 });
    expect(weekly().activeInstalls.months[1]).toEqual({ month: '2026-11', through: '2026-11-30', activeInstalls: 2 });
  });

  it('gives at most 12 months', () => {
    for (let month = 1; month <= 12; month += 1) install(`2025-${String(month).padStart(2, '0')}-02`, `h${month}`);
    install('2026-11-02', 'now');

    const { months } = weekly().activeInstalls;

    expect(months).toHaveLength(12);
    expect(months[0].month).toBe('2026-12');
    expect(months[11].month).toBe('2025-03');
  });
});

describe('Builds', () => {
  it('gives each platform and version its mean daily installs over each week’s measured days', () => {
    install('2026-11-25', 'a', 'windows', '3.9.0');
    install('2026-11-25', 'b', 'windows', '3.9.0');
    install('2026-11-26', 'c', 'android', '3.9.0');
    for (let index = 0; index < 7; index += 1) install('2026-11-28', `n${index}`, 'windows', '3.10.0');
    install(END, 'o', 'windows', '3.9.0');
    install(TODAY, 'today', 'web', '4.0.0');

    expect(weekly().builds).toEqual({
      week: [
        { platform: 'windows', version: '3.10.0', meanDaily: 1 },
        { platform: 'windows', version: '3.9.0', meanDaily: 1 / 7 }
      ],
      weekBefore: [
        { platform: 'windows', version: '3.9.0', meanDaily: 1 },
        { platform: 'android', version: '3.9.0', meanDaily: 0.5 }
      ]
    });
  });

  it('is null for a week with no measured day', () => {
    install('2026-11-28', 'a');

    expect(weekly().builds.weekBefore).toBeNull();
  });
});

describe('the offer funnel', () => {
  const count = (week, source, step) => week.steps.find((row) => row.source === source && row.step === step).count;

  it('counts each step and source per week, a missing pair as zero, and no day past the end day', () => {
    funnel('2026-11-19', 'setup_offer_shown', 9);
    funnel('2026-11-20', 'setup_offer_shown', 2);
    funnel('2026-11-26', 'offer_shown', 3);
    funnel('2026-11-27', 'setup_offer_shown', 4);
    funnel(END, 'locked_patreon_click', 1);
    funnel(TODAY, 'setup_offer_shown', 50);

    const { week, weekBefore } = weekly().funnel;

    expect(week).toMatchObject({ from: '2026-11-27', to: END, recordedFrom: '2026-11-27' });
    expect(week.steps).toHaveLength(22);
    expect(count(week, 'setup', 'offer_shown')).toBe(4);
    expect(count(week, 'locked', 'patreon_click')).toBe(1);
    expect(count(week, 'demo', 'offer_shown')).toBe(0);
    expect(count(weekBefore, 'setup', 'offer_shown')).toBe(2);
    expect(count(weekBefore, null, 'offer_shown')).toBe(3);
    expect(Object.keys(week.steps[0])).toEqual(['source', 'step', 'count']);
  });

  it('is null for a week before the first stored day, and says where a late week starts', () => {
    funnel('2026-11-30', 'offer_shown');

    const { week, weekBefore } = weekly().funnel;

    expect(week.recordedFrom).toBe('2026-11-30');
    expect(weekBefore).toBeNull();
  });
});

describe('the setup steps', () => {
  const count = (week, source, step) => week.steps.find((row) => row.source === source && row.step === step).count;

  it('counts each step and source per week, apart from the offer', () => {
    funnel('2026-11-20', 'web_setup_play', 2);
    funnel('2026-11-27', 'desktop_setup_demo_now', 4);
    funnel('2026-11-27', 'offer_shown', 1);
    funnel(TODAY, 'desktop_setup_demo_now', 50);

    const { funnel: offer, setupSteps } = weekly();

    expect(setupSteps.week).toMatchObject({ from: '2026-11-27', to: END, recordedFrom: '2026-11-27' });
    expect(setupSteps.week.steps).toHaveLength(16);
    expect(count(setupSteps.week, 'desktop_setup', 'demo_now')).toBe(4);
    expect(count(setupSteps.weekBefore, 'web_setup', 'play')).toBe(2);
    expect(offer.week.steps).toHaveLength(22);
  });

  it('is not measured before the first setup step, although offer steps are older', () => {
    funnel('2026-11-20', 'offer_shown');
    funnel('2026-11-30', 'web_setup_shown');

    const { setupSteps } = weekly();

    expect(setupSteps.week.recordedFrom).toBe('2026-11-30');
    expect(setupSteps.weekBefore).toBeNull();
  });

  it('does not make the offer read as measured before its own first step', () => {
    funnel('2026-11-20', 'web_setup_shown');
    funnel('2026-11-30', 'offer_shown');

    const { funnel: offer } = weekly();

    expect(offer.week.recordedFrom).toBe('2026-11-30');
    expect(offer.weekBefore).toBeNull();
  });
});

describe('Formamorph AI per Tier', () => {
  it('sums spend, turns, and accounts under each row’s Tier, inside each week only', () => {
    calls('2026-11-19', 5, { cost_micros: 999 });
    calls('2026-11-20', 1, { cost_micros: 10 }, '00:00:00.000');
    calls('2026-11-26', 1, { cost_micros: 20 }, '23:59:59.999');
    calls('2026-11-27', 2, { turn_id: 'turn', cost_micros: 100 });
    calls('2026-11-28', 1, { tier: 'supporter_plus', cost_micros: 300 });
    calls(END, 1, { subject: 'subject-b', cost_micros: 50 }, '23:59:59.999');
    calls(TODAY, 4, { cost_micros: 999 }, '00:00:00.000');

    const { week, weekBefore } = weekly().hostedAi;

    expect(week).toEqual({
      from: '2026-11-27',
      to: END,
      tiers: [
        { tier: 'supporter', costMicros: 250, turns: 2, accounts: 2 },
        { tier: 'supporter_plus', costMicros: 300, turns: 1, accounts: 1 },
        { tier: 'supporter_top', costMicros: 0, turns: 0, accounts: 0 }
      ]
    });
    expect(weekBefore.tiers[0]).toEqual({ tier: 'supporter', costMicros: 30, turns: 2, accounts: 1 });
  });

  it('moves both weeks with the end day', () => {
    calls('2026-11-13', 1, { cost_micros: 7 });
    calls('2026-11-20', 1, { cost_micros: 8 });
    calls('2026-11-21', 1, { cost_micros: 999 });

    const summary = weekly({ endDay: '2026-11-20' });

    expect(summary.hostedAi.week).toMatchObject({ from: '2026-11-14', to: '2026-11-20' });
    expect(summary.hostedAi.week.tiers[0].costMicros).toBe(8);
    expect(summary.hostedAi.weekBefore.tiers[0].costMicros).toBe(7);
    expect(summary.activeInstalls.weekBefore).toMatchObject({ from: '2026-11-07', to: '2026-11-13' });
    expect(summary.funnel).toEqual({ week: null, weekBefore: null });
  });

  it('is null for a week with any day past the usage retention cutoff', () => {
    // 14 days before the clock is 11-20 09:00, so 11-20 may have lost rows.
    Setting.set(HOSTED_AI, { retentionDays: 14 });
    calls('2026-11-21', 1);

    const { week, weekBefore } = weekly().hostedAi;

    expect(week).not.toBeNull();
    expect(weekBefore).toBeNull();
  });
});

describe('cancellations_rise', () => {
  const raised = (earlier, current, since = '2026-11-10T00:00:00.000Z') => {
    recordingFrom(since);
    cancel('2026-11-23', earlier);
    cancel('2026-11-30', current);
    return weekly().callouts;
  };

  it('raises more than twice the week before', () => {
    expect(raised(2, 5)).toEqual([{ code: 'cancellations_rise', value: 5, limit: 4 }]);
  });

  it('raises nothing at exactly twice', () => {
    expect(raised(2, 4)).toEqual([]);
  });

  it('raises nothing below twice', () => {
    expect(raised(3, 5)).toEqual([]);
  });

  it('raises at the minimum of 3 after a week with none', () => {
    expect(raised(0, 3)).toEqual([{ code: 'cancellations_rise', value: 3, limit: 0 }]);
  });

  it('raises nothing under the minimum', () => {
    expect(raised(0, 2)).toEqual([]);
  });

  it('raises nothing when the earlier week has no recorded day', () => {
    expect(raised(0, 5, '2026-11-26T12:00:00.000Z')).toEqual([]);
    expect(weekly().tierChanges.weekBefore).toBeNull();
  });

  it('raises nothing when the earlier week is recorded from a later day than its first', () => {
    expect(raised(0, 5, '2026-11-20T12:00:00.000Z')).toEqual([]);
    expect(weekly().tierChanges.weekBefore.recordedFrom).toBe('2026-11-21');
  });

  it('raises when the earlier week is recorded from its first day', () => {
    expect(raised(0, 5, '2026-11-19T12:00:00.000Z')).toHaveLength(1);
  });
});

describe('identity', () => {
  it('puts no account id, Spend subject, turn id, or username in the JSON', () => {
    const user = createUser();
    calls(END, 1, { subject: 'patreon-user-4417', user_id: user.id, turn_id: 'turn-8812' });
    recordingFrom('2026-11-10T00:00:00.000Z');
    TierChange.record({
      subject: 'patreon-user-9930', tierBefore: 'supporter', tierAfter: null,
      pledgeStartBefore: '2025-03-17T00:00:00.000Z', cause: 'patreon', at: at(END)
    });

    const summary = weekly();
    const json = JSON.stringify(summary);

    expect(summary.hostedAi.week.tiers[0].accounts).toBe(1);
    expect(summary.tierChanges.week.counts.canceled).toBe(1);
    for (const secret of [user.id, user.username, 'patreon-user-4417', 'patreon-user-9930', 'turn-8812', '2025-03-17']) {
      expect(json).not.toContain(secret);
    }
  });
});
