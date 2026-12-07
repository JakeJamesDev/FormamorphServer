const HostedUsage = require('../models/HostedUsage');
const { MICROS_PER_DOLLAR, userSecret, isPlainObject } = require('../config/hostedAi');
const { ProviderNetworkError } = require('./hostedUpstream');
const { activeConfig, promptChars } = require('./hostedConfig');
const { HostedRequestError, anonymousUser, buildUpstreamBody } = require('./hostedRequest');
const { estimateTokens, worstCase, turnGrace, admitCall, admitRetry, settlement, generatedChars } = require('./hostedMeter');
const { usageOf } = require('./hostedState');
const { checkPause } = require('./hostedPause');
const { acquireSlot, takeMinute } = require('./hostedLimits');

/**
 * One Formamorph AI Call, from admission to settlement.
 *
 * Nothing here logs player text: request and reply bodies hold it, and an error object can carry either.
 */

/** Parsed JSON text, or undefined. */
const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const isError = (parsed) => isPlainObject(parsed) && parsed.error !== undefined;

/** One SSE event's data, parsed, or undefined. */
const eventData = (event) => parseJson(event
  .split(/\r\n|\r|\n/)
  .filter((line) => line.startsWith('data:'))
  .map((line) => line.slice(line.startsWith('data: ') ? 6 : 5))
  .join('\n'));

const EVENT_END = /\r\n\r\n|\n\n|\r\r/;

/** Whether one SSE event is the stream's `[DONE]` marker. */
const isDone = (event) => event
  .split(/\r\n|\r|\n/)
  .some((line) => line.startsWith('data:') && line.slice(5).trim() === '[DONE]');

/** Whether a model entry asks for no thinking. With no field the provider decides, which counts as on. */
const thinkingOff = (entry) => entry.reasoning?.enabled === false || entry.reasoning?.effort === 'none';

/** The delta or message of each choice in one parsed reply. */
const replyParts = (payload) => (isPlainObject(payload) && Array.isArray(payload.choices)
  ? payload.choices.map((choice) => [choice?.delta, choice?.message].find(isPlainObject)).filter(Boolean)
  : []);

const isText = (value) => typeof value === 'string' && value.length > 0;

const hasReply = (payload) => replyParts(payload)
  .some((part) => isText(part.content) || (Array.isArray(part.tool_calls) && part.tool_calls.length > 0));

const hasThinking = (payload) => replyParts(payload)
  .some((part) => isText(part.reasoning) || isText(part.reasoning_content));

/** The usage state as a client reads it, or null when it cannot be computed. */
const usageSnapshot = (subject, config) => {
  try {
    const { percentUsed, turnsLeft, resetAt } = usageOf(subject, config, new Date());
    return { percentUsed, turnsLeft, resetAt };
  } catch (error) {
    console.error('Hosted usage state failed:', error);
    return null;
  }
};

/** An Attempt that failed for a known cause. `failure` is what the usage row records. */
class AttemptFailure extends Error {
  constructor(failure) {
    super(failure);
    this.failure = failure;
  }
}

/** Thrown when the upstream refuses a Call or sends an error inside a 200 reply. */
class UpstreamErrorReply extends AttemptFailure {}

/** Thrown when a reply shows thinking on a model with thinking off, or a stream ends with nothing to forward. */
class AttemptStopped extends AttemptFailure {}

/** The first usable finish reason in one parsed reply. The pattern keeps upstream free text off the row. */
const finishReasonOf = (payload) => {
  if (!isPlainObject(payload) || !Array.isArray(payload.choices)) return null;
  const reason = payload.choices.map((choice) => choice?.finish_reason)
    .find((value) => typeof value === 'string' && /^[a-z_]{1,32}$/.test(value));
  return reason ?? null;
};

/** The usage row's cause for a failed Attempt, from fixed values only. */
const failureOf = (error, idleFired) => {
  if (idleFired) return 'idle_limit';
  if (error instanceof AttemptFailure) return error.failure;
  if (error instanceof ProviderNetworkError) return 'network';
  return 'other';
};

/** One Attempt's state. A second Attempt gets a new one. */
const newAttempt = (rowId, started) => ({
  rowId,
  started,
  controller: new AbortController(),
  idleTimer: null,
  idleFired: false,
  settled: false,
  usage: null,
  outputChars: 0,
  firstTokenMs: null,
  maxGapMs: null,
  lastTokenAt: null,
  finishReason: null,
  failure: null
});

/** Abort the Attempt when the provider stays silent past the idle limit. */
const armIdle = (attempt, idleMs) => {
  clearTimeout(attempt.idleTimer);
  attempt.idleTimer = setTimeout(() => {
    attempt.idleFired = true;
    attempt.controller.abort();
  }, idleMs);
};

// Every parsed reply payload passes here, so usage and the output estimate see the same bytes.
const observe = (attempt, payload) => {
  if (isPlainObject(payload) && payload.usage !== undefined) attempt.usage = payload.usage;
  attempt.outputChars += generatedChars(payload);
  attempt.finishReason = finishReasonOf(payload) ?? attempt.finishReason;
};

