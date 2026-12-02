import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';
import { spawnSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import path from 'path';
import Database from 'better-sqlite3';
import { db, scratchDir } from './context.js';

const require = createRequire(import.meta.url);
const { readPaidEnv, runPaid } = require('../src/utils/hostedPaid');
const { defaultLedgerFile, openLedger } = require('../src/utils/spendLedger');

/**
 * The capped paid run, against a local stand-in for the provider. No call leaves the machine.
 *
 * One prompt token costs 1 micro-dollar and one output token 2. The default request is 9 estimated tokens,
 * plus the margin of 50, plus 50 output tokens: a worst case of 159 and a reserve of 636.
 */

const TEST_KEY = 'testing-key';
const WORST = 159;
const RESERVE = 4 * WORST;
const SETTINGS = {
  models: [{ id: 'live', model: 'vendor/live-model', prices: { prompt: 1, completion: 2 } }],
  activeModel: 'live',
  maxTokensCap: 1000,
  idleLimitSeconds: 5,
  // Too small for one call, so a run that sends any has raised them.
  tiers: { supporter: { window: 1000, budget: 0.000001 } },
  tokenRatio: 4,
  tokenMargin: 50,
  turnLimitSeconds: 600,
  turnCallCap: 100,
  retentionDays: 30,
  parallelLimit: 4,
  perMinuteLimit: 1,
  dailyCeiling: 0.000001,
  balanceThreshold: null
};
const body = (extra = {}) => ({ messages: [{ role: 'user', content: 'Hello' }], max_tokens: 50, ...extra });
const request = (id, extra = {}) => ({ id, arm: 'keep-all', promptType: 'summary', waitMs: 0, body: body(), ...extra });
const list = (count) => Array.from({ length: count }, (_, i) => request(`r${i + 1}`));
const counts = (extra = {}) => ({ billed: 0, computed: 0, http_error: 0, worst_case: 0, ...extra });
const dollars = (micros) => micros / 1_000_000;

const frame = (payload) => `data: ${JSON.stringify(payload)}\n\n`;
const billed = (cost) => ({ prompt_tokens: 10, completion_tokens: 2, cost, prompt_tokens_details: { cached_tokens: 4 } });

/** Answers in the mode asked for, with this usage block, or none. */
const answer = (usage) => (res, sent) => {
  if (!sent.stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'Reply' }, finish_reason: 'stop' }], ...(usage && { usage }) }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write(frame({ choices: [{ delta: { content: 'Reply' }, finish_reason: 'stop' }] }));
  if (usage) res.write(frame({ choices: [], usage }));
  res.end('data: [DONE]\n\n');
};
const empty = (usage) => (res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write(frame({ choices: [], usage }));
  res.end('data: [DONE]\n\n');
};
const fails = (res) => {
  res.writeHead(500);
  res.end();
};

let provider;
let dir;
let ledger;
let out;

/** The behaviors answer the calls in order, and the last one answers any more. */
const startProvider = async (...behaviors) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const sent = JSON.parse(raw);
      seen.push({ authorization: req.headers.authorization, body: sent, at: performance.now(), totals: ledger.totals() });
      behaviors[Math.min(seen.length, behaviors.length) - 1](res, sent);
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  provider = {
    seen,
    url: `http://127.0.0.1:${server.address().port}/v1/chat/completions`,
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); })
  };
};

