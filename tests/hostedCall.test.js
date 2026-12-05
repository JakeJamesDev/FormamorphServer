import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { db, migrate } from './context.js';
import { createUser } from './helpers.js';
import {
  scriptedProvider, recordingReply, callFacts, stream, whole, refused, stall, silent, drop, unreachable, held
} from './hostedCallFakes.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const Policy = require('../src/models/Policy');
const PatreonLink = require('../src/models/PatreonLink');
const HostedUsage = require('../src/models/HostedUsage');
const { runCall } = require('../src/utils/hostedCall');
const { usageOf } = require('../src/utils/hostedState');
const { weekStart } = require('../src/utils/hostedMeter');
const { buildUsageReport } = require('../src/utils/hostedUsageReport');
const { HOSTED_AI, promptTypeOf } = require('../src/config/hostedAi');

/**
 * The Call module on its own interface: a scripted provider, a recording reply, and real usage rows.
 *
 * Prices are dollars per million tokens, so here one prompt token costs 1 micro-dollar and one output token 2.
 */

const event = (data) => `data: ${JSON.stringify(data)}\n\n`;
const part = (delta) => event({ id: 'c1', choices: [{ delta }] });
const TEXT = part({ content: 'Hello' });
const THINK = part({ reasoning: 'Let me see.' });
const ROLE = part({ role: 'assistant', content: '' });
const USAGE = event({ id: 'c1', choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } });
const DONE = 'data: [DONE]\n\n';
const ERROR_FRAME = event({ error: { message: 'host-detail-xyz', code: 500 } });
const FINISH = (reason) => event({ id: 'c1', choices: [{ delta: {}, finish_reason: reason }] });

const replies = () => stream(ROLE, TEXT, USAGE, DONE);
const message = (fields, extra = {}) => whole({ id: 'c2', choices: [{ message: { role: 'assistant', ...fields } }], ...extra });

const NO_THINKING = { effort: 'none' };
const WITH_THINKING = { effort: 'low' };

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

const UPSTREAM_ERROR = { kind: 'refusal', code: 'upstream_error', extra: {} };
const STREAMED = { kind: 'streamed' };
const BROKEN = { kind: 'broken' };

/** Run one Call. `reply` and `provider` stay readable after it resolves. */
const call = (user, body, provider, { reply = recordingReply(), ...facts } = {}) => {
  const outcome = runCall(callFacts(user, body, facts), reply.callbacks, provider);
  return { outcome, reply };
};

/** The usage event is the module's own; every other byte is the provider's. */
const withoutUsage = (text) => text.replace(/event: usage\ndata: .*\n\n/, '');

const rows = () => db.prepare('SELECT status, retry, stopped, cost_micros AS cost, output_tokens AS output FROM hosted_usage ORDER BY id').all();
const flags = () => rows().map(({ status, retry, stopped }) => ({ status, retry, stopped }));
const records = () => db.prepare(`
  SELECT status, stopped, first_token_ms AS first, max_gap_ms AS gap, finish_reason AS finish, failure FROM hosted_usage ORDER BY id
`).all();

beforeAll(() => {
  // Without all three, every Call answers `service_paused`.
  process.env.HOSTED_AI_UPSTREAM_URL = 'http://127.0.0.1:1/v1/chat/completions';
  process.env.HOSTED_AI_API_KEY = 'test-upstream-key';
  process.env.HOSTED_AI_USER_SECRET = 'test-user-secret';
});

beforeEach(() => {
  migrate(db);
  db.prepare('DELETE FROM hosted_usage').run();
  db.prepare('DELETE FROM hosted_pause').run();
  Setting.set(HOSTED_AI, settings());
});

afterEach(() => {
  vi.useRealTimers();
  db.prepare('DELETE FROM patreon_links').run();
});

/** Poll often: a write lands within a few event-loop turns. */
const until = (check) => vi.waitFor(check, { interval: 1 });

