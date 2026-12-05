import { beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { db, migrate } from './context.js';
import { createUser } from './helpers.js';
import { stream, whole, recordingReply, callFacts } from './hostedCallFakes.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const Policy = require('../src/models/Policy');
const PatreonLink = require('../src/models/PatreonLink');
const { runCall } = require('../src/utils/hostedCall');
const { HOSTED_AI } = require('../src/config/hostedAi');

/**
 * The fixtures every Call module test file shares: frames, settings, accounts and the usage rows.
 *
 * Prices are dollars per million tokens, so by default one prompt token costs 1 micro-dollar and one output token 2.
 */

export const event = (data) => `data: ${JSON.stringify(data)}\n\n`;
export const part = (delta) => event({ id: 'c1', choices: [{ delta }] });
export const delta = (content) => part({ content });
export const TEXT = part({ content: 'Hello' });
export const THINK = part({ reasoning: 'Let me see.' });
export const ROLE = part({ role: 'assistant', content: '' });
export const USAGE = event({ id: 'c1', choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } });
export const DONE = 'data: [DONE]\n\n';
export const ERROR_FRAME = event({ error: { message: 'host-detail-xyz', code: 500 } });
export const FINISH = (reason) => event({ id: 'c1', choices: [{ delta: {}, finish_reason: reason }] });
/** A stream as a provider sends it: reply text in two frames, a usage frame and `[DONE]`. */
export const SSE = [
  'data: {"id":"c1","choices":[{"delta":{"content":"Hel"}}]}\n\n',
  'data: {"id":"c1","choices":[{"delta":{"content":"lo"}}]}\n\n',
  'data: {"id":"c1","choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2}}\n\n',
  'data: [DONE]\n\n'
];
export const TOOL_CALL = { id: 'a', type: 'function', function: { name: 'f', arguments: '{}' } };

export const replies = () => stream(ROLE, TEXT, USAGE, DONE);
export const message = (fields, extra = {}) => whole({ id: 'c2', choices: [{ message: { role: 'assistant', ...fields } }], ...extra });

export const NO_THINKING = { effort: 'none' };
export const WITH_THINKING = { effort: 'low' };

export const settings = (reasoning = NO_THINKING, overrides = {}) => ({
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

export const configure = (...args) => Setting.set(HOSTED_AI, settings(...args));

export const rnd = () => Math.random().toString(36).slice(2, 8);

/** An 18+ account linked to Patreon user `patreonUserId` on `tier`. */
export const supporter = (tier = 'supporter', patreonUserId = `p-${rnd()}`) => {
  const user = createUser({ username: `sup-${rnd()}` });
  Policy.accept(Policy.AGE_GATE, user.id);
  PatreonLink.link({ userId: user.id, patreonUserId, tier, pledgeStart: null, checkedAt: new Date().toISOString() });
  return user;
};
export const staffer = (accountType) => createUser({ username: `${accountType}-${rnd()}`, accountType });

export const chat = (overrides = {}) => ({ messages: [{ role: 'user', content: 'Hello' }], max_tokens: 100, ...overrides });
export const streamed = (overrides = {}) => chat({ stream: true, ...overrides });

export const UPSTREAM_ERROR = { kind: 'refusal', code: 'upstream_error', extra: {} };
export const STREAMED = { kind: 'streamed' };
export const BROKEN = { kind: 'broken' };
export const ABORTED = { kind: 'aborted' };
export const refusal = (code, extra = {}) => ({ kind: 'refusal', code, extra });
export const RATE_LIMITED = { kind: 'refusal', code: 'rate_limited' };
export const TURN_EXPIRED = { kind: 'refusal', code: 'turn_expired' };

/** Run one Call. `reply` and `provider` stay readable after it resolves. */
export const call = (user, body, provider, { reply = recordingReply(), ...facts } = {}) => {
  const outcome = runCall(callFacts(user, body, facts), reply.callbacks, provider);
  return { outcome, reply };
};

/** Run one Call to its end. */
export const run = async (...args) => {
  const { outcome, reply } = call(...args);
  return { outcome: await outcome, reply };
};

/** The usage event is the module's own; every other byte is the provider's. */
export const withoutUsage = (text) => text.replace(/event: usage\ndata: .*\n\n/, '');

export const rows = () => db.prepare('SELECT status, retry, stopped, cost_micros AS cost, output_tokens AS output FROM hosted_usage ORDER BY id').all();
export const flags = () => rows().map(({ status, retry, stopped }) => ({ status, retry, stopped }));
export const records = () => db.prepare(`
  SELECT status, stopped, first_token_ms AS first, max_gap_ms AS gap, finish_reason AS finish, failure FROM hosted_usage ORDER BY id
`).all();
export const fullRows = () => db.prepare('SELECT * FROM hosted_usage ORDER BY id').all();
export const lastRow = () => db.prepare('SELECT * FROM hosted_usage ORDER BY id DESC LIMIT 1').get();

/** Poll often: a write lands within a few event-loop turns. */
export const until = (check) => vi.waitFor(check, { interval: 1 });

/** The hooks every Call module test file runs: the provider env, a clean usage table and default settings. */
export const useCallSuite = (defaults = () => settings()) => {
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
    Setting.set(HOSTED_AI, defaults());
  });

  afterEach(() => {
    vi.useRealTimers();
    db.prepare('DELETE FROM patreon_links').run();
  });
};
