import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import { app, request, db } from './context.js';
import { createUser, authHeader, fromItsOwnAddress } from './helpers.js';

const require = createRequire(import.meta.url);
const { sweepDeletions } = require('../src/utils/sweepDeletions');
const { GRACE_PERIOD_DAYS, PLACEHOLDER_ID } = require('../src/config/accountDeletion');
const { DAY_MS } = require('../src/config/time');

const report = (user, body) => request(app).put('/api/users/me/language').set(authHeader(user)).send(body);

const staffList = (reader, username) =>
  request(app).get(`/api/users?search=${username}`).set(authHeader(reader));

const ownAccount = (user) => request(app).get('/api/auth/me').set(authHeader(user));

const storedLanguage = (id) => db.prepare('SELECT language FROM users WHERE id = ?').get(id)?.language;

/** Ask to be deleted, move the request past its window, and run the sweeper. */
const erase = async (user, deleteContent) => {
  await fromItsOwnAddress(
    request(app).post('/api/auth/delete-account').set(authHeader(user)).send({ password: user.password, deleteContent })
  );
  db.prepare('UPDATE users SET deletion_requested_at = ? WHERE id = ?')
    .run(new Date(Date.now() - (GRACE_PERIOD_DAYS + 1) * DAY_MS).toISOString(), user.id);
  return sweepDeletions();
};

describe('PUT /api/users/me/language', () => {
  it('stores the reported tag', async () => {
    const user = createUser({ username: 'reporter' });

    const res = await report(user, { language: 'ru' });

    expect(res.status).toBe(200);
    expect(res.body.language).toBe('ru');
    expect((await ownAccount(user)).body.user.language).toBe('ru');
    expect((await request(app).get('/api/users/me').set(authHeader(user))).body.user.language).toBe('ru');
  });

  it('replaces the stored tag with the last report', async () => {
    const user = createUser({ username: 'two-devices' });

    await report(user, { language: 'ru' });
    await report(user, { language: 'pt-BR' });

    expect((await ownAccount(user)).body.user.language).toBe('pt-BR');
  });

  it.each([
    ['a tag with a script subtag', { language: 'zh-Hant' }],
    ['a lowercase region', { language: 'pt-br' }],
    ['a sentence', { language: 'Russian' }],
    ['a number', { language: 7 }],
    ['no tag at all', {}]
  ])('refuses %s with a coded error and keeps the stored tag', async (_, body) => {
    const user = createUser({ username: 'careful' });
    await report(user, { language: 'ru' });

    const res = await report(user, body);

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false, code: 'ACCOUNT_LANGUAGE_INVALID', params: {} });
    expect(storedLanguage(user.id)).toBe('ru');
  });

  it('is refused to a signed-out visitor', async () => {
    const res = await request(app).put('/api/users/me/language').send({ language: 'ru' });

    expect(res.status).toBe(401);
  });

  it('starts empty, so nothing is stored before a report', async () => {
    const user = createUser({ username: 'fresh' });

    expect((await ownAccount(user)).body.user.language).toBeNull();
  });
});

describe('who reads the Account Language', () => {
  it.each(['mod', 'admin'])('shows it to staff on the staff list: %s', async (accountType) => {
    const reader = createUser({ username: 'staff-reader', accountType });
    const user = createUser({ username: 'speaker' });
    await report(user, { language: 'es-419' });

    const res = await staffList(reader, 'speaker');

    expect(res.status).toBe(200);
    expect(res.body.data).toContainEqual(expect.objectContaining({ username: 'speaker', language: 'es-419' }));
  });

  it('keeps it from another account', async () => {
    const other = createUser({ username: 'curious' });
    const user = createUser({ username: 'speaker' });
    await report(user, { language: 'es-419' });

    const listed = await staffList(other, 'speaker');
    const profile = await request(app).get(`/api/users/${user.id}/profile`).set(authHeader(other));
    const byName = await request(app).get('/api/users/by-username/speaker/profile').set(authHeader(other));

    expect(listed.status).toBe(403);
    expect(profile.status).toBe(200);
    expect(byName.status).toBe(200);
    expect(JSON.stringify(profile.body)).not.toContain('es-419');
    expect(JSON.stringify(byName.body)).not.toContain('es-419');
  });
});

describe('deleting the account', () => {
  it.each([
    ['takes its work with it', true],
    ['leaves its work behind', false]
  ])('deletes the Account Language when the account %s', async (_, deleteContent) => {
    const user = createUser({ username: 'leaver' });
    await report(user, { language: 'ru' });
    expect(storedLanguage(user.id)).toBe('ru');

    expect(await erase(user, deleteContent)).toBe(1);

    expect(db.prepare('SELECT COUNT(*) AS count FROM users WHERE id = ?').get(user.id).count).toBe(0);
    expect(storedLanguage(PLACEHOLDER_ID) ?? null).toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS count FROM users WHERE language IS NOT NULL').get().count).toBe(0);
  });
});
