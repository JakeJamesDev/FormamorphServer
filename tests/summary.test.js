import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { createUser, seedFeedback } from './helpers.js';

const require = createRequire(import.meta.url);
const { buildSummary } = require('../src/utils/summary');
const { BUG_GROUPS, ENDED_BUG_STATUSES } = require('../src/config/summary');
const Feedback = require('../src/models/Feedback');
const { DAY_MS } = require('../src/config/time');

const NOW = new Date('2026-12-04T09:00:00.000Z');
const daysAgo = (days) => new Date(NOW.getTime() - days * DAY_MS).toISOString();

const bugs = () => buildSummary('bugs', { endDay: '2026-12-03', now: NOW }).bugs;
const numbers = (list) => list.map((bug) => bug.number);

describe('the bugs Summary', () => {
  it('has the shared top-level keys, no end day, and no Callouts', () => {
    const summary = buildSummary('bugs', { endDay: '2026-12-03', now: NOW });

    expect(Object.keys(summary)).toEqual(['kind', 'generatedAt', 'endDay', 'callouts', 'bugs']);
    expect(summary).toMatchObject({ kind: 'bugs', generatedAt: NOW.toISOString(), endDay: null, callouts: [] });
    expect(summary.bugs.readAt).toBe(NOW.toISOString());
  });

  it('sorts each open status into the group it waits on', () => {
    const open = seedFeedback({ status: 'open', createdAt: daysAgo(90) });
    const confirmed = seedFeedback({ status: 'confirmed', createdAt: daysAgo(60) });
    const needInfo = seedFeedback({ status: 'need_info', createdAt: daysAgo(30) });
    const pending = seedFeedback({ status: 'pending_release', createdAt: daysAgo(20) });

    const { open: groups } = bugs();

    expect(numbers(groups.waitsOnUs)).toEqual([open.number, confirmed.number]);
    expect(numbers(groups.waitsOnReporter)).toEqual([needInfo.number]);
    expect(numbers(groups.waitsOnRelease)).toEqual([pending.number]);
  });

  it('places every bug status in exactly one group or among the ended', () => {
    const placed = [...Object.values(BUG_GROUPS).flat(), ...ENDED_BUG_STATUSES];

    expect([...placed].sort()).toEqual([...Feedback.STATUSES.bug].sort());
  });

  it('lists an ended bug only when its last update is inside 7 days, as an estimate', () => {
    const resolved = seedFeedback({ status: 'resolved', createdAt: daysAgo(40), updatedAt: daysAgo(6) });
    const wontfix = seedFeedback({ status: 'wontfix', createdAt: daysAgo(40), updatedAt: daysAgo(7) });
    seedFeedback({ status: 'duplicate', createdAt: daysAgo(40), updatedAt: daysAgo(7.01) });
    seedFeedback({ status: 'resolved', createdAt: daysAgo(40), updatedAt: daysAgo(30) });

    const { ended, open } = bugs();

    expect(ended.estimate).toBe(true);
    expect(ended.since).toBe(daysAgo(7));
    expect(numbers(ended.bugs)).toEqual([resolved.number, wontfix.number]);
    expect(Object.values(open).flat()).toEqual([]);
  });

  it('carries each bug’s fields, with the version and platform of its diagnostics', () => {
    seedFeedback({
      title: 'Crash on load', body: 'The world will not open', category: 'crash', status: 'confirmed',
      diagnostics: { version: '2.8.0', platform: 'desktop' }, createdAt: daysAgo(3), updatedAt: daysAgo(1), replies: 2
    });
    seedFeedback({ title: 'No diagnostics', createdAt: daysAgo(2) });

    const [withDiagnostics, without] = bugs().open.waitsOnUs;

    expect(withDiagnostics).toEqual({
      number: 1, title: 'Crash on load', body: 'The world will not open', category: 'crash', status: 'confirmed',
      clientVersion: '2.8.0', platform: 'desktop', createdAt: daysAgo(3), updatedAt: daysAgo(1), replies: 2
    });
    expect(without).toMatchObject({ clientVersion: null, platform: null, replies: 0 });
  });

  it('leaves out the reporter and every other diagnostics value', () => {
    const reporter = createUser({ username: 'reporter-name', email: 'reporter@example.test' });
    seedFeedback({
      reporter, status: 'open', createdAt: daysAgo(2),
      diagnostics: { version: '2.8.0', platform: 'desktop', system: 'SecretOS 11', gpu: 'Hidden GPU 9000' }
    });

    const json = JSON.stringify(buildSummary('bugs', { now: NOW }));

    for (const value of [reporter.id, 'reporter-name', 'reporter@example.test', 'SecretOS 11', 'Hidden GPU 9000']) {
      expect(json).not.toContain(value);
    }
    expect(json).not.toMatch(/"reporter/i);
  });

  it('reads a version or platform that is not text as null, so no other diagnostics ride inside it', () => {
    seedFeedback({
      status: 'open', createdAt: daysAgo(2),
      diagnostics: { version: { system: 'SecretOS 11' }, platform: ['Hidden GPU 9000'] }
    });

    const [bug] = bugs().open.waitsOnUs;

    expect(bug).toMatchObject({ clientVersion: null, platform: null });
  });

  it('lists no suggestions or questions', () => {
    seedFeedback({ type: 'suggestion', category: 'gameplay', status: 'open', createdAt: daysAgo(2) });
    seedFeedback({ type: 'question', category: 'setup', status: 'open', createdAt: daysAgo(2) });
    seedFeedback({ type: 'suggestion', category: 'gameplay', status: 'pending_release', createdAt: daysAgo(2) });

    const section = bugs();

    expect([...Object.values(section.open).flat(), ...section.ended.bugs]).toEqual([]);
  });

  it('writes nothing', () => {
    seedFeedback({ status: 'open', createdAt: daysAgo(2), replies: 1 });
    const before = db.prepare('SELECT total_changes() AS changes').get().changes;

    buildSummary('bugs', { now: NOW });

    expect(db.prepare('SELECT total_changes() AS changes').get().changes).toBe(before);
  });

  it('refuses an unknown kind', () => {
    expect(() => buildSummary('monthly', { now: NOW })).toThrow('Unknown Summary kind: monthly');
  });
});
