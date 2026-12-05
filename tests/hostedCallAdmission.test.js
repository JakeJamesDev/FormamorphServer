import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { scriptedProvider, stream, stall, refused, held } from './hostedCallFakes.js';
import {
  event, delta, DONE, settings, configure, rnd, supporter, staffer, chat, streamed, STREAMED, UPSTREAM_ERROR, ABORTED, refusal, call, run,
  fullRows, lastRow, until, useCallSuite
} from './hostedCallSuite.js';

const require = createRequire(import.meta.url);
const { pauseState, liftPause } = require('../src/utils/hostedPause');

/**
 * Admission order on the Call module's interface: the Pause, the parallel and per-minute limits, the turn cap,
 * the weekly budget and the window. Prices here are 1 micro-dollar a prompt token and 3 an output token.
 */

const plain = () => stream(delta('Hello'), DONE);
const messageReply = (content = 'Hi') => stream(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));

const BUDGET = 0.01; // 10,000 micro-dollars.
const metered = (overrides = {}) => settings(null, {
  models: [{ id: 'main', model: 'vendor/model-a', prices: { prompt: 1, completion: 3, cached: 1 } }],
  tiers: {
    supporter: { window: 2000, budget: BUDGET },
    supporter_plus: { window: 4000, budget: BUDGET * 3 },
    supporter_top: { window: 8000, budget: BUDGET * 5 }
  },
  tokenMargin: 50,
  turnCallCap: 4,
  ...overrides
});

useCallSuite(metered);

/** Settings with the budget out of the way, two parallel slots and 100 Calls a minute. */
const limits = (overrides) => configure(null, {
  models: metered().models, tokenMargin: 50, tiers: { supporter: { window: 2000, budget: 1000 } }, parallelLimit: 2, perMinuteLimit: 100,
  ...overrides
});

/** A Call whose settled cost, 2,000 micro-dollars, is over a ceiling of 0.001. */
const costlyReply = () => scriptedProvider(stream(delta('Hi'), event({ choices: [], usage: { prompt_tokens: 9, completion_tokens: 2, cost: 0.002 } }), DONE));

const PAUSED = refusal('service_paused');
const LIMITED = refusal('rate_limited');

/** A usage row of `micros`, as another subject's call would leave. */
const spend = (micros, { status = 'ok', at = new Date().toISOString() } = {}) => db.prepare(`
  INSERT INTO hosted_usage (subject, user_id, turn_id, tier, estimated_prompt_tokens, cost_micros, started_at, status)
  VALUES ('other', NULL, ?, 'supporter', 1, ?, ?, ?)
`).run(`t-${rnd()}`, micros, at, status);

describe('the parallel limit', () => {
  it('releases the slot when a Call closes', async () => {
    limits({ parallelLimit: 1 });
    const user = supporter();

    const first = await run(user, streamed(), scriptedProvider(plain()));
    const second = await run(user, streamed(), scriptedProvider(plain()));

    expect(first.outcome).toEqual(STREAMED);
    expect(second.outcome).toEqual(STREAMED);
  });

  it('releases the slot when the provider fails', async () => {
    limits({ parallelLimit: 1 });
    const user = supporter();

    const failed = await run(user, streamed(), scriptedProvider(refused(500)));
    const next = await run(user, streamed(), scriptedProvider(plain()));

    expect(failed.outcome).toEqual(UPSTREAM_ERROR);
    expect(next.outcome).toEqual(STREAMED);
  });

  it('releases the slot when the client leaves', async () => {
    limits({ parallelLimit: 1 });
    const user = supporter();
    const client = new AbortController();
    const provider = scriptedProvider(stall(delta('Hel')));
    const { outcome } = call(user, streamed(), provider, { signal: client.signal });
    await until(() => expect(provider.sends).toHaveLength(1));

    client.abort();
    expect(await outcome).toEqual(ABORTED);
    expect(lastRow().status).toBe('aborted');
    const next = await run(user, streamed(), scriptedProvider(plain()));

    expect(lastRow().status).toBe('ok');
    expect(next.outcome).toEqual(STREAMED);
  });

  it('releases the slot when the Call is refused', async () => {
    limits({ parallelLimit: 1 });
    const user = supporter();
    const provider = scriptedProvider(plain());

    const tooLong = await run(user, streamed({ messages: [{ role: 'user', content: 'x'.repeat(20_000) }] }), provider);
    const malformed = await run(user, { messages: [{ role: 'user', content: 'Hi' }] }, provider);
    const next = await run(user, streamed(), provider);

    expect(tooLong.outcome).toMatchObject(refusal('window_exceeded', { window: 2000 }));
    expect(malformed.outcome).toEqual(refusal('invalid_request'));
    expect(next.outcome).toEqual(STREAMED);
  });
});