const TOOL_CALL = { id: 'a', type: 'function', function: { name: 'f', arguments: '{}' } };
const content = (outcome) => JSON.parse(outcome.body.toString('utf8')).choices[0].message.content;
const RATE_LIMITED = { kind: 'refusal', code: 'rate_limited' };
const TURN_EXPIRED = { kind: 'refusal', code: 'turn_expired' };

describe('thinking on a stream', () => {
  it.each([
    ['effort none', { effort: 'none' }],
    ['enabled false', { enabled: false }]
  ])('stops a stream that starts thinking with thinking off by %s, and the client sees one normal Call', async (_name, reasoning) => {
    Setting.set(HOSTED_AI, settings(reasoning));
    const provider = scriptedProvider(stall(ROLE, THINK), replies());

    const { outcome, reply } = call(supporter(), streamed(), provider);

    expect(await outcome).toEqual(STREAMED);
    expect(withoutUsage(reply.text)).toBe(ROLE + TEXT + USAGE + DONE);
    expect(provider.sends).toHaveLength(2);
    expect(provider.sends[1].body).toEqual(provider.sends[0].body);
    expect(provider.sends[0].aborted).toBe(true);
    expect(flags()).toEqual([
      { status: 'error', retry: 0, stopped: 1 },
      { status: 'ok', retry: 1, stopped: 0 }
    ]);
  });

  it('also stops on `reasoning_content`', async () => {
    const provider = scriptedProvider(stall(part({ reasoning_content: 'Hmm.' })), replies());

    const { outcome } = call(supporter(), streamed(), provider);

    expect(await outcome).toEqual(STREAMED);
    expect(provider.sends).toHaveLength(2);
    expect(records()[0].failure).toBe('thinking');
  });

  it.each([
    ['thinking on', WITH_THINKING],
    ['no reasoning field', null]
  ])('forwards thinking at once with %s, and it ends the hold', async (_name, reasoning) => {
    Setting.set(HOSTED_AI, settings(reasoning));
    const up = held(THINK);
    const provider = scriptedProvider(up.script);

    const { outcome, reply } = call(supporter(), streamed(), provider);
    await until(() => expect(reply.text).toBe(THINK));
    up.end(TEXT, DONE);

    expect(await outcome).toEqual(STREAMED);
    expect(withoutUsage(reply.text)).toBe(THINK + TEXT + DONE);
    expect(provider.sends).toHaveLength(1);
    expect(flags()).toEqual([{ status: 'ok', retry: 0, stopped: 0 }]);
  });

  it('makes no second Attempt after forwarded thinking on a model with thinking on: a failure ends as Broken', async () => {
    Setting.set(HOSTED_AI, settings(WITH_THINKING));
    const up = held(THINK);
    const provider = scriptedProvider(up.script);

    const { outcome, reply } = call(supporter(), streamed(), provider);
    await until(() => expect(reply.text).toBe(THINK));
    up.end(ERROR_FRAME);

    expect(await outcome).toEqual(BROKEN);
    expect(reply.text).toBe(THINK);
    expect(provider.sends).toHaveLength(1);
  });

  it('does not stop on thinking that follows reply text', async () => {
    const provider = scriptedProvider(stream(TEXT, THINK, DONE));

    const { outcome, reply } = call(supporter(), streamed(), provider);

    expect(await outcome).toEqual(STREAMED);
    expect(withoutUsage(reply.text)).toBe(TEXT + THINK + DONE);
    expect(provider.sends).toHaveLength(1);
  });

  it('treats a frame with thinking and reply text as the reply', async () => {
    const both = part({ reasoning: 'Hmm.', content: 'Hi' });
    const provider = scriptedProvider(stream(both, DONE));

    const { outcome, reply } = call(supporter(), streamed(), provider);

    expect(await outcome).toEqual(STREAMED);
    expect(withoutUsage(reply.text)).toBe(both + DONE);
    expect(provider.sends).toHaveLength(1);
  });
});

