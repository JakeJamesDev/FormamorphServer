import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'module';
import { scriptedProvider, stream, whole, refused, stall, silent, held } from './hostedCallFakes.js';
import {
  event, delta, TEXT, ROLE, USAGE, DONE, FINISH, SSE, replies, configure, supporter, chat, streamed, STREAMED, BROKEN, ABORTED,
  UPSTREAM_ERROR, call, run, withoutUsage, records, lastRow, fullRows, until, useCallSuite
} from './hostedCallSuite.js';

const require = createRequire(import.meta.url);
const { buildUsageReport } = require('../src/utils/hostedUsageReport');

/**
 * Settlement on the Call module's interface: the row's status, cost, diagnostics, idle limit and admission fields.
 */

useCallSuite();

describe('diagnostics', () => {
  it('records the wait for the first token apart from the longest gap after it', async () => {
    // A frozen clock, moved before each frame, and each frame sent after the one before was written.
    // `vi.waitFor` would move the faked clock, so this polls on real ticks.
    const settled = async (check) => {
      while (!check()) await new Promise((resolve) => { setImmediate(resolve); });
    };
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now();
    const up = held(ROLE);
    const { outcome, reply } = call(supporter(), streamed(), scriptedProvider(up.script));
    await settled(() => up.started);

    const at = async (ms, piece, expected) => {
      vi.setSystemTime(start + ms);
      up.push(piece);
      await settled(() => reply.text === expected);
    };
    await at(400, TEXT, ROLE + TEXT);
    await at(500, TEXT, ROLE + TEXT + TEXT);
    vi.setSystemTime(start + 520);
    up.end(FINISH('stop') + USAGE + DONE);

    expect(await outcome).toEqual(STREAMED);
    expect(records()).toEqual([{ status: 'ok', stopped: 0, first: 400, gap: 100, finish: 'stop', failure: null }]);
  });

  it('reads the finish reason of a reply cut at the token limit', async () => {
    await run(supporter(), streamed(), scriptedProvider(stream(ROLE, TEXT, FINISH('length'), USAGE, DONE)));

    expect(records()[0].finish).toBe('length');
  });

  it('keeps provider free text off the row', async () => {
    await run(supporter(), streamed(), scriptedProvider(stream(ROLE, TEXT, FINISH('Blocked: the player said hello'), USAGE, DONE)));

    expect(records()[0].finish).toBeNull();
  });

  it('records a whole reply with a finish reason and no stream timing', async () => {
    const provider = scriptedProvider(whole({ id: 'c2', choices: [{ message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }] }));

    const { outcome } = await run(supporter(), chat(), provider);

    expect(outcome.kind).toBe('whole');
    expect(records()[0]).toMatchObject({ status: 'ok', first: null, gap: null, finish: 'stop', failure: null });
  });

  it('names the status of a refused whole reply', async () => {
    const { outcome } = await run(supporter(), chat(), scriptedProvider(refused(500)));

    expect(outcome).toEqual(UPSTREAM_ERROR);
    expect(records()).toEqual([expect.objectContaining({ status: 'error', failure: 'status_500' })]);
  });

  it('names a stream that ends with nothing to forward', async () => {
    await run(supporter(), streamed(), scriptedProvider(stream(ROLE), replies()));

    const [empty] = records();
    expect(empty).toMatchObject({ failure: 'empty', first: null, gap: null });
  });
});

describe('the idle limit', () => {
  it('aborts a provider that is silent past the idle limit, mid-stream and before any reply', async () => {
    vi.useFakeTimers();
    configure(null, { idleLimitSeconds: 1 });
    const user = supporter();
    const midStream = scriptedProvider(stall(SSE[0]));
    const beforeReply = scriptedProvider(silent());

    const streamedCall = call(user, chat({ stream: true }), midStream);
    const wholeCall = call(user, chat(), beforeReply);
    await vi.advanceTimersByTimeAsync(1000);

    expect(await streamedCall.outcome).toEqual(BROKEN);
    expect(streamedCall.reply.writes).toEqual([SSE[0]]);
    expect(await wholeCall.outcome).toEqual(UPSTREAM_ERROR);
    expect(wholeCall.reply.writes).toEqual([]);
    expect([...midStream.sends, ...beforeReply.sends].map((sent) => sent.aborted)).toEqual([true, true]);
  });

  it('lets a slow provider finish while each gap stays under the idle limit', async () => {
    vi.useFakeTimers();
    configure(null, { idleLimitSeconds: 1 });
    const up = held();

    const { outcome, reply } = call(supporter(), chat({ stream: true }), scriptedProvider(up.script));
    for (const piece of SSE.slice(0, -1)) {
      await vi.advanceTimersByTimeAsync(400);
      up.push(piece);
    }
    await vi.advanceTimersByTimeAsync(400);
    up.end(SSE[3]);

    expect(await outcome).toEqual(STREAMED);
    expect(withoutUsage(reply.text)).toBe(SSE.join(''));
  });
});

