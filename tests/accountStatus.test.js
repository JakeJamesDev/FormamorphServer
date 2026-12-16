import { describe, it, expect } from 'vitest';
import { db } from './context.js';
import { createRequire } from 'module';
import { createUser } from './helpers.js';

const require = createRequire(import.meta.url);
const { readAccount, isSuspended, notSuspendedNow } = require('../src/utils/accountStatus');

/**
 * The Account status read side: one account, a yes or no, and the condition a list query uses.
 */

const NOW ='2026-06-15T12:00:00.000Z';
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