describe('a stream that fails before any write', () => {
  it.each([
    ['an error frame', () => stream(ROLE, ERROR_FRAME, DONE)],
    ['an error frame split across chunks', () => stream(ERROR_FRAME.slice(0, 20), ERROR_FRAME.slice(20))],
    ['a clean end with no frames', () => stream()],
    ['[DONE] with no reply', () => stream(ROLE, USAGE, DONE)],
    ['a dropped body', () => drop(ROLE)],
    ['a refused status', () => refused(500)]
  ])('makes a second Attempt after %s, on any thinking setting', async (_name, failure) => {
    Setting.set(HOSTED_AI, settings(WITH_THINKING));
    const provider = scriptedProvider(failure(), replies());

    const { outcome, reply } = call(supporter(), streamed(), provider);

    expect(await outcome).toEqual(STREAMED);
    expect(withoutUsage(reply.text)).toBe(ROLE + TEXT + USAGE + DONE);
    expect(provider.sends).toHaveLength(2);
    expect(flags()).toEqual([
      { status: 'error', retry: 0, stopped: 1 },
      { status: 'ok', retry: 1, stopped: 0 }
    ]);
  });

  it('answers a failed second Attempt as upstream_error, after exactly two Attempts, and writes nothing', async () => {
    const provider = scriptedProvider(stream(ROLE, THINK), stream(ROLE, ERROR_FRAME));

    const { outcome, reply } = call(supporter(), streamed(), provider);

    expect(await outcome).toEqual(UPSTREAM_ERROR);
    expect(reply.writes).toEqual([]);
    expect(provider.sends).toHaveLength(2);
    expect(flags()).toEqual([
      { status: 'error', retry: 0, stopped: 1 },
      { status: 'error', retry: 1, stopped: 1 }
    ]);
  });

  it('answers as upstream_error when both Attempts think', async () => {
    const provider = scriptedProvider(stall(THINK));

    const { outcome, reply } = call(supporter(), streamed(), provider);

    expect(await outcome).toEqual(UPSTREAM_ERROR);
    expect(reply.writes).toEqual([]);
    expect(provider.sends).toHaveLength(2);
    expect(records().map((row) => row.failure)).toEqual(['thinking', 'thinking']);
  });
});

describe('after a write', () => {
  it('makes no second Attempt after an error frame, and ends Broken', async () => {
    const up = held(TEXT);
    const provider = scriptedProvider(up.script, replies());

    const { outcome, reply } = call(supporter(), streamed(), provider);
    await until(() => expect(reply.text).toBe(TEXT));
    up.end(ERROR_FRAME);

    expect(await outcome).toEqual(BROKEN);
    expect(reply.text).toBe(TEXT);
    expect(provider.sends).toHaveLength(1);
    expect(flags()).toEqual([{ status: 'error', retry: 0, stopped: 0 }]);
  });

  it('makes no second Attempt after a dropped body, and ends Broken', async () => {
    const provider = scriptedProvider(drop(TEXT), replies());

    const { outcome, reply } = call(supporter(), streamed(), provider);

    expect(await outcome).toEqual(BROKEN);
    expect(reply.text).toBe(TEXT);
    expect(provider.sends).toHaveLength(1);
    expect(flags()).toEqual([{ status: 'error', retry: 0, stopped: 0 }]);
  });

  it('still makes a second Attempt when reply text and an error arrive in one chunk, since nothing was written', async () => {
    const provider = scriptedProvider(stream(TEXT + ERROR_FRAME), replies());

    const { outcome, reply } = call(supporter(), streamed(), provider);

    expect(await outcome).toEqual(STREAMED);
    expect(withoutUsage(reply.text)).toBe(ROLE + TEXT + USAGE + DONE);
    expect(provider.sends).toHaveLength(2);
  });

  it('forwards a stream that ends with reply text and no [DONE]', async () => {
    const provider = scriptedProvider(stream(TEXT));

    const { outcome, reply } = call(supporter(), streamed(), provider);

    expect(await outcome).toEqual(STREAMED);
    expect(reply.text.startsWith(TEXT)).toBe(true);
    expect(provider.sends).toHaveLength(1);
  });
});

