import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { scriptedProvider, stream } from './hostedCallFakes.js';
import { settings, rnd, supporter as linkedAccount, staffer, call, run, useCallSuite } from './hostedCallSuite.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const HostedUsage = require('../src/models/HostedUsage');
const { pauseState } = require('../src/utils/hostedPause');
const { HOSTED_AI } = require('../src/config/hostedAi');

/**
 * Spend controls on the Call module's interface: what one Spend subject can spend in a week however many turn ids
 * it holds, and the daily Pause.
 *
 * One prompt token costs 1 micro-dollar and one output token 3. A Call at window plus margin and the output cap
 * costs 2,050 + 3,000 = 5,050, so the grace is 4 × 5,050 = 20,200.
 */

const BUDGET_MICROS = 10_000;
const LARGEST_CALL = 5_050;
const GRACE = 20_200;
const BOUND = BUDGET_MICROS + 2 * GRACE;
const CALL_CAP = 4;

const SETTINGS = settings(null, {
  models: [
    { id: 'main', model: 'vendor/model-a', prices: { prompt: 1, completion: 3 } },
    { id: 'pricey', model: 'vendor/model-b', prices: { prompt: 2, completion: 6 } }
  ],
  tiers: {
    supporter: { window: 2000, budget: 0.01 },
    supporter_plus: { window: 4000, budget: 0.03 },
    supporter_top: { window: 8000, budget: 0.05 }
  },
  tokenMargin: 50,
  turnCallCap: CALL_CAP,
  parallelLimit: 500,
  perMinuteLimit: 10_000
});

useCallSuite(() => SETTINGS);

// While set, a send waits here before the provider answers it.
let hold = null;

// Answers with every token it was allowed and no usage block, so each Call settles at its Reservation.
const provider = scriptedProvider(async (signal, body) => {
  if (hold) await hold;
  return stream(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'x'.repeat(body.max_tokens * 4) } }] }))(signal);
});
const received = () => provider.sends.length;

beforeEach(() => {
  provider.sends.length = 0;
});

afterEach(() => {
  hold = null;
});

const supporter = (tier = 'supporter') => {
  const subject = `p-${rnd()}`;
  return { user: linkedAccount(tier, subject), subject };
};

const cheap = { messages: [{ role: 'user', content: 'Hello' }], max_tokens: 1 };

// 2,050 tokens at four characters each, counting the JSON around the content.
const WRAPPER_CHARS = JSON.stringify([{ role: 'user', content: '' }]).length;
const largest = { messages: [{ role: 'user', content: 'x'.repeat(2050 * 4 - WRAPPER_CHARS) }], max_tokens: 1000 };

/** One Call's outcome. A refusal is named by its code, a full reply by `ok`, anything else by its kind. */
const send = async (user, body, turnId = null) => {
  const { outcome } = await run(user, body, provider, { turnId });
  if (outcome.kind === 'refusal') return outcome.code;
  return ['streamed', 'whole'].includes(outcome.kind) ? 'ok' : outcome.kind;
};
/** The same Call, also giving back the turn id it was admitted on. */
const sendTurn = async (user, body, turnId = null) => {
  const { outcome, reply } = await run(user, body, provider, { turnId });
  return { outcome, turnId: reply.admitted[0] };
};

const spent = (subject) => db
  .prepare('SELECT COALESCE(SUM(cost_micros), 0) AS total FROM hosted_usage WHERE subject = ?')
  .get(subject).total;

/** Open `count` turns on the cheapest Call and keep every id. */
const stockpile = async (user, count) => {
  const turns = [];
  for (let i = 0; i < count; i += 1) {
    const { outcome, turnId } = await sendTurn(user, cheap);
    expect(outcome.kind).toBe('whole');
    turns.push(turnId);
  }
  return turns;
};

/** Spend the week through real Calls until a new turn is refused. */
const spendTheWeek = async (user) => {
  for (let code = await send(user, largest); code !== 'budget_exhausted'; code = await send(user, largest)) {
    expect(code).toBe('ok');
  }
};

/** Spend on another turn of the subject, already settled. */
const otherSpend = ({ user, subject }, costMicros, startedAt = new Date().toISOString()) => {
  const id = HostedUsage.open({
    subject, userId: user.id, turnId: `other-${rnd()}`, tier: 'supporter', model: 'main', estimatedPromptTokens: 0, maxTokens: 0,
    reserveMicros: costMicros, startedAt
  });
  HostedUsage.settle(id, { status: 'ok', costSource: 'computed', costMicros, promptTokens: 0, cachedTokens: 0, outputTokens: 0, durationMs: 1 });
};

