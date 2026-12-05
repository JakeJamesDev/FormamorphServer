import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import http from 'http';
import Database from 'better-sqlite3';
import { app, request, db, migrate } from './context.js';
import { createUser, authHeader } from './helpers.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const Policy = require('../src/models/Policy');
const PatreonLink = require('../src/models/PatreonLink');
const hostedUsageRetry = require('../src/schema/steps/hostedUsageRetry');
const hostedUsageDiagnostics = require('../src/schema/steps/hostedUsageDiagnostics');
const { HOSTED_AI } = require('../src/config/hostedAi');

/**
 * Formamorph AI stop and retry: an attempt that thinks with thinking off, or fails before any reply text, is
 * stopped and sent once more. Driven over HTTP against a fake upstream; the second-Attempt rules themselves run on
 * the Call module in hostedCall.test.js.
 *
 * Prices are dollars per million tokens, so here one prompt token costs 1 micro-dollar and one output token 2.
 */

const ROUTE = '/api/hosted-ai/chat/completions';
const TURN = 'x-formamorph-turn';

const event = (data) => `data: ${JSON.stringify(data)}\n\n`;
const part = (delta) => event({ id: 'c1', choices: [{ delta }] });
const TEXT = part({ content: 'Hello' });
const THINK = part({ reasoning: 'Let me see.' });
const ROLE = part({ role: 'assistant', content: '' });
const TOOL = part({ tool_calls: [{ index: 0, function: { name: 'f', arguments: '{}' } }] });
const USAGE = event({ id: 'c1', choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } });
const DONE = 'data: [DONE]\n\n';

// The fake upstream: `scripts` answer the attempts in order, and the last one answers any more.
let scripts;
let received;
const upstream = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    const entry = { body: JSON.parse(raw), closed: false };
    res.on('close', () => { entry.closed = !res.writableFinished; });
    received.push(entry);
    scripts[Math.min(received.length, scripts.length) - 1](req, res, entry);
  });
});

/** Streams the events, then ends. */
const stream = (...events) => (_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const piece of events) res.write(piece);
  res.end();
};

/** Sends `first` and holds the response; the test sends the rest with `up.write` and `up.end`. */
const held = (first) => {
  const up = {};
  up.script = (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(first);
    up.write = (piece) => res.write(piece);
    up.end = (piece) => res.end(piece);
  };
  return up;
};

/** Sends the events, then stays silent. */
const stall = (...events) => (_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const piece of events) res.write(piece);
};

/** Sends the events, then drops the connection without an end. */
const drop = (...events) => (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const piece of events) res.write(piece);
  setTimeout(() => req.socket.destroy(), 30);
};

const replies = stream(ROLE, TEXT, USAGE, DONE);

const NO_THINKING = { effort: 'none' };

const settings = (reasoning = NO_THINKING, overrides = {}) => ({
  models: [{ id: 'main', model: 'vendor/model-a', ...(reasoning ? { reasoning } : {}), prices: { prompt: 1, completion: 2 } }],
  activeModel: 'main',
  maxTokensCap: 1000,
  idleLimitSeconds: 5,
  tiers: { supporter: { window: 100_000, budget: 1000 } },
  tokenRatio: 4,
  tokenMargin: 0,
  turnLimitSeconds: 600,
  turnCallCap: 50,
  retentionDays: 30,
  parallelLimit: 50,
  perMinuteLimit: 1000,
  dailyCeiling: 1000,
  balanceThreshold: null,
  ...overrides
});

const rnd = () => Math.random().toString(36).slice(2, 8);

const supporter = () => {
  const user = createUser({ username: `sup-${rnd()}` });
  Policy.accept(Policy.AGE_GATE, user.id);
  PatreonLink.link({ userId: user.id, patreonUserId: `p-${user.id}`, tier: 'supporter', pledgeStart: null, checkedAt: new Date().toISOString() });
  return user;
};

const chat = (overrides = {}) => ({ messages: [{ role: 'user', content: 'Hello' }], max_tokens: 100, ...overrides });
const streamed = (overrides = {}) => chat({ stream: true, ...overrides });

const send = (user, body, turn) => {
  const req = request(app).post(ROUTE).set(authHeader(user));
  if (turn) req.set(TURN, turn);
  return req.send(body);
};

/** The usage event is the proxy's own; every other byte is the upstream's. */
const withoutUsage = (text) => text.replace(/event: usage\ndata: .*\n\n/, '');

const rows = () => db.prepare('SELECT status, retry, stopped, cost_micros AS cost, output_tokens AS output FROM hosted_usage ORDER BY id').all();
const flags = () => rows().map(({ status, retry, stopped }) => ({ status, retry, stopped }));