describe('a whole Call', () => {
  it('makes a second Attempt once when the first returns thinking with no reply text', async () => {
    const provider = scriptedProvider(message({ content: null, reasoning: 'Hmm.' }), message({ content: 'Hi' }));

    const { outcome, reply } = call(supporter(), chat(), provider);

    const result = await outcome;
    expect(result.kind).toBe('whole');
    expect(content(result)).toBe('Hi');
    expect(reply.writes).toEqual([]);
    expect(provider.sends).toHaveLength(2);
    expect(flags()).toEqual([
      { status: 'error', retry: 0, stopped: 1 },
      { status: 'ok', retry: 1, stopped: 0 }
    ]);
  });

  it('answers upstream_error when the second Attempt returns thinking again', async () => {
    const provider = scriptedProvider(message({ content: '', reasoning: 'Hmm.' }));

    const { outcome } = call(supporter(), chat(), provider);

    expect(await outcome).toEqual(UPSTREAM_ERROR);
    expect(provider.sends).toHaveLength(2);
  });

  it.each([
    ['thinking on', WITH_THINKING, { content: null, reasoning: 'Hmm.' }],
    ['no reasoning field', null, { content: null, reasoning: 'Hmm.' }],
    ['a reply alongside thinking', NO_THINKING, { content: 'Hi', reasoning: 'Hmm.' }],
    ['a tool call alongside thinking', NO_THINKING, { content: null, reasoning: 'Hmm.', tool_calls: [TOOL_CALL] }]
  ])('makes no second Attempt with %s', async (_name, reasoning, fields) => {
    Setting.set(HOSTED_AI, settings(reasoning));
    const provider = scriptedProvider(message(fields));

    const { outcome } = call(supporter(), chat(), provider);

    expect((await outcome).kind).toBe('whole');
    expect(provider.sends).toHaveLength(1);
  });

  it('makes no second Attempt after a refused status: only thinking does for a whole Call', async () => {
    const provider = scriptedProvider(refused(500));

    const { outcome } = call(supporter(), chat(), provider);

    expect(await outcome).toEqual(UPSTREAM_ERROR);
    expect(provider.sends).toHaveLength(1);
    expect(flags()).toEqual([{ status: 'error', retry: 0, stopped: 0 }]);
  });

  it.each([
    ['a refused status', () => refused(500)],
    ['an error body', () => whole({ error: { message: 'host-detail-xyz' } })],
    ['an unreachable provider', () => unreachable()]
  ])('answers upstream_error and marks the second Attempt stopped after %s', async (_name, failure) => {
    const provider = scriptedProvider(message({ content: null, reasoning: 'Hmm.' }), failure());

    const { outcome } = call(supporter(), chat(), provider);

    expect(await outcome).toEqual(UPSTREAM_ERROR);
    expect(provider.sends).toHaveLength(2);
    expect(flags()).toEqual([
      { status: 'error', retry: 0, stopped: 1 },
      { status: 'error', retry: 1, stopped: 1 }
    ]);
  });

  it('answers upstream_error with no second Attempt when the provider is unreachable', async () => {
    const provider = scriptedProvider(unreachable(), message({ content: 'Hi' }));

    const { outcome } = call(supporter(), chat(), provider);

    expect(await outcome).toEqual(UPSTREAM_ERROR);
    expect(provider.sends).toHaveLength(1);
    expect(flags()).toEqual([{ status: 'error', retry: 0, stopped: 0 }]);
  });
});

