#!/usr/bin/env node

/**
 * Usage:
 *   npm run live:hosted-ai
 *   npm run live:hosted-ai -- --prompt "Describe a tavern." --max-tokens 400 --mode stream
 *
 * Flags:
 *   --prompt TEXT     The user message                              (default: a short greeting)
 *   --max-tokens N    The call's max_tokens                         (default 200)
 *   --body FILE       A full chat completion as JSON, instead of --prompt and --max-tokens
 *   --mode MODE       stream, whole or both                         (default both)
 *   --tier TIER       The account's tier                            (default supporter)
 *   --settings FILE   The hosted_ai copy                            (default .scratch/hosted-ai-settings.json)
 *   --format FORMAT   text or json (one line, for probes)           (default text)
 *   --serve PORT      Keep the app serving on PORT (0 picks one) and print its endpoint and a token; Ctrl+C stops
 *
 * A capped paid run, instead of one prompt (docs-internal/server.md):
 *   --requests FILE    JSON list of { id, arm, promptType, waitMs, body }
 *   --out FILE         Where each attempt's row is appended, as JSON lines. Keep it untracked
 *   --cap DOLLARS      Ceiling on the saved total, every run counted  (default and most: 2)
 *   --run-cap DOLLARS  Ceiling on what this run counts                (default: none)
 *   --new-ledger       Start the saved total. Refuses when one exists
 * The lowest remaining amount stops the run.
 *
 * Sends real calls on HOSTED_AI_TEST_API_KEY through the real app, with a scratch in-memory database.
 * Exits 1 when a call fails, a row or parallel slot leaks, or a paid run stops early.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const dotenv = require('dotenv');

const ROOT = path.resolve(__dirname, '../..');
const envFile = path.join(ROOT, '.env');
// Parsed, not loaded, so the run's process holds no other local secret.
const localEnv = fs.existsSync(envFile) ? dotenv.parse(fs.readFileSync(envFile)) : {};

// Before anything reads `config/paths` or `config/db`.
process.env.DB_PATH = ':memory:';
process.env.STORAGE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-live-'));
process.env.JWT_SECRET = crypto.randomBytes(16).toString('hex');
process.env.SIGNAL_SALT ||= 'live-run-salt';
process.env.NODE_ENV = 'test';
delete process.env.AWS_ACCESS_KEY_ID;
delete process.env.AWS_SECRET_ACCESS_KEY;
delete process.env.SES_CONFIGURATION_SET;
delete process.env.STAFF_ALERT_EMAIL;

const MODES = { stream: ['stream'], whole: ['whole'], both: ['stream', 'whole'] };

const PAID_FLAGS = ['--out', '--cap', '--run-cap', '--new-ledger'];
const SINGLE_FLAGS = ['--prompt', '--max-tokens', '--body', '--mode', '--serve'];

const dollars = (flag, value) => {
  const amount = Number(value);
  if (!(amount > 0)) throw new Error(`${flag} needs a dollar amount above zero`);
  return amount;
};

const parse = (argv) => {
  const options = {
    prompt: 'Say hello in one short sentence.',
    maxTokens: 200,
    body: null,
    mode: 'both',
    tier: undefined,
    settings: path.join(ROOT, '.scratch', 'hosted-ai-settings.json'),
    format: 'text',
    serve: null,
    requests: null,
    out: null,
    cap: undefined,
    runCap: undefined,
    newLedger: false
  };
  const given = [];
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    given.push(flag);
    if (flag === '--new-ledger') {
      options.newLedger = true;
      i -= 1;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    if (flag === '--prompt') options.prompt = value;
    else if (flag === '--body') options.body = value;
    else if (flag === '--tier') options.tier = value;
    else if (flag === '--settings') options.settings = value;
    else if (flag === '--requests') options.requests = value;
    else if (flag === '--out') options.out = value;
    else if (flag === '--cap') options.cap = dollars(flag, value);
    else if (flag === '--run-cap') options.runCap = dollars(flag, value);
    else if (flag === '--serve') {
      options.serve = Number(value);
      if (!Number.isInteger(options.serve) || options.serve < 0 || options.serve > 65535) throw new Error('--serve needs a port number');
    }
    else if (flag === '--format') {
      if (value !== 'text' && value !== 'json') throw new Error('--format is text or json');
      options.format = value;
    }
    else if (flag === '--mode') {
      if (!MODES[value]) throw new Error('--mode is stream, whole or both');
      options.mode = value;
    } else if (flag === '--max-tokens') {
      options.maxTokens = Number(value);
      if (!Number.isInteger(options.maxTokens) || options.maxTokens < 1) throw new Error('--max-tokens needs a whole number');
    } else {
      throw new Error(`Unknown flag: ${flag}`);
    }
  }

  const stray = given.find((flag) => (options.requests ? SINGLE_FLAGS : PAID_FLAGS).includes(flag));
  if (stray) throw new Error(`${stray} does not go ${options.requests ? 'with' : 'without'} --requests`);
  if (options.requests && !options.out) throw new Error('--requests needs --out');

  return options;
};

/** The app logs one line per request, which would interleave with the report. */
const withoutAppLog = async (run) => {
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = () => true;
  try {
    return await run();
  } finally {
    process.stdout.write = write;
  }
};

