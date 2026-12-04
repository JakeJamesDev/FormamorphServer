import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { app, db, request } from './context.js';
import { authHeader, createUser, fromAddress } from './helpers.js';

const require = createRequire(import.meta.url);
const { setMailTransport, resetMailTransport, captureTransport } = require('../src/utils/mail');
const { flushRefusedRequests } = require('../src/utils/refusedRequests');
const { trackedNetworks } = require('../src/utils/refusalAlert');
const { networkHash } = require('../src/utils/recordSignal');
const Setting = require('../src/models/Setting');
const { REFUSAL_ALERT_LEVEL } = require('../src/config/refusalAlert');

/**
 * The Refusal alert, driven by refused requests over HTTP and read where admins see it.
 */

const SUBJECT = 'Refused requests: one network passed the alert level';
const START = new Date('2026-12-04T10:00:00.000Z').getTime();
const MINUTE = 60 * 1000;

let mail;
let caller = 0;
let people = 0;

/** A network of its own, so no test shares alert state with another. */
const network = () => `192.0.2.${(caller += 1)}`;

const at = (offsetMs) => vi.setSystemTime(START + offsetMs);

const refuse = (address, times = 1) => Array.from({ length: times }).reduce(
  (previous) => previous.then(() => fromAddress(address, request(app).get('/api/no-such-route'))),
  Promise.resolve()
);

const setLevel = (value) => Setting.set(REFUSAL_ALERT_LEVEL, value);

const admin = () => createUser({ username: `alert-admin-${(people += 1)}`, accountType: 'admin' });

const alertsOf = (user) => db
  .prepare("SELECT subject, body FROM messages WHERE recipient_id = ? AND severity = 'urgent' ORDER BY rowid")
  .all(user.id)
  .filter((row) => row.subject === SUBJECT);

/** Let the unawaited mail send finish. */
const settle = () => new Promise((resolve) => { setImmediate(resolve); });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at(0);
  mail = captureTransport();
  setMailTransport(mail);
  vi.stubEnv('STAFF_ALERT_EMAIL', 'staff@example.test');
  setLevel(null);
  await refuse(network());
});

afterEach(() => {
  flushRefusedRequests();
  resetMailTransport();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
  db.prepare('DELETE FROM settings WHERE key = ?').run(REFUSAL_ALERT_LEVEL);
});

describe('the refusal alert level setting', () => {
  const put = (who, value) => request(app).put(`/api/settings/${REFUSAL_ALERT_LEVEL}`).set(authHeader(who)).send({ value });

  it('is null by default', async () => {
    db.prepare('DELETE FROM settings WHERE key = ?').run(REFUSAL_ALERT_LEVEL);
    const res = await request(app).get(`/api/settings/${REFUSAL_ALERT_LEVEL}`).set(authHeader(admin()));

    expect(res.status).toBe(200);
    expect(res.body.data).toBeNull();
  });

  it('is written by an admin only', async () => {
    const mod = createUser({ username: `alert-mod-${(people += 1)}`, accountType: 'mod' });

    expect((await put(mod, { count: 5, windowMinutes: 10 })).status).toBe(403);
    expect((await put(admin(), { count: 5, windowMinutes: 10 })).status).toBe(200);
    expect(Setting.get(REFUSAL_ALERT_LEVEL)).toEqual({ count: 5, windowMinutes: 10 });
  });

  it('accepts null, and refuses a half level, an extra member, or a value outside its bounds', async () => {
    const who = admin();
    setLevel({ count: 5, windowMinutes: 10 });

    for (const value of [
      { count: 5 }, { windowMinutes: 10 }, {}, { count: 5, windowMinutes: 10, network: 'x' }, [], 5,
      { count: 0, windowMinutes: 10 }, { count: 100001, windowMinutes: 10 }, { count: 2.5, windowMinutes: 10 },
      { count: 5, windowMinutes: 0 }, { count: 5, windowMinutes: 1441 }, { count: '5', windowMinutes: 10 }
    ]) {
      const res = await put(who, value);
      expect(res.status, JSON.stringify(value)).toBe(400);
    }
    expect(Setting.get(REFUSAL_ALERT_LEVEL)).toEqual({ count: 5, windowMinutes: 10 });

    expect((await put(who, { count: 1, windowMinutes: 1 })).status).toBe(200);
    expect((await put(who, { count: 100000, windowMinutes: 1440 })).status).toBe(200);
    expect((await put(who, null)).status).toBe(200);
    expect(Setting.get(REFUSAL_ALERT_LEVEL)).toBeNull();
  });
});