describe('the settled cost', () => {
  // Here one prompt token costs 1 micro-dollar, one cached token 1 and one output token 3.
  const CACHED = [{ id: 'main', model: 'vendor/model-a', prices: { prompt: 1, completion: 3, cached: 1 } }];
  const meter = ({ models = CACHED, ...overrides } = {}) => configure(null, {
    models, tiers: { supporter: { window: 2000, budget: 0.01 } }, tokenMargin: 50, turnCallCap: 4, ...overrides
  });

  it('takes the cost from the usage block when it reports one', async () => {
    meter();
    const provider = scriptedProvider(stream(delta('Hi'), event({ choices: [], usage: { prompt_tokens: 40, completion_tokens: 7, cost: 0.0001234 } }), DONE));

    await run(supporter(), streamed(), provider);

    expect(lastRow()).toMatchObject({
      status: 'ok', cost_source: 'upstream', cost_micros: 123, prompt_tokens: 40, cached_tokens: 0, output_tokens: 7
    });
    expect(lastRow().duration_ms).toBeGreaterThanOrEqual(0);
  });

  it('takes the cost from a usage block that reports a cost and no token counts', async () => {
    meter();

    await run(supporter(), streamed(), scriptedProvider(stream(event({ choices: [], usage: { cost: 0.00005 } }), DONE)));

    expect(lastRow()).toMatchObject({ cost_source: 'upstream', cost_micros: 50 });
  });

  it('computes the cost from token counts and prices when the block has none', async () => {
    meter({ models: [{ id: 'main', model: 'vendor/model-a', prices: { prompt: 4, completion: 3, cached: 1 } }] });
    const provider = scriptedProvider(whole({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 6 } } }));

    await run(supporter(), chat(), provider);

    // 4 uncached at 4, 6 cached at 1, 5 output at 3.
    expect(lastRow()).toMatchObject({ status: 'ok', cost_source: 'computed', cost_micros: 37, prompt_tokens: 10, cached_tokens: 6 });
  });

  it('prices cached tokens as prompt tokens when the model has no cached price', async () => {
    meter({ models: [{ id: 'main', model: 'vendor/model-a', prices: { prompt: 4, completion: 3 } }] });
    const provider = scriptedProvider(whole({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 6 } } }));

    await run(supporter(), chat(), provider);

    expect(lastRow().cost_micros).toBe(10 * 4 + 5 * 3);
  });

  it('estimates a reply with no usage block from the prompt estimate and the text streamed', async () => {
    meter();

    await run(supporter(), streamed(), scriptedProvider(stream(delta('Hello there!'), DONE)));
    const row = lastRow();

    // 12 characters at 4 a token is 3 output tokens.
    expect(row).toMatchObject({ status: 'ok', cost_source: 'estimated', prompt_tokens: null, output_tokens: null });
    expect(row.cost_micros).toBe(row.estimated_prompt_tokens + 3 * 3);
  });

  it('counts streamed tool-call arguments and reasoning into the output estimate', async () => {
    meter();
    const toolDelta = event({ choices: [{ delta: { reasoning: 'Hmm.', tool_calls: [{ index: 0, function: { arguments: '{"d":20}' } }] } }] });

    await run(supporter(), streamed(), scriptedProvider(stream(toolDelta, DONE)));

    // 4 + 8 characters is 3 output tokens.
    expect(lastRow().cost_micros).toBe(lastRow().estimated_prompt_tokens + 3 * 3);
  });

  it('estimates a whole reply with no usage block from its message', async () => {
    meter();

    await run(supporter(), chat(), scriptedProvider(whole({ choices: [{ message: { role: 'assistant', content: 'Hello there!' } }] })));

    expect(lastRow().cost_micros).toBe(lastRow().estimated_prompt_tokens + 3 * 3);
  });

  it('estimates a Call the client left from what had streamed', async () => {
    meter();
    const client = new AbortController();
    const up = held(delta('Hello'));

    const { outcome, reply } = call(supporter(), streamed(), scriptedProvider(up.script), { signal: client.signal });
    await until(() => expect(reply.writes).toHaveLength(1));
    client.abort();

    expect(await outcome).toEqual(ABORTED);
    // 5 characters is 2 output tokens.
    expect(lastRow()).toMatchObject({ status: 'aborted', cost_source: 'estimated', cost_micros: lastRow().estimated_prompt_tokens + 2 * 3 });
  });

  it('estimates a provider failure with nothing streamed at the prompt alone', async () => {
    meter();

    const { outcome } = await run(supporter(), chat(), scriptedProvider(refused(500)));

    expect(outcome).toEqual(UPSTREAM_ERROR);
    expect(lastRow()).toMatchObject({ status: 'error', cost_source: 'estimated', cost_micros: lastRow().estimated_prompt_tokens });
  });

  it('estimates a Call aborted at the idle limit from what had streamed', async () => {
    vi.useFakeTimers();
    meter({ idleLimitSeconds: 1 });

    const { outcome } = call(supporter(), streamed(), scriptedProvider(stall(delta('Hello there!'))));
    await vi.advanceTimersByTimeAsync(1000);

    expect(await outcome).toEqual(BROKEN);
    expect(lastRow()).toMatchObject({ status: 'error', cost_source: 'estimated', cost_micros: lastRow().estimated_prompt_tokens + 3 * 3 });
  });

  it('records the provider prompt count next to the estimate', async () => {
    meter();

    await run(supporter(), streamed(), scriptedProvider(stream(event({ choices: [], usage: { prompt_tokens: 9, completion_tokens: 1 } }), DONE)));

    expect(lastRow().prompt_tokens).toBe(9);
    expect(lastRow().estimated_prompt_tokens).toBeGreaterThan(0);
  });
});

