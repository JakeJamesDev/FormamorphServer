import { describe, it, expect } from 'vitest';
import { db } from './context.js';
import { createRequire } from 'module';
import { createUser } from './helpers.js';

const require = createRequire(import.meta.url);
const { readAccount, isSuspended, notSuspendedNow, checkStatusChange, changeStatus, STATUS_CHANGE_ERRORS } = require('../src/utils/accountStatus');
const { DAY_MS } = require('../src/config/time');

/**
 * The Account status module: one account, a yes or no, the condition a list query uses, and staff changes.
 */

const NOW = '2026-06-15T12:00:00.000Z';
const BEFORE = '2026-06-15T11:59:00.000Z';
const AFTER = '2026-06-15T12:01:00.000Z';

const rowOf = (user) => db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
const account = (status, until = null) => {
  const user = createUser({ status });
  db.prepare('UPDATE users SET suspended_until = ? WHERE id = ?').run(until, user.id);
  return rowOf(user);
};
const lifts = () => db.prepare("SELECT target_user_id, actor_id FROM audit_log WHERE action = 'suspension_expired'").all();

describe('reading one account', () => {
  it('leaves a suspension alone before its end', () => {
    const row = account('suspended', AFTER);

    expect(readAccount(row, NOW)).toMatchObject({ status: 'suspended', suspended_until: AFTER });
    expect(rowOf(row).status).toBe('suspended');
    expect(lifts()).toHaveLength(0);
  });

  it.each([['past its end', BEFORE], ['at its end', NOW]])('lifts a suspension %s and logs it as the server', (_label, until) => {
    const row = account('suspended', until);

    expect(readAccount(row, NOW)).toMatchObject({ id: row.id, username: row.username, status: 'normal', suspended_until: null });
    expect(rowOf(row)).toMatchObject({ status: 'normal', suspended_until: null });
    expect(lifts()).toEqual([{ target_user_id: row.id, actor_id: null }]);
  });

  it('never lifts a suspension with no end', () => {
    const row = account('suspended');

    expect(readAccount(row, NOW).status).toBe('suspended');
    expect(rowOf(row).status).toBe('suspended');
    expect(lifts()).toHaveLength(0);
  });

  it('leaves a suspension renewed since the row was read, and returns it as it now stands', () => {
    const stale = account('suspended', BEFORE);
    db.prepare('UPDATE users SET suspended_until = ? WHERE id = ?').run(AFTER, stale.id);

    expect(readAccount(stale, NOW)).toMatchObject({ status: 'suspended', suspended_until: AFTER });
    expect(lifts()).toHaveLength(0);
  });

  it('logs one lift when two paths lift the same row', () => {
    const stale = account('suspended', BEFORE);

    readAccount(stale, NOW);

    expect(readAccount(stale, NOW).status).toBe('normal');
    expect(lifts()).toHaveLength(1);
  });

  it('passes nothing through', () => {
    expect(readAccount(null)).toBeNull();
    expect(readAccount(undefined)).toBeUndefined();
  });
});

describe('is suspended', () => {
  it.each([['suspended', true], ['normal', false], ['flagged', false]])('answers for a %s account', (status, expected) => {
    expect(isSuspended(account(status))).toBe(expected);
  });
});

describe('the not-suspended-now condition', () => {
  it('keeps every account not suspended at the named instant, and writes nothing', () => {
    const rows = {
      normal: account('normal'),
      flagged: account('flagged'),
      ended: account('suspended', BEFORE),
      endingNow: account('suspended', NOW),
      live: account('suspended', AFTER),
      endless: account('suspended')
    };
    const kept = db.prepare(`SELECT u.id FROM users u WHERE ${notSuspendedNow('u')}`).all({ now: NOW }).map((row) => row.id);

    const names = Object.keys(rows).filter((name) => kept.includes(rows[name].id));

    expect(names).toEqual(['normal', 'flagged', 'ended', 'endingNow']);
    expect(rowOf(rows.ended).status).toBe('suspended');
  });
});

describe('checking a status change', () => {
  const { UNKNOWN_STATUS, LENGTH_WITHOUT_SUSPENSION, BAD_LENGTH } = STATUS_CHANGE_ERRORS;

  it.each([
    ['an unknown status', 'banned', undefined, UNKNOWN_STATUS],
    ['an unknown status with a bad length', 'banned', 0, UNKNOWN_STATUS],
    ['a length with Normal', 'normal', 7, LENGTH_WITHOUT_SUSPENSION],
    ['a length with Flagged', 'flagged', 7, LENGTH_WITHOUT_SUSPENSION],
    ['a null length with Normal', 'normal', null, LENGTH_WITHOUT_SUSPENSION],
    ['a length with no status', undefined, 7, LENGTH_WITHOUT_SUSPENSION],
    ['a bad length with no status', undefined, 500, LENGTH_WITHOUT_SUSPENSION],
    ['zero days', 'suspended', 0, BAD_LENGTH],
    ['91 days', 'suspended', 91, BAD_LENGTH],
    ['negative days', 'suspended', -3, BAD_LENGTH],
    ['fractional days', 'suspended', 1.5, BAD_LENGTH],
    ['days as a string', 'suspended', '7', BAD_LENGTH],
    ['days as a boolean', 'suspended', true, BAD_LENGTH]
  ])('names %s', (_label, status, days, error) => {
    expect(checkStatusChange(status, days)).toBe(error);
  });

  it.each([
    ['a suspension of 1 day', 'suspended', 1],
    ['a suspension of 90 days', 'suspended', 90],
    ['a suspension with a null length', 'suspended', null],
    ['a suspension with no length', 'suspended', undefined],
    ['Normal', 'normal', undefined],
    ['Flagged', 'flagged', undefined],
    ['no status and no length', undefined, undefined]
  ])('passes %s', (_label, status, days) => {
    expect(checkStatusChange(status, days)).toBeNull();
  });
});

