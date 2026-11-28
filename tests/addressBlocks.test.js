import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import { app, request, db } from './context.js';
import { createUser, authHeader } from './helpers.js';

const require = createRequire(import.meta.url);
const { sweepRetention } = require('../src/utils/sweepRetention');
const { addressHash, networkHash } = require('../src/utils/recordSignal');
const deleteUser = require('../src/utils/deleteUser');
const { DAY_MS } = require('../src/config/time');

/**
 * Address pauses: staff stop new accounts, feedback and reports from the networks a returning account used.
 *
 * Every test uses its own addresses, so the per-address register limiter and other tests' pauses never meet.
 */

let made = 0;
let octet = 0;
const nextAddress = () => `198.51.100.${++octet}`;

const from = (address, req) => req.set('X-Forwarded-For', address);

const register = (address, username = `block-new-${++made}`) =>
  from(address, request(app).post('/api/auth/register')).send({ username, password: 'password123' });

const REPORT = { title: 'Download stops', category: 'community', body: 'It stops halfway.' };
const file = (user, address) =>
  from(address, request(app).post('/api/feedback').set(authHeader(user))).send(REPORT);

const staffUser = (accountType = 'admin') => createUser({ username: `block-staff-${++made}`, accountType });

/** An account with a fresh signup Signal at `address`, made through the real route. */
const signedUpAt = async (address, username) => {
  const res = await register(address, username);
  expect(res.status).toBe(201);
  return { id: res.body.user ? res.body.user.id : res.body.data.id };
};

const block = (actor, userId, body = {}) =>
  request(app).put(`/api/users/${userId}/address-block`).set(authHeader(actor)).send(body);
const lift = (actor, userId) =>
  request(app).delete(`/api/users/${userId}/address-block`).set(authHeader(actor));
const listPauses = (actor) => request(app).get('/api/address-pauses').set(authHeader(actor));

