import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRequire } from 'module';
import { app, request } from './context.js';
import { createUser, fromItsOwnAddress } from './helpers.js';

const require = createRequire(import.meta.url);
const User = require('../src/models/User');
const { PLACEHOLDER_USERNAME } = require('../src/config/accountDeletion');
const { SIGN_IN_ADDRESS_LIMIT } = require('../src/config/signIn');

/** Sign-in takes a username or an email address in the one `username` field. */

const signIn = (body) => fromItsOwnAddress(request(app).post('/api/auth/login').send(body));

const login = (username, password) => signIn({ username, password });

afterEach(() => vi.restoreAllMocks());

describe('sign-in by email address', () => {
  it.each(['wren@example.com', 'WREN@Example.COM', '  wren@example.com '])('signs in the holder of the address typed as "%s"', async (typed) => {
    const wren = createUser({ username: 'Wren', email: 'wren@example.com' });

    const res = await login(typed, wren.password);

    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: wren.id, username: 'Wren' });
  });

  it('signs in by an address that is not verified', async () => {
    const wren = createUser({ username: 'Wren', email: 'unproven@example.com' });
    expect(User.findById(wren.id).email_verified_at).toBeFalsy();

    expect((await login('unproven@example.com', wren.password)).body.user?.id).toBe(wren.id);
  });

  it('answers a wrong password for an address like an address nobody holds', async () => {
    createUser({ username: 'Wren', email: 'held@example.com' });

    const wrong = await login('held@example.com', 'not-the-password');
    const unknown = await login('nobody@example.com', 'not-the-password');

    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
  });

  it('gives a flagged name that reads as an address to its own account, not to the address holder', async () => {
    const legacy = createUser({ username: 'shared@example.com', password: 'legacy-password', renameRequired: true });
    const holder = createUser({ username: 'Holder', password: 'holder-password', email: 'shared@example.com' });

    expect((await login('shared@example.com', 'legacy-password')).body.user?.id).toBe(legacy.id);
    expect((await login('shared@example.com', 'holder-password')).status).toBe(401);
    expect((await login('Holder', 'holder-password')).body.user?.id).toBe(holder.id);
  });
});

describe('a sign-in nobody can complete', () => {
  it.each([
    ['no password', { username: 'nobody here' }],
    ['a password that is not text', { username: 'nobody here', password: 12345 }],
    ['no name', { password: 'password123' }],
    ['nothing', {}]
  ])('answers %s with a 401', async (_label, body) => {
    const res = await signIn(body);

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ success: false, error: 'Invalid credentials' });
  });

  it.each([
    ['a name nobody holds', 'nobody here'],
    ['an address nobody holds', 'nobody@example.com'],
    ['the reserved name', PLACEHOLDER_USERNAME]
  ])('spends one password compare on %s', async (_label, typed) => {
    const spent = vi.spyOn(User, 'matchNoPassword');

    expect((await login(typed, 'password123')).status).toBe(401);
    expect(spent).toHaveBeenCalledTimes(1);
  });
});

describe('the budget on a typed address', () => {
  const wrongTries = async (typed, count) => {
    const codes = [];
    for (let i = 0; i < count; i += 1) codes.push((await login(typed, 'not-the-password')).status);
    return codes;
  };

  it('refuses a typed address after its wrong sign-ins are spent, from any client address', async () => {
    const wren = createUser({ username: 'Wren', email: 'spent@example.com' });

    const codes = await wrongTries('spent@example.com', SIGN_IN_ADDRESS_LIMIT + 1);

    expect(codes).toEqual([...Array(SIGN_IN_ADDRESS_LIMIT).fill(401), 429]);
    expect((await login('SPENT@example.com', wren.password)).status).toBe(429);
    expect((await login('Wren', wren.password)).status).toBe(200);
  });

  it('does not count a sign-in that succeeds', async () => {
    const wren = createUser({ username: 'Wren', email: 'welcome@example.com' });

    for (let i = 0; i <= SIGN_IN_ADDRESS_LIMIT; i += 1) {
      expect((await login('welcome@example.com', wren.password)).status).toBe(200);
    }
  });

  it('gives a typed username no budget', async () => {
    createUser({ username: 'Wren' });

    const codes = await wrongTries('Wren', SIGN_IN_ADDRESS_LIMIT + 1);

    expect(codes).toEqual(Array(SIGN_IN_ADDRESS_LIMIT + 1).fill(401));
  });
});
