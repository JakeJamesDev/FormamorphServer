import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { ProviderNetworkError } = require('../src/utils/hostedUpstream');
const { entitlement } = require('../src/utils/hostedState');

/**
 * A Call with no socket: a scripted provider adapter, a recording reply, and the Call's facts.
 *
 * A script answers one send: `(signal, body) => {status, chunks}`. Chunks are raw bytes, as the real adapter gives them.
 */

const encoder = new TextEncoder();

async function* bytes(pieces) {
  for (const piece of pieces) yield encoder.encode(piece);
}

/** Rejects with the signal's reason once it aborts, as a real fetch does. Always handled, so a race may drop it. */
const untilAborted = (signal) => {
  const gone = new Promise((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  gone.catch(() => {});
  return gone;
};

/** A 200 that sends each piece as one chunk, then ends. */
export const stream = (...pieces) => () => ({ status: 200, chunks: bytes(pieces) });

/** A 200 whole reply with the payload as JSON. */
export const whole = (payload) => stream(JSON.stringify(payload));

/** A non-success status. The real adapter has already canceled its body. */
export const refused = (status) => () => ({ status, chunks: null });

/** A 200 that sends the pieces, then stays silent until the signal aborts. */
export const stall = (...pieces) => (signal) => ({
  status: 200,
  chunks: (async function* stalled() {
    yield* bytes(pieces);
    await untilAborted(signal);
  })()
});

/** No status at all until the signal aborts. */
export const silent = () => (signal) => untilAborted(signal);

/** A 200 that sends the pieces, then drops the body mid-read. */
export const drop = (...pieces) => () => ({
  status: 200,
  chunks: (async function* dropped() {
    yield* bytes(pieces);
    throw new ProviderNetworkError(new TypeError('terminated'));
  })()
});

/** A provider that cannot be reached. */
export const unreachable = () => () => {
  throw new ProviderNetworkError(new TypeError('fetch failed'));
};

/** A 200 stream the test feeds by hand with `push` and `end`. `started` is true once a send reached it. */
export const held = (...first) => {
  const queue = [...first];
  let ended = false;
  let wake = () => {};
  const up = {
    started: false,
    push: (...pieces) => {
      queue.push(...pieces);
      wake();
    },
    end: (...pieces) => {
      queue.push(...pieces);
      ended = true;
      wake();
    },
    script: (signal) => {
      up.started = true;
      const gone = untilAborted(signal);
      return {
        status: 200,
        chunks: (async function* fed() {
          for (;;) {
            while (queue.length) yield encoder.encode(queue.shift());
            if (ended) return;
            await Promise.race([new Promise((resolve) => { wake = resolve; }), gone]);
          }
        })()
      };
    }
  };
  return up;
};

/**
 * A provider adapter that answers each send with the next script. The last script answers any more sends.
 *
 * `sends` holds each send's body, as the provider would parse it, and `aborted`: whether its signal fired
 * before the script finished.
 */
export const scriptedProvider = (...scripts) => {
  const sends = [];
  const provider = async (body, signal) => {
    const sent = { body: JSON.parse(JSON.stringify(body)), aborted: false };
    let finished = false;
    signal.addEventListener('abort', () => { if (!finished) sent.aborted = true; }, { once: true });
    sends.push(sent);
    const script = scripts[Math.min(sends.length, scripts.length) - 1];

    let answer;
    try {
      answer = await script(signal, sent.body);
    } catch (error) {
      finished = true;
      throw error;
    }
    if (!answer.chunks) {
      finished = true;
      return answer;
    }
    return {
      status: answer.status,
      chunks: (async function* tracked() {
        try {
          yield* answer.chunks;
        } catch (error) {
          finished = true;
          throw error;
        }
        finished = true;
      })()
    };
  };
  provider.sends = sends;
  return provider;
};

/**
 * A reply that records the *admitted* turn ids and every *write*. After `fill()`, each write returns a pending
 * promise, as a full socket does; the function `fill` returns drains it.
 */
export const recordingReply = () => {
  let full = null;
  const reply = {
    admitted: [],
    writes: [],
    get text() {
      return reply.writes.join('');
    },
    fill: () => {
      let drain;
      const promise = new Promise((resolve) => { drain = resolve; });
      full = promise;
      return () => {
        full = null;
        drain();
      };
    },
    callbacks: {
      admitted: (turnId) => { reply.admitted.push(turnId); },
      write: (text) => {
        reply.writes.push(text);
        return full ?? undefined;
      }
    }
  };
  return reply;
};

/** The Call's facts for an entitled account, as the entitlement middleware and the controller build them. */
export const callFacts = (user, body, extra = {}) => {
  const owned = entitlement(user.id);
  return {
    userId: user.id,
    subject: owned.subject,
    tier: owned.tier,
    turnId: null,
    promptType: null,
    clientVersion: null,
    body,
    signal: new AbortController().signal,
    ...extra
  };
};
