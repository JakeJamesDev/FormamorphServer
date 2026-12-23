import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createRequire } from 'module';
import path from 'path';
import { app, request, db, migrate, paths, scratchDir } from './context.js';
import { createUser, authHeader } from './helpers.js';

const require = createRequire(import.meta.url);
const { openDatabase } = require('../src/config/sqlite');
const { buildUsageReport } = require('../src/utils/hostedUsageReport');
const HostedUsageReport = require('../src/models/HostedUsageReport');
const RUN = require.resolve('../src/utils/hostedUsageReportRun');

/** The usage report in its worker: same figures as in-thread, off the main thread, one at a time. */

const NOW = new Date('2026-11-11T12:00:00.000Z');
const MINUTE_MS = 60_000;

/** The same rows in any database: turns a minute apart, ending at NOW. */
const seed = (target, turns) => {
  const insert = target.prepare(`
    INSERT INTO hosted_usage (subject, turn_id, tier, prompt_type, estimated_prompt_tokens, prompt_tokens, cached_tokens, output_tokens,
      cost_micros, cost_source, started_at, duration_ms, status, first_token_ms, max_gap_ms, reserve_micros, client_version)
    VALUES (?, ?, 'supporter', ?, 1, 100, 25, 20, ?, 'upstream', ?, 2000, 'ok', ?, 10, 500, '3.6.2')
  `);
  target.transaction(() => {
    for (let index = 0; index < turns; index += 1) {
      const at = new Date(NOW.getTime() - index * MINUTE_MS).toISOString();
      insert.run(`subject-${index % 7}`, `turn-${index}`, index % 3 ? 'narration' : 'summary', 100 + index, at, 100 + index);
    }
  })();
};

let file;
let runUsageReport;
let workers = [];
let stuck = false;

/** The runner loaded as a server with a database file loads it, with each worker it starts recorded. */
const loadRunner = () => {
  const threads = require('worker_threads');
  const RealWorker = threads.Worker;
  const { DB_PATH } = paths;
  threads.Worker = class extends RealWorker {
    constructor(...args) {
      super(...(stuck ? ['for (;;);', { ...args[1], eval: true }] : args));
      const entry = { days: args[1].workerData.days, code: null, othersRunning: workers.filter((worker) => worker.code === null).length };
      workers.push(entry);
      entry.exited = new Promise((resolve) => {
        this.once('exit', (code) => { entry.code = code; resolve(); });
      });
    }
  };
  paths.DB_PATH = file;
  delete require.cache[RUN];
  try {
    return require(RUN).runUsageReport;
  } finally {
    paths.DB_PATH = DB_PATH;
    threads.Worker = RealWorker;
    delete require.cache[RUN];
  }
};

beforeAll(() => {
  file = path.join(scratchDir('fms-usage-report-'), 'report.db');
  const stored = openDatabase(file);
  migrate(stored);
  seed(stored, 3000);
  stored.close();
  // The worker opens the path its environment names.
  vi.stubEnv('DB_PATH', file);
  runUsageReport = loadRunner();
});

afterAll(() => {
  vi.unstubAllEnvs();
});

describe('the usage report in its worker', () => {
  it('gives the figures the in-thread report gives, and the thread then ends', async () => {
    db.prepare('DELETE FROM hosted_usage').run();
    seed(db, 3000);
    workers = [];

    const report = await runUsageReport(7, NOW);

    expect(report.totals.calls).toBe(3000);
    expect(report).toEqual(buildUsageReport(7, NOW));
    await workers[0].exited;
    expect(workers[0].code).toBe(0);
  });

  it('leaves the main thread free while it runs', async () => {
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 1);
    try {
      await runUsageReport(7, NOW);
    } finally {
      clearInterval(timer);
    }

    expect(ticks).toBeGreaterThan(1);
  });

  it('shares one run between two requests for a range, and starts the next range after it', async () => {
    workers = [];

    const [first, second, other] = await Promise.all([runUsageReport(7, NOW), runUsageReport(7, NOW), runUsageReport(1, NOW)]);

    expect(second).toBe(first);
    expect(other.days).toHaveLength(1);
    expect(workers.map((worker) => [worker.days, worker.othersRunning])).toEqual([[7, 0], [1, 0]]);
  });

  it('reads again for a request after the run ends', async () => {
    workers = [];

    await runUsageReport(1, NOW);
    await runUsageReport(1, NOW);

    expect(workers).toHaveLength(2);
  });

  it('rejects when the worker fails, and the next report still runs', async () => {
    vi.stubEnv('DB_PATH', `${file}.missing`);
    const failed = runUsageReport(7, NOW);
    await expect(failed).rejects.toThrow(/No database at/);
    vi.stubEnv('DB_PATH', file);

    expect((await runUsageReport(7, NOW)).totals.calls).toBe(3000);
  });
});

describe('a stuck worker', () => {
  it('is stopped after a minute, and the report behind it then runs', async () => {
    workers = [];
    stuck = true;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const settled = [];
      const first = runUsageReport(7, NOW).catch((error) => error).finally(() => settled.push(7));
      await vi.waitFor(() => expect(workers).toHaveLength(1));
      stuck = false;
      const second = runUsageReport(1, NOW);

      vi.advanceTimersByTime(MINUTE_MS - 1);
      await new Promise((resolve) => { setImmediate(resolve); });
      expect(settled).toEqual([]);

      vi.advanceTimersByTime(1);
      expect((await first).message).toBe('The usage report ran past 60 seconds');
      expect((await second).days).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      stuck = false;
      vi.useRealTimers();
    }
  });
});

describe('GET /api/hosted-ai/admin/usage-report', () => {
  it('answers a failed report with an error, not a hang', async () => {
    const read = vi.spyOn(HostedUsageReport, 'firstIdSince').mockImplementation(() => { throw new Error('unreadable'); });
    try {
      const res = await request(app).get('/api/hosted-ai/admin/usage-report').set(authHeader(createUser({ accountType: 'admin' })));
      expect(res.status).toBe(500);
    } finally {
      read.mockRestore();
    }
  });
});