describe('the per-minute limit', () => {
  const once = async (user, body = streamed()) => (await run(user, body, scriptedProvider(plain()))).outcome;

  it('refuses past the limit until a minute has passed, per account', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-30T12:00:00Z'));
    limits({ perMinuteLimit: 3 });
    const user = supporter();
    for (let i = 0; i < 3; i += 1) expect(await once(user)).toEqual(STREAMED);

    const fourth = await once(user);
    const neighbor = await once(supporter());
    vi.setSystemTime(new Date('2026-10-30T12:00:59.900Z'));
    const early = await once(user);
    vi.setSystemTime(new Date('2026-10-30T12:01:00.100Z'));
    const later = await once(user);

    expect(fourth).toEqual(LIMITED);
    expect(neighbor).toEqual(STREAMED);
    expect(early).toEqual(LIMITED);
    expect(later).toEqual(STREAMED);
  });

  it('releases the parallel slot when the minute refuses the Call', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-30T12:00:00Z'));
    limits({ parallelLimit: 1, perMinuteLimit: 2 });
    const user = supporter();
    await once(user);
    await once(user);

    const refusedCall = await once(user);
    vi.setSystemTime(new Date('2026-10-30T12:01:00Z'));
    const later = await once(user);

    expect(refusedCall).toEqual(LIMITED);
    expect(later).toEqual(STREAMED);
  });

  it('counts a Call refused later, at the window', async () => {
    limits({ perMinuteLimit: 2 });
    const user = supporter();

    await once(user, streamed({ messages: [{ role: 'user', content: 'x'.repeat(20_000) }] }));
    await once(user);
    const third = await once(user);

    expect(third).toEqual(LIMITED);
  });

  it('refuses every Call while unset, as an unconfigured proxy', async () => {
    limits({ perMinuteLimit: null });
    const provider = scriptedProvider(plain());

    const { outcome } = await run(supporter(), streamed(), provider);

    expect(outcome).toEqual(PAUSED);
    expect(provider.sends).toHaveLength(0);
  });
});