/** Open a raw client request. `seen` holds what the client has received so far. */
const openClient = (user, body) => {
  const seen = { response: null, text: '', ended: false };
  const payload = JSON.stringify(body);
  const req = http.request(new URL(ROUTE, request(app).post(ROUTE).url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), ...authHeader(user) }
  }, (res) => {
    seen.response = res;
    res.on('data', (chunk) => { seen.text += chunk; });
    res.on('end', () => { seen.ended = true; });
    res.on('error', () => {});
  });
  req.on('error', () => {});
  req.end(payload);
  return { req, seen };
};

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

beforeAll(async () => {
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  process.env.HOSTED_AI_UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}/v1/chat/completions`;
  process.env.HOSTED_AI_API_KEY = 'test-upstream-key';
  process.env.HOSTED_AI_USER_SECRET = 'test-user-secret';
});

afterAll(() => {
  upstream.closeAllConnections();
  return new Promise((resolve) => upstream.close(resolve));
});

beforeEach(() => {
  migrate(db);
  db.prepare('DELETE FROM hosted_usage').run();
  db.prepare('DELETE FROM hosted_pause').run();
  Setting.set(HOSTED_AI, settings());
  scripts = [replies];
  received = [];
});

afterEach(() => {
  upstream.closeAllConnections();
  db.prepare('DELETE FROM patreon_links').run();
});

describe('holding a stream', () => {
  it('sends nothing until the first frame with reply text, then every held frame in order', async () => {
    let release;
    scripts = [(_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(ROLE);
      release = () => { res.write(TEXT); res.write(USAGE); res.end(DONE); };
    }];

    const { seen } = openClient(supporter(), streamed());
    await vi.waitFor(() => expect(release).toBeDefined());
    await wait(100);
    expect(seen.response).toBeNull();

    release();
    await vi.waitFor(() => expect(seen.text).toContain('[DONE]'));
    expect(seen.response.statusCode).toBe(200);
    expect(withoutUsage(seen.text)).toBe(ROLE + TEXT + USAGE + DONE);
    expect(received).toHaveLength(1);
  });

  it('ends the hold on a tool call', async () => {
    scripts = [stream(ROLE, TOOL, DONE)];

    const res = await send(supporter(), streamed());

    expect(withoutUsage(res.text)).toBe(ROLE + TOOL + DONE);
    expect(received).toHaveLength(1);
  });

  it('forwards a reply that arrives as an unterminated last fragment', async () => {
    const fragment = TEXT.trimEnd();
    scripts = [stream(fragment)];

    const res = await send(supporter(), streamed());

    expect(res.text.startsWith(fragment)).toBe(true);
    expect(received).toHaveLength(1);
  });
});

describe('thinking', () => {
  // The one second-Attempt case kept end to end: the route passes the real adapter, and the retry works through it.
  it('stops a stream that starts thinking with thinking off, and the client sees one normal call', async () => {
    scripts = [stall(ROLE, THINK), replies];

    const res = await send(supporter(), streamed());

    expect(res.status).toBe(200);
    expect(withoutUsage(res.text)).toBe(ROLE + TEXT + USAGE + DONE);
    expect(received).toHaveLength(2);
    expect(received[1].body).toEqual(received[0].body);
    await vi.waitFor(() => expect(received[0].closed).toBe(true));
    expect(flags()).toEqual([
      { status: 'error', retry: 0, stopped: 1 },
      { status: 'ok', retry: 1, stopped: 0 }
    ]);
  });
});

describe('a client disconnect', () => {
  it('aborts the first attempt during the hold and sends no retry', async () => {
    scripts = [stall(ROLE), replies];

    const { req } = openClient(supporter(), streamed());
    await vi.waitFor(() => expect(received).toHaveLength(1));
    await wait(50);
    req.destroy();

    await vi.waitFor(() => expect(received[0].closed).toBe(true));
    await wait(50);
    expect(received).toHaveLength(1);
    await vi.waitFor(() => expect(flags()).toEqual([{ status: 'aborted', retry: 0, stopped: 0 }]));
  });

  it('aborts the retry when the client leaves during it', async () => {
    scripts = [stream(THINK), stall(ROLE)];

    const { req } = openClient(supporter(), streamed());
    await vi.waitFor(() => expect(received).toHaveLength(2));
    await wait(50);
    req.destroy();

    await vi.waitFor(() => expect(received[1].closed).toBe(true));
    await vi.waitFor(() => expect(flags()).toEqual([
      { status: 'error', retry: 0, stopped: 1 },
      { status: 'aborted', retry: 1, stopped: 0 }
    ]));
    expect(received).toHaveLength(2);
  });
});

describe('the schema step', () => {
  it('adds the columns to a table built without them, and rows default to neither', () => {
    const old = new Database(':memory:');
    old.exec('CREATE TABLE hosted_usage (id INTEGER PRIMARY KEY)');
    old.exec('INSERT INTO hosted_usage (id) VALUES (1)');

    expect(hostedUsageRetry.apply(old)).toBe(true);
    expect(old.prepare('SELECT retry, stopped FROM hosted_usage').get()).toEqual({ retry: 0, stopped: 0 });
    expect(hostedUsageRetry.apply(old)).toBe(false);
    old.close();
  });
});

describe('diagnostics', () => {
  const FINISH = (reason) => event({ id: 'c1', choices: [{ delta: {}, finish_reason: reason }] });
  const records = () => db.prepare(`
    SELECT status, stopped, first_token_ms AS first, max_gap_ms AS gap, finish_reason AS finish, failure FROM hosted_usage ORDER BY id
  `).all();

  const refused = (status) => (_req, res) => res.writeHead(status).end('host-detail-xyz');

  it('records the wait for the first token apart from the longest gap after it', async () => {
    // A frozen clock, moved before each frame, and each frame sent after the client has the one before.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const start = Date.now();
      const up = held(ROLE);
      scripts = [up.script];
      const { seen } = openClient(supporter(), streamed());
      await vi.waitFor(() => expect(up.end).toBeDefined());

      const at = async (ms, piece, expected) => {
        vi.setSystemTime(start + ms);
        up.write(piece);
        await vi.waitFor(() => expect(seen.text).toBe(expected));
      };
      await at(400, TEXT, ROLE + TEXT);
      await at(500, TEXT, ROLE + TEXT + TEXT);
      vi.setSystemTime(start + 520);
      up.end(FINISH('stop') + USAGE + DONE);
      await vi.waitFor(() => expect(records()[0]?.status).toBe('ok'));

      expect(records()).toEqual([{ status: 'ok', stopped: 0, first: 400, gap: 100, finish: 'stop', failure: null }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads the finish reason of a reply cut at the token limit', async () => {
    scripts = [stream(ROLE, TEXT, FINISH('length'), USAGE, DONE)];

    await send(supporter(), streamed());

    expect(records()[0].finish).toBe('length');
  });

  it('keeps upstream free text off the row', async () => {
    scripts = [stream(ROLE, TEXT, FINISH('Blocked: the player said hello'), USAGE, DONE)];

    await send(supporter(), streamed());

    expect(records()[0].finish).toBeNull();
  });

  it('records a whole reply with a finish reason and no stream timing', async () => {
    scripts = [(_req, res) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      id: 'c2', choices: [{ message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }]
    }))];

    await send(supporter(), chat());

    expect(records()[0]).toMatchObject({ status: 'ok', first: null, gap: null, finish: 'stop', failure: null });
  });

  it('names the status of a refused whole reply', async () => {
    scripts = [refused(500)];

    await send(supporter(), chat());

    expect(records()).toEqual([expect.objectContaining({ status: 'error', failure: 'status_500' })]);
  });

  it('names a stream that ends with nothing to forward', async () => {
    scripts = [stream(ROLE), replies];

    await send(supporter(), streamed());

    const [empty] = records();
    expect(empty).toMatchObject({ failure: 'empty', first: null, gap: null });
  });

  it('names a dropped connection', async () => {
    scripts = [drop(ROLE, TEXT)];

    await send(supporter(), streamed());

    expect(records()[0]).toMatchObject({ status: 'error', failure: 'network' });
    expect(records()[0].first).not.toBeNull();
  });

  it('names a connection that never opens', async () => {
    const url = process.env.HOSTED_AI_UPSTREAM_URL;
    process.env.HOSTED_AI_UPSTREAM_URL = 'http://127.0.0.1:1/v1/chat/completions';

    try {
      await send(supporter(), chat());
    } finally {
      process.env.HOSTED_AI_UPSTREAM_URL = url;
    }

    expect(records()[0]).toMatchObject({ status: 'error', failure: 'network' });
  });

  it('records no failure when the client leaves', async () => {
    scripts = [stall(ROLE, TEXT)];

    const { req, seen } = openClient(supporter(), streamed());
    await vi.waitFor(() => expect(seen.text).toContain('Hello'));
    req.destroy();

    await vi.waitFor(() => expect(records()[0]?.status).toBe('aborted'));
    expect(records()[0].failure).toBeNull();
    expect(records()[0].first).not.toBeNull();
  });

  it('adds the columns to an existing table, once', () => {
    const old = new Database(':memory:');
    old.exec('CREATE TABLE hosted_usage (id INTEGER PRIMARY KEY)');
    old.exec('INSERT INTO hosted_usage DEFAULT VALUES');

    expect(hostedUsageDiagnostics.apply(old)).toBe(true);
    expect(old.prepare('SELECT first_token_ms, max_gap_ms, finish_reason, failure FROM hosted_usage').get()).toEqual({
      first_token_ms: null, max_gap_ms: null, finish_reason: null, failure: null
    });
    expect(hostedUsageDiagnostics.apply(old)).toBe(false);
    old.close();
  });
});
