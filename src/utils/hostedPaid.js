const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('../config/db');
const { activeConfig, promptChars } = require('../controllers/hostedAiController');
const { MICROS_PER_DOLLAR, PROMPT_TYPES, isPlainObject } = require('../config/hostedAi');
const { SUPPORTER } = require('../config/patreon');
const { buildUpstreamBody } = require('./hostedRequest');
const { estimateTokens, worstCase, settlement } = require('./hostedMeter');
const { callOnce, readLiveEnv, startLive, stopLive } = require('./hostedLive');
const { seedAccounts, drain } = require('./hostedLoad');

/**
 * Capped paid run for the live harness: a list of requests, sent one at a time under a saved spending total.
 */

/** The most the saved total may reach. A run can only lower it. */
const HARD_CAP_DOLLARS = 2;

/** A cost the provider did not bill counts this many times over. */
const UNBILLED_FACTOR = 2;
/** The proxy sends a call once more at most. */
const ATTEMPTS = 2;
const FAILURES_IN_A_ROW = 3;

/** Out of reach, so the cap is the only budget. */
const UNLIMITED = 1_000_000;

/**
 * The upstream and testing key, with the production API and key refused.
 *
 * @param {Object} values - Env values
 * @param {(string|undefined)[]} [productionKeys] - The production key, from each place that may hold it
 * @returns {{ upstreamUrl: string, apiKey: string }}
 */
const readPaidEnv = (values, productionKeys = [values.HOSTED_AI_API_KEY]) => {
  const env = readLiveEnv(values);
  if (!URL.canParse(env.upstreamUrl)) throw new Error('HOSTED_AI_UPSTREAM_URL is not a URL');
  const host = new URL(env.upstreamUrl).hostname.replace(/\.+$/, '');
  if (host === 'formamorph.ai' || host.endsWith('.formamorph.ai')) throw new Error('HOSTED_AI_UPSTREAM_URL is the production API');
  if (productionKeys.some((key) => key?.trim() === env.apiKey.trim())) throw new Error('HOSTED_AI_TEST_API_KEY is the production key');

  return env;
};

/** Why the request list cannot be sent, or null. */
const requestsProblem = (requests) => {
  if (!Array.isArray(requests) || requests.length === 0) return 'The request list must be a list with entries';
  const ids = new Set();
  for (const [i, request] of requests.entries()) {
    const at = `Request ${isPlainObject(request) && request.id ? request.id : i + 1}`;
    if (!isPlainObject(request) || typeof request.id !== 'string' || !request.id) return `${at} needs an id`;
    if (ids.has(request.id)) return `${at} appears twice`;
    ids.add(request.id);
    if (!PROMPT_TYPES.includes(request.promptType)) return `${at} has an unknown prompt type`;
    if (typeof request.arm !== 'string' || !request.arm) return `${at} needs an arm`;
    if (!Number.isInteger(request.waitMs) || request.waitMs < 0) return `${at} needs a waitMs of zero or more`;
    if (isPlainObject(request.body) && request.body.stream !== undefined && typeof request.body.stream !== 'boolean') {
      return `${at} has a stream that is not true or false`;
    }
    try {
      buildUpstreamBody(request.body, { entry: {}, maxTokensCap: Infinity, user: '' });
    } catch {
      return `${at} has a body the proxy refuses`;
    }
  }

  return null;
};

const hashOf = ({ arm, promptType, body }) => crypto.createHash('sha256').update(JSON.stringify([arm, promptType, body])).digest('hex');

/** Whether an output row finished its request. */
const isDone = (row) => row.status === 'ok' && row.httpStatus === 200 && row.code === null;

const parseRow = (line) => {
  try {
    const row = JSON.parse(line);
    return isPlainObject(row) && typeof row.id === 'string' && typeof row.hash === 'string' ? row : null;
  } catch {
    return null;
  }
};

/** The finished requests in an output file, id to hash. Cuts a last row that a crash left incomplete. */
const readDone = (outFile) => {
  const done = new Map();
  if (!fs.existsSync(outFile)) return done;
  const bytes = fs.readFileSync(outFile);
  const end = bytes.lastIndexOf('\n') + 1;
  for (const [i, line] of bytes.subarray(0, end).toString('utf8').split('\n').entries()) {
    if (!line) continue;
    const row = parseRow(line);
    if (!row) throw new Error(`Line ${i + 1} of ${outFile} is not a row`);
    if (isDone(row)) done.set(row.id, row.hash);
  }
  if (end < bytes.length) {
    // Anything else is not this mode's file, so it is left alone.
    const start = '{"id":';
    if (!bytes.subarray(end).toString('utf8').startsWith(start)) throw new Error(`The last line of ${outFile} is not a row`);
    fs.truncateSync(outFile, end);
  }

  return done;
};

