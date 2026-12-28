import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import http from 'http';
import { app, request, db, migrate } from './context.js';
import { createUser, authHeader } from './helpers.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const Policy = require('../src/models/Policy');
const PatreonLink = require('../src/models/PatreonLink');
const { HOSTED_AI } = require('../src/config/hostedAi');

/**
 * Formamorph AI: the proxy's wait for a full player socket to drain, over real sockets.
 */

const ROUTE = '/api/hosted-ai/chat/completions';
const IDLE_MS = 1000;

const frame = (content) => `data: ${JSON.stringify({ id: 'c1', choices: [{ delta: { content } }] })}\n\n`;
// About 8 MB: with no reader, loopback buffers take up to about 0.75 MB on Windows and 2.6 MB on Linux.
const HEAD = Array.from({ length: 512 }, (_, i) => frame(`${i}:${'x'.repeat(16_000)}`)).join('');
const TAIL = Array.from({ length: 4 }, (_, i) => frame(`tail ${i}`)).join('')
  + 'data: {"id":"c1","choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2}}\n\n';
const DONE = 'data: [DONE]\n\n';
const UPSTREAM_TEXT = HEAD + TAIL + DONE;

const SETTINGS = {
  models: [{ id: 'main', model: 'vendor/model-a', prices: { prompt: 1, completion: 2 } }],
  activeModel: 'main',
  maxTokensCap: 1000,
  idleLimitSeconds: IDLE_MS / 1000,
  tiers: Object.fromEntries(['supporter', 'supporter_plus', 'supporter_top'].map((tier) => [tier, { window: 100_000_000, budget: 100_000 }])),
  tokenRatio: 4,
  tokenMargin: 0,
  turnLimitSeconds: 600,
  turnCallCap: 50,
  retentionDays: 30,
  // One slot, so a held slot shows as a refused second Call.
  parallelLimit: 1,
  perMinuteLimit: 1000,
  dailyCeiling: 100_000,
  balanceThreshold: null
};

// Resolves when the proxy's write to the player reports a full buffer.
let socketFull;
let markSocketFull;
const resetSocketFull = () => {
  socketFull = new Promise((resolve) => { markSocketFull = resolve; });
};

const originalWrite = http.ServerResponse.prototype.write;
let writeSpy;
// Clients a test left stalled, destroyed after it.
let clients = [];

// HEAD at once, TAIL once the player's socket is full, so frames reach the proxy on both sides of the wait.
const upstream = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', async () => {
    if (!JSON.parse(raw).stream) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'c2', choices: [{ message: { role: 'assistant', content: 'Hi' } }], usage: { prompt_tokens: 3 } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(HEAD);
    await socketFull;
    res.end(TAIL + DONE);
  });
});

const server = http.createServer(app);

const rnd = () => Math.random().toString(36).slice(2, 8);

const supporter = () => {
  const user = createUser({ username: `sup-${rnd()}` });
  Policy.accept(Policy.AGE_GATE, user.id);
  PatreonLink.link({ userId: user.id, patreonUserId: `p-${user.id}`, tier: 'supporter', pledgeStart: null, checkedAt: new Date().toISOString() });
  return user;
};

const body = (stream = true) => ({ model: 'm', messages: [{ role: 'user', content: 'Hello' }], max_tokens: 200, stream });

const rows = () => db.prepare('SELECT status, failure, max_gap_ms AS maxGapMs FROM hosted_usage ORDER BY id').all();

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Resolves on a full buffer, or fails by name when the proxy's write never reports one. */
const expectSocketFull = () => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('The proxy write never reported a full buffer')), 3000);
  socketFull.then(() => {
    clearTimeout(timer);
    resolve();
  });
});

