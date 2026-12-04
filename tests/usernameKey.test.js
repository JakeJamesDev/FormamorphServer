import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'module';
import { app, request, db, migrate } from './context.js';
import { createUser, authHeader, fromItsOwnAddress, worldPayload } from './helpers.js';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const { apply: addUsernameKey } = require('../src/schema/steps/usernameKey');
const User = require('../src/models/User');
const { accountsFor } = require('../src/utils/feedbackMentions');
const { foldedUsernameSql } = require('../src/config/username');
const { PLACEHOLDER_ID, PLACEHOLDER_USERNAME, NO_PASSWORD } = require('../src/config/accountDeletion');

/**
 * The folded key: ASCII lowercase, a space read as `_`. Uniqueness, mention resolution, profile lookup and
 * the username search compare it. Sign-in compares it after the exact stored name.
 */

const keyOf = (id) => db.prepare('SELECT username_key FROM users WHERE id = ?').get(id).username_key;

const register = (username) => fromItsOwnAddress(
  request(app).post('/api/auth/register').send({ username, password: 'password123' })
);

const login = (username, password) => fromItsOwnAddress(
  request(app).post('/api/auth/login').send({ username, password })
);

const setFlagged = (user) => {
  db.prepare('UPDATE users SET username_rename_required = 1 WHERE id = ?').run(user.id);
  return user;
};

const profile = (path) => request(app).get(`/api/users/by-username/${path}/profile`);

const names = (res) => res.body.data.map((entry) => entry.username);

describe('the schema step', () => {
  const legacyDb = () => {
    const legacy = new Database(':memory:');
    legacy.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, created_at TIMESTAMP,
        username_rename_required INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO users (id, username) VALUES
        ('spaced', 'Jake James'),
        ('mixed', 'Wren-Hallow_9'),
        ('runs', 'a  B'),
        ('accent', 'Zoë Ö');
    `);
    return legacy;
  };

  const keys = (database) => database.prepare('SELECT id, username_key FROM users ORDER BY id').all();

  it('gives every row the fold of its name', () => {
    const legacy = legacyDb();

    expect(addUsernameKey(legacy)).toBe(true);
    // ASCII only: `ë` and `Ö` keep their case.
    expect(keys(legacy)).toEqual([
      { id: 'accent', username_key: 'zoë_Ö' },
      { id: 'mixed', username_key: 'wren-hallow_9' },
      { id: 'runs', username_key: 'a__b' },
      { id: 'spaced', username_key: 'jake_james' }
    ]);
    legacy.close();
  });

  it('changes nothing on a second run', () => {
    const legacy = legacyDb();
    addUsernameKey(legacy);
    const before = keys(legacy);

    expect(addUsernameKey(legacy)).toBe(false);
    expect(keys(legacy)).toEqual(before);
    legacy.close();
  });

  it('serves the folded lookup from an index', () => {
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM users WHERE username_key = ${foldedUsernameSql('?')}`)
      .all('Jake James')
      .map((row) => row.detail)
      .join('\n');

    expect(plan).toContain('idx_users_username_key');
  });
});

