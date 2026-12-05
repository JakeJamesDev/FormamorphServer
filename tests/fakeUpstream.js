import http from 'http';
import { beforeAll, afterAll, onTestFinished } from 'vitest';

/**
 * A fake upstream on a real socket, for the tests that drive the proxy or a run tool over HTTP.
 *
 * A script answers one chat send: `(req, res, entry)`. `entry` is `{headers, body, closed}`, and `closed` turns
 * true when the connection closes before the reply ends.
 */

const CHAT_PATH = '/v1/chat/completions';

const openStream = (res, pieces) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const piece of pieces) res.write(piece);
};

/** A 200 stream that sends each piece, then ends. */
export const stream = (...pieces) => (_req, res) => {
  openStream(res, pieces);
  res.end();
};

/** A 200 whole reply with the payload as JSON. */
export const whole = (payload) => (_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload));
};

/** A reply of this status, with the body and headers as given. */
export const status = (code, body = '', headers = {}) => (_req, res) => {
  res.writeHead(code, headers).end(body);
};

/** A 200 stream that sends the pieces, then stays silent. With no piece, no header leaves either. */
export const stall = (...pieces) => (_req, res) => openStream(res, pieces);

/** No answer at all. */
export const silent = () => () => {};

/** A 200 stream that sends the pieces, then drops the connection without an end. */
export const drop = (...pieces) => (req, res) => {
  openStream(res, pieces);
  setTimeout(() => req.socket.destroy(), 50);
};

/** Answers as the send asked: `streamed` for a stream, `wholeReply` otherwise. */
export const byMode = (streamed, wholeReply) => (req, res, entry) => (entry.body.stream ? streamed : wholeReply)(req, res, entry);

/** Listens on a free port until `close`. */
const listen = async (script, { other } = {}) => {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://fake');
    if (other && url.pathname !== CHAT_PATH) {
      other(req, res, url);
      return;
    }
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const entry = { headers: req.headers, body: JSON.parse(raw), closed: false };
      res.on('close', () => { entry.closed = !res.writableFinished; });
      script(req, res, entry);
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });

  const origin = `http://127.0.0.1:${server.address().port}`;

  return {
    origin,
    url: `${origin}${CHAT_PATH}`,
    /** Cuts every open connection and keeps listening. */
    dropConnections: () => server.closeAllConnections(),
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    })
  };
};

/**
 * One fake upstream for a whole test file, with `HOSTED_AI_UPSTREAM_URL` pointed at it. Call it at the top level,
 * before any `beforeAll` that reads it.
 *
 * @param {Function} script - Answers each chat send
 * @param {Object} [options]
 * @param {Function} [options.other] - Answers `(req, res, url)` for every other path
 * @returns {{origin: string, url: string, dropConnections: Function}} Filled in once the file's tests start
 */
export const useFakeUpstream = (script, options) => {
  const upstream = {};
  beforeAll(async () => {
    Object.assign(upstream, await listen(script, options));
    process.env.HOSTED_AI_UPSTREAM_URL = upstream.url;
  });
  afterAll(() => {
    delete process.env.HOSTED_AI_UPSTREAM_URL;
    return upstream.close?.();
  });
  return upstream;
};

/** One fake upstream for the running test, closed when that test ends. The tool under test gets `url` itself. */
export const startFakeUpstream = async (script, options) => {
  const upstream = await listen(script, options);
  onTestFinished(upstream.close);
  return upstream;
};
