import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRequire } from 'module';
import { app, request, db } from './context.js';
import { createUser, authHeader, fromItsOwnAddress } from './helpers.js';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const { apply: addUsernameKey } = require('../src/schema/steps/usernameKey');
const { apply: buildTwinIndex } = require('../src/schema/steps/usernameTwins');
const { PLACEHOLDER_ID, PLACEHOLDER_USERNAME } = require('../src/config/accountDeletion');
const User = require('../src/models/User');

/** One unflagged account per folded name: the index, the step that builds it and the routes it refuses. */

const register = (username) => fromItsOwnAddress(
  request(app).post('/api/auth/register').send({ username, password: 'password123' })
);

const rename = (user, username) => fromItsOwnAddress(
  request(app).post('/api/auth/username').set(authHeader(user)).send({ username })
);

const holders = (key) => db
  .prepare('SELECT id, username FROM users WHERE username_key = ? AND username_rename_required = 0')
  .all(key);

afterEach(() => vi.restoreAllMocks());

describe('the index step', () => {
  /** A database at the schema before the step. Rows are `[id, username, created_at, flagged]`. */
  const databaseWith = (rows) => {
    const database = new Database(':memory:');
    database.exec(`CREATE TABLE users (
      id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, created_at TIMESTAMP,
      username_rename_required INTEGER NOT NULL DEFAULT 0
    )`);
    addUsernameKey(database);
    const insert = database.prepare(
      'INSERT INTO users (id, username, created_at, username_rename_required) VALUES (?, ?, ?, ?)'
    );
    for (const row of rows) insert.run(...row);
    return database;
  };

  const flaggedIds = (database) => database
    .prepare('SELECT id FROM users WHERE username_rename_required = 1 ORDER BY id')
    .all()
    .map((row) => row.id);

  const run = (database) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const changed = buildTwinIndex(database);
    const lines = log.mock.calls.map(([line]) => line);
    log.mockRestore();
    return { changed, lines };
  };

  /** Only the built index refuses this insert: the stored spelling is new. */
  const expectRefused = (database, username) => expect(() => database
    .prepare('INSERT INTO users (id, username) VALUES (?, ?)')
    .run('late', username)).toThrow('UNIQUE constraint failed: users.username_key');

  it('builds the index and flags nobody when no unflagged twins exist', () => {
    const database = databaseWith([
      ['ann', 'Ann Lee', '2024-01-01', 0],
      ['wren', 'wren', '2024-01-02', 0]
    ]);

    expect(run(database)).toEqual({
      changed: true,
      lines: ['Schema: usernameTwins flagged 0 accounts for rename']
    });
    expect(flaggedIds(database)).toEqual([]);
    expectRefused(database, 'ann_lee');
    database.close();
  });

  it('flags every unflagged twin but the oldest, then builds', () => {
    const database = databaseWith([
      ['a-newer', 'kit_fox', '2024-02-01', 0],
      ['older', 'Kit Fox', '2024-01-01', 0],
      ['newest', 'KIT_FOX', '2024-03-01', 0],
      ['tie-b', 'Tie', '2024-01-01', 0],
      ['tie-a', 'TIE', '2024-01-01', 0],
      ['lone', 'lone', '2024-04-01', 0]
    ]);

    expect(run(database).lines).toEqual(['Schema: usernameTwins flagged 3 accounts for rename']);
    expect(flaggedIds(database)).toEqual(['a-newer', 'newest', 'tie-b']);
    expectRefused(database, 'Kit_Fox');
    database.close();
  });

  it('leaves flagged twins beside an unflagged holder as they were', () => {
    const database = databaseWith([
      ['flagged-old', 'Sage', '2024-01-01', 1],
      ['holder', 'sage', '2024-02-01', 0],
      ['flagged-new', 'SAGE', '2024-03-01', 1]
    ]);

    expect(run(database).changed).toBe(true);
    expect(flaggedIds(database)).toEqual(['flagged-new', 'flagged-old']);
    database.close();
  });

  it('never flags the placeholder, and flags an older twin of it', () => {
    const database = databaseWith([
      ['older', PLACEHOLDER_USERNAME.toUpperCase(), '2020-01-01', 0],
      [PLACEHOLDER_ID, PLACEHOLDER_USERNAME, '2024-01-01', 0]
    ]);

    run(database);

    expect(flaggedIds(database)).toEqual(['older']);
    database.close();
  });

  it('changes nothing on a second run', () => {
    const database = databaseWith([
      ['older', 'Kit Fox', '2024-01-01', 0],
      ['newer', 'kit_fox', '2024-02-01', 0]
    ]);
    run(database);

    expect(run(database)).toEqual({ changed: false, lines: [] });
    expect(flaggedIds(database)).toEqual(['newer']);
    database.close();
  });
});

describe('the routes', () => {
  it('gives one of three twin registrations the account and refuses the others', async () => {
    const replies = await Promise.all(['Mira Vale', 'mira_vale', 'MIRA VALE'].map((name) => register(name)));

    expect(replies.map((res) => res.status).sort()).toEqual([201, 400, 400]);
    const refused = replies.filter((res) => res.status === 400);
    expect(refused.map((res) => res.body.code)).toEqual(['USERNAME_TAKEN', 'USERNAME_TAKEN']);
    expect(holders('mira_vale')).toHaveLength(1);
  });

  it('refuses a registration whose twin is taken by a rename during the hash', async () => {
    const user = createUser({ username: 'old.name', renameRequired: true });
    const hash = bcrypt.hash;
    let renamed;
    vi.spyOn(bcrypt, 'hash').mockImplementationOnce(async (...args) => {
      renamed = await rename(user, 'Mira Vale');
      return hash(...args);
    });

    const registered = await register('mira_vale');

    expect(renamed.status).toBe(200);
    expect(registered.status).toBe(400);
    expect(registered.body.code).toBe('USERNAME_TAKEN');
    expect(holders('mira_vale')).toEqual([{ id: user.id, username: 'Mira Vale' }]);
  });

  it('answers USERNAME_TAKEN when the index refuses the rename', async () => {
    createUser({ username: 'Mira Vale' });
    const user = createUser({ username: 'old.name', renameRequired: true });
    // Another process takes the name after the check.
    vi.spyOn(User, 'findAllByUsernameFolded').mockReturnValueOnce([]);

    const res = await rename(user, 'mira_vale');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ success: false, code: 'USERNAME_TAKEN', error: 'Username already exists' });
    expect(User.findById(user.id)).toMatchObject({ username: 'old.name', username_rename_required: 1 });
  });
});