describe('changing status', () => {
  const staff = () => rowOf(createUser({ accountType: 'admin' }));
  const entries = (user) =>
    db.prepare('SELECT action, actor_id, snippet FROM audit_log WHERE target_user_id = ? ORDER BY id').all(user.id);
  const generation = (user) => rowOf(user).token_version;
  const IN_7_DAYS = new Date(Date.parse(NOW) + 7 * DAY_MS).toISOString();

  it('suspends for whole days, signs the account out, and logs the end', () => {
    const actor = staff();
    const row = account('normal');

    const changed = changeStatus({ actor, user: row, status: 'suspended', days: 7, now: NOW });

    expect(changed).toMatchObject({ id: row.id, status: 'suspended', suspended_until: IN_7_DAYS });
    expect(rowOf(row)).toMatchObject({ status: 'suspended', suspended_until: IN_7_DAYS });
    expect(generation(row)).toBe(row.token_version + 1);
    expect(entries(row)).toEqual([{ action: 'user_suspended', actor_id: actor.id, snippet: `Ends on ${IN_7_DAYS}` }]);
  });

  it.each([['null', null], ['absent', undefined]])('suspends with no end when the length is %s', (_label, days) => {
    const row = account('normal');

    expect(changeStatus({ actor: staff(), user: row, status: 'suspended', days, now: NOW }).suspended_until).toBeNull();
    expect(entries(row)).toMatchObject([{ action: 'user_suspended', snippet: 'No end' }]);
  });

  it('replaces the end of a live suspension and logs it, keeping the account signed in', () => {
    const row = account('suspended', AFTER);

    changeStatus({ actor: staff(), user: row, status: 'suspended', days: 7, now: NOW });

    expect(rowOf(row).suspended_until).toBe(IN_7_DAYS);
    expect(generation(row)).toBe(row.token_version);
    expect(entries(row)).toMatchObject([{ action: 'user_suspended', snippet: `Ends on ${IN_7_DAYS}` }]);
  });

  it('turns a timed suspension into one with no end, and logs it', () => {
    const row = account('suspended', AFTER);

    changeStatus({ actor: staff(), user: row, status: 'suspended', days: null, now: NOW });

    expect(rowOf(row).suspended_until).toBeNull();
    expect(entries(row)).toMatchObject([{ action: 'user_suspended', snippet: 'No end' }]);
  });

  it('gives a suspension with no end a timed end, and logs it', () => {
    const row = account('suspended');

    changeStatus({ actor: staff(), user: row, status: 'suspended', days: 7, now: NOW });

    expect(rowOf(row).suspended_until).toBe(IN_7_DAYS);
    expect(entries(row)).toMatchObject([{ action: 'user_suspended', snippet: `Ends on ${IN_7_DAYS}` }]);
  });

  it.each([1, 90])('ends a %i-day suspension that many days out', (days) => {
    const row = account('normal');

    changeStatus({ actor: staff(), user: row, status: 'suspended', days, now: NOW });

    expect(rowOf(row).suspended_until).toBe(new Date(Date.parse(NOW) + days * DAY_MS).toISOString());
  });

  it('logs nothing when the status and end are unchanged', () => {
    const row = account('suspended');

    changeStatus({ actor: staff(), user: row, status: 'suspended', days: null, now: NOW });

    expect(rowOf(row)).toMatchObject({ status: 'suspended', suspended_until: null });
    expect(entries(row)).toEqual([]);
  });

  it.each(['normal', 'flagged'])('ends a suspension as %s, clears the end, and logs the unsuspension', (status) => {
    const actor = staff();
    const row = account('suspended', AFTER);

    changeStatus({ actor, user: row, status, now: NOW });

    expect(rowOf(row)).toMatchObject({ status, suspended_until: null });
    expect(generation(row)).toBe(row.token_version);
    expect(entries(row)).toEqual([{ action: 'user_unsuspended', actor_id: actor.id, snippet: null }]);
  });

  it.each([['normal', 'flagged'], ['flagged', 'normal']])('moves %s to %s with no entry', (from, to) => {
    const row = account(from);

    changeStatus({ actor: staff(), user: row, status: to, now: NOW });

    expect(rowOf(row).status).toBe(to);
    expect(entries(row)).toEqual([]);
  });

  it('logs the lift of an ended suspension as the server first, then signs out a re-suspension', () => {
    const actor = staff();
    const row = account('suspended', BEFORE);

    changeStatus({ actor, user: row, status: 'suspended', days: 7, now: NOW });

    expect(entries(row)).toEqual([
      { action: 'suspension_expired', actor_id: null, snippet: `Ended on ${BEFORE}` },
      { action: 'user_suspended', actor_id: actor.id, snippet: `Ends on ${IN_7_DAYS}` }
    ]);
    expect(generation(row)).toBe(row.token_version + 1);
  });

  it('logs only the lift when staff set Normal on an ended suspension', () => {
    const row = account('suspended', BEFORE);

    changeStatus({ actor: staff(), user: row, status: 'normal', now: NOW });

    expect(entries(row)).toMatchObject([{ action: 'suspension_expired', actor_id: null }]);
  });
});