/** A streamed Call whose client reads nothing until `readAll`. Resolves on the response headers. */
const stalledCall = (user) => new Promise((resolve, reject) => {
  const payload = JSON.stringify(body());
  const req = http.request({
    host: '127.0.0.1',
    port: server.address().port,
    path: ROUTE,
    method: 'POST',
    agent: false,
    headers: { ...authHeader(user), 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
  }, (res) => {
    clients.push(res);
    resolve(res);
  });
  req.on('error', reject);
  req.end(payload);
});

const readAll = (res) => new Promise((resolve, reject) => {
  const chunks = [];
  res.on('data', (chunk) => chunks.push(chunk));
  res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  res.on('error', reject);
});

/** Waits for the full buffer and pauses for `pauseMs`, then proves the Call still waits on the client. */
const stallFor = async (res, pauseMs) => {
  await expectSocketFull();
  await sleep(pauseMs);
  expect(res.socket.bytesRead).toBeLessThan(Buffer.byteLength(UPSTREAM_TEXT));
  expect(rows()).toMatchObject([{ status: 'open' }]);
};

const expectWholeReply = (text) => {
  const usageAt = text.indexOf('event: usage\n');
  expect(usageAt).toBeGreaterThan(-1);
  expect(usageAt).toBeLessThan(text.indexOf(DONE));
  expect(text.endsWith(DONE)).toBe(true);
  expect(text.replace(/event: usage\ndata: .*\n\n/, '')).toBe(UPSTREAM_TEXT);
};

beforeAll(async () => {
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.HOSTED_AI_UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}/v1/chat/completions`;
  process.env.HOSTED_AI_API_KEY = 'test-upstream-key';
  process.env.HOSTED_AI_USER_SECRET = 'test-user-secret';
});

afterAll(async () => {
  server.closeAllConnections();
  upstream.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await new Promise((resolve) => upstream.close(resolve));
});

beforeEach(() => {
  migrate(db);
  Setting.set(HOSTED_AI, SETTINGS);
  resetSocketFull();
  // Observes only: calls through and returns what the real write returned.
  writeSpy = vi.spyOn(http.ServerResponse.prototype, 'write').mockImplementation(function write(...args) {
    const flowing = originalWrite.apply(this, args);
    if (flowing === false && this.req?.originalUrl === ROUTE) markSocketFull();
    return flowing;
  });
});

afterEach(() => {
  writeSpy.mockRestore();
  for (const client of clients) client.destroy();
  clients = [];
  // Frees a fake upstream still waiting after a failed test.
  markSocketFull();
  db.prepare('DELETE FROM hosted_usage').run();
  db.prepare('DELETE FROM patreon_links').run();
});

describe('a player socket that is full', () => {
  it('delivers the whole reply byte for byte once a slow reader reads again', async () => {
    const res = await stalledCall(supporter());
    await stallFor(res, 100);

    expectWholeReply(await readAll(res));
    expect(rows()).toMatchObject([{ status: 'ok', failure: null }]);
  });

  it('stops the idle clock while the reader is stopped past the idle limit', async () => {
    const res = await stalledCall(supporter());
    await stallFor(res, IDLE_MS + 300);

    expectWholeReply(await readAll(res));
    expect(rows()).toMatchObject([{ status: 'ok', failure: null }]);
  });

  it('leaves the drain wait out of the longest gap', async () => {
    const pauseMs = 600;
    const res = await stalledCall(supporter());
    await stallFor(res, pauseMs);

    expectWholeReply(await readAll(res));
    const [row] = rows();
    expect(row.status).toBe('ok');
    // A gap that held the wait would be at least the whole pause.
    expect(row.maxGapMs).toBeLessThan(pauseMs / 2);
  });

  it('settles aborted and frees the slot when the client leaves during the wait', async () => {
    const user = supporter();
    const res = await stalledCall(user);
    await stallFor(res, 0);

    // The stalled Call holds the account's one slot.
    const whileHeld = await request(app).post(ROUTE).set(authHeader(user)).send(body(false));
    expect(whileHeld.status).toBe(429);
    expect(whileHeld.body.code).toBe('rate_limited');

    res.destroy();
    await vi.waitFor(() => expect(rows()[0].status).toBe('aborted'), { timeout: 3000 });

    const afterLeaving = await request(app).post(ROUTE).set(authHeader(user)).send(body(false));
    expect(afterLeaving.status).toBe(200);
  });
});
