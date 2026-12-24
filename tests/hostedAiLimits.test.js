import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { app, request, db, migrate } from './context.js';
import { stall, stream, useFakeUpstream } from './fakeUpstream.js';
import { createUser, authHeader } from './helpers.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const Policy = require('../src/models/Policy');
const PatreonLink = require('../src/models/PatreonLink');
const HostedProviderSpend = require('../src/models/HostedProviderSpend');
const { setMailTransport, resetMailTransport, captureTransport } = require('../src/utils/mail');
const { checkProviderBalance, recordProviderSpend } = require('../src/utils/hostedProvider');
const { HOSTED_AI, HOSTED_BALANCE_ALERTED } = require('../src/config/hostedAi');

/**
 * Formamorph AI limits, the daily ceiling and provider monitoring, over HTTP against one fake upstream that
 * also plays the balance endpoint and the usage endpoint. Nothing here reaches the network. Admission order
 * itself runs on the Call module in hostedCallAdmission.test.js.
 *
 * Prices are dollars per million tokens, so one prompt token costs 1 micro-dollar and one output token 3.
 */

const ROUTE = '/api/hosted-ai/chat/completions';
const PAUSE = '/api/hosted-ai/pause';
const TURN = 'x-formamorph-turn';
const STAFF_ADDRESS = 'staff-alerts@example.test';

const event = (data) => `data: ${JSON.stringify(data)}\n\n`;
const delta = (content) => event({ id: 'c1', choices: [{ delta: { content } }] });
const DONE = 'data: [DONE]\n\n';

// `script` answers chat calls; `balance` and `usage` answer the provider reads. Each read is kept in `reads`.
// Like the provider, a usage read answers only the days it asks for; `unready` days in the range fail it whole.
let script;
let received;
let held;
let balance;
let usage;
let unready;
let reads;
const usageReply = (from, to) => {
  if (unready.some((day) => day >= from && day <= to)) return [503, { error: { code: 'service_unavailable' } }];
  const [status, body] = usage;
  const byDay = body.byDay?.filter(({ date }) => date >= from && date <= to);
  return [status, { ...body, byDay }];
};
const fake = useFakeUpstream((req, res, entry) => {
  received.push(entry);
  script(req, res, entry);
}, {
  other: (req, res, url) => {
    reads.push({ path: url.pathname, method: req.method, headers: req.headers, query: Object.fromEntries(url.searchParams) });
    const [status, body] = url.pathname === '/balance' ? balance : usageReply(url.searchParams.get('from'), url.searchParams.get('to'));
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  }
});

const plain = stream(delta('Hello'), DONE);
const hang = (req, res) => {
  stall(delta('Hel'))(req, res);
  held.push(res);
};

const SETTINGS = {
  models: [{ id: 'main', model: 'vendor/model-a', prices: { prompt: 1, completion: 3 } }],
  activeModel: 'main',
  maxTokensCap: 1000,
  idleLimitSeconds: 5,
  tiers: {
    supporter: { window: 2000, budget: 1000 },
    supporter_plus: { window: 2000, budget: 1000 },
    supporter_top: { window: 2000, budget: 1000 }
  },
  tokenRatio: 4,
  tokenMargin: 50,
  turnLimitSeconds: 600,
  turnCallCap: 50,
  retentionDays: 30,
  parallelLimit: 2,
  perMinuteLimit: 100,
  dailyCeiling: 1000,
  balanceThreshold: 5
};

const configure = (overrides) => Setting.set(HOSTED_AI, { ...SETTINGS, ...overrides });

const rnd = () => Math.random().toString(36).slice(2, 8);

const supporter = () => {
  const user = createUser({ username: `sup-${rnd()}` });
  Policy.accept(Policy.AGE_GATE, user.id);
  PatreonLink.link({ userId: user.id, patreonUserId: `p-${rnd()}`, tier: 'supporter', pledgeStart: null, checkedAt: new Date().toISOString() });
  return user;
};
const staffer = (accountType) => createUser({ username: `${accountType}-${rnd()}`, accountType });