describe('limits through a second Attempt', () => {
  it('holds the same parallel slot through the second Attempt, and frees it after', async () => {
    Setting.set(HOSTED_AI, settings(NO_THINKING, { parallelLimit: 1 }));
    const up = held(ROLE);
    const provider = scriptedProvider(stall(THINK), up.script, replies());
    const user = supporter();

    const first = call(user, streamed(), provider);
    await until(() => expect(up.started).toBe(true));
    const during = call(user, streamed(), provider);
    expect(await during.outcome).toMatchObject(RATE_LIMITED);

    up.end(TEXT, DONE);
    expect(await first.outcome).toEqual(STREAMED);
    expect(first.reply.text).toContain('[DONE]');
    const after = call(user, streamed(), provider);
    expect(await after.outcome).toEqual(STREAMED);
  });

  it('takes one per-minute count for a Call with a second Attempt', async () => {
    Setting.set(HOSTED_AI, settings(NO_THINKING, { perMinuteLimit: 2 }));
    const provider = scriptedProvider(stall(THINK), replies());
    const user = supporter();

    const first = await call(user, streamed(), provider).outcome;
    const second = await call(user, streamed(), provider).outcome;
    const third = await call(user, streamed(), provider).outcome;

    expect([first, second]).toEqual([STREAMED, STREAMED]);
    expect(third).toMatchObject(RATE_LIMITED);
  });

  it('takes one turn-cap slot for a Call with a second Attempt', async () => {
    Setting.set(HOSTED_AI, settings(NO_THINKING, { turnCallCap: 2 }));
    const provider = scriptedProvider(stall(THINK), replies());
    const user = supporter();

    const first = call(user, streamed(), provider);
    expect(await first.outcome).toEqual(STREAMED);
    const [turnId] = first.reply.admitted;
    const second = await call(user, streamed(), provider, { turnId }).outcome;
    const third = await call(user, streamed(), provider, { turnId }).outcome;

    expect(second).toEqual(STREAMED);
    expect(third).toMatchObject(TURN_EXPIRED);
  });

  it('keeps the turn-cap slot when both Attempts fail', async () => {
    Setting.set(HOSTED_AI, settings(NO_THINKING, { turnCallCap: 1 }));
    const provider = scriptedProvider(stall(THINK));
    const user = supporter();

    const failed = call(user, streamed(), provider);
    expect(await failed.outcome).toEqual(UPSTREAM_ERROR);
    const next = await call(user, streamed(), provider, { turnId: failed.reply.admitted[0] }).outcome;

    expect(next).toMatchObject(TURN_EXPIRED);
  });

  it('gives each Attempt a fresh idle clock', async () => {
    vi.useFakeTimers();
    Setting.set(HOSTED_AI, settings(NO_THINKING, { idleLimitSeconds: 1 }));
    const up = held();
    const provider = scriptedProvider(silent(), up.script);

    const { outcome, reply } = call(supporter(), streamed(), provider);
    await vi.advanceTimersByTimeAsync(1000);
    expect(provider.sends).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(700);
    up.end(TEXT, DONE);

    expect(await outcome).toEqual(STREAMED);
    expect(withoutUsage(reply.text)).toBe(TEXT + DONE);
    expect(provider.sends).toHaveLength(2);
    expect(provider.sends[0].aborted).toBe(true);
  });

  it('makes no second Attempt past the turn limit and answers upstream_error', async () => {
    vi.useFakeTimers();
    Setting.set(HOSTED_AI, settings(NO_THINKING, { idleLimitSeconds: 1, turnLimitSeconds: 1 }));
    const provider = scriptedProvider(silent(), replies());

    const { outcome } = call(supporter(), streamed(), provider);
    await vi.advanceTimersByTimeAsync(1000);

    expect(await outcome).toEqual(UPSTREAM_ERROR);
    expect(provider.sends).toHaveLength(1);
    expect(flags()).toEqual([{ status: 'error', retry: 0, stopped: 1 }]);
  });

  it('makes no second Attempt on a day its Reservation would pause, and answers upstream_error', async () => {
    // Each Reservation is 200 output micro-dollars plus the prompt. The first fits; with the stopped cost, the second does not.
    Setting.set(HOSTED_AI, settings(NO_THINKING, { dailyCeiling: 0.00025 }));
    const usage = event({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 0 } });
    const provider = scriptedProvider(stream(usage, THINK), replies());

    const { outcome } = call(supporter(), streamed(), provider);

    expect(await outcome).toEqual(UPSTREAM_ERROR);
    expect(provider.sends).toHaveLength(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM hosted_pause').get().n).toBe(1);
  });
});