// Stream frames only: a whole reply has one arrival, which `duration_ms` already holds.
const markToken = (attempt, payload) => {
  if (generatedChars(payload) === 0) return;
  const now = Date.now();
  if (attempt.firstTokenMs === null) {
    attempt.firstTokenMs = now - attempt.started.getTime();
    attempt.maxGapMs = 0;
  } else {
    attempt.maxGapMs = Math.max(attempt.maxGapMs, now - attempt.lastTokenAt);
  }
  attempt.lastTokenAt = now;
};

/**
 * Settle the Attempt's row once, then check the ceiling against the settled cost. A failed write leaves the row
 * open for the hourly sweep, at its reservation.
 */
const settleAttempt = (attempt, meter, status, stopped = false) => {
  if (attempt.settled) return;
  attempt.settled = true;
  try {
    HostedUsage.settle(attempt.rowId, {
      status,
      stopped: stopped ? 1 : 0,
      durationMs: Date.now() - attempt.started.getTime(),
      firstTokenMs: attempt.firstTokenMs,
      maxGapMs: attempt.maxGapMs,
      finishReason: attempt.finishReason,
      failure: status === 'error' ? attempt.failure : null,
      ...settlement({
        usage: attempt.usage,
        outputChars: attempt.outputChars,
        estimatedPromptTokens: meter.estimatedPromptTokens,
        ratio: meter.ratio,
        prices: meter.prices
      })
    });
  } catch (error) {
    // A database error carries no player text.
    console.error('Hosted usage settle failed:', error);
  }
  try {
    checkPause(new Date(), meter.ceilingMicros);
  } catch (error) {
    console.error('Hosted pause check failed:', error);
  }
};

const refusal = (code, extra = {}) => ({ kind: 'refusal', code, extra });
const wholeReply = (body, usage) => ({ kind: 'whole', body, usage });
const STREAMED = Object.freeze({ kind: 'streamed' });
const BROKEN = Object.freeze({ kind: 'broken' });
const ABORTED = Object.freeze({ kind: 'aborted' });

/**
 * Run one Call: admission, Reservation, the Attempts, settlement and slot release. Never rejects.
 *
 * A stream holds its frames until one has reply text or a tool call, or thinking on a model with thinking on.
 * A streamed first Attempt that fails before any write gets a second Attempt. A whole one gets it only for a
 * thinking stop. The parallel slot, the per-minute count and the turn-cap slot cover both Attempts.
 *
 * @param {Object} facts - `userId`, `subject`, `tier`, `turnId` or null, `promptType`, `clientVersion`, the client's
 *   request `body`, and a `signal` that fires when the client leaves
 * @param {{admitted: function(string): void, write: function(string): (Promise<void>|undefined)}} reply - `admitted`
 *   gets the turn id once, before any write. `write` returns a promise while the socket is full.
 * @param {function(object, AbortSignal): Promise<{status: number, chunks: AsyncIterable<Uint8Array>|null}>} provider
 * @returns {Promise<{kind: 'refusal', code: string, extra: object}|{kind: 'whole', body: Buffer, usage: Object|null}
 *   |{kind: 'streamed'}|{kind: 'broken'}|{kind: 'aborted'}>} Resolves after the row is settled and the slot released
 */