describe('usage row admission fields', () => {
  const CAP = 1000;
  const usage = { prompt_tokens: 10, completion_tokens: 5, cost: 0.00002 };
  const admissionSettings = () => configure(null, {
    models: [{ id: 'main', model: 'vendor/model-a', prices: { prompt: 1, completion: 3, cached: 1 } }],
    maxTokensCap: CAP,
    tiers: { supporter: { window: 2000, budget: 1 } },
    tokenMargin: 50,
    turnCallCap: 4
  });
  const answeredProvider = () => scriptedProvider(whole({ choices: [{ message: { role: 'assistant', content: 'Hi' } }], usage }));
  const empty = () => stream(DONE);
  const streamReply = () => stream(event({ choices: [{ delta: { content: 'Hello' } }] }), event({ choices: [], usage }), DONE);

  it('keeps the capped max_tokens and the Reservation admission held, after the row settles', async () => {
    admissionSettings();

    const { outcome } = await run(supporter(), chat({ max_tokens: 5000 }), answeredProvider(), { clientVersion: '2.18.0' });

    expect(outcome.kind).toBe('whole');
    const [row] = fullRows();
    expect(row).toMatchObject({ status: 'ok', cost_source: 'upstream', cost_micros: 20, max_tokens: CAP });
    // The worst case: every estimated prompt token at the prompt price, every capped output token at the completion price.
    expect(row.reserve_micros).toBe(row.estimated_prompt_tokens * 1 + CAP * 3);

    const { reservations } = buildUsageReport(7, new Date());
    expect(reservations.overall).toEqual({ calls: 1, reserveMicros: row.reserve_micros, costMicros: 20, ratio: 20 / row.reserve_micros });
    expect(reservations.promptTypes).toEqual([{ promptType: null, ...reservations.overall }]);
  });

  it('gives a second Attempt the capped max_tokens and client version, and its own Reservation', async () => {
    admissionSettings();

    const { outcome } = await run(supporter(), streamed({ max_tokens: 5000 }), scriptedProvider(empty(), streamReply()), { clientVersion: '2.18.0' });

    expect(outcome).toEqual(STREAMED);
    const [first, retry] = fullRows();
    expect(first).toMatchObject({ retry: 0, stopped: 1, status: 'error' });
    expect(retry).toMatchObject({ retry: 1, status: 'ok', max_tokens: CAP, client_version: '2.18.0', reserve_micros: first.reserve_micros });
    expect(first).toMatchObject({ max_tokens: CAP, client_version: '2.18.0' });

    const { reservations, clients } = buildUsageReport(7, new Date());
    // The stopped Attempt is left out of the Reservation sums; the second Attempt is in.
    expect(reservations.overall).toMatchObject({ calls: 1, reserveMicros: retry.reserve_micros, costMicros: 20 });
    // Both rows count as calls under the build, the second Attempt included.
    expect(clients).toEqual([expect.objectContaining({ clientVersion: '2.18.0', calls: 2, turns: 1 })]);
  });
});