/** The whole stockpile attack, one Call at a time, and what the subject has spent after it. */
const attack = async (count) => {
  const holder = supporter();
  const turns = await stockpile(holder.user, count);
  await spendTheWeek(holder.user);

  const codes = [];
  for (const turn of turns) {
    for (let i = 1; i < CALL_CAP; i += 1) codes.push(await send(holder.user, largest, turn));
  }
  return { total: spent(holder.subject), codes };
};

describe('a client that stockpiles turn ids', () => {
  it('spends the same, within the bound, whether it holds a few turns or many', async () => {
    const small = await attack(4);
    const large = await attack(24);

    expect(small.total).toBeGreaterThan(BUDGET_MICROS);
    expect(small.total).toBeLessThanOrEqual(BOUND);
    expect(large.total).toBeLessThanOrEqual(BOUND);
    expect(Math.abs(large.total - small.total)).toBeLessThanOrEqual(LARGEST_CALL);
    expect(large.codes.filter((code) => code === 'budget_exhausted').length).toBeGreaterThan(0);
  });

  it('stays within the bound when every held turn redeems at once', async () => {
    const { user, subject } = supporter();
    const turns = await stockpile(user, 24);
    await spendTheWeek(user);

    const codes = await Promise.all(turns.flatMap((turn) => Array.from({ length: CALL_CAP - 1 }, () => send(user, largest, turn))));

    expect(codes.filter((code) => code === 'budget_exhausted').length).toBeGreaterThan(0);
    expect(spent(subject)).toBeLessThanOrEqual(BOUND);
  });

  it('answers turn_expired, not the budget, for a held turn past the turn limit', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-03T12:00:00Z'));
    const { user } = supporter();
    const turns = await stockpile(user, 2);
    await spendTheWeek(user);

    vi.setSystemTime(new Date('2026-11-03T12:10:00Z'));
    const codes = [];
    for (const turn of turns) codes.push(await send(user, largest, turn));

    expect(codes).toEqual(['turn_expired', 'turn_expired']);
  });
});

describe('a refused continuation', () => {
  it('does not count toward the turn call cap', async () => {
    const { user } = supporter();
    const [turn] = await stockpile(user, 1);
    const tooLarge = { messages: [{ role: 'user', content: 'x'.repeat(2051 * 4) }], max_tokens: 1 };

    for (let i = 0; i < CALL_CAP; i += 1) {
      expect(await send(user, tooLarge, turn)).toBe('window_exceeded');
    }

    expect(await send(user, cheap, turn)).toBe('ok');
  });
});

describe('the level a continuation stops at', () => {
  // Budget plus turnCallCap × (window + margin at the prompt price + maxTokensCap at the completion price).
  it.each([
    { name: 'the base settings', level: 30_200 },
    { name: 'a higher turn call cap', turnCallCap: 8, level: 50_400 },
    { name: 'a higher output cap', maxTokensCap: 2000, level: 42_200 },
    { name: 'a larger margin', tokenMargin: 150, level: 30_600 },
    { name: "a larger tier's window and budget", tier: 'supporter_plus', level: 58_200 }
  ])('is the budget plus the grace under $name', async ({ tier, level, ...overrides }) => {
    Setting.set(HOSTED_AI, { ...SETTINGS, ...overrides });
    const holder = supporter(tier);
    const [turn] = await stockpile(holder.user, 1);

    otherSpend(holder, level - 1);
    const under = await send(holder.user, cheap, turn);
    otherSpend(holder, 1);
    const at = await send(holder.user, cheap, turn);

    expect(under).toBe('ok');
    expect(at).toBe('budget_exhausted');
  });

  it("uses the prices of the turn's model, not the active one", async () => {
    Setting.set(HOSTED_AI, { ...SETTINGS, activeModel: 'pricey' });
    const holder = supporter();
    const [turn] = await stockpile(holder.user, 1);
    Setting.set(HOSTED_AI, SETTINGS);

    // Twice the prices: 10,000 + 4 × 10,100.
    otherSpend(holder, 50_399);
    const under = await send(holder.user, cheap, turn);
    otherSpend(holder, 1);
    const at = await send(holder.user, cheap, turn);

    expect(under).toBe('ok');
    expect(at).toBe('budget_exhausted');
  });

  it('does not count the turn against itself', async () => {
    const holder = supporter();
    const [turn] = await stockpile(holder.user, 1);
    otherSpend(holder, 30_199);

    const codes = [];
    for (let i = 1; i < CALL_CAP; i += 1) codes.push(await send(holder.user, largest, turn));

    expect(codes).toEqual(['ok', 'ok', 'ok']);
  });

  it("takes only this week's part of a turn that crosses the reset", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-01T23:55:00Z'));
    const holder = supporter();
    const { turnId } = await sendTurn(holder.user, largest);
    expect(await send(holder.user, largest, turnId)).toBe('ok');

    vi.setSystemTime(new Date('2026-11-02T00:01:00Z'));
    otherSpend(holder, 30_200);
    const { outcome } = await sendTurn(holder.user, cheap, turnId);

    expect(outcome).toEqual({ kind: 'refusal', code: 'budget_exhausted', extra: { resetAt: '2026-11-09T00:00:00.000Z' } });
  });
});