describe('spend across Attempts', () => {
  // One prompt token costs 1 micro-dollar, so this stopped Attempt costs 20,000: twice the budget below.
  const costly = event({ choices: [], usage: { prompt_tokens: 20_000, completion_tokens: 0 } });
  const budgeted = () => settings(NO_THINKING, { tiers: { supporter: { window: 100_000, budget: 0.01, turnCost: 0.001 } } });
  const subject = (user) => db.prepare('SELECT subject FROM hosted_usage WHERE user_id = ? LIMIT 1').get(user.id).subject;

  it('counts a stopped Attempt on the day and off the allowance', async () => {
    Setting.set(HOSTED_AI, budgeted());
    const provider = scriptedProvider(stream(costly, THINK), replies());
    const user = supporter();

    const first = call(user, streamed(), provider);
    expect(await first.outcome).toEqual(STREAMED);

    const [stopped, retried] = rows();
    expect(stopped.cost).toBe(20_000);
    expect(retried.cost).toBe(5 + 2 * 2);

    const now = new Date();
    const since = weekStart(now);
    const who = subject(user);
    const dayStart = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
    expect(HostedUsage.totalBetween(dayStart, '9999')).toBe(20_009);
    expect(buildUsageReport(1, now).days).toEqual([expect.objectContaining({ costMicros: 20_009 })]);
    expect(HostedUsage.spendSince(who, since)).toBe(9);
    expect(HostedUsage.turnSpendSince(who, first.reply.admitted[0], since)).toBe(9);
    expect(HostedUsage.summarySince(who, since)).toEqual({ calls: 1, turns: 1, costMicros: 9 });
    expect(HostedUsage.costByType(who, since)).toEqual([{ promptType: null, costMicros: 9 }]);
    expect(usageOf(who, { limits: { budget: 0.01 }, turnSample: null }, now).percentUsed).toBeLessThan(1);

    // The budget would refuse this Call had the stopped Attempt counted.
    const next = call(user, streamed(), scriptedProvider(replies()));
    expect(await next.outcome).toEqual(STREAMED);
  });

  it('leaves a failed second Attempt off the allowance too, and on the day', async () => {
    Setting.set(HOSTED_AI, budgeted());
    const provider = scriptedProvider(stream(costly, THINK), stream(costly, ERROR_FRAME));
    const user = supporter();

    const { outcome } = call(user, streamed(), provider);

    expect(await outcome).toEqual(UPSTREAM_ERROR);
    const who = subject(user);
    expect(HostedUsage.spendSince(who, weekStart(new Date()))).toBe(0);
    expect(HostedUsage.totalBetween('2000', '9999')).toBe(40_000);
  });

  it('keeps stopped Attempts out of the recent turn costs', async () => {
    const provider = scriptedProvider(stream(costly, THINK), replies());
    const user = supporter();

    const { outcome } = call(user, streamed(), provider, { promptType: promptTypeOf('narration') });

    expect(await outcome).toEqual(STREAMED);
    expect(HostedUsage.recentTurnCosts(subject(user), 5)).toEqual([9]);
  });

  it('settles the second Attempt from its own usage and output, not the stopped Attempt\'s', async () => {
    const provider = scriptedProvider(stream(part({ reasoning: 'x'.repeat(4000) })), stream(TEXT, DONE));

    await call(supporter(), streamed(), provider).outcome;

    const [stopped, retried] = rows();
    expect(stopped.cost).toBeGreaterThan(retried.cost);
    expect(retried.output).toBeNull();
    const estimatedPrompt = db.prepare('SELECT estimated_prompt_tokens AS n FROM hosted_usage LIMIT 1').get().n;
    // 'Hello' is 2 output tokens at 4 characters per token, at 2 micro-dollars each.
    expect(retried.cost).toBe(estimatedPrompt + 4);
  });

  it('settles the stopped Attempt before the second Attempt reserves', async () => {
    let during;
    const provider = scriptedProvider(stream(THINK), (signal) => {
      during = flags();
      return replies()(signal);
    });

    await call(supporter(), streamed(), provider).outcome;

    expect(during).toEqual([
      { status: 'error', retry: 0, stopped: 1 },
      { status: 'open', retry: 1, stopped: 0 }
    ]);
  });
});