const chat = (overrides = {}) => ({ messages: [{ role: 'user', content: 'Hello' }], max_tokens: 100, stream: true, ...overrides });

const send = (user, body = chat(), turn = undefined) => {
  const req = request(app).post(ROUTE).set(authHeader(user));
  if (turn) req.set(TURN, turn);
  return req.send(body);
};
/** Start a call without waiting for it; supertest sends only once something awaits it. */
const fire = (...args) => {
  const req = send(...args);
  req.then(() => {}, () => {});
  return req;
};

const until = async (condition) => {
  for (let i = 0; i < 300; i += 1) {
    if (condition()) return;
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
  throw new Error('Timed out waiting');
};

const lastRow = () => db.prepare('SELECT * FROM hosted_usage ORDER BY id DESC LIMIT 1').get();

/** A usage row of `micros`, as another subject's call would leave. */
const spend = (micros, { status = 'ok', at = new Date().toISOString() } = {}) => db.prepare(`
  INSERT INTO hosted_usage (subject, user_id, turn_id, tier, estimated_prompt_tokens, cost_micros, started_at, status)
  VALUES ('other', NULL, ?, 'supporter', 1, ?, ?, ?)
`).run(`t-${rnd()}`, micros, at, status);

const inbox = (user) => db.prepare('SELECT subject, severity FROM messages WHERE recipient_id = ?').all(user.id);

let mail;

beforeAll(() => {
  const { origin } = fake;
  process.env.HOSTED_AI_BALANCE_URL = `${origin}/balance`;
  process.env.HOSTED_AI_USAGE_URL = `${origin}/usage`;
  process.env.HOSTED_AI_API_KEY = 'test-upstream-key';
  process.env.HOSTED_AI_USER_SECRET = 'test-user-secret';
  process.env.STAFF_ALERT_EMAIL = STAFF_ADDRESS;
});

afterAll(() => {
  delete process.env.STAFF_ALERT_EMAIL;
});

beforeEach(() => {
  migrate(db);
  configure({});
  Setting.set(HOSTED_BALANCE_ALERTED, false);
  script = plain;
  received = [];
  held = [];
  reads = [];
  balance = [200, { usd_balance: '20.00' }];
  usage = [200, { byDay: [] }];
  unready = [];
  mail = captureTransport();
  setMailTransport(mail);
});

afterEach(() => {
  vi.useRealTimers();
  resetMailTransport();
  for (const res of held) res.end(delta('Hi'));
  for (const table of ['patreon_links', 'hosted_usage', 'hosted_pause', 'hosted_provider_spend']) db.prepare(`DELETE FROM ${table}`).run();
});

describe('the parallel limit', () => {
  it('refuses a call past the limit with rate_limited, per account and not per address', async () => {
    script = hang;
    const user = supporter();
    fire(user);
    fire(user);
    await until(() => received.length === 2);

    const third = await send(user);
    script = plain;
    const neighbor = await send(supporter());

    expect(third.status).toBe(429);
    expect(third.body.code).toBe('rate_limited');
    expect(received).toHaveLength(3);
    expect(neighbor.status).toBe(200);
  });

});

describe('the daily ceiling', () => {
  // A 'Hello' call reserves 9 prompt tokens plus 100 output tokens at 3: 309 micro-dollars.

  it('pauses once the day, open rows included, reaches the ceiling; a started turn is refused too', async () => {
    configure({ dailyCeiling: 0.001 });
    const user = supporter();
    const started = await send(user);
    spend(1000 - lastRow().cost_micros, { status: 'open' });
    const before = received.length;

    const firstCall = await send(user);
    const turnCall = await send(user, chat(), started.headers[TURN]);

    expect(firstCall.status).toBe(503);
    expect(firstCall.body.code).toBe('service_paused');
    expect(turnCall.status).toBe(503);
    expect(turnCall.body.code).toBe('service_paused');
    expect(received).toHaveLength(before);
  });

  it('alerts the admins once: an in-app message and a mail to the staff address', async () => {
    configure({ dailyCeiling: 0.001 });
    const admin = staffer('admin');
    const mod = staffer('mod');
    spend(1000);

    for (let i = 0; i < 3; i += 1) expect((await send(supporter())).body.code).toBe('service_paused');
    await until(() => mail.messages.length > 0);

    expect(inbox(admin)).toEqual([{ subject: 'Formamorph AI is paused', severity: 'urgent' }]);
    expect(inbox(mod)).toEqual([]);
    expect(mail.messages).toHaveLength(1);
    expect(mail.messages[0].to).toBe(STAFF_ADDRESS);
  });

  it('lets an admin lift the pause until 00:00 UTC, when the check restarts', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-30T23:59:00Z'));
    configure({ dailyCeiling: 0.001 });
    const admin = staffer('admin');
    const user = supporter();
    spend(1000);
    expect((await send(user)).body.code).toBe('service_paused');

    const lift = await request(app).post(`${PAUSE}/lift`).set(authHeader(admin));
    const lifted = await send(user);
    vi.setSystemTime(new Date('2026-10-31T00:00:00Z'));
    const newDay = await request(app).get(PAUSE).set(authHeader(admin));
    const fresh = await send(user);
    spend(1000);
    const again = await send(user);

    expect(lift.status).toBe(200);
    expect(lift.body.data).toMatchObject({ paused: false, until: '2026-10-31T00:00:00.000Z' });
    expect(lifted.status).toBe(200);
    expect(newDay.body.data.paused).toBe(false);
    expect(fresh.status).toBe(200);
    expect(again.body.code).toBe('service_paused');
    expect(inbox(admin)).toHaveLength(2);
  });

  it('ends an unlifted pause at 00:00 UTC', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-30T23:59:59Z'));
    configure({ dailyCeiling: 0.001 });
    const user = supporter();
    spend(1000);
    expect((await send(user)).body.code).toBe('service_paused');

    vi.setSystemTime(new Date('2026-10-31T00:00:00Z'));
    const res = await send(user);

    expect(res.status).toBe(200);
  });

  it('shows staff the pause with no dollar figures; moderators cannot lift it', async () => {
    configure({ dailyCeiling: 0.001 });
    const mod = staffer('mod');
    spend(1000);
    await send(supporter());

    const read = await request(app).get(PAUSE).set(authHeader(mod));
    const lift = await request(app).post(`${PAUSE}/lift`).set(authHeader(mod));
    const player = await request(app).get(PAUSE).set(authHeader(supporter()));

    expect(read.status).toBe(200);
    expect(Object.keys(read.body.data).sort()).toEqual(['liftedAt', 'paused', 'pausedAt', 'until']);
    expect(read.body.data.paused).toBe(true);
    expect(lift.status).toBe(403);
    expect((await send(supporter())).body.code).toBe('service_paused');
    expect(player.status).toBe(403);
  });

  it('answers 409 to a lift when nothing is paused', async () => {
    const res = await request(app).post(`${PAUSE}/lift`).set(authHeader(staffer('admin')));

    expect(res.status).toBe(409);
  });
});