describe('the flag-clearing pass', () => {
  /** Users as the `usernameRename` pass left them, oldest first by `created_at`. */
  const flaggedDb = () => {
    const legacy = new Database(':memory:');
    legacy.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, created_at TIMESTAMP,
        username_rename_required INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO users (id, username, created_at, username_rename_required) VALUES
        ('${PLACEHOLDER_ID}', '${PLACEHOLDER_USERNAME}', '2024-01-01 00:00:00', 0),
        ('lone', 'Jake James', '2024-01-02 00:00:00', 1),
        ('underscore', 'kit_fox', '2024-01-03 00:00:00', 0),
        ('spaced-twin', 'Kit Fox', '2024-01-04 00:00:00', 1),
        ('older-flagged', 'Ann Lee', '2024-01-05 00:00:00', 1),
        ('newer-flagged', 'ann lee', '2024-01-06 00:00:00', 1),
        ('doubled', 'Wren  Hal', '2024-01-07 00:00:00', 1),
        ('valid-after-doubled', 'Wren_ Hal', '2024-01-08 00:00:00', 1),
        ('dotted', 'ann.lee', '2024-01-09 00:00:00', 1),
        ('case-kept', 'Alice', '2024-01-10 00:00:00', 0),
        ('case-twin', 'alice', '2024-01-11 00:00:00', 1),
        ('tie-b', 'Tie Up', '2024-01-12 00:00:00', 1),
        ('tie-a', 'TIE UP', '2024-01-12 00:00:00', 1),
        ('plain', 'wren', '2024-01-13 00:00:00', 0);
    `);
    return legacy;
  };

  const flagOf = (database) => Object.fromEntries(database
    .prepare('SELECT id, username_rename_required FROM users')
    .all()
    .map((row) => [row.id, row.username_rename_required]));

  it('clears the account that keeps each name and leaves the rest flagged', () => {
    const legacy = flaggedDb();

    expect(addUsernameKey(legacy)).toBe(true);
    expect(Object.entries(flagOf(legacy)).filter(([, flag]) => flag).map(([id]) => id).sort()).toEqual([
      // An unflagged underscore name holds the key.
      'spaced-twin',
      'newer-flagged',
      // A stored double space fails the rule and does not block the next valid twin.
      'doubled',
      'dotted',
      // Passed the old pattern, but the old pass flagged it as a newer case twin.
      'case-twin',
      // Same-second twins settle on the id.
      'tie-b'
    ].sort());
    expect(flagOf(legacy)[PLACEHOLDER_ID]).toBe(0);
    legacy.close();
  });

  it('never flags an account the old pass left unflagged', () => {
    const legacy = flaggedDb();
    const before = flagOf(legacy);

    addUsernameKey(legacy);
    const after = flagOf(legacy);

    for (const [id, flag] of Object.entries(before)) {
      if (!flag) expect(after[id], id).toBe(0);
    }
    legacy.close();
  });

  it('runs only in the run that adds the key', () => {
    const legacy = flaggedDb();
    addUsernameKey(legacy);
    legacy.prepare("UPDATE users SET username_rename_required = 1 WHERE id = 'lone'").run();

    expect(addUsernameKey(legacy)).toBe(false);
    expect(flagOf(legacy).lone).toBe(1);
    legacy.close();
  });

  it('puts a cleared account in mentions and the username search', async () => {
    const caller = createUser({ username: 'caller' });
    const jake = createUser({ username: 'Jake James' });
    db.prepare('UPDATE users SET username_rename_required = 1 WHERE id = ?').run(jake.id);
    // Back to the schema before the key, so the live database takes the step's add-run.
    db.exec('DROP INDEX idx_users_username_key');
    db.exec('DROP INDEX idx_users_username_key_unflagged');
    db.exec('ALTER TABLE users DROP COLUMN username_key');

    expect(migrate(db)).toContain('usernameKey');

    const text = '@jake_james';
    expect(accountsFor([text])(text).get('jake_james').id).toBe(jake.id);
    const res = await request(app).get('/api/feedback/search/users').query({ q: 'jake' }).set(authHeader(caller));
    expect(names(res)).toEqual(['Jake James']);
  });
});

describe('writes carry the key', () => {
  it('at registration', async () => {
    const res = await register('Mixed_Case');

    expect(res.status).toBe(201);
    expect(keyOf(res.body.user.id)).toBe('mixed_case');
  });

  it('at rename', async () => {
    const user = createUser({ username: 'old name' });
    db.prepare('UPDATE users SET username_rename_required = 1 WHERE id = ?').run(user.id);

    const res = await fromItsOwnAddress(
      request(app).post('/api/auth/username').set(authHeader(user)).send({ username: 'New_Name' })
    );

    expect(res.status).toBe(200);
    expect(keyOf(user.id)).toBe('new_name');
  });
});

describe('a spaced account, found by its underscore form', () => {
  it('through mention resolution', () => {
    const jake = createUser({ username: 'Jake James' });
    const text = 'Thanks @jake_james and @Jake_James';

    const mentioned = accountsFor([text])(text);

    expect(mentioned.get('jake_james').id).toBe(jake.id);
  });

  it('through profile lookup, by the underscore and the encoded-space link', async () => {
    const jake = createUser({ username: 'Jake James' });

    for (const path of ['Jake_James', 'jake_james', 'Jake%20James']) {
      const res = await profile(path);
      expect(res.status, path).toBe(200);
      expect(res.body.data).toMatchObject({ id: jake.id, username: 'Jake James' });
    }
  });

  it('through the users list filter', async () => {
    const root = createUser({ username: 'root-admin', accountType: 'admin' });
    createUser({ username: 'Jake James' });
    createUser({ username: 'jakeXjames' });

    for (const search of ['jake_james', 'KE JA']) {
      const res = await request(app).get('/api/users').query({ search }).set(authHeader(root));
      expect(names(res), search).toEqual(['Jake James']);
    }
  });

  it('through the feedback mention suggestions', async () => {
    const caller = createUser({ username: 'caller' });
    createUser({ username: 'Jake James' });
    createUser({ username: 'jakeXjames' });

    for (const q of ['jake_j', 'Jake J']) {
      const res = await request(app).get('/api/feedback/search/users').query({ q }).set(authHeader(caller));
      expect(names(res), q).toEqual(['Jake James']);
    }
  });

  it('through the world search by author', async () => {
    const jake = createUser({ username: 'Jake James' });
    const other = createUser({ username: 'jakeXjames' });
    for (const [user, name] of [[jake, 'Jake World'], [other, 'Other World']]) {
      const res = await request(app).post('/api/worlds').set(authHeader(user)).send(worldPayload({ name }));
      expect(res.status, name).toBe(201);
    }

    for (const search of ['jake_james', 'KE JA']) {
      const res = await request(app).get('/api/worlds').query({ search, searchByAuthor: 'true' });
      expect(res.body.data.map((world) => world.name), search).toEqual(['Jake World']);
    }
  });

  it('but not while it is flagged', async () => {
    const caller = createUser({ username: 'caller' });
    const jake = createUser({ username: 'Jake James' });
    db.prepare('UPDATE users SET username_rename_required = 1 WHERE id = ?').run(jake.id);
    const text = '@jake_james';

    expect(accountsFor([text])(text).get('jake_james')).toBeNull();
    const res = await request(app).get('/api/feedback/search/users').query({ q: 'jake' }).set(authHeader(caller));
    expect(names(res)).toEqual([]);
  });
});

describe('uniqueness and sign-in', () => {
  it('refuses "jake_james" with USERNAME_TAKEN when "Jake James" exists', async () => {
    createUser({ username: 'Jake James' });

    const res = await register('jake_james');

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false, code: 'USERNAME_TAKEN' });
  });

  const SPELLINGS = ['Jake James', 'jake james', ' Jake James', 'Jake James ', 'Jake  James', 'Jake_James'];

  it.each(SPELLINGS)('signs in "Jake James" typed as "%s"', async (typed) => {
    const jake = createUser({ username: 'Jake James' });

    const res = await login(typed, jake.password);

    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: jake.id, username: 'Jake James' });
  });

  it.each(SPELLINGS)('answers a wrong password for "%s" like an unknown name', async (typed) => {
    createUser({ username: 'Jake James' });

    const wrong = await login(typed, 'not-the-password');
    const unknown = await login('nobody here', 'not-the-password');

    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
  });

  it('reaches each twin by its exact name, and the unflagged holder by any other spelling', async () => {
    const twin = setFlagged(createUser({ username: 'jake james', password: 'twin-password' }));
    const holder = createUser({ username: 'Jake James', password: 'holder-password' });

    expect((await login('jake james', twin.password)).body.user?.id).toBe(twin.id);
    expect((await login('Jake James', holder.password)).body.user?.id).toBe(holder.id);
    for (const typed of ['JAKE JAMES', 'Jake_James', 'jake james ']) {
      expect((await login(typed, holder.password)).body.user?.id, typed).toBe(holder.id);
      expect((await login(typed, twin.password)).status, typed).toBe(401);
    }
    // The exact name picks one account only: the other one's password does not open it.
    expect((await login('jake james', holder.password)).status).toBe(401);
  });

  it('refuses an inexact spelling when every twin is flagged', async () => {
    const lower = setFlagged(createUser({ username: 'jake james' }));
    const upper = setFlagged(createUser({ username: 'Jake James' }));

    expect((await login('jake james', lower.password)).body.user?.id).toBe(lower.id);
    expect((await login('Jake James', upper.password)).body.user?.id).toBe(upper.id);
    const unclear = await login('JAKE JAMES', lower.password);
    expect(unclear.status).toBe(401);
    expect(unclear.body).toEqual({ success: false, error: 'Invalid credentials' });
  });

  it('reaches a lone flagged account by an inexact spelling', async () => {
    const lone = setFlagged(createUser({ username: 'Jake James' }));

    expect((await login('jake_james', lone.password)).body.user?.id).toBe(lone.id);
  });

  it.each(['Wren  Hal', ' Wren Hal '])('signs in a flagged account stored as "%s" by that name', async (stored) => {
    const odd = setFlagged(createUser({ username: stored, password: 'odd-password' }));
    const tidy = createUser({ username: 'Wren Hal', password: 'tidy-password' });

    expect((await login(stored, odd.password)).body.user?.id).toBe(odd.id);
    expect((await login('Wren Hal', tidy.password)).body.user?.id).toBe(tidy.id);
  });

  it('refuses the reserved name in every spelling, even by a password that matches', async () => {
    db.prepare('UPDATE users SET password = ? WHERE id = ?').run(bcrypt.hashSync('password123', 10), PLACEHOLDER_ID);

    try {
      for (const typed of [PLACEHOLDER_USERNAME, '[Deleted User]', ' [deleted_user] ']) {
        const res = await login(typed, 'password123');
        expect(res.status, typed).toBe(401);
        expect(res.body, typed).toEqual({ success: false, error: 'Invalid credentials' });
      }
    } finally {
      db.prepare('UPDATE users SET password = ? WHERE id = ?').run(NO_PASSWORD, PLACEHOLDER_ID);
    }
  });

  it.each([
    ['an object', { username: 'Jake James' }], ['an array', ['Jake James']], ['a number', 12345],
    ['a boolean', true], ['null', null], ['missing', undefined], ['empty', ''], ['only spaces', '   ']
  ])('answers 401 when the username is %s', async (_, typed) => {
    const user = createUser({ username: 'Jake James' });

    const res = await login(typed, user.password);

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ success: false, error: 'Invalid credentials' });
  });

  it('serves the sign-in lookup from the indexes', () => {
    const prepare = vi.spyOn(db, 'prepare');
    User.findAllForSignIn('Jake James');
    const [[sql]] = prepare.mock.calls;
    prepare.mockRestore();

    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all('Jake James', 'Jake James')
      .map((row) => row.detail)
      .join('\n');

    expect(plan).toContain('idx_users_username_key');
    expect(plan).not.toContain('SCAN');
  });
});