describe('the daily ceiling', () => {
  // A 'Hello' Call reserves 9 prompt tokens plus 100 output tokens at 3: 309 micro-dollars.

  it('answers a Pause before the rate limits, so a paused Call never spends a minute slot', async () => {
    limits({ dailyCeiling: 0.001, perMinuteLimit: 1 });
    const user = supporter();
    spend(1000);
    const provider = scriptedProvider(plain());

    const outcomes = [(await run(user, streamed(), provider)).outcome, (await run(user, streamed(), provider)).outcome];

    expect(outcomes).toEqual([PAUSED, PAUSED]);
  });

  it('answers a Pause before the parallel limit, so a paused Call takes no slot', async () => {
    limits({ dailyCeiling: 0.001, parallelLimit: 1 });
    const user = supporter();
    const up = held();
    const first = call(user, streamed(), scriptedProvider(up.script));
    await until(() => expect(up.started).toBe(true));
    spend(1000);

    const paused = await run(user, streamed(), scriptedProvider(plain()));
    up.end(delta('Hi'), DONE);

    expect(paused.outcome).toEqual(PAUSED);
    expect(await first.outcome).toEqual(STREAMED);
  });

  it('answers a paused continuation before the rate limits, so it spends no minute slot', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-30T12:00:00Z'));
    limits({ dailyCeiling: 0.001, perMinuteLimit: 3 });
    const admin = staffer('admin');
    const user = supporter();
    const provider = scriptedProvider(plain());
    const [turnId] = (await run(user, streamed(), provider)).reply.admitted;
    spend(1000);

    const outcomes = [];
    for (let i = 0; i < 3; i += 1) outcomes.push((await run(user, streamed(), provider, { turnId })).outcome);
    expect(liftPause(new Date(), admin.id)).toBeTruthy();
    const lifted = await run(user, streamed(), provider, { turnId });

    expect(outcomes).toEqual([PAUSED, PAUSED, PAUSED]);
    expect(lifted.outcome).toEqual(STREAMED);
  });

  it('refuses the next turn Call when its own settled cost started the Pause', async () => {
    limits({ dailyCeiling: 0.001 });
    const user = supporter();
    const costly = costlyReply();
    const [turnId] = (await run(user, streamed(), costly)).reply.admitted;
    const provider = scriptedProvider(plain());

    const next = await run(user, streamed(), provider, { turnId });

    expect(next.outcome).toEqual(PAUSED);
    expect(provider.sends).toHaveLength(0);
  });

  it('admits first Calls while the day is under the ceiling', async () => {
    limits({ dailyCeiling: 0.001 });
    spend(999 - 309);

    const { outcome } = await run(supporter(), streamed(), scriptedProvider(plain()));

    expect(outcome).toEqual(STREAMED);
  });

  it('pauses on the first-Call Reservation that would reach the ceiling, and refuses it', async () => {
    limits({ dailyCeiling: 0.0003 });
    const user = supporter();
    const provider = scriptedProvider(plain());

    const crossing = await run(user, streamed(), provider);
    const next = await run(user, streamed(), provider);

    expect(crossing.outcome).toEqual(PAUSED);
    expect(next.outcome).toEqual(PAUSED);
    expect(provider.sends).toHaveLength(0);
    expect(lastRow()).toBeUndefined();
  });

  it('pauses when a settled cost reaches the ceiling, with no new turn', async () => {
    limits({ dailyCeiling: 0.001 });
    const costly = costlyReply();

    await run(supporter(), streamed(), costly);

    expect(pauseState(new Date()).paused).toBe(true);
  });
});

/** Spend a subject's whole week in one Call: its Reservation alone reaches the budget. */
const exhaust = async (user) => {
  const done = await run(user, chat({ max_tokens: 1000 }), scriptedProvider(messageReply()));
  expect(done.outcome.kind).toBe('whole');
  db.prepare('UPDATE hosted_usage SET cost_micros = ? WHERE id = ?').run(BUDGET * 1_000_000, lastRow().id);
  return done.reply.admitted[0];
};
const wholeOutcome = async (user, extra = {}, body = chat()) => (await run(user, body, scriptedProvider(messageReply()), extra)).outcome;
const BUDGET_EXHAUSTED = { kind: 'refusal', code: 'budget_exhausted' };

describe('Reservation', () => {
  it('records an open row with the worst case before the provider answers', async () => {
    const up = held();
    const provider = scriptedProvider(up.script);
    const user = supporter();

    const { outcome } = call(user, chat({ stream: true, max_tokens: 5000 }), provider);
    await until(() => expect(up.started).toBe(true));
    const row = lastRow();
    up.end(delta('Hi'), DONE);
    await outcome;

    expect(row).toMatchObject({ status: 'open', cost_source: null, user_id: user.id, tier: 'supporter' });
    expect(row.estimated_prompt_tokens).toBeGreaterThan(0);
    // The prompt estimate at 1 each, plus the capped max_tokens at 3 each.
    expect(row.cost_micros).toBe(row.estimated_prompt_tokens + 1000 * 3);
  });

  it('admits parallel first Calls only while the Reservations before them stay under the budget', async () => {
    let open;
    const gate = new Promise((resolve) => { open = resolve; });
    const provider = scriptedProvider(async (signal) => {
      await gate;
      return stream(delta('Hi'))(signal);
    });
    const user = supporter();
    // Each Reservation is just over 3,000 (1,000 output tokens at 3), so the fifth sees over 12,000.

    const calls = Array.from({ length: 6 }, () => call(user, chat({ stream: true, max_tokens: 1000 }), provider).outcome);
    await until(() => expect(provider.sends).toHaveLength(4));
    open();
    const outcomes = await Promise.all(calls);

    expect(provider.sends).toHaveLength(4);
    expect(outcomes.filter((outcome) => outcome.code === 'budget_exhausted')).toHaveLength(2);
  });
});

