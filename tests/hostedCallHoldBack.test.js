import { describe, it, expect } from 'vitest';
import { scriptedProvider, stream, whole } from './hostedCallFakes.js';
import {
  event, part, TEXT, ROLE, USAGE, DONE, ERROR_FRAME, SSE, configure, supporter, chat, streamed, STREAMED, BROKEN, UPSTREAM_ERROR,
  call, run, withoutUsage, useCallSuite
} from './hostedCallSuite.js';

/**
 * Hold-back on the Call module's interface: frames are held until one has reply text or a tool call, whole events
 * only, with the usage event placed before `[DONE]`.
 */

useCallSuite();

const TOOL = part({ tool_calls: [{ index: 0, function: { name: 'f', arguments: '{}' } }] });

describe('holding a stream', () => {
  it('writes nothing until the first frame with reply text, then every held frame in order', async () => {
    const encoder = new TextEncoder();
    let pulled;
    const consumed = new Promise((resolve) => { pulled = resolve; });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    // The module asks for the next chunk only once it has read the one before.
    const provider = scriptedProvider(() => ({
      status: 200,
      chunks: (async function* fed() {
        yield encoder.encode(ROLE);
        pulled();
        await gate;
        for (const piece of [TEXT, USAGE, DONE]) yield encoder.encode(piece);
      })()
    }));

    const { outcome, reply } = call(supporter(), streamed(), provider);
    await consumed;
    expect(reply.writes).toEqual([]);

    release();
    expect(await outcome).toEqual(STREAMED);
    expect(withoutUsage(reply.text)).toBe(ROLE + TEXT + USAGE + DONE);
    expect(provider.sends).toHaveLength(1);
  });

  it('ends the hold on a tool call', async () => {
    const provider = scriptedProvider(stream(ROLE, TOOL, DONE));

    const { outcome, reply } = await run(supporter(), streamed(), provider);

    expect(outcome).toEqual(STREAMED);
    expect(withoutUsage(reply.text)).toBe(ROLE + TOOL + DONE);
    expect(provider.sends).toHaveLength(1);
  });

  it('forwards a reply that arrives as an unterminated last fragment', async () => {
    const fragment = TEXT.trimEnd();
    const provider = scriptedProvider(stream(fragment));

    const { outcome, reply } = await run(supporter(), streamed(), provider);

    expect(outcome).toEqual(STREAMED);
    expect(reply.text.startsWith(fragment)).toBe(true);
    expect(provider.sends).toHaveLength(1);
  });

  it('passes events split across chunks through unchanged', async () => {
    const all = SSE.join('');
    const cuts = [7, 30, 61, 62, 100, all.length];
    const provider = scriptedProvider(stream(...cuts.map((cut, i) => all.slice(i ? cuts[i - 1] : 0, cut))));

    const { outcome, reply } = await run(supporter(), streamed(), provider);

    expect(outcome).toEqual(STREAMED);
    expect(withoutUsage(reply.text)).toBe(all);
  });

  it('replaces a provider error inside a 200 reply, streamed or not, split or whole', async () => {
    const user = supporter();

    const split = await run(user, streamed(), scriptedProvider(stream(SSE[0] + ERROR_FRAME.slice(0, 20), ERROR_FRAME.slice(20) + SSE[3])));
    const single = await run(user, chat(), scriptedProvider(whole({ error: { message: 'host-detail-xyz' } })));

    expect(split.outcome).toEqual(BROKEN);
    expect(split.reply.writes).toEqual([SSE[0]]);
    expect(single.outcome).toEqual(UPSTREAM_ERROR);
    expect(single.reply.writes).toEqual([]);
    expect(split.reply.text + single.reply.text).not.toContain('host-detail-xyz');
    // The controller answers both from the outcome alone.
    expect(JSON.stringify([split.outcome, single.outcome])).not.toContain('host-detail-xyz');
  });
});

describe('the usage state after a Call', () => {
  // 11 micro-dollars spent (5 prompt at 1, 2 output at 3) of a 50 micro-dollar budget.
  const USED = { prompt_tokens: 5, completion_tokens: 2 };
  const budgeted = () => configure(null, {
    models: [{ id: 'first', model: 'vendor/model-a', prices: { prompt: 1, completion: 3 } }],
    activeModel: 'first',
    tiers: { supporter: { window: 2000, budget: 0.00005, turnCost: 0.00001 } },
    tokenMargin: 50,
    turnCallCap: 4,
    warnThresholds: [75, 90],
    turnSample: { recent: 5, min: 3 }
  });
  const wholeReply = () => whole({ choices: [{ message: { content: 'Hi' } }], usage: USED });

  it('is written after the settle and before [DONE]', async () => {
    budgeted();
    const provider = scriptedProvider(stream(part({ content: 'Hello' }), event({ id: 'c1', choices: [], usage: USED }), DONE));

    const { outcome, reply } = await run(supporter(), streamed(), provider);

    expect(outcome).toEqual(STREAMED);
    const at = reply.text.indexOf('event: usage\ndata: ');
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(reply.text.indexOf('data: [DONE]'));
    expect(reply.text.trimEnd().endsWith('data: [DONE]')).toBe(true);
    const usage = JSON.parse(reply.text.slice(at).split('\n')[1].slice(6));
    // 11 of 50 is 22%; 39 left at the 10 fallback is 3 turns.
    expect(usage).toEqual({ percentUsed: 22, turnsLeft: 3, resetAt: expect.any(String) });
  });

  it('counts the Call it reports, on a whole reply', async () => {
    budgeted();
    const user = supporter();

    const first = await run(user, chat(), scriptedProvider(wholeReply()));
    const second = await run(user, chat(), scriptedProvider(wholeReply()), { turnId: first.reply.admitted[0] });

    expect(first.outcome.usage).toEqual({ percentUsed: 22, turnsLeft: 3, resetAt: expect.any(String) });
    expect(second.outcome.usage.percentUsed).toBe(44);
  });
});
