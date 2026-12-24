import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { db, migrate, scratchDir } from './context.js';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const { DAY_MS } = require('../src/config/time');

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** A migrated file database holding one open bug from a named reporter. */
const liveDatabase = () => {
  const dir = scratchDir('fms-summary-');
  const file = path.join(dir, 'live.db');
  const live = new Database(file);
  migrate(live);
  live.prepare("INSERT INTO users (id, username, password, account_type) VALUES ('reporter-id', 'reporter-name', 'x', 'normal')").run();
  live.prepare(`
    INSERT INTO feedback (id, number, type, reporter_id, title, category, body, status, diagnostics, created_at, updated_at)
    VALUES ('bug-id', 1, 'bug', 'reporter-id', 'Crash on load', 'crash', 'It crashed', 'open',
            '{"version":"2.8.0","platform":"desktop","system":"SecretOS"}', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')
  `).run();
  live.close();
  return { dir, file };
};

const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Run the script as the scheduled task does, on a development shell, with no local `.env` unless `envFile` names one. */
const runSummary = (file, args, envFile = null) => {
  const dir = path.dirname(file);
  const env = { ...process.env, ENV_FILE: envFile || path.join(dir, 'missing.env'), DB_PATH: file, NODE_ENV: 'development' };
  delete env.DB_READONLY;
  for (const key of Object.keys(env)) if (key.startsWith('PATREON_')) delete env[key];
  const result = spawnSync(process.execPath, [path.join(ROOT, 'src/utils/runSummary.js'), ...args], {
    cwd: dir, env, encoding: 'utf8', timeout: 15000
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
};

describe('npm run summary', () => {
  it('prints the bugs Summary as JSON only and leaves the database file unchanged', () => {
    const { file } = liveDatabase();
    const before = hash(file);

    const { code, stdout, stderr } = runSummary(file, ['--kind', 'bugs']);

    expect(code, stderr).toBe(0);
    const summary = JSON.parse(stdout);
    expect(summary.kind).toBe('bugs');
    expect(summary.bugs.open.waitsOnUs).toMatchObject([{ number: 1, title: 'Crash on load', clientVersion: '2.8.0' }]);
    for (const value of ['reporter-id', 'reporter-name', 'SecretOS']) expect(stdout).not.toContain(value);
    expect(hash(file)).toBe(before);
    expect(fs.readdirSync(path.dirname(file)).sort()).toEqual(['live.db']);
  });

  it('reads a WAL database while the app holds it open, and the app keeps writing', () => {
    const { file } = liveDatabase();
    const app = new Database(file);
    app.pragma('journal_mode = WAL');
    app.prepare("UPDATE feedback SET status = 'confirmed' WHERE id = 'bug-id'").run();

    const { code, stdout, stderr } = runSummary(file, ['--kind', 'bugs']);
    app.prepare("UPDATE feedback SET status = 'need_info' WHERE id = 'bug-id'").run();
    app.close();

    expect(code, stderr).toBe(0);
    expect(JSON.parse(stdout).bugs.open.waitsOnUs).toMatchObject([{ status: 'confirmed' }]);
  });

  const day = (offset) => new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);

  it.each([
    ['yesterday by default', [], day(-1)],
    ['the day --until names', ['--until', '2026-11-20'], '2026-11-20']
  ])('prints the daily Summary for %s and leaves the database file unchanged', (_, flags, endDay) => {
    const { file } = liveDatabase();
    const before = hash(file);

    const { code, stdout, stderr } = runSummary(file, ['--kind', 'daily', ...flags]);

    expect(code, stderr).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ kind: 'daily', endDay, end: { day: endDay, paused: false } });
    expect(hash(file)).toBe(before);
  });

  it('reads the Patreon setup from the env file, so the daily Patreon section is not null', () => {
    const { file } = liveDatabase();
    const envFile = path.join(scratchDir('fms-summary-env-'), 'server.env');
    fs.writeFileSync(envFile, [
      'PATREON_CLIENT_ID=test-client', 'PATREON_CLIENT_SECRET=test-secret', 'PATREON_REDIRECT_URI=http://localhost/callback',
      'PATREON_CREATOR_ACCESS_TOKEN=test-token', 'PATREON_CAMPAIGN_ID=1'
    ].join('\n'));

    const { code, stdout, stderr } = runSummary(file, ['--kind', 'daily'], envFile);

    expect(code, stderr).toBe(0);
    expect(JSON.parse(stdout).patreon).toMatchObject({ reconcileFailures: 0, oldestUnconfirmedDays: null });
  });

  it('prints the weekly Summary for the day --until names and leaves the database file unchanged', () => {
    const { file } = liveDatabase();
    const before = hash(file);

    const { code, stdout, stderr } = runSummary(file, ['--kind', 'weekly', '--until', '2026-11-20']);

    expect(code, stderr).toBe(0);
    const emptyInstalls = (from, to) => ({
      from, to, days: Array.from({ length: 7 }, () => ({ day: expect.any(String), activeInstalls: null })), meanDaily: null
    });
    const noCalls = (from, to) => ({
      from, to, tiers: ['supporter', 'supporter_plus', 'supporter_top'].map((tier) => ({ tier, costMicros: 0, turns: 0, accounts: 0 }))
    });
    expect(JSON.parse(stdout)).toEqual({
      kind: 'weekly', generatedAt: expect.any(String), endDay: '2026-11-20', callouts: [],
      tierChanges: { week: null, weekBefore: null },
      canceledSupporters: null,
      pendingCancels: null,
      setupSteps: { week: null, weekBefore: null },
      supporters: { week: null, weekBefore: null },
      history: Array(12).fill(null),
      pledgeEvents: {
        week: null,
        weekBefore: null,
        months: [
          ['2026-11', '2026-11-20'], ['2026-10', '2026-10-31'], ['2026-09', '2026-09-30'], ['2026-08', '2026-08-31'],
          ['2026-07', '2026-07-31'], ['2026-06', '2026-06-30'], ['2026-05', '2026-05-31'], ['2026-04', '2026-04-30'],
          ['2026-03', '2026-03-31'], ['2026-02', '2026-02-28'], ['2026-01', '2026-01-31'], ['2025-12', '2025-12-31']
        ].map(([month, through]) => ({ month, through, cancelRequests: null }))
      },
      activeInstalls: {
        week: emptyInstalls('2026-11-14', '2026-11-20'),
        weekBefore: emptyInstalls('2026-11-07', '2026-11-13'),
        months: [{ month: '2026-11', through: '2026-11-20', activeInstalls: null }]
      },
      builds: { week: null, weekBefore: null },
      funnel: { week: null, weekBefore: null },
      hostedAi: { week: noCalls('2026-11-14', '2026-11-20'), weekBefore: noCalls('2026-11-07', '2026-11-13') }
    });
    expect(hash(file)).toBe(before);
  });

  it.each([
    ['an unknown kind', ['--kind', 'monthly']],
    ['today as the end day', ['--kind', 'daily', '--until', day(0)]],
    ['a future end day', ['--kind', 'daily', '--until', day(2)]],
    ['a day no month has', ['--kind', 'daily', '--until', '2026-02-30']],
    ['an end day that is not a UTC day', ['--kind', 'daily', '--until', '2026-11-20T00:00:00Z']],
    ['a word for an end day', ['--kind', 'daily', '--until', 'yesterday']],
    ['--until with no value', ['--kind', 'daily', '--until']],
    ['a flag it does not know', ['--kind', 'daily', '--since', '2026-11-20']],
    ['a missing kind', []],
    ['a kind with no value', ['--kind']],
    ['--until on the bugs kind', ['--kind', 'bugs', '--until', '2026-11-20']]
  ])('prints the usage line and exits non-zero for %s, before it looks for a database', (_, args) => {
    const file = path.join(scratchDir('fms-summary-'), 'missing.db');

    const { code, stdout, stderr } = runSummary(file, args);

    expect(code).not.toBe(0);
    expect(stdout).toBe('');
    expect(stderr.trim()).toBe('Usage: npm run --silent summary -- --kind <daily|weekly|bugs> [--until <day>]');
  });
});

describe('the read-only switch', () => {
  it('makes the database module refuse a write', () => {
    const { dir, file } = liveDatabase();
    const probe = `const db = require(${JSON.stringify(path.join(ROOT, 'src/config/db'))});
      try { db.prepare("DELETE FROM feedback").run(); console.log('wrote'); } catch (error) { console.log(error.code); }`;

    const result = spawnSync(process.execPath, ['-e', probe], {
      cwd: dir, env: { ...process.env, DB_PATH: file, DB_READONLY: '1' }, encoding: 'utf8', timeout: 15000
    });

    expect(result.stdout.trim()).toBe('SQLITE_READONLY');
  });

  it('is off in the app', () => {
    expect(db.readonly).toBe(false);
  });
});
