import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import { app, request, db } from './context.js';
import { createUser, authHeader, worldPayload } from './helpers.js';

const require = createRequire(import.meta.url);
const { sweepRetention } = require('../src/utils/sweepRetention');
const { addressHash, networkHash } = require('../src/utils/recordSignal');
const deleteUser = require('../src/utils/deleteUser');
const { DAY_MS } = require('../src/config/time');
const Setting = require('../src/models/Setting');
const { ANONYMOUS_LIKES, INSTALL_HEADER_NAME } = require('../src/config/anonymousLikes');

/**
 * Address pauses: staff stop new accounts and writes from the networks a returning account used.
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

describe('the address pause on listing writes and likes', () => {
  // Not JSON, so a 400 can only come from the parser.
  const BROKEN = '{"name": ';
  const sendRaw = (req) => req.set('Content-Type', 'application/json').send(BROKEN);

  const publish = (user, address, body = worldPayload()) =>
    from(address, request(app).post('/api/worlds').set(authHeader(user))).send(body);
  const update = (user, address, id) =>
    from(address, request(app).put(`/api/worlds/${id}`).set(authHeader(user))).send({ name: 'Renamed' });
  const comment = (user, address, id) =>
    from(address, request(app).post(`/api/worlds/${id}/comments`).set(authHeader(user))).send({ content: 'Nice' });
  const accountLike = (user, address, id, liked) =>
    from(address, request(app).put(`/api/worlds/${id}/like`).set(authHeader(user))).send({ liked });
  const guestLike = (address, id, installId, liked) =>
    from(address, request(app).put(`/api/worlds/${id}/anonymous-like`))
      .set(INSTALL_HEADER_NAME, installId).send({ liked });

  /** A paused network, a member on it, and a listing by somebody else. */
  const pausedSetup = async () => {
    const paused = nextAddress();
    const offender = await signedUpAt(paused);
    const staff = staffUser();
    await block(staff, offender.id);

    const member = createUser({ username: `block-member-${++made}` });
    const author = createUser({ username: `block-author-${++made}` });
    const listing = (await publish(author, nextAddress())).body.data.id;
    return { paused, staff, member, listing };
  };

  const expectPaused = (res) => {
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ADDRESS_BLOCKED');
    expect(res.body.until).toBeTruthy();
  };

  it('refuses publish, update and listing comments from a paused network', async () => {
    const { paused, member, listing } = await pausedSetup();
    const own = (await publish(member, nextAddress())).body.data.id;

    expectPaused(await publish(member, paused));
    expectPaused(await update(member, paused, own));
    expectPaused(await comment(member, paused, listing));

    expect((await publish(member, nextAddress())).status).toBe(201);
    expect((await update(member, nextAddress(), own)).status).toBe(200);
    expect((await comment(member, nextAddress(), listing)).status).toBe(201);
  });

  it('refuses those three before the parser reads the body', async () => {
    const { paused, member, listing } = await pausedSetup();
    const own = (await publish(member, nextAddress())).body.data.id;

    expectPaused(await sendRaw(from(paused, request(app).post('/api/worlds').set(authHeader(member)))));
    expectPaused(await sendRaw(from(paused, request(app).put(`/api/worlds/${own}`).set(authHeader(member)))));
    expectPaused(await sendRaw(from(paused, request(app).post(`/api/worlds/${listing}/comments`).set(authHeader(member)))));
  });

  it('asks for sign-in before it checks the pause', async () => {
    const { paused, listing } = await pausedSetup();

    expect((await sendRaw(from(paused, request(app).post('/api/worlds')))).status).toBe(401);
    expect((await sendRaw(from(paused, request(app).put(`/api/worlds/${listing}`)))).status).toBe(401);
    expect((await sendRaw(from(paused, request(app).post(`/api/worlds/${listing}/comments`)))).status).toBe(401);
  });

  it('lets a staff account publish, update, comment and like from a paused network', async () => {
    const { paused, staff, listing } = await pausedSetup();

    const own = await publish(staff, paused);
    expect(own.status).toBe(201);
    expect((await update(staff, paused, own.body.data.id)).status).toBe(200);
    expect((await comment(staff, paused, listing)).status).toBe(201);
    expect((await accountLike(staff, paused, listing, true)).status).toBe(200);
  });

  it('refuses a new account like from a paused network and lets the like be taken back', async () => {
    const { paused, member, listing } = await pausedSetup();

    expectPaused(await accountLike(member, paused, listing, true));

    expect((await accountLike(member, nextAddress(), listing, true)).body.data.liked).toBe(true);
    const back = await accountLike(member, paused, listing, false);
    expect(back.status).toBe(200);
    expect(back.body.data.liked).toBe(false);
  });

  it('leaves a malformed like to the controller', async () => {
    const { paused, member, listing } = await pausedSetup();

    expect((await accountLike(member, paused, listing, 'yes')).status).toBe(400);
  });

  it('refuses a new guest like from a paused network, even with a staff token', async () => {
    const { paused, staff, listing } = await pausedSetup();
    Setting.set(ANONYMOUS_LIKES, true);

    expectPaused(await guestLike(paused, listing, crypto.randomUUID(), true));
    expectPaused(await guestLike(paused, listing, crypto.randomUUID(), true).set(authHeader(staff)));
    expect((await guestLike(nextAddress(), listing, crypto.randomUUID(), true)).status).toBe(200);
  });

  it('lets a guest take a like back from a paused network, ahead of every guard', async () => {
    const { paused, listing } = await pausedSetup();
    Setting.set(ANONYMOUS_LIKES, true);
    const installId = crypto.randomUUID();
    expect((await guestLike(nextAddress(), listing, installId, true)).body.data.liked).toBe(true);

    // The switch is the first guard; the take-back must pass it and the pause.
    Setting.set(ANONYMOUS_LIKES, false);
    const back = await guestLike(paused, listing, installId, false);

    expect(back.status).toBe(200);
    expect(back.body.data.liked).toBe(false);
    expect(db.prepare('SELECT COUNT(*) AS n FROM anonymous_likes WHERE world_id = ?').get(listing).n).toBe(0);
  });

  it('keeps sign-in, reads and downloads open on a paused network', async () => {
    const { paused, listing } = await pausedSetup();
    const username = `block-reader-${++made}`;
    createUser({ username });

    const signIn = await from(paused, request(app).post('/api/auth/login')).send({ username, password: 'password123' });
    expect(signIn.status).toBe(200);
    expect((await from(paused, request(app).get('/api/worlds'))).status).toBe(200);
    expect((await from(paused, request(app).get(`/api/worlds/${listing}`))).status).toBe(200);
    expect((await from(paused, request(app).get(`/api/worlds/${listing}/content`))).status).toBe(200);
    expect((await from(paused, request(app).get(`/api/worlds/${listing}/comments`))).status).toBe(200);
  });

  it('does not list the paused actions in its message', async () => {
    const { paused, member } = await pausedSetup();

    const res = await publish(member, paused);

    expect(res.body.error).not.toMatch(/account|feedback|report|publish|comment|like/i);
  });
});