describe('address pauses', () => {
  it('refuses signup from a paused address and leaves other addresses open', async () => {
    const address = nextAddress();
    const offender = await signedUpAt(address);

    const placed = await block(staffUser(), offender.id, { days: 3 });
    expect(placed.status).toBe(200);
    expect(placed.body.data.count).toBe(1);

    const refused = await register(address);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('ADDRESS_BLOCKED');
    expect(new Date(refused.body.until).getTime()).toBeGreaterThan(Date.now() + 2 * DAY_MS);

    expect((await register(nextAddress())).status).toBe(201);
  });

  it('pauses the whole IPv6 /56, not only the address used', async () => {
    const offender = await signedUpAt('2001:db8:5:1::1');
    await block(staffUser(), offender.id);

    expect((await register('2001:db8:5:2::99')).status).toBe(403);
    expect((await register('2001:db8:6:1::1')).status).toBe(201);
  });

  it('still matches a Signal written before networks were recorded', async () => {
    const address = nextAddress();
    const offender = await signedUpAt(address);
    db.prepare('UPDATE signals SET network_hash = NULL WHERE user_id = ?').run(offender.id);
    await block(staffUser(), offender.id);

    expect((await register(address)).status).toBe(403);
  });

  it('refuses feedback, feedback comments and reports from a paused address, but not from staff', async () => {
    const address = nextAddress();
    const offender = await signedUpAt(address);
    const staff = staffUser();
    await block(staff, offender.id);

    const bystander = createUser({ username: `block-bystander-${++made}` });
    const suggestion = await from(nextAddress(), request(app).post('/api/feedback').set(authHeader(bystander)))
      .send({ type: 'suggestion', title: 'Rename saves', category: 'interface', body: 'Please.' });
    expect(suggestion.status).toBe(201);
    const threadId = suggestion.body.data.id;

    const refusedThread = await file(bystander, address);
    expect(refusedThread.status).toBe(403);
    expect(refusedThread.body.code).toBe('ADDRESS_BLOCKED');

    const comment = (address_) => from(address_, request(app).post(`/api/feedback/${threadId}/comments`)
      .set(authHeader(bystander))).send({ body: 'Same here' });
    expect((await comment(address)).body.code).toBe('ADDRESS_BLOCKED');
    expect((await comment(nextAddress())).status).toBe(201);

    const report = (address_) => from(address_, request(app).post('/api/reports').set(authHeader(bystander)))
      .send({ targetKind: 'profile', targetId: offender.id, category: 'hate' });
    expect((await report(address)).body.code).toBe('ADDRESS_BLOCKED');
    expect((await report(nextAddress())).status).toBe(201);

    expect((await file(bystander, nextAddress())).status).toBe(201);
    expect((await file(staff, address)).status).toBe(201);
  });

  it('pauses only networks from the last week of Signals', async () => {
    const oldAddress = nextAddress();
    const offender = await signedUpAt(oldAddress);
    db.prepare('UPDATE signals SET created_at = ? WHERE user_id = ?')
      .run(new Date(Date.now() - 8 * DAY_MS).toISOString(), offender.id);

    const res = await block(staffUser(), offender.id);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NO_RECENT_SIGNALS');
    expect((await register(oldAddress)).status).toBe(201);
  });

  it('ends on its own, and the sweeper deletes it', async () => {
    const address = nextAddress();
    const offender = await signedUpAt(address);
    await block(staffUser(), offender.id, { days: 1 });
    expect((await register(address)).status).toBe(403);

    const later = new Date(Date.now() + 2 * DAY_MS).toISOString();
    expect(sweepRetention(later).blocks).toBeGreaterThanOrEqual(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM address_blocks WHERE address_hash = ?').get(networkHash(address)).n)
      .toBe(0);
  });

  it('lifts on request and records both acts without the hash', async () => {
    const address = nextAddress();
    const offender = await signedUpAt(address);
    const staff = staffUser();
    await block(staff, offender.id);
    expect((await register(address)).status).toBe(403);

    const lifted = await lift(staff, offender.id);
    expect(lifted.status).toBe(200);
    expect(lifted.body.data).toEqual({ count: 0, expiresAt: null });
    expect((await register(address)).status).toBe(201);

    const entries = db.prepare(`
      SELECT action, snippet FROM audit_log WHERE target_user_id = ? ORDER BY id
    `).all(offender.id);
    expect(entries.map((e) => e.action)).toEqual(['addresses_blocked', 'address_block_lifted']);
    expect(entries[0].snippet).toBe('1 network for 7 days');
    expect(JSON.stringify(entries)).not.toContain(addressHash(address));
    expect(JSON.stringify(entries)).not.toContain(networkHash(address));
  });

  it('shows each row’s pause on the admin user list', async () => {
    const username = `block-listed-${++made}`;
    const offender = await signedUpAt(nextAddress(), username);
    const staff = staffUser();
    const rowOf = async () => (await request(app).get(`/api/users?search=${username}`).set(authHeader(staff)))
      .body.data.find((row) => row.id === offender.id);

    expect((await rowOf()).addressPause).toEqual({ count: 0, expiresAt: null });
    await block(staff, offender.id, { days: 2 });
    const paused = (await rowOf()).addressPause;
    expect(paused.count).toBe(1);
    expect(paused.expiresAt).not.toBeNull();
  });

  it('keeps an erased account’s pause listed and endable', async () => {
    const address = nextAddress();
    const username = `block-erased-${++made}`;
    const offender = await signedUpAt(address, username);
    const staff = staffUser();
    await block(staff, offender.id);

    expect((await deleteUser(username)).success).toBe(true);
    expect((await register(address)).status).toBe(403);

    const pause = (await listPauses(staff)).body.data.find((row) => row.sourceUserId === null);
    expect(pause).toMatchObject({ sourceUsername: null, count: 1 });
    expect(JSON.stringify(pause)).not.toContain(networkHash(address));

    expect((await request(app).delete(`/api/address-pauses/${pause.id}`).set(authHeader(staff))).status).toBe(200);
    expect((await register(address)).status).toBe(201);
    expect((await request(app).delete(`/api/address-pauses/${pause.id}`).set(authHeader(staff))).status).toBe(404);
  });

  it('rejects a bad length, a non-staff caller, and a mod pausing an admin', async () => {
    const offender = await signedUpAt(nextAddress());
    const staff = staffUser();
    for (const days of [0, 31, 1.5, '7']) {
      expect((await block(staff, offender.id, { days })).status).toBe(400);
    }
    const member = createUser({ username: `block-member-${++made}` });
    expect((await block(member, offender.id)).status).toBe(403);
    expect((await listPauses(member)).status).toBe(403);
    expect((await block(staff, 'no-such-user')).status).toBe(404);

    const admin = await signedUpAt(nextAddress());
    db.prepare("UPDATE users SET account_type = 'admin' WHERE id = ?").run(admin.id);
    expect((await block(staffUser('mod'), admin.id)).status).toBe(403);
  });
});