/** Append rows in one write that is on disk before it returns. */
const appendRows = (outFile, rows) => {
  const fd = fs.openSync(outFile, 'a');
  try {
    fs.writeFileSync(fd, rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
};

/** Whether a usage row holds the whole reply's token counts. */
const hasCounts = (row) => row.prompt_tokens > 0 && row.output_tokens > 0 && (row.status === 'ok' || row.failure === 'empty');

/**
 * What one usage row cost, by class. Only a `billed` cost is measured.
 *
 * A `computed` cost has the whole reply's token counts. An `http_error` row holds the server's estimate. Any
 * other row can hide output the provider billed, so it is taken at its `worst_case`.
 *
 * @param {Object} row - A `hosted_usage` row
 * @param {Object} prices - The model's prices
 * @param {number} worst - One attempt's worst case
 * @returns {{ costClass: string, costMicros: number, billedMicros: number|null, countedMicros: number }}
 */
const costOf = (row, prices, worst) => {
  if (row.cost_source === 'upstream' && row.cost_micros > 0) {
    return { costClass: 'billed', costMicros: row.cost_micros, billedMicros: row.cost_micros, countedMicros: row.cost_micros };
  }

  let costClass = 'worst_case';
  let costMicros = Math.max(worst, row.status === 'open' ? 0 : row.cost_micros);
  if (hasCounts(row)) {
    costClass = 'computed';
    costMicros = settlement({
      usage: {
        prompt_tokens: row.prompt_tokens,
        completion_tokens: row.output_tokens,
        prompt_tokens_details: { cached_tokens: row.cached_tokens }
      },
      prices
    }).costMicros;
  } else if (row.failure?.startsWith('status_')) {
    costClass = 'http_error';
    costMicros = row.cost_micros;
  }

  return { costClass, costMicros, billedMicros: null, countedMicros: costMicros * UNBILLED_FACTOR };
};

/** Whole micro-dollars, rounded down past float noise. */
const toMicros = (dollars, what) => {
  if (typeof dollars !== 'number' || !(dollars > 0)) throw new Error(`${what} must be above zero`);
  return Math.floor(dollars * MICROS_PER_DOLLAR + 1e-6);
};

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Send a list of requests, stopping before the first whose reserve would pass a cap.
 *
 * @param {Object} options
 * @param {Object} options.settings - The copied `hosted_ai` setting
 * @param {string} options.upstreamUrl - The upstream chat-completions URL
 * @param {string} options.apiKey - The testing key
 * @param {Object[]} options.requests - `{ id, arm, promptType, waitMs, body }`, sent in order
 * @param {string} options.outFile - JSON lines, appended; a request that finished there is skipped
 * @param {Object} options.ledger - An open spending ledger
 * @param {number} [options.cap] - Dollars the saved total may reach, at most the hard cap
 * @param {number} [options.runCap] - Dollars this run may count
 * @param {string} [options.tier] - The account's tier
 * @param {number} [options.drainMs] - How long to wait for a call's rows to settle
 * @returns {Promise<Object>} `stop` is `complete`, `cap`, `refused`, `failures`, `over_worst_case` or `row_open`
 */
const runPaid = async ({
  settings, upstreamUrl, apiKey, requests, outFile, ledger, cap = HARD_CAP_DOLLARS, runCap = null, tier = SUPPORTER, drainMs
}) => {
  const problem = requestsProblem(requests);
  if (problem) throw new Error(problem);
  if (cap > HARD_CAP_DOLLARS) throw new Error(`--cap can be at most ${HARD_CAP_DOLLARS}`);
  const capMicros = toMicros(cap, '--cap');
  const runCapMicros = runCap === null ? Infinity : toMicros(runCap, '--run-cap');

  fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  const done = readDone(outFile);
  const hashes = new Map(requests.map((request) => [request.id, hashOf(request)]));
  const pending = requests.filter(({ id }) => {
    if (!done.has(id)) return true;
    if (done.get(id) !== hashes.get(id)) throw new Error(`Request ${id} differs from the one that ${outFile} holds`);
    return false;
  });

  const raised = {
    ...settings,
    dailyCeiling: UNLIMITED,
    perMinuteLimit: UNLIMITED,
    tiers: Object.fromEntries(Object.entries(settings.tiers).map(([key, limits]) => [key, { ...limits, budget: UNLIMITED }]))
  };
  const { server, origin } = await startLive({ settings: raised, upstreamUrl, apiKey });

  try {
    const config = activeConfig(tier);
    if (!config) throw new Error(`The settings copy cannot serve the tier "${tier}"`);
    const prices = config.entry.prices;
    if (!(prices.prompt > 0 && prices.completion > 0)) throw new Error('The settings copy needs prices above zero to reserve a call');
    // A computed cost uses the cached price, which may be the dearer one.
    const dearest = { ...prices, prompt: Math.max(prices.prompt, prices.cached || 0) };
    /** One attempt's worst case, never zero. */
    const worstOf = (body) => {
      const sent = buildUpstreamBody(body, { ...config, user: '' });
      const chars = promptChars(sent) + (sent.response_format ? JSON.stringify(sent.response_format).length : 0);
      return Math.max(1, worstCase(estimateTokens(chars, config.ratio) + config.margin, sent.max_tokens, dearest));
    };

    const [account] = seedAccounts(1, tier);
    const rowsAfter = db.prepare('SELECT * FROM hosted_usage WHERE id > ? ORDER BY id');
    const lastRow = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM hosted_usage');

    const startTotal = ledger.totals().totalMicros;
    const spentNow = () => ledger.totals().totalMicros - startTotal;
    let sent = 0;
    let failed = 0;
    let failuresInARow = 0;
    const report = (stop, stoppedAt = null, code = null) => ({
      stop,
      stoppedAt,
      code,
      sent,
      skipped: requests.length - pending.length,
      failed,
      left: pending.length - sent,
      runMicros: spentNow(),
      ...ledger.totals()
    });

    for (const request of pending) {
      const worst = worstOf(request.body);
      const reserve = worst * ATTEMPTS * UNBILLED_FACTOR;
      const remaining = Math.min(capMicros - ledger.totals().totalMicros, runCapMicros - spentNow());
      if (reserve > remaining) return report('cap', request.id);

      await sleep(request.waitMs);
      const before = lastRow.get().id;
      const entry = ledger.reserve(request.id, reserve);
      const sentAt = new Date().toISOString();
      const call = await callOnce(origin, account, request.body, request.body.stream !== false, request.promptType);
      sent += 1;
      await drain(drainMs);

      const rows = rowsAfter.all(before);
      const costs = rows.map((row) => costOf(row, prices, worst));
      const base = { id: request.id, arm: request.arm, promptType: request.promptType, hash: hashes.get(request.id), sentAt };
      const answer = {
        httpStatus: call.status,
        code: call.code,
        reply: call.reply,
        thinkingChars: call.thinkingChars,
        toolCalls: call.toolCalls,
        ms: call.ms
      };
      const out = rows.map((row, i) => ({
        ...base,
        promptType: row.prompt_type,
        attempt: i + 1,
        retry: row.retry === 1,
        status: row.status,
        costSource: row.cost_source,
        failure: row.failure,
        finishReason: row.finish_reason,
        ...costs[i],
        promptTokens: row.prompt_tokens,
        cachedTokens: row.cached_tokens,
        outputTokens: row.output_tokens,
        durationMs: row.duration_ms,
        firstTokenMs: row.first_token_ms,
        ...(i === rows.length - 1 ? answer : {})
      }));
      if (out.length === 0) out.push({ ...base, status: 'refused', costClass: null, costMicros: 0, billedMicros: null, countedMicros: 0, ...answer });
      // The output first: a crash between the two leaves the larger count.
      appendRows(outFile, out);
      const counted = { billed: 0, computed: 0, http_error: 0, worst_case: 0 };
      for (const cost of costs) counted[cost.costClass] += cost.countedMicros;
      const ended = rows.every((row) => row.status !== 'open');
      if (!ended) {
        // A row still open may be followed by a retry, so the call counts its reserve at least.
        const sum = Object.values(counted).reduce((total, micros) => total + micros, 0);
        counted.worst_case += Math.max(0, reserve - sum);
      }
      ledger.settle(entry, counted);

      const succeeded = isDone(out.at(-1));
      failed += succeeded ? 0 : 1;
      failuresInARow = succeeded ? 0 : failuresInARow + 1;
      if (!ended) return report('row_open', request.id);
      if (costs.some((cost) => cost.costMicros > worst)) return report('over_worst_case', request.id);
      if (![0, 200].includes(call.status) && call.code !== 'upstream_error') {
        return report('refused', request.id, call.code || `status_${call.status}`);
      }
      if (failuresInARow === FAILURES_IN_A_ROW) return report('failures', request.id, call.code);
    }

    return report('complete');
  } finally {
    await stopLive(server);
  }
};

module.exports = { readPaidEnv, runPaid };