const runCall = async (facts, reply, provider) => {
  let attempt = null;
  let meter = null;
  let release = null;
  let clientGone = false;
  let wrote = false;
  let finished = false;

  const onLeave = () => {
    clientGone = true;
    attempt?.controller.abort();
  };
  facts.signal.addEventListener('abort', onLeave);

  // Once the client leaves, nothing more is written.
  const write = (text) => {
    if (clientGone) return undefined;
    wrote = true;
    return reply.write(text);
  };

  try {
    const { turnId } = facts;
    const config = activeConfig(facts.tier, turnId ? HostedUsage.turnModel(facts.subject, turnId) : null);
    if (!config) return refusal('service_paused');

    const started = new Date();
    // Before the rate limits, so a paused Call spends no slot and answers as paused.
    if (checkPause(started, config.ceilingMicros)) return refusal('service_paused');
    release = acquireSlot(facts.userId, config.parallelLimit);
    if (!release) return refusal('rate_limited');
    if (!takeMinute(facts.userId, config.perMinuteLimit, started.getTime())) return refusal('rate_limited');

    let body;
    try {
      body = buildUpstreamBody(facts.body, { ...config, user: anonymousUser(facts.subject, userSecret()) });
    } catch (error) {
      return refusal(error instanceof HostedRequestError ? error.code : 'invalid_request');
    }

    const prices = config.entry.prices;
    const estimatedPromptTokens = estimateTokens(promptChars(body), config.ratio);
    const call = {
      subject: facts.subject,
      userId: facts.userId,
      tier: facts.tier,
      model: config.entry.id,
      promptType: facts.promptType,
      clientVersion: facts.clientVersion,
      turnLimitMs: config.turnLimitMs,
      ceilingMicros: config.ceilingMicros,
      estimatedPromptTokens,
      maxTokens: body.max_tokens,
      reserveMicros: worstCase(estimatedPromptTokens, body.max_tokens, prices)
    };
    const admitted = admitCall({
      ...call,
      turnId,
      now: started,
      turnCallCap: config.turnCallCap,
      budgetMicros: Math.round(config.limits.budget * MICROS_PER_DOLLAR),
      graceMicros: turnGrace(config, prices),
      window: config.limits.window,
      margin: config.margin,
      ratio: config.ratio
    });
    if (admitted.refusal) return refusal(admitted.refusal, admitted.extra);
    meter = { estimatedPromptTokens, ratio: config.ratio, prices, ceilingMicros: config.ceilingMicros };
    attempt = newAttempt(admitted.rowId, started);
    reply.admitted(admitted.turnId);

    const noThinking = thinkingOff(config.entry);

    const forwardWhole = async (current, chunks) => {
      const buffers = [];
      for await (const chunk of chunks) {
        armIdle(current, config.idleMs);
        buffers.push(Buffer.from(chunk));
      }
      const raw = Buffer.concat(buffers);
      const parsed = parseJson(raw.toString('utf8'));
      if (isError(parsed)) throw new UpstreamErrorReply('upstream_reply');
      observe(current, parsed);
      if (noThinking && hasThinking(parsed) && !hasReply(parsed)) throw new AttemptStopped('thinking');
      finished = true;
      settleAttempt(current, meter, 'ok');
      return wholeReply(raw, usageSnapshot(facts.subject, config));
    };

    const forwardStream = async (current, chunks) => {
      // Whole events only, so an error event split across chunks is still caught before any of it is sent.
      const decoder = new TextDecoder();
      let pending = '';
      // Held back and sent last: clients stop reading at `[DONE]`, so the usage event has to precede it.
      let doneEvent = '';
      let holding = true;
      let unsent = '';
      const readFrame = (payload) => {
        if (isError(payload)) throw new UpstreamErrorReply('upstream_reply');
        observe(current, payload);
        markToken(current, payload);
        if (!holding) return;
        const thinking = hasThinking(payload);
        if (hasReply(payload) || (thinking && !noThinking)) holding = false;
        else if (thinking) throw new AttemptStopped('thinking');
      };
      for await (const chunk of chunks) {
        pending += decoder.decode(chunk, { stream: true });
        let end;
        while ((end = EVENT_END.exec(pending))) {
          readFrame(eventData(pending.slice(0, end.index)));
          const whole = pending.slice(0, end.index + end[0].length);
          if (isDone(whole)) doneEvent = whole;
          else unsent += whole;
          pending = pending.slice(end.index + end[0].length);
        }
        if (!holding && unsent) {
          const draining = write(unsent);
          unsent = '';
          if (draining) {
            // A slow client is not upstream silence, so the idle clock stops while the buffer drains.
            clearTimeout(current.idleTimer);
            await draining;
            // The same holds for the longest gap.
            current.lastTokenAt = Date.now();
          }
        }
        armIdle(current, config.idleMs);
      }
      pending += decoder.decode();
      readFrame(eventData(pending));
      if (holding) throw new AttemptStopped('empty');
      if (isDone(pending)) {
        doneEvent = pending;
        pending = '';
      }
      finished = true;
      settleAttempt(current, meter, 'ok');
      // The tail is not awaited. An unterminated fragment goes before the usage event, so nothing follows [DONE].
      if (unsent || pending) write(unsent + pending);
      const state = usageSnapshot(facts.subject, config);
      if (state) write(`event: usage\ndata: ${JSON.stringify(state)}\n\n`);
      if (doneEvent) write(/[\r\n]$/.test(doneEvent) ? doneEvent : `${doneEvent}\n\n`);
      return STREAMED;
    };

    const send = async (current) => {
      armIdle(current, config.idleMs);
      const { status, chunks } = await provider(body, current.controller.signal);
      if (status < 200 || status > 299) throw new UpstreamErrorReply(`status_${status}`);

      return body.stream ? forwardStream(current, chunks) : forwardWhole(current, chunks);
    };

    let retried = false;
    for (;;) {
      try {
        return await send(attempt);
      } catch (error) {
        attempt.failure = failureOf(error, attempt.idleFired);
        if (clientGone || wrote || !(body.stream || retried || error instanceof AttemptStopped)) throw error;
      }
      clearTimeout(attempt.idleTimer);
      settleAttempt(attempt, meter, 'error', true);
      if (retried) return refusal('upstream_error');
      retried = true;
      const now = new Date();
      const rowId = admitRetry({ ...call, turnId: admitted.turnId, now });
      if (rowId === null) return refusal('upstream_error');
      attempt.controller.abort();
      attempt = newAttempt(rowId, now);
    }
  } catch {
    if (clientGone) return ABORTED;
    if (wrote) return BROKEN;
    return refusal('upstream_error');
  } finally {
    facts.signal.removeEventListener('abort', onLeave);
    if (attempt) {
      clearTimeout(attempt.idleTimer);
      attempt.controller.abort();
      settleAttempt(attempt, meter, finished ? 'ok' : (clientGone ? 'aborted' : 'error'));
    }
    if (release) release();
  }
};

module.exports = { runCall };
