import { describe, it, expect } from 'vitest';
import { app, request, db, migrate } from './context.js';
import { createUser, authHeader, fromItsOwnAddress, worldPayload } from './helpers.js';

/** Staff-like names: refused at registration and rename, and flagged on a non-staff holder at boot. */

const RESERVED = { success: false, code: 'USERNAME_RESERVED', error: 'This username is reserved' };

const register = (username) => fromItsOwnAddress(
  request(app).post('/api/auth/register').send({ username, password: 'password123' })
);

const rename = (user, username) => fromItsOwnAddress(
  request(app).post('/api/auth/username').set(authHeader(user)).send({ username })
);

const stored = (id) => db.prepare('SELECT username, username_rename_required FROM users WHERE id = ?').get(id);

describe('registration', () => {
  it.each([
    'admin', 'administrator', 'moderator', 'mod', 'staff', 'support', 'formamorph', 'official', 'system'
  ])('refuses %s', async (name) => {
    const res = await register(name);

    expect(res.status).toBe(400);
    expect(res.body).toEqual(RESERVED);
  });

  it.each([
    ['Admin', 'admin'], ['MODERATOR', 'moderator'], ['  Staff  ', 'staff']
  ])('refuses %s, which folds to a listed name', async (name, key) => {
    const res = await register(name);

    expect(res.status).toBe(400);
    expect(res.body).toEqual(RESERVED);
    expect(db.prepare('SELECT COUNT(*) AS n FROM users WHERE username_key = ?').get(key).n).toBe(0);
  });

  it.each(['adminfan', 'ad min', 'mod-team', 'system_2'])('accepts %s, which only contains a listed word', async (name) => {
    const res = await register(name);

    expect(res.status).toBe(201);
    expect(res.body.user.username).toBe(name);
  });

  it('answers USERNAME_RESERVED ahead of USERNAME_TAKEN', async () => {
    createUser({ username: 'admin', accountType: 'admin' });

    expect((await register('Admin')).body).toEqual(RESERVED);
  });

  it('answers a name outside the rule as invalid first', async () => {
    expect((await register('admin!')).body.code).toBe('USERNAME_INVALID');
  });
});

describe('rename', () => {
  it('refuses a listed name in any capitals and keeps the flag', async () => {
    const user = createUser({ username: 'old.name', renameRequired: true });

    const res = await rename(user, 'Support');

    expect(res.status).toBe(400);
    expect(res.body).toEqual(RESERVED);
    expect(stored(user.id)).toEqual({ username: 'old.name', username_rename_required: 1 });
  });

  it('refuses a flagged staff account too', async () => {
    const user = createUser({ username: 'twin.mod', accountType: 'mod', renameRequired: true });

    expect((await rename(user, 'mod')).body).toEqual(RESERVED);
  });

  it('accepts a name that only contains a listed word', async () => {
    const user = createUser({ username: 'old.name', renameRequired: true });

    expect((await rename(user, 'staffpick')).status).toBe(200);
    expect(stored(user.id)).toEqual({ username: 'staffpick', username_rename_required: 0 });
  });
});

describe('a holder flagged at boot', () => {
  it('gets a rename prompt with no suggestion, and its writes still pass while the gate is off', async () => {
    const holder = createUser({ username: 'Official' });
    const staff = createUser({ username: 'System', accountType: 'admin' });

    migrate(db);

    expect(stored(holder.id).username_rename_required).toBe(1);
    expect(stored(staff.id).username_rename_required).toBe(0);
    const me = await request(app).get('/api/auth/me').set(authHeader(holder));
    expect(me.body.user.usernameRename).toEqual({ required: true, suggestion: null });
    expect((await request(app).post('/api/worlds').set(authHeader(holder)).send(worldPayload())).status).toBe(201);
  });
});