const inDollars = (micros) => `$${(micros / 1_000_000).toFixed(6)}`;

const paidRun = async (options) => {
  const { openLedger, defaultLedgerFile } = require('./spendLedger');
  const { readPaidEnv, runPaid } = require('./hostedPaid');
  const { readLiveSettings } = require('./hostedLive');
  const ledgerFile = defaultLedgerFile(ROOT);
  // A worktree has no `.env`, so the main checkout's is checked for the production key too.
  const mainEnvFile = path.resolve(path.dirname(ledgerFile), '..', '.env');
  const mainEnv = fs.existsSync(mainEnvFile) ? dotenv.parse(fs.readFileSync(mainEnvFile)) : {};
  const env = readPaidEnv({ ...localEnv, ...process.env }, [process.env, localEnv, mainEnv].map((values) => values.HOSTED_AI_API_KEY));
  const settings = readLiveSettings(options.settings);
  const requests = JSON.parse(fs.readFileSync(options.requests, 'utf8'));
  const ledger = openLedger(ledgerFile, { create: options.newLedger });
  try {
    const report = await withoutAppLog(() => runPaid({
      settings, ...env, requests, outFile: options.out, ledger, cap: options.cap, runCap: options.runCap, tier: options.tier
    }));
    process.exitCode = report.stop === 'complete' && report.failed === 0 ? 0 : 1;
    if (options.format === 'json') {
      console.log(JSON.stringify(report));
      return;
    }
    console.log(`Stopped: ${[report.stop, report.stoppedAt && `at request ${report.stoppedAt}`, report.code].filter(Boolean).join(', ')}`);
    console.log(`Requests: ${report.sent} sent, ${report.failed} failed, ${report.skipped} already done, ${report.left} left`);
    console.log(`Billed, every run: ${inDollars(report.measuredMicros)}`);
    console.log(`Computed from tokens, counted twice: ${inDollars(report.computedMicros)}`);
    console.log(`HTTP errors, estimate counted twice: ${inDollars(report.httpErrorMicros)}`);
    console.log(`No full token counts, worst case counted twice: ${inDollars(report.worstCaseMicros)}`);
    console.log(`Never settled, counted at the reserve: ${inDollars(report.openMicros)}`);
    console.log(`Counted: ${inDollars(report.totalMicros)} in all, ${inDollars(report.runMicros)} by this run`);
  } finally {
    ledger.close();
  }
};

const rowLine = (row) => [
  `status ${row.status}`,
  `model ${row.model}`,
  `tokens ${row.prompt_tokens}+${row.output_tokens}`,
  `cached ${row.cached_tokens ?? 'n/a'}`,
  `$${(row.cost_micros / 1_000_000).toFixed(6)} (${row.cost_source})`,
  `first token ${row.first_token_ms} ms`,
  `finish ${row.finish_reason}`,
  ...(row.failure ? [`failure ${row.failure}`] : [])
].join(', ');

(async () => {
  try {
    const { readLiveEnv, readLiveSettings, runLive, serveLive } = require('./hostedLive');
    const options = parse(process.argv.slice(2));
    if (options.requests) {
      await paidRun(options);
      return;
    }
    const { upstreamUrl, apiKey } = readLiveEnv({ ...localEnv, ...process.env });
    const settings = readLiveSettings(options.settings);

    if (options.serve !== null) {
      const { endpoint, token } = await serveLive({ settings, upstreamUrl, apiKey, port: options.serve, tier: options.tier });
      console.log(`Endpoint: ${endpoint}`);
      console.log(`Token: ${token}`);
      return;
    }
    const requestBody = options.body
      ? JSON.parse(fs.readFileSync(options.body, 'utf8'))
      : { messages: [{ role: 'user', content: options.prompt }], max_tokens: options.maxTokens };

    const report = await withoutAppLog(() => runLive({
      settings, upstreamUrl, apiKey, requestBody, modes: MODES[options.mode], tier: options.tier
    }));

    if (options.format === 'json') {
      console.log(JSON.stringify(report));
      process.exitCode = report.ok ? 0 : 1;
      return;
    }
    for (const call of report.calls) {
      console.log(`${call.mode}: HTTP ${call.status} in ${call.ms.toFixed(0)} ms${call.code ? `, ${call.code}` : ''}`);
      if (call.thinkingChars) console.log(`  Thinking: ${call.thinkingChars} characters`);
      if (call.reply) console.log(`  Reply: ${call.reply}`);
      for (const tool of call.toolCalls || []) console.log(`  Tool call: ${tool.name}(${tool.arguments})`);
      if (call.usage) console.log(`  Usage: ${JSON.stringify(call.usage)}`);
      for (const row of call.rows) console.log(`  Row: ${rowLine(row)}`);
    }
    console.log(`Rows left open: ${report.openRows}`);
    console.log(`Parallel slots held: ${report.slots}`);
    console.log(report.ok ? 'PASS' : 'FAIL');
    process.exitCode = report.ok ? 0 : 1;
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
})();