describe('an honest turn', () => {
  it('finishes past the budget when it started under it, and the next turn is refused', async () => {
    const { user, subject } = supporter();
    expect(await send(user, largest)).toBe('ok');

    const { turnId } = await sendTurn(user, largest);
    const codes = [];
    for (let i = 1; i < CALL_CAP; i += 1) codes.push(await send(user, largest, turnId));

    expect(codes).toEqual(['ok', 'ok', 'ok']);
    expect(spent(subject)).toBe(5 * LARGEST_CALL);
    expect(spent(subject)).toBeGreaterThan(BUDGET_MICROS);
    expect(await send(user, cheap)).toBe('budget_exhausted');
  });
});

describe('a paused day', () => {
  const CEILING = 100_000;

  const later = () => vi.setSystemTime(Date.now() + 1000);
  const rowCount = (subject) => db.prepare('SELECT COUNT(*) AS n FROM hosted_usage WHERE subject = ?').get(subject).n;
  const alerts = (user) => db.prepare('SELECT subject FROM messages WHERE recipient_id = ?').all(user.id);
  const isPaused = () => pauseState(new Date()).paused;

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

  describe('a turn that runs into the Pause', () => {
    it('is refused with service_paused at once, and the refusal reaches no provider', async () => {
      const { user, subject } = supporter();
      const [turn] = await stockpile(user, 1);
      dayReaches();
      const before = received();

      const refusedCode = await send(user, cheap, turn);

      expect(refusedCode).toBe('service_paused');
      expect(received()).toBe(before);
      expect(rowCount(subject)).toBe(1);
    });

    it('answers service_paused to an unknown, foreign or expired turn id too', async () => {
      const { user } = supporter();
      const stranger = supporter();
      const [foreign] = await stockpile(stranger.user, 1);
      const [turn] = await stockpile(user, 1);
      dayReaches();
      const before = received();

      const unknown = await send(user, cheap, 'no-such-turn');
      const theirs = await send(user, cheap, foreign);
      vi.setSystemTime(new Date('2026-11-03T12:10:00Z'));
      const expired = await send(user, cheap, turn);

      expect([unknown, theirs, expired]).toEqual(['service_paused', 'service_paused', 'service_paused']);
      expect(received()).toBe(before);
    });

    it('answers turn_expired for an unknown or foreign turn id on an unpaused day', async () => {
      const { user } = supporter();
      const stranger = supporter();
      const [foreign] = await stockpile(stranger.user, 1);

      const unknown = await send(user, cheap, 'no-such-turn');
      const theirs = await send(user, cheap, foreign);

      expect([unknown, theirs]).toEqual(['turn_expired', 'turn_expired']);
    });

    it('runs on when the next UTC day starts unpaused', async () => {
      vi.setSystemTime(new Date('2026-11-03T23:58:00Z'));
      const { user } = supporter();
      const [turn] = await stockpile(user, 1);
      dayReaches();
      expect(await send(user, cheap, turn)).toBe('service_paused');

      vi.setSystemTime(new Date('2026-11-04T00:00:00Z'));

      expect(await send(user, cheap, turn)).toBe('ok');
    });
  });

  describe('a held stockpile', () => {
    it('gets no Call after the Pause', async () => {
      const { user } = supporter();
      const turns = await stockpile(user, 4);
      dayReaches();
      const before = received();

      const codes = [];
      for (const turn of turns) {
        for (let i = 1; i < CALL_CAP; i += 1) {
          codes.push(await send(user, largest, turn));
          later();
        }
      }

      expect(codes).toEqual(Array(turns.length * (CALL_CAP - 1)).fill('service_paused'));
      expect(received()).toBe(before);
    });

    it('gets no Call when every held turn redeems at once', async () => {
      const { user } = supporter();
      const turns = await stockpile(user, 4);
      dayReaches();
      const before = received();

      const codes = await Promise.all(turns.flatMap((turn) => Array.from({ length: CALL_CAP - 1 }, () => send(user, largest, turn))));

      expect(codes).toEqual(Array(turns.length * (CALL_CAP - 1)).fill('service_paused'));
      expect(received()).toBe(before);
    });
  });

  describe('a Call already streaming when the Pause starts', () => {
    it('finishes and settles, and the next Call is refused', async () => {
      const { user, subject } = supporter();
      const [turn] = await stockpile(user, 1);
      let release;
      hold = new Promise((resolve) => { release = resolve; });
      const before = received();
      const streaming = call(user, largest, provider, { turnId: turn }).outcome;
      expect(received()).toBe(before + 1);

      dayReaches();
      const refusedCode = await send(user, cheap, turn);
      release();
      const finished = await streaming;

      expect(refusedCode).toBe('service_paused');
      expect(finished.kind).toBe('whole');
      expect(db.prepare("SELECT COUNT(*) AS n FROM hosted_usage WHERE subject = ? AND status = 'open'").get(subject).n).toBe(0);
      expect(rowCount(subject)).toBe(2);
    });
  });

  describe('a first Call that would reach the ceiling', () => {
    it('is refused, keeps no row, and leaves the Pause in place with one alert', async () => {
      const staff = staffer('admin');
      const { user, subject } = supporter();
      dayReaches(CEILING - LARGEST_CALL);
      const before = received();

      const crossing = await send(user, largest);

      expect(crossing).toBe('service_paused');
      expect(rowCount(subject)).toBe(0);
      expect(received()).toBe(before);
      expect(isPaused()).toBe(true);

      // This Reservation alone stays under the ceiling, so only the Pause can refuse it.
      later();
      expect(await send(user, cheap)).toBe('service_paused');
      expect(rowCount(subject)).toBe(0);
      expect(alerts(staff)).toEqual([{ subject: 'Formamorph AI is paused' }]);
    });

    it('is admitted one micro-dollar under it, with no Pause', async () => {
      const staff = staffer('admin');
      const { user } = supporter();
      dayReaches(CEILING - LARGEST_CALL - 1);

      const code = await send(user, largest);

      expect(code).toBe('ok');
      expect(isPaused()).toBe(false);
      expect(alerts(staff)).toEqual([]);
    });

    it.each([
      { name: 'a spent week', refusal: 'budget_exhausted', prepare: (holder) => otherSpend(holder, BUDGET_MICROS), body: largest },
      {
        name: 'a prompt over the window',
        refusal: 'window_exceeded',
        prepare: () => {},
        // One token past window plus margin.
        body: { messages: [{ role: 'user', content: 'x'.repeat(2051 * 4) }], max_tokens: 1000 }
      }
    ])('starts no Pause when $name refuses it first', async ({ refusal, prepare, body }) => {
      const holder = supporter();
      prepare(holder);
      // One micro-dollar under the ceiling, so this Call's Reservation would reach it.
      dayReaches(CEILING - 1 - spent(holder.subject));

      const code = await send(holder.user, body);

      expect(code).toBe(refusal);
      expect(isPaused()).toBe(false);
    });
  });

  describe('a continuation that reaches the ceiling', () => {
    it('starts the Pause, is refused, keeps no row, and sends one alert', async () => {
      const staff = staffer('admin');
      const { user, subject } = supporter();
      const holder = supporter();
      const [turn] = await stockpile(user, 1);
      const [heldTurn] = await stockpile(holder.user, 1);
      dayReaches(CEILING - LARGEST_CALL - spent(subject) - spent(holder.subject));
      const before = received();

      const crossing = await send(user, largest, turn);

      expect(crossing).toBe('service_paused');
      expect(received()).toBe(before);
      expect(rowCount(subject)).toBe(1);
      expect(isPaused()).toBe(true);
      expect(alerts(staff)).toHaveLength(1);

      later();
      expect(await send(user, cheap, turn)).toBe('service_paused');
      expect(await send(user, cheap)).toBe('service_paused');
      expect(await send(holder.user, cheap, heldTurn)).toBe('service_paused');
      expect(received()).toBe(before);
      expect(alerts(staff)).toHaveLength(1);
    });
  });
});