/** A real run starts on a fresh scratch database. */
const clearApp = () => {
  db.prepare("DELETE FROM users WHERE username LIKE 'load-%'").run();
  for (const table of ['patreon_links', 'hosted_usage', 'hosted_pause']) db.prepare(`DELETE FROM ${table}`).run();
};
const run = async (requests, options = {}) => {
  clearApp();
  return runPaid({ settings: SETTINGS, upstreamUrl: provider.url, apiKey: TEST_KEY, requests, outFile: out, ledger, ...options });
};
const rows = () => fs.readFileSync(out, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const reopen = () => {
  ledger.close();
  ledger = openLedger(path.join(dir, 'ledger.db'));
};

beforeEach(() => {
  dir = scratchDir('fms-paid-');
  out = path.join(dir, 'rows.jsonl');
  ledger = openLedger(path.join(dir, 'ledger.db'), { create: true });
});

afterEach(async () => {
  ledger.close();
  await provider?.close();
  provider = null;
  clearApp();
  for (const key of ['HOSTED_AI_UPSTREAM_URL', 'HOSTED_AI_API_KEY', 'HOSTED_AI_USER_SECRET']) delete process.env[key];
});

describe('the paid run', () => {
  it('writes one row per response with its billed cost, tokens, arm and prompt type', async () => {
    await startProvider(answer(billed(0.00002)));
    const report = await run([request('a'), request('b', { arm: 'selector', promptType: 'milestoneSelect', body: body({ stream: false }) })]);

    expect(report).toMatchObject({ stop: 'complete', sent: 2, left: 0, measuredMicros: 40, computedMicros: 0, httpErrorMicros: 0, worstCaseMicros: 0, openMicros: 0, failed: 0, totalMicros: 40, runMicros: 40 });
    const shared = {
      status: 'ok', httpStatus: 200, retry: false, costClass: 'billed', costSource: 'upstream', billedMicros: 20, countedMicros: 20,
      promptTokens: 10, cachedTokens: 4, outputTokens: 2, finishReason: 'stop', reply: 'Reply'
    };
    expect(rows()).toEqual([
      expect.objectContaining({ ...shared, id: 'a', arm: 'keep-all', promptType: 'summary' }),
      expect.objectContaining({ ...shared, id: 'b', arm: 'selector', promptType: 'milestoneSelect' })
    ]);
    expect(provider.seen.map((call) => [call.authorization, call.body.stream])).toEqual([[`Bearer ${TEST_KEY}`, true], [`Bearer ${TEST_KEY}`, false]]);
  });

  it('waits before a request', async () => {
    await startProvider(answer(billed(0.00002)));
    await run([request('a'), request('b', { waitMs: 150 })]);

    expect(provider.seen[1].at - provider.seen[0].at).toBeGreaterThanOrEqual(145);
  });

  it('counts the reserve before the call is sent', async () => {
    await startProvider(answer(billed(0.00002)));
    await run(list(1));

    expect(provider.seen[0].totals).toMatchObject({ openMicros: RESERVE, totalMicros: RESERVE });
  });

  it('keeps a call it cannot settle at its reserve, and stops', async () => {
    await startProvider((res, sent) => {
      db.prepare(`
        INSERT INTO hosted_usage (subject, turn_id, tier, estimated_prompt_tokens, cost_micros, started_at, status)
        VALUES ('stuck', 'stuck-turn', 'supporter', 1, 0, ?, 'open')
      `).run(new Date().toISOString());
      answer(billed(0.00002))(res, sent);
    });
    const report = await run(list(2), { drainMs: 20 });

    expect(report).toMatchObject({ stop: 'row_open', stoppedAt: 'r1', measuredMicros: 20, worstCaseMicros: RESERVE - 20, totalMicros: RESERVE });
    expect(provider.seen).toHaveLength(1);
  });
});

describe('the cap', () => {
  it('stops before the first call whose reserve would pass it', async () => {
    await startProvider(answer(billed(0.0001)));
    // Two calls fit: 100 + 636 is under, 200 + 636 is over.
    const report = await run(list(4), { cap: dollars(200 + RESERVE - 1) });

    expect(report).toMatchObject({ stop: 'cap', stoppedAt: 'r3', sent: 2, left: 2, totalMicros: 200 });
    expect(provider.seen).toHaveLength(2);
  });

  it('sends a call whose reserve just fits', async () => {
    await startProvider(answer(billed(0.0001)));
    const report = await run(list(3), { cap: dollars(200 + RESERVE) });

    expect(report).toMatchObject({ stop: 'complete', sent: 3 });
  });

  it('holds when every attempt is retried and unbilled at its worst case', async () => {
    await startProvider(empty({ prompt_tokens: 59, completion_tokens: 50 }), answer(null));
    const cap = dollars(RESERVE);
    const report = await run(list(3), { cap });

    expect(report.stop).toBe('cap');
    expect(provider.seen).toHaveLength(2);
    expect(rows().map((row) => row.costMicros)).toEqual([WORST, WORST]);
    expect(report).toMatchObject({ computedMicros: 2 * WORST, worstCaseMicros: 2 * WORST, totalMicros: RESERVE });
  });

  it('stops at the run ceiling when that has less left, and a new run starts it again', async () => {
    await startProvider(answer(billed(0.0001)));
    const runCap = dollars(100 + RESERVE - 1);

    expect(await run(list(3), { runCap })).toMatchObject({ stop: 'cap', stoppedAt: 'r2', runMicros: 100, totalMicros: 100 });
    expect(await run(list(3), { runCap })).toMatchObject({ stop: 'cap', stoppedAt: 'r3', runMicros: 100, totalMicros: 200 });
  });

  it('cannot be raised above two dollars', async () => {
    await startProvider(answer(billed(0.0001)));
    ledger.settle(ledger.reserve('earlier', 1), counts({ billed: 2_000_000 - RESERVE + 1 }));

    await expect(run(list(1), { cap: 2.01 })).rejects.toThrow('--cap can be at most 2');
    expect(await run(list(1))).toMatchObject({ stop: 'cap', sent: 0 });
    expect(provider.seen).toHaveLength(0);
  });

  it.each([NaN, 0, -1, '1'])('refuses %s as a ceiling', async (value) => {
    await startProvider(answer(billed(0.0001)));

    await expect(run(list(1), { cap: value })).rejects.toThrow('--cap must be above zero');
    await expect(run(list(1), { runCap: value })).rejects.toThrow('--run-cap must be above zero');
    expect(provider.seen).toHaveLength(0);
  });

  it('refuses a settings copy with a price of zero', async () => {
    await startProvider(answer(billed(0.0001)));
    const settings = { ...SETTINGS, models: [{ ...SETTINGS.models[0], prices: { prompt: 0, completion: 2 } }] };

    await expect(run(list(1), { settings })).rejects.toThrow('prices above zero');
    expect(provider.seen).toHaveLength(0);
  });

  it('reserves for a response format', async () => {
    await startProvider(answer(billed(0.0001)));
    const format = { type: 'json_schema', json_schema: { name: 'n', schema: { description: 'x'.repeat(400) } } };
    await run([request('a', { body: body({ response_format: format }) })]);

    const tokens = Math.ceil((JSON.stringify(body().messages).length + JSON.stringify(format).length) / 4);
    expect(provider.seen[0].totals.openMicros).toBe(4 * (tokens + 50 + 100));
  });

  it('reserves at the cached price when that is dearer', async () => {
    await startProvider(answer(billed(0.0001)));
    const settings = { ...SETTINGS, models: [{ ...SETTINGS.models[0], prices: { prompt: 1, completion: 2, cached: 3 } }] };
    await run(list(1), { settings });

    expect(provider.seen[0].totals.openMicros).toBe(4 * (59 * 3 + 100));
  });
});

describe('a restart', () => {
  it('keeps the total and starts from it', async () => {
    await startProvider(answer(billed(0.0001)));
    const cap = dollars(200 + RESERVE - 1);
    await run([request('a')], { cap });
    reopen();

    expect(ledger.totals()).toMatchObject({ measuredMicros: 100, totalMicros: 100 });
    const report = await run([request('b'), request('c')], { cap });

    expect(report).toMatchObject({ stop: 'cap', stoppedAt: 'c', sent: 1, runMicros: 100, totalMicros: 200 });
    expect(provider.seen).toHaveLength(2);
  });

  it('keeps a call that never settled at its reserve', () => {
    ledger.reserve('cut off', 500);
    reopen();

    expect(ledger.totals()).toMatchObject({ measuredMicros: 0, openMicros: 500, totalMicros: 500 });
  });

  it('skips finished requests and sends failed ones again', async () => {
    await startProvider(answer(billed(0.0001)), fails, fails, answer(billed(0.0001)));
    await run(list(3));
    expect(provider.seen).toHaveLength(4);
    const report = await run(list(3));

    expect(report).toMatchObject({ stop: 'complete', sent: 1, skipped: 2 });
    expect(provider.seen).toHaveLength(5);
  });

  it('sends a request again when its stream broke after the reply started', async () => {
    await startProvider((res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(frame({ choices: [{ delta: { content: 'Partial' } }] }));
      setTimeout(() => res.end(frame({ error: { message: 'gone' } })), 30);
    }, answer(billed(0.0001)));
    await run(list(1));

    expect(await run(list(1))).toMatchObject({ stop: 'complete', sent: 1, skipped: 0 });
  });

  it.each([{ httpStatus: 0 }, { code: 'upstream_error' }])('sends a request again when its ok row holds %j', async (lost) => {
    await startProvider(answer(billed(0.0001)));
    await run(list(1));
    fs.writeFileSync(out, `${JSON.stringify({ ...rows()[0], ...lost })}\n`);

    expect(await run(list(1))).toMatchObject({ stop: 'complete', sent: 1, skipped: 0 });
  });

  it('refuses a finished id whose request changed', async () => {
    await startProvider(answer(billed(0.0001)));
    await run([request('a')]);

    await expect(run([request('a', { body: body({ max_tokens: 1 }) })])).rejects.toThrow('Request a differs');
    expect(provider.seen).toHaveLength(1);
  });

  it('cuts an incomplete last row and sends its request again', async () => {
    await startProvider(answer(billed(0.0001)));
    await run(list(2));
    const whole = fs.readFileSync(out, 'utf8');
    fs.writeFileSync(out, whole.slice(0, -20));

    expect(await run(list(2))).toMatchObject({ stop: 'complete', sent: 1, skipped: 1 });
    expect(rows().map((row) => row.id)).toEqual(['r1', 'r2']);
  });

  it.each(['[{"id":"other"}]', 'notes\n', '{"id":"other"}\n'])('leaves another file alone: %j', async (text) => {
    await startProvider(answer(billed(0.0001)));
    fs.writeFileSync(out, text);

    await expect(run(list(1))).rejects.toThrow('is not a row');
    expect(fs.readFileSync(out, 'utf8')).toBe(text);
    expect(provider.seen).toHaveLength(0);
  });
});

describe('a cost the provider did not bill', () => {
  it('counts a computed cost twice and reports it apart', async () => {
    await startProvider(answer({ prompt_tokens: 10, completion_tokens: 2 }), answer(billed(0.00002)));
    const report = await run(list(2));

    expect(rows()[0]).toMatchObject({ costClass: 'computed', costSource: 'computed', costMicros: 14, billedMicros: null, countedMicros: 28 });
    expect(report).toMatchObject({ measuredMicros: 20, computedMicros: 28, totalMicros: 48 });
  });

  it('counts a billed zero as its computed cost, twice', async () => {
    await startProvider(answer(billed(0)));
    const report = await run(list(1));

    expect(rows()[0]).toMatchObject({ costClass: 'computed', costMicros: 14, billedMicros: null, countedMicros: 28 });
    expect(report).toMatchObject({ measuredMicros: 0, computedMicros: 28 });
  });

  it.each([
    ['no usage block', null],
    ['a billed zero with no tokens', { cost: 0 }],
    ['counts of zero', { prompt_tokens: 0, completion_tokens: 0 }],
    ['no prompt count', { completion_tokens: 1 }],
    ['no output count', { prompt_tokens: 10 }]
  ])('counts a finished reply with %s at its worst case, twice', async (_what, usage) => {
    await startProvider(answer(usage));
    const report = await run(list(1));

    expect(rows()[0]).toMatchObject({ status: 'ok', costClass: 'worst_case', costMicros: WORST, billedMicros: null, countedMicros: 2 * WORST });
    expect(report).toMatchObject({ stop: 'complete', measuredMicros: 0, worstCaseMicros: 2 * WORST, totalMicros: 2 * WORST });
  });

  it('counts a cut-off call at its worst case, twice, also with counts so far', async () => {
    await startProvider((res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(frame({ choices: [{ delta: { content: 'Partial' } }], usage: { prompt_tokens: 10, completion_tokens: 1 } }));
      setTimeout(() => res.destroy(), 30);
    });
    const report = await run(list(1));

    expect(rows()[0]).toMatchObject({ status: 'error', costClass: 'worst_case', countedMicros: 2 * WORST });
    expect(report).toMatchObject({ failed: 1, worstCaseMicros: 2 * WORST });
  });

  it('counts an idle whole call at its worst case, twice', async () => {
    await startProvider(() => {});
    const report = await run([request('a', { body: body({ stream: false }) })], { settings: { ...SETTINGS, idleLimitSeconds: 1 } });

    expect(rows()[0]).toMatchObject({ failure: 'idle_limit', costClass: 'worst_case' });
    expect(report.worstCaseMicros).toBe(2 * WORST);
  });

  it('counts an HTTP error at its estimate, twice', async () => {
    await startProvider(fails);
    const report = await run([request('a', { body: body({ stream: false }) })]);

    expect(rows()[0]).toMatchObject({ failure: 'status_500', costClass: 'http_error', costMicros: 9, countedMicros: 18 });
    expect(report).toMatchObject({ failed: 1, httpErrorMicros: 18, totalMicros: 18 });
  });
});

describe('a retried call', () => {
  it('counts both rows, each with its own cost', async () => {
    await startProvider(empty(billed(0.00003)), answer(billed(0.00002)));
    const report = await run(list(1));

    expect(report).toMatchObject({ stop: 'complete', sent: 1, measuredMicros: 50, totalMicros: 50 });
    expect(rows()).toEqual([
      expect.objectContaining({ id: 'r1', attempt: 1, retry: false, status: 'error', billedMicros: 30, promptType: 'summary' }),
      expect.objectContaining({ id: 'r1', attempt: 2, retry: true, status: 'ok', billedMicros: 20, promptType: 'summary', reply: 'Reply' })
    ]);
    expect(rows()[0]).not.toHaveProperty('reply');
  });
});

describe('the run stops', () => {
  it('at a refusal, and names the request', async () => {
    await startProvider(answer(billed(0.00002)));
    const long = request('long', { body: body({ messages: [{ role: 'user', content: 'x'.repeat(8000) }] }) });
    const report = await run([request('a'), long, request('b')]);

    expect(report).toMatchObject({ stop: 'refused', stoppedAt: 'long', code: 'window_exceeded', totalMicros: 20 });
    expect(rows()[1]).toMatchObject({ id: 'long', status: 'refused', code: 'window_exceeded', countedMicros: 0 });
    expect(provider.seen).toHaveLength(1);
  });

  it('after three failed calls in a row', async () => {
    await startProvider(fails);
    const report = await run(list(5));

    expect(report).toMatchObject({ stop: 'failures', stoppedAt: 'r3', code: 'upstream_error', sent: 3 });
    expect(provider.seen).toHaveLength(6);
  });

  it('not for failures that a success separates', async () => {
    const good = answer(billed(0.00002));
    await startProvider(fails, fails, fails, fails, good, fails, fails, good);

    expect(await run(list(5))).toMatchObject({ stop: 'complete', sent: 5, failed: 3 });
  });

  it('when a row cost more than its worst case, which still counts', async () => {
    await startProvider(answer(billed(dollars(WORST + 1))));
    const report = await run(list(2));

    expect(report).toMatchObject({ stop: 'over_worst_case', stoppedAt: 'r1', measuredMicros: WORST + 1 });
    expect(provider.seen).toHaveLength(1);
  });

  it('never for a row at its worst case', async () => {
    await startProvider(answer(billed(dollars(WORST))));

    expect(await run(list(2))).toMatchObject({ stop: 'complete' });
  });
});

describe('the request list', () => {
  it.each([
    ['an empty list', [], 'list with entries'],
    ['no id', [request('')], 'Request 1 needs an id'],
    ['a repeated id', [request('a'), request('a')], 'Request a appears twice'],
    ['an unknown prompt type', [request('a', { promptType: 'nope' })], 'unknown prompt type'],
    ['no arm', [request('a', { arm: '' })], 'needs an arm'],
    ['a wait below zero', [request('a', { waitMs: -1 })], 'waitMs'],
    ['a stream that is not a boolean', [request('a', { body: body({ stream: 'false' }) })], 'stream'],
    ['a body without max_tokens', [request('a'), request('b', { body: { messages: body().messages } })], 'Request b has a body']
  ])('refuses %s before any call', async (_what, requests, message) => {
    await startProvider(answer(billed(0.00002)));

    await expect(run(requests)).rejects.toThrow(message);
    expect(provider.seen).toHaveLength(0);
  });
});

describe('the paid run\'s environment', () => {
  const env = { HOSTED_AI_UPSTREAM_URL: 'https://provider.example/v1/chat/completions', HOSTED_AI_TEST_API_KEY: TEST_KEY };

  it('reads the testing key', () => {
    expect(readPaidEnv({ ...env, HOSTED_AI_API_KEY: 'other' })).toEqual({ upstreamUrl: env.HOSTED_AI_UPSTREAM_URL, apiKey: TEST_KEY });
  });

  it.each(['HOSTED_AI_UPSTREAM_URL', 'HOSTED_AI_TEST_API_KEY'])('refuses without %s', (key) => {
    expect(() => readPaidEnv({ ...env, [key]: '' })).toThrow(key);
  });

  it.each(['https://api.formamorph.ai/x', 'https://API.Formamorph.AI./x', 'https://formamorph.ai'])('refuses the production API at %s', (url) => {
    expect(() => readPaidEnv({ ...env, HOSTED_AI_UPSTREAM_URL: url })).toThrow('production API');
  });

  it('refuses the production key, and does not print it', () => {
    let message;
    try {
      readPaidEnv({ ...env, HOSTED_AI_TEST_API_KEY: `${TEST_KEY} `, HOSTED_AI_API_KEY: ` ${TEST_KEY}` });
    } catch (error) {
      message = error.message;
    }
    expect(message).toContain('production key');
    expect(message).not.toContain(TEST_KEY);
  });

  it('refuses a production key that another place holds', () => {
    expect(() => readPaidEnv(env, [undefined, 'other', TEST_KEY])).toThrow('production key');
  });

  it('refuses a malformed upstream URL', () => {
    expect(() => readPaidEnv({ ...env, HOSTED_AI_UPSTREAM_URL: 'provider' })).toThrow('not a URL');
  });
});

describe('the ledger file', () => {
  it('refuses a missing one, and a second start', () => {
    const file = path.join(dir, 'ledger.db');

    expect(() => openLedger(path.join(dir, 'none.db'))).toThrow('No ledger');
    expect(fs.existsSync(path.join(dir, 'none.db'))).toBe(false);
    expect(() => openLedger(file, { create: true })).toThrow('already exists');
  });

  it('refuses a second run while one holds it', () => {
    expect(() => openLedger(path.join(dir, 'ledger.db'))).toThrow('Another run holds');
  });

  it('refuses a file that is not a ledger', () => {
    const text = path.join(dir, 'text.db');
    fs.writeFileSync(text, 'not a database, only some text that is here');
    const other = path.join(dir, 'other.db');
    const otherDb = new Database(other);
    otherDb.exec('CREATE TABLE calls (id INTEGER)');
    otherDb.close();
    fs.writeFileSync(path.join(dir, 'empty.db'), '');

    for (const file of [text, other, path.join(dir, 'empty.db')]) expect(() => openLedger(file)).toThrow('cannot be read');
  });

  it('settles an entry once, in whole micro-dollars', () => {
    const entry = ledger.reserve('a', 10);

    expect(() => ledger.settle(entry, counts({ computed: NaN }))).toThrow('whole micro-dollars');
    expect(() => ledger.reserve('b', -1)).toThrow('whole micro-dollars');
    ledger.settle(entry, { billed: 3, computed: 4, http_error: 5, worst_case: 6 });
    expect(() => ledger.settle(entry, counts())).toThrow('already settled');
    expect(ledger.totals()).toEqual({
      measuredMicros: 3, computedMicros: 4, httpErrorMicros: 5, worstCaseMicros: 6, openMicros: 0, totalMicros: 18
    });
  });

  it('is the main checkout\'s, also from a worktree', () => {
    const main = path.join(dir, 'main');
    const tree = path.join(dir, 'tree');
    const gitDir = path.join(main, '.git', 'worktrees', 'tree');
    fs.mkdirSync(gitDir, { recursive: true });
    fs.mkdirSync(tree);
    fs.writeFileSync(path.join(gitDir, 'commondir'), '../..\n');
    fs.writeFileSync(path.join(tree, '.git'), `gitdir: ${gitDir}\n`);

    const file = path.join(main, '.scratch', 'hosted-spend-ledger.db');
    expect(defaultLedgerFile(main)).toBe(file);
    expect(defaultLedgerFile(tree)).toBe(file);
    expect(() => defaultLedgerFile(path.join(dir, 'nowhere'))).toThrow('No git checkout');
  });
});

describe('the command', () => {
  // A stand-in env, so the run never reads a real key. Each case is refused before any ledger opens.
  const command = (...args) => spawnSync(process.execPath, [path.join(__dirname, '../src/utils/runHostedLive.js'), ...args], {
    encoding: 'utf8',
    env: { ...process.env, HOSTED_AI_UPSTREAM_URL: 'https://api.formamorph.ai/x', HOSTED_AI_TEST_API_KEY: TEST_KEY, HOSTED_AI_API_KEY: 'other' }
  });

  it.each([
    [['--cap', '1'], '--cap does not go without --requests'],
    [['--new-ledger'], '--new-ledger does not go without --requests'],
    [['--requests', 'r.json'], '--requests needs --out'],
    [['--requests', 'r.json', '--new-ledger', '--out', 'o.jsonl', '--serve', '0'], '--serve does not go with --requests'],
    [['--requests', 'r.json', '--out', 'o.jsonl', '--cap', 'x'], '--cap needs a dollar amount'],
    [['--requests', 'r.json', '--out', 'o.jsonl'], 'production API']
  ])('refuses %j', (args, message) => {
    const { status, stdout, stderr } = command(...args);

    expect(status).toBe(1);
    expect(stderr).toContain(message);
    expect(stdout + stderr).not.toContain(TEST_KEY);
  });
});
