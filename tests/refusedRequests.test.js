import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { EventEmitter } from 'events';
import { app, db, request } from './context.js';
import { authHeader, createUser, fromAddress } from './helpers.js';

const require = createRequire(import.meta.url);
const { countRefusedRequests, flushRefusedRequests, startRefusedRequestCounter } = require('../src/utils/refusedRequests');
const { networkHash } = require('../src/utils/recordSignal');
const { sweepRetention } = require('../src/utils/sweepRetention');
const RefusedRequest = require('../src/models/RefusedRequest');
const Setting = require('../src/models/Setting');
const { REFUSED_REQUESTS_SINCE } = require('../src/config/refusedRequests');

/**
 * Refused-request counts, read over HTTP through the counter's flush.
 */

const CALLER = '192.0.2.31';
const OTHER = '192.0.2.32';
const today = () => new Date().toISOString().slice(0, 10);

const rowsOf = (address) => db.prepare(`
  SELECT day, unauthorized, forbidden, not_found AS notFound, too_many AS tooMany
  FROM refused_requests WHERE network_hash = ?
`).all(networkHash(address));

const allRows = () => db.prepare('SELECT * FROM refused_requests').all();

beforeEach(() => {
  flushRefusedRequests();
  db.prepare('DELETE FROM refused_requests').run();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('refused-request counts', () => {
  it('adds one per refused request to its network and day, one figure per status', async () => {
    const user = createUser();

    await fromAddress(CALLER, request(app).get('/api/no-such-route'));
    await fromAddress(CALLER, request(app).get('/api/no-such-route'));
    await fromAddress(CALLER, request(app).get('/api/auth/me'));
    expect((await fromAddress(CALLER, request(app).get('/api/audit').set(authHeader(user)))).status).toBe(403);
    expect((await fromAddress(CALLER, request(app).get('/api/auth/me').set(authHeader(user)))).status).toBe(200);
    await fromAddress(OTHER, request(app).get('/api/no-such-route'));

    expect(allRows()).toEqual([]);
    flushRefusedRequests();

    expect(rowsOf(CALLER)).toEqual([{ day: today(), unauthorized: 1, forbidden: 1, notFound: 2, tooMany: 0 }]);
    expect(rowsOf(OTHER)).toEqual([{ day: today(), unauthorized: 0, forbidden: 0, notFound: 1, tooMany: 0 }]);
  });

  it('adds to the stored row on a later flush', async () => {
    await fromAddress(CALLER, request(app).get('/api/no-such-route'));
    flushRefusedRequests();
    await fromAddress(CALLER, request(app).get('/api/no-such-route'));
    flushRefusedRequests();

    expect(rowsOf(CALLER)).toEqual([{ day: today(), unauthorized: 0, forbidden: 0, notFound: 2, tooMany: 0 }]);
  });

  it('does not count the Formamorph AI path', async () => {
    expect((await fromAddress(CALLER, request(app).get('/api/hosted-ai/state'))).status).toBe(401);
    expect((await fromAddress(CALLER, request(app).get('/api/hosted-ai/no-such-route'))).status).toBe(404);

    flushRefusedRequests();
    expect(allRows()).toEqual([]);
  });

  it('does not count a request with no client address', () => {
    const answer = (ip) => {
      const res = Object.assign(new EventEmitter(), { statusCode: 404 });
      countRefusedRequests({ path: '/api/no-such-route', ip }, res, () => {});
      res.emit('finish');
    };

    answer('');
    answer(undefined);
    flushRefusedRequests();
    expect(allRows()).toEqual([]);

    answer(CALLER);
    flushRefusedRequests();
    expect(rowsOf(CALLER)).toHaveLength(1);
  });

  it('logs and drops a failed write, and the request is answered as normal', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(RefusedRequest, 'add').mockImplementation(() => { throw new Error('disk I/O error'); });

    expect((await fromAddress(CALLER, request(app).get('/api/no-such-route'))).status).toBe(404);
    expect(() => flushRefusedRequests()).not.toThrow();
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('Refused-request counts dropped'), 'disk I/O error');

    vi.mocked(RefusedRequest.add).mockRestore();
    flushRefusedRequests();
    expect(allRows()).toEqual([]);
  });

  it('writes nothing while it answers a refused request; only the flush writes', async () => {
    const add = vi.spyOn(RefusedRequest, 'add');

    await fromAddress(CALLER, request(app).get('/api/no-such-route'));
    await fromAddress(CALLER, request(app).get('/api/auth/me'));

    expect(add).not.toHaveBeenCalled();
    expect(allRows()).toEqual([]);
  });

  it('records the first counting day once', () => {
    clearInterval(startRefusedRequestCounter(new Date('2026-11-01T10:00:00.000Z')));
    clearInterval(startRefusedRequestCounter(new Date('2026-11-02T10:00:00.000Z')));

    expect(Setting.get(REFUSED_REQUESTS_SINCE)).toBe('2026-11-01');
  });

  it('sweeps the rows of days more than 28 back and returns the count, so no count is 30 days old', () => {
    const row = (day) => ({ day, networkHash: networkHash(CALLER), unauthorized: 0, forbidden: 0, notFound: 1, tooMany: 0 });
    RefusedRequest.add([row('2026-11-05'), row('2026-11-06'), row('2026-12-03')]);
    const sweptAt = '2026-12-04T23:59:59.000Z';

    expect(sweepRetention(sweptAt).refusedRequests).toBe(1);

    const kept = rowsOf(CALLER).map((left) => left.day);
    expect(kept).toEqual(['2026-11-06', '2026-12-03']);
    // The oldest request a kept row can hold was counted at the start of its day.
    const oldestDays = (Date.parse(sweptAt) - Date.parse(`${kept[0]}T00:00:00.000Z`)) / 86400000;
    expect(oldestDays).toBeLessThan(30);
  });
});