describe('the provider balance', () => {
  it('reads the balance with the server key and alerts once below the threshold', async () => {
    const admin = staffer('admin');
    balance = [200, { usd_balance: '4.50' }];

    const low = await checkProviderBalance();
    await checkProviderBalance();

    expect(low).toBe(4.5);
    expect(reads[0]).toMatchObject({ path: '/balance', method: 'POST' });
    expect(reads[0].headers['x-api-key']).toBe('test-upstream-key');
    expect(inbox(admin)).toEqual([{ subject: 'Formamorph AI provider balance is low', severity: 'urgent' }]);
    expect(mail.messages).toHaveLength(1);
  });

  it('alerts again after the balance was back above the threshold', async () => {
    const admin = staffer('admin');

    balance = [200, { usd_balance: '4.00' }];
    await checkProviderBalance();
    balance = [200, { usd_balance: '25.00' }];
    await checkProviderBalance();
    balance = [200, { usd_balance: '3.00' }];
    await checkProviderBalance();

    expect(inbox(admin)).toHaveLength(2);
  });

  it('skips the read with no threshold, and survives a failed read', async () => {
    configure({ balanceThreshold: null });
    const skipped = await checkProviderBalance();
    configure({});
    balance = [500, {}];
    const failed = await checkProviderBalance();

    expect(skipped).toBeNull();
    expect(failed).toBeNull();
    expect(reads).toHaveLength(1);
  });

  it('raises no alert from a reply without a balance', async () => {
    const admin = staffer('admin');
    balance = [200, { balance: '1.00' }];

    const result = await checkProviderBalance();

    expect(result).toBeNull();
    expect(inbox(admin)).toEqual([]);
  });
});

