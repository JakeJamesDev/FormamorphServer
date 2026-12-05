import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import http from 'http';
import { app, request, db, migrate } from './context.js';
import { createUser, authHeader } from './helpers.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const Policy = require('../src/models/Policy');
const PatreonLink = require('../src/models/PatreonLink');
const HostedUsage = require('../src/models/HostedUsage');
const { HOSTED_AI, REFUSALS } = require('../src/config/hostedAi');

/**
 * Formamorph AI spend controls over HTTP against a fake upstream: the budget refusal's body and the admin lift.
 * The spend rules themselves run on the Call module in hostedCallSpend.test.js.
 *
 * One prompt token costs 1 micro-dollar and one output token 3. A call at window plus margin and the output
 * cap costs 2,050 + 3,000 = 5,050, so the grace is 4 × 5,050 = 20,200.
 */

const ROUTE = '/api/hosted-ai/chat/completions';
const TURN = 'x-formamorph-turn';

const BUDGET_MICROS = 10_000;
const GRACE = 20_200;
const CALL_CAP = 4;

const SETTINGS = {
  models: [
    { id: 'main', model: 'vendor/model-a', prices: { prompt: 1, completion: 3 } },
    { id: 'pricey', model: 'vendor/model-b', prices: { prompt: 2, completion: 6 } }
  ],
  activeModel: 'main',
  maxTokensCap: 1000,
  idleLimitSeconds: 5,
  tiers: {
    supporter: { window: 2000, budget: 0.01 },
    supporter_plus: { window: 4000, budget: 0.03 },
    supporter_top: { window: 8000, budget: 0.05 }
  },
  tokenRatio: 4,
  tokenMargin: 50,
  turnLimitSeconds: 600,
  turnCallCap: CALL_CAP,
  retentionDays: 30,
  parallelLimit: 500,
  perMinuteLimit: 10_000,
  dailyCeiling: 1000,
  balanceThreshold: null
};

// Answers with every token it was allowed and no usage block, so each call settles at its reservation.
let received;
const upstream = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', async () => {
    const body = JSON.parse(raw);
    received += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'x'.repeat(body.max_tokens * 4) } }]
    }));
  });
});

const rnd = () => Math.random().toString(36).slice(2, 8);

const supporter = (tier = 'supporter') => {
  const user = createUser({ username: `sup-${rnd()}` });
  const subject = `p-${rnd()}`;
  Policy.accept(Policy.AGE_GATE, user.id);
  PatreonLink.link({ userId: user.id, patreonUserId: subject, tier, pledgeStart: null, checkedAt: new Date().toISOString() });
  return { user, subject };
};

const cheap = { messages: [{ role: 'user', content: 'Hello' }], max_tokens: 1 };

// 2,050 tokens at four characters each, counting the JSON around the content.
const WRAPPER_CHARS = JSON.stringify([{ role: 'user', content: '' }]).length;
const largest = { messages: [{ role: 'user', content: 'x'.repeat(2050 * 4 - WRAPPER_CHARS) }], max_tokens: 1000 };

const send = (user, body, turn = undefined) => {
  const req = request(app).post(ROUTE).set(authHeader(user));
  if (turn) req.set(TURN, turn);
  return req.send(body);
};

/** Open `count` turns on the cheapest call and keep every id. */
const stockpile = async (user, count) => {
  const turns = [];
  for (let i = 0; i < count; i += 1) {
    const res = await send(user, cheap);
    expect(res.status).toBe(200);
    turns.push(res.headers[TURN]);
  }
  return turns;
};

/** Spend on another turn of the subject, already settled. */
const otherSpend = ({ user, subject }, costMicros, startedAt = new Date().toISOString()) => {
  const id = HostedUsage.open({
    subject, userId: user.id, turnId: `other-${rnd()}`, tier: 'supporter', model: 'main', estimatedPromptTokens: 0, maxTokens: 0,
    reserveMicros: costMicros, startedAt
  });
  HostedUsage.settle(id, { status: 'ok', costSource: 'computed', costMicros, promptTokens: 0, cachedTokens: 0, outputTokens: 0, durationMs: 1 });
};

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
  Setting.set(HOSTED_AI, SETTINGS);
  received = 0;
});

afterEach(() => {
  vi.useRealTimers();
  db.prepare('DELETE FROM patreon_links').run();
  db.prepare('DELETE FROM hosted_usage').run();
  db.prepare('DELETE FROM hosted_pause').run();
});

describe('a client that stockpiles turn ids', () => {
  it('refuses a continuation past the level with its resetAt, and nothing reaches the upstream', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-03T12:00:00Z'));
    const account = supporter();
    const [turn] = await stockpile(account.user, 1);
    otherSpend(account, BUDGET_MICROS + GRACE);
    const before = received;

    const res = await send(account.user, largest, turn);

    expect(res.status).toBe(402);
    expect(res.body).toEqual({
      success: false, code: 'budget_exhausted', error: REFUSALS.budget_exhausted.error, resetAt: '2026-11-09T00:00:00.000Z'
    });
    expect(received).toBe(before);
  });
});

describe('a paused day', () => {
  const CEILING = 100_000;
  const PAUSE = '/api/hosted-ai/pause';

  const later = () => vi.setSystemTime(Date.now() + 1000);
  const admin = () => createUser({ username: `admin-${rnd()}`, accountType: 'admin' });
  const pauseOf = async (staff) => (await request(app).get(PAUSE).set(authHeader(staff))).body.data;

  /** Another account's spend, so this account's week stays untouched. */
  const dayReaches = (micros = CEILING) => {
    otherSpend(supporter(), micros);
    later();
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-03T12:00:00Z'));
    Setting.set(HOSTED_AI, { ...SETTINGS, dailyCeiling: CEILING / 1_000_000 });
  });

  afterEach(() => {
    db.prepare('DELETE FROM messages').run();
  });

  describe('after an admin lift', () => {
    it('admits continuations and first calls again', async () => {
      const staff = admin();
      const { user } = supporter();
      const [spentTurn, freshTurn] = await stockpile(user, 2);
      dayReaches();
      expect((await send(user, cheap, spentTurn)).body.code).toBe('service_paused');
      later();
      expect((await send(user, cheap)).body.code).toBe('service_paused');

      const lift = await request(app).post(`${PAUSE}/lift`).set(authHeader(staff));
      later();

      expect(lift.status).toBe(200);
      expect((await send(user, cheap, spentTurn)).status).toBe(200);
      expect((await send(user, cheap, spentTurn)).status).toBe(200);
      expect((await send(user, cheap, freshTurn)).status).toBe(200);
      expect((await send(user, largest)).status).toBe(200);
      expect((await pauseOf(staff)).paused).toBe(false);
    });
  });
});