describe('turns', () => {
  it('lets a started turn finish past the budget, while a new turn is refused', async () => {
    const user = supporter();
    const turnId = await exhaust(user);

    const later = await wholeOutcome(user, { turnId });
    const fresh = await wholeOutcome(user);

    expect(later.kind).toBe('whole');
    expect(fresh).toMatchObject(BUDGET_EXHAUSTED);
  });

  it('refuses a Call past the turn call cap', async () => {
    const user = supporter();
    const first = await run(user, chat(), scriptedProvider(messageReply()));
    const [turnId] = first.reply.admitted;

    const outcomes = [];
    for (let i = 0; i < 4; i += 1) outcomes.push(await wholeOutcome(user, { turnId }));

    expect(outcomes.map((outcome) => outcome.kind)).toEqual(['whole', 'whole', 'whole', 'refusal']);
    expect(outcomes[3]).toEqual(refusal('turn_expired'));
    expect(fullRows()).toHaveLength(4);
  });

  it('refuses a turn id it never issued, or one issued to another subject', async () => {
    const owner = supporter();
    const provider = scriptedProvider(messageReply());
    const [turnId] = (await run(owner, chat(), provider)).reply.admitted;

    const unknown = await run(owner, chat(), provider, { turnId: '00000000-0000-4000-8000-000000000000' });
    const foreign = await run(supporter(), chat(), provider, { turnId });

    expect(unknown.outcome).toEqual(refusal('turn_expired'));
    expect(foreign.outcome).toEqual(refusal('turn_expired'));
    expect(provider.sends).toHaveLength(1);
  });
});

describe('the weekly budget', () => {
  // 2026-11-02 and 2027-01-04 are Mondays. The first week here spans two months, the second two years.
  it.each([
    ['inside one month', '2026-11-03T12:00:00Z', '2026-11-08T23:59:00Z', '2026-11-09T00:00:00Z'],
    ['across two months', '2026-10-30T12:00:00Z', '2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z'],
    ['across two years', '2026-12-31T12:00:00Z', '2027-01-01T00:00:00Z', '2027-01-04T00:00:00Z']
  ])('refuses a first Call until the Monday reset, %s', async (_name, spentAt, stillRefusedAt, resetsAt) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(spentAt));
    const user = supporter();
    await exhaust(user);

    vi.setSystemTime(new Date(stillRefusedAt));
    const refusedCall = await wholeOutcome(user);
    vi.setSystemTime(new Date(new Date(resetsAt).getTime() - 1000));
    const justBefore = await wholeOutcome(user);
    vi.setSystemTime(new Date(resetsAt));
    const nextWeek = await wholeOutcome(user);

    expect(refusedCall).toEqual(refusal('budget_exhausted', { resetAt: new Date(resetsAt).toISOString() }));
    expect(justBefore).toMatchObject(BUDGET_EXHAUSTED);
    expect(nextWeek.kind).toBe('whole');
  });

  it('lets a turn admitted before the reset finish after it, while a new turn is refused', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-01T23:59:30Z'));
    const user = supporter();
    const [turnId] = (await run(user, chat(), scriptedProvider(messageReply()))).reply.admitted;

    vi.setSystemTime(new Date('2026-11-02T00:00:10Z'));
    await exhaust(user);
    const finished = await wholeOutcome(user, { turnId });
    const fresh = await wholeOutcome(user);

    expect(finished.kind).toBe('whole');
    expect(fresh).toMatchObject(BUDGET_EXHAUSTED);
  });

  it('admits a first Call one micro-dollar under the budget', async () => {
    const user = supporter();
    await exhaust(user);
    db.prepare('UPDATE hosted_usage SET cost_micros = cost_micros - 1').run();

    expect((await wholeOutcome(user)).kind).toBe('whole');
  });
});

describe('the window', () => {
  it('counts tool schemas into the estimate', async () => {
    const tools = [{ type: 'function', function: { name: 'roll', parameters: { type: 'object', description: 'y'.repeat(4000) } } }];
    /** The estimate the module made for a body, read back from its row. */
    const estimateOf = async (body) => {
      await run(supporter('supporter_top'), body, scriptedProvider(messageReply()));
      return lastRow().estimated_prompt_tokens;
    };

    const without = await estimateOf(chat());
    const withTools = await estimateOf(chat({ tools }));

    expect(withTools - without).toBeGreaterThan(1000);
  });
});