describe('diagnostics across Attempts', () => {
  it('names the status of a refused status, on both Attempts of a stream', async () => {
    const provider = scriptedProvider(refused(429), refused(503));

    await call(supporter(), streamed(), provider).outcome;

    expect(records().map((row) => row.failure)).toEqual(['status_429', 'status_503']);
  });

  it('names an error inside a reply, without its text', async () => {
    const provider = scriptedProvider(stream(ERROR_FRAME), replies());

    await call(supporter(), streamed(), provider).outcome;

    expect(records().map((row) => row.failure)).toEqual(['upstream_reply', null]);
    expect(JSON.stringify(records())).not.toContain('host-detail-xyz');
  });

  it('names an Attempt stopped for thinking, and clears it all for the second Attempt', async () => {
    // The module stops at the thinking frame, so the finish reason has to come before it.
    const provider = scriptedProvider(stream(FINISH('length'), THINK), stream(ERROR_FRAME));

    await call(supporter(), streamed(), provider).outcome;

    const [stopped, retry] = records();
    expect(stopped).toMatchObject({ status: 'error', stopped: 1, finish: 'length', failure: 'thinking' });
    expect(stopped.first).not.toBeNull();
    expect(retry).toMatchObject({ first: null, gap: null, finish: null, failure: 'upstream_reply' });
  });

  it('does not carry the idle limit into a second Attempt that fails another way', async () => {
    vi.useFakeTimers();
    Setting.set(HOSTED_AI, settings(NO_THINKING, { idleLimitSeconds: 1 }));
    const provider = scriptedProvider(silent(), refused(500));

    const { outcome } = call(supporter(), streamed(), provider);
    await vi.advanceTimersByTimeAsync(1000);
    await outcome;

    expect(records().map((row) => row.failure)).toEqual(['idle_limit', 'status_500']);
  });

  it('names the idle limit, and leaves it off a second Attempt that streams', async () => {
    vi.useFakeTimers();
    Setting.set(HOSTED_AI, settings(NO_THINKING, { idleLimitSeconds: 1 }));
    const provider = scriptedProvider(silent(), replies());

    const { outcome } = call(supporter(), streamed(), provider);
    await vi.advanceTimersByTimeAsync(1000);
    await outcome;

    expect(records().map((row) => row.failure)).toEqual(['idle_limit', null]);
  });

  it('applies the idle clock to the second Attempt too', async () => {
    vi.useFakeTimers();
    Setting.set(HOSTED_AI, settings(NO_THINKING, { idleLimitSeconds: 1 }));
    const provider = scriptedProvider(silent());

    const { outcome, reply } = call(supporter(), streamed(), provider);
    await vi.advanceTimersByTimeAsync(999);
    expect(provider.sends).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(provider.sends).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);

    expect(await outcome).toEqual(UPSTREAM_ERROR);
    expect(reply.writes).toEqual([]);
    expect(provider.sends.map((sent) => sent.aborted)).toEqual([true, true]);
    expect(records().map((row) => row.failure)).toEqual(['idle_limit', 'idle_limit']);
  });
});