describe('the provider daily spend', () => {
  it('stores the last two complete days of provider spend beside the recorded day sums', async () => {
    spend(9, { at: '2026-10-27T23:59:59.999Z' });
    spend(5, { at: '2026-10-28T00:00:00.000Z' });
    spend(1234, { at: '2026-10-29T00:00:00.000Z' });
    spend(1, { at: '2026-10-29T23:59:59.999Z' });
    spend(999, { at: '2026-10-30T00:10:00.000Z' });
    usage = [200, { byDay: [{ date: '2026-10-29', netCostUsd: 0.001 }, { date: '2026-10-29', netCostUsd: 0.0005 }] }];

    const stored = await recordProviderSpend(new Date('2026-10-30T00:30:00Z'));

    expect(stored).toBe(2);
    expect(reads[0].headers.authorization).toBe('Bearer test-upstream-key');
    expect(reads.map((read) => read.query)).toEqual([
      { from: '2026-10-28', to: '2026-10-28', group_by: 'day' },
      { from: '2026-10-29', to: '2026-10-29', group_by: 'day' }
    ]);
    expect(HostedProviderSpend.between('2026-10-01', '2026-10-31')).toEqual([
      { day: '2026-10-28', provider_micros: 0, recorded_micros: 5, read_at: '2026-10-30T00:30:00.000Z' },
      { day: '2026-10-29', provider_micros: 1500, recorded_micros: 1235, read_at: '2026-10-30T00:30:00.000Z' }
    ]);
  });

  it('reads the last two days again, so a late figure or a late settle corrects them', async () => {
    usage = [200, { byDay: [{ date: '2026-10-29', netCostUsd: 0.001 }] }];
    await recordProviderSpend(new Date('2026-10-30T00:30:00Z'));
    usage = [200, { byDay: [{ date: '2026-10-29', netCostUsd: 0.003 }] }];
    spend(40, { at: '2026-10-29T23:50:00.000Z' });

    await recordProviderSpend(new Date('2026-10-30T01:30:00Z'));

    expect(reads.map((read) => read.query.from)).toEqual(['2026-10-28', '2026-10-29', '2026-10-28', '2026-10-29']);
    expect(HostedProviderSpend.between('2026-10-29', '2026-10-29')).toEqual([
      { day: '2026-10-29', provider_micros: 3000, recorded_micros: 40, read_at: '2026-10-30T01:30:00.000Z' }
    ]);
  });

  it('catches up every day since the last stored one; a day the reply leaves out spent nothing', async () => {
    HostedProviderSpend.record({ day: '2026-10-26', providerMicros: 7, recordedMicros: 7, readAt: '2026-10-27T00:30:00.000Z' });
    usage = [200, { byDay: [{ date: '2026-10-27', netCostUsd: 0.25 }, { date: '2026-10-29', netCostUsd: 1 }] }];

    const stored = await recordProviderSpend(new Date('2026-10-30T00:30:00Z'));

    expect(stored).toBe(3);
    expect(reads.map((read) => read.query.from)).toEqual(['2026-10-27', '2026-10-28', '2026-10-29']);
    expect(HostedProviderSpend.between('2026-10-27', '2026-10-29').map((row) => [row.day, row.provider_micros])).toEqual([
      ['2026-10-27', 250_000], ['2026-10-28', 0], ['2026-10-29', 1_000_000]
    ]);
  });

  it('stores nothing from a failed or malformed reply', async () => {
    usage = [500, {}];
    const failed = await recordProviderSpend(new Date('2026-10-30T00:30:00Z'));
    usage = [200, { byDay: [{ date: '2026-10-28', netCostUsd: null }, { date: '2026-10-29', netCostUsd: null }] }];
    const malformed = await recordProviderSpend(new Date('2026-10-30T00:30:00Z'));

    expect(failed).toBe(0);
    expect(malformed).toBe(0);
    expect(HostedProviderSpend.between('2026-10-01', '2026-10-31')).toEqual([]);
  });

  it('stores the days the provider answers when others fail, and fills the gap once they answer', async () => {
    HostedProviderSpend.record({ day: '2026-10-25', providerMicros: 7, recordedMicros: 7, readAt: '2026-10-26T00:30:00.000Z' });
    usage = [200, { byDay: ['26', '27', '28', '29'].map((day) => ({ date: `2026-10-${day}`, netCostUsd: 1 })) }];
    const stored = () => HostedProviderSpend.between('2026-10-26', '2026-10-31').map((row) => row.day);

    unready = ['2026-10-27'];
    const partial = await recordProviderSpend(new Date('2026-10-30T00:30:00Z'));
    const withGap = stored();
    unready = [];
    // A day on, the gap is older than the two days every run reads again.
    await recordProviderSpend(new Date('2026-10-31T00:30:00Z'));

    expect(partial).toBe(3);
    expect(withGap).toEqual(['2026-10-26', '2026-10-28', '2026-10-29']);
    expect(stored()).toEqual(['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30']);
  });

  it('stores no zero for a day the provider has no figure for, and keeps the stored one', async () => {
    HostedProviderSpend.record({ day: '2026-10-28', providerMicros: 7, recordedMicros: 7, readAt: '2026-10-29T00:30:00.000Z' });
    const missingRollupDays = ['2026-10-28', '2026-10-29'];
    usage = [200, { byDay: [], source: { missingRollupDays } }];
    const empty = await recordProviderSpend(new Date('2026-10-30T00:30:00Z'));
    const kept = HostedProviderSpend.between('2026-10-28', '2026-10-29').map((row) => [row.day, row.provider_micros]);
    usage = [200, { byDay: [{ date: '2026-10-29', netCostUsd: 1 }], source: { missingRollupDays } }];
    const live = await recordProviderSpend(new Date('2026-10-30T01:30:00Z'));

    expect(empty).toBe(0);
    expect(kept).toEqual([['2026-10-28', 7]]);
    expect(live).toBe(1);
  });
});

describe('the hosted settings record', () => {
  const write = (value) => request(app).put(`/api/settings/${HOSTED_AI}`).set(authHeader(staffer('admin'))).send({ value });

  it('takes the limits, the ceiling and the threshold, and refuses bad ones', async () => {
    const saved = await write(SETTINGS);
    const negative = await write({ ...SETTINGS, dailyCeiling: -1 });
    const fractional = await write({ ...SETTINGS, parallelLimit: 1.5 });
    const zeroCeiling = await write({ ...SETTINGS, dailyCeiling: 0 });

    expect(saved.status).toBe(200);
    expect(negative.status).toBe(400);
    expect(fractional.status).toBe(400);
    expect(zeroCeiling.status).toBe(400);
  });
});