describe('the refusal alert', () => {
  it('sends nothing at any count while the level is null', async () => {
    const watcher = admin();

    await refuse(network(), 30);
    await settle();

    expect(alertsOf(watcher)).toEqual([]);
    expect(mail.messages).toEqual([]);
  });

  it('sends one urgent message and one mail when a network passes the level, naming the count and window only', async () => {
    const watcher = admin();
    const address = network();
    setLevel({ count: 3, windowMinutes: 10 });

    await refuse(address, 3);
    await settle();
    expect(alertsOf(watcher)).toEqual([]);

    await refuse(address);
    await settle();

    const body = 'One network made more than 3 refused requests within 10 minutes.';
    expect(alertsOf(watcher)).toEqual([{ subject: SUBJECT, body }]);
    expect(mail.messages).toHaveLength(1);
    expect(mail.messages[0]).toMatchObject({ to: 'staff@example.test', subject: SUBJECT, text: body });
    const sent = JSON.stringify([alertsOf(watcher), mail.messages]);
    expect(sent).not.toContain(address);
    expect(sent).not.toContain(networkHash(address));
  });

  it('sends no mail when no staff address is set, and still the message', async () => {
    const watcher = admin();
    vi.stubEnv('STAFF_ALERT_EMAIL', '');
    setLevel({ count: 1, windowMinutes: 10 });

    await refuse(network(), 2);
    await settle();

    expect(alertsOf(watcher)).toHaveLength(1);
    expect(mail.messages).toEqual([]);
  });

  it('counts only inside the window', async () => {
    const watcher = admin();
    const address = network();
    setLevel({ count: 2, windowMinutes: 10 });

    await refuse(address, 2);
    at(10 * MINUTE);
    await refuse(address, 2);
    await settle();
    expect(alertsOf(watcher)).toEqual([]);

    await refuse(address);
    await settle();
    expect(alertsOf(watcher)).toHaveLength(1);
  });

  it('counts each network apart', async () => {
    const watcher = admin();
    setLevel({ count: 2, windowMinutes: 10 });

    await refuse(network(), 2);
    await refuse(network(), 2);
    await settle();

    expect(alertsOf(watcher)).toEqual([]);
  });

  it('sends one alert for a network that stays over the level, not one per request', async () => {
    const watcher = admin();
    const address = network();
    setLevel({ count: 2, windowMinutes: 10 });

    await refuse(address, 3);
    for (let minute = 1; minute <= 25; minute += 3) {
      at(minute * MINUTE);
      await refuse(address, 3);
    }
    await settle();

    expect(alertsOf(watcher)).toHaveLength(1);
    expect(mail.messages).toHaveLength(1);
  });

  it('arms again once the network stays under the level for one full window, and a later run sends again', async () => {
    const watcher = admin();
    const address = network();
    setLevel({ count: 2, windowMinutes: 10 });

    await refuse(address, 3);
    // Over until minute 10, when the first three leave the window. Under from then on.
    at(15 * MINUTE);
    await refuse(address, 3);
    await settle();
    expect(alertsOf(watcher)).toHaveLength(1);

    // Over again until minute 25, so not yet armed at minute 34; that run is over until minute 44.
    at(34 * MINUTE);
    await refuse(address, 3);
    await settle();
    expect(alertsOf(watcher)).toHaveLength(1);

    at(54 * MINUTE);
    await refuse(address, 3);
    await settle();
    expect(alertsOf(watcher)).toHaveLength(2);
    expect(mail.messages).toHaveLength(2);
  });

  it('arms again for a network that keeps sending under the level for one full window', async () => {
    const watcher = admin();
    const address = network();
    setLevel({ count: 2, windowMinutes: 10 });

    await refuse(address, 3);
    // Over until minute 10. One request every 6 minutes keeps it at 2 in the window, and never idle for one.
    for (const minute of [6, 12, 18, 24]) {
      at(minute * MINUTE);
      await refuse(address);
    }
    await settle();
    expect(alertsOf(watcher)).toHaveLength(1);

    await refuse(address);
    await settle();
    expect(alertsOf(watcher)).toHaveLength(2);
  });

  it('drops all alert state when the level changes, so the new level starts clean', async () => {
    const watcher = admin();
    const address = network();
    setLevel({ count: 2, windowMinutes: 10 });

    await refuse(address, 3);
    setLevel({ count: 1, windowMinutes: 10 });
    await refuse(address, 2);
    await settle();

    expect(alertsOf(watcher)).toHaveLength(2);
  });

  it('drops all alert state when the level is set to null, so a later level starts clean', async () => {
    const watcher = admin();
    const address = network();
    setLevel({ count: 2, windowMinutes: 10 });

    await refuse(address, 3);
    setLevel(null);
    await refuse(address);
    setLevel({ count: 2, windowMinutes: 10 });
    await refuse(address, 3);
    await settle();

    expect(alertsOf(watcher)).toHaveLength(2);
  });

  it('logs a failed mail once, never repeats it, and does not fail the request', async () => {
    const watcher = admin();
    const address = network();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let attempts = 0;
    setMailTransport({ send: async () => { attempts += 1; throw new Error('SES refused the message'); } });
    setLevel({ count: 1, windowMinutes: 10 });

    await refuse(address, 2);
    await settle();
    const res = await fromAddress(address, request(app).get('/api/no-such-route'));
    await settle();

    expect(res.status).toBe(404);
    expect(attempts).toBe(1);
    expect(errors.mock.calls.filter(([text]) => text === 'Admin alert mail failed:')).toHaveLength(1);
    expect(alertsOf(watcher)).toHaveLength(1);
  });

  it('stores no hash in the settings table for its state', async () => {
    const address = network();
    setLevel({ count: 1, windowMinutes: 10 });

    await refuse(address, 3);
    await settle();

    const settings = JSON.stringify(db.prepare('SELECT key, value FROM settings').all());
    expect(settings).not.toContain(networkHash(address));
  });

  it('forgets a network idle for one full window at the minute flush, so many networks cannot grow its memory', async () => {
    setLevel({ count: 5, windowMinutes: 10 });
    for (let index = 0; index < 20; index += 1) await refuse(network());
    at(5 * MINUTE);
    await refuse(network());
    flushRefusedRequests();
    expect(trackedNetworks()).toBe(21);

    at(10 * MINUTE);
    flushRefusedRequests();
    expect(trackedNetworks()).toBe(1);

    at(15 * MINUTE);
    flushRefusedRequests();
    expect(trackedNetworks()).toBe(0);
  });

  it('keeps an alerted network until it would arm again, so an idle pause does not re-arm it early', async () => {
    const watcher = admin();
    const address = network();
    setLevel({ count: 2, windowMinutes: 10 });

    await refuse(address, 3);
    // Idle for a window, but the count fell under only at minute 10.
    at(12 * MINUTE);
    flushRefusedRequests();
    await refuse(address, 3);
    await settle();

    expect(alertsOf(watcher)).toHaveLength(1);
  });
});
