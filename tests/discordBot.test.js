import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import { spawn, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import fs from 'fs';
import path from 'path';
import { app, request, migrate, scratchDir } from './context.js';
import { createUser, authHeader } from './helpers.js';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const { SCHEMA_VERSION, schemaVersionOf, schemaVersionFor, hashSchemaFiles } = require('../src/schema');
const { waitForSchema } = require('../src/discordBot/schemaWait');
const { DISCORD_BOT_DEFAULT, validateDiscordBot } = require('../src/config/discordBot');
const { BUSY_TIMEOUT_MS } = require('../src/config/sqlite');

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BOT = path.join(ROOT, 'src/discordBot/run.js');

/** A child's env with no local `.env`, no bot keys and the given values. */
const childEnv = (dir, env = {}) => {
  const base = { ...process.env, ENV_FILE: path.join(dir, 'missing.env') };
  delete base.DISCORD_BOT_TOKEN;
  delete base.ANTHROPIC_API_KEY;
  return { ...base, ...env };
};

const runNode = (dir, args, env) => spawnSync(process.execPath, args, { cwd: dir, env: childEnv(dir, env), encoding: 'utf8', timeout: 15000 });

/** A database file with every step applied, as the API leaves it. */
const migratedFile = (dir, name = 'live.db') => {
  const file = path.join(dir, name);
  const live = new Database(file);
  migrate(live);
  live.close();
  return file;
};

describe('the discord_bot setting', () => {
  const complete = {
    ...DISCORD_BOT_DEFAULT,
    enabled: true,
    channelId: '123456789012345678',
    userId: '223456789012345678',
    dailyCeiling: 2.5,
    prices: {
      'claude-sonnet-5-5': { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
      'claude-haiku-5-5': { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }
    },
    githubToken: 'github_pat_abc123'
  };

  it('holds the fields the bot reads, off by default', () => {
    expect(validateDiscordBot(DISCORD_BOT_DEFAULT)).toBeNull();
    expect(DISCORD_BOT_DEFAULT).toMatchObject({
      enabled: false, paused: false, channelId: null, userId: null, dailyCeiling: null, githubToken: null,
      limits: { perHour: 5, perDay: 20 }, retentionDays: 180
    });
    expect(validateDiscordBot(complete)).toBeNull();
  });

  it('takes a value stored before the staff channel existed, and the id of a channel other than #help', () => {
    const { staffChannelId, ...older } = complete;
    expect(staffChannelId).toBeNull();
    expect(validateDiscordBot(older)).toBeNull();
    expect(validateDiscordBot({ ...complete, staffChannelId: '523456789012345678' })).toBeNull();
    expect(validateDiscordBot({ ...complete, staffChannelId: '#staff' })).toContain('staffChannelId');
    expect(validateDiscordBot({ ...complete, staffChannelId: complete.channelId })).toContain('staffChannelId');
  });

  it('refuses to enable the bot until its ids, ceiling and prices are set', () => {
    expect(validateDiscordBot({ ...complete, channelId: null })).toContain('channelId');
    expect(validateDiscordBot({ ...complete, userId: null })).toContain('userId');
    expect(validateDiscordBot({ ...complete, dailyCeiling: null })).toContain('dailyCeiling');
    const { 'claude-haiku-5-5': _, ...onePrice } = complete.prices;
    expect(validateDiscordBot({ ...complete, prices: onePrice })).toContain('claude-haiku-5-5');
    expect(validateDiscordBot({ ...complete, enabled: false, channelId: null, dailyCeiling: null, prices: {} })).toBeNull();
  });

  it('refuses values the bot cannot act on', () => {
    const bad = [
      { ...complete, extra: 1 },
      (({ githubToken, ...rest }) => rest)(complete),
      { ...complete, paused: 'no' },
      { ...complete, channelId: '#help' },
      { ...complete, models: { answer: 'claude-sonnet-5-5' } },
      { ...complete, prices: { ...complete.prices, 'claude-haiku-5-5': { input: 1, output: 5 } } },
      { ...complete, prices: { ...complete.prices, 'claude-haiku-5-5': { input: -1, output: 5, cacheWrite: 1, cacheRead: 0 } } },
      { ...complete, dailyCeiling: 0 },
      { ...complete, limits: { perHour: 30, perDay: 20 } },
      { ...complete, limits: { perHour: 1.5, perDay: 20 } },
      { ...complete, retentionDays: 0 },
      { ...complete, githubToken: 'has space' }
    ];
    for (const value of bad) expect(validateDiscordBot(value), JSON.stringify(value)).not.toBeNull();
  });

  it('is read and written by admins only', async () => {
    const admin = createUser({ accountType: 'admin' });
    const mod = createUser({ accountType: 'mod' });

    expect((await request(app).get('/api/settings/discord_bot').set(authHeader(mod))).status).toBe(403);
    expect((await request(app).put('/api/settings/discord_bot').set(authHeader(mod)).send({ value: complete })).status).toBe(403);
    expect((await request(app).put('/api/settings/discord_bot').set(authHeader(admin)).send({ value: { ...complete, dailyCeiling: null } })).status).toBe(400);
    expect((await request(app).put('/api/settings/discord_bot').set(authHeader(admin)).send({ value: complete })).status).toBe(200);
    const read = await request(app).get('/api/settings/discord_bot').set(authHeader(admin));
    expect(read.status).toBe(200);
    expect(JSON.stringify(read.body)).toContain('"channelId":"123456789012345678"');
  });
});

describe('the shared database file', () => {
  const pragmas = "const db=require(process.argv[1]);console.log(JSON.stringify({mode:db.pragma('journal_mode',{simple:true}),timeout:db.pragma('busy_timeout',{simple:true})}))";

  it('runs in WAL mode with a busy timeout in every process that opens it', () => {
    const dir = scratchDir('fms-bot-wal-');
    const file = path.join(dir, 'fresh.db');

    const writer = runNode(dir, ['-e', pragmas, path.join(ROOT, 'src/config/db.js')], { DB_PATH: file, DB_ALLOW_CREATE: '1' });
    expect(JSON.parse(writer.stdout)).toEqual({ mode: 'wal', timeout: BUSY_TIMEOUT_MS });

    const reader = runNode(dir, ['-e', pragmas, path.join(ROOT, 'src/config/db.js')], { DB_PATH: file, DB_READONLY: '1' });
    expect(JSON.parse(reader.stdout)).toEqual({ mode: 'wal', timeout: BUSY_TIMEOUT_MS });
  });
});

describe('the schema version', () => {
  it('is stamped by a full migrate run, and not by a failed one', () => {
    const fresh = new Database(':memory:');
    expect(schemaVersionOf(fresh)).toBe(0);
    migrate(fresh);
    expect(schemaVersionOf(fresh)).toBe(SCHEMA_VERSION);

    const broken = new Database(':memory:');
    broken.exec('CREATE VIEW users AS SELECT 1 AS id');
    expect(() => migrate(broken)).toThrow();
    expect(schemaVersionOf(broken)).toBe(0);
  });

  it('replaces the stamp of other schema code', () => {
    const other = new Database(':memory:');
    other.pragma(`user_version = ${SCHEMA_VERSION + 3}`);
    migrate(other);
    expect(schemaVersionOf(other)).toBe(SCHEMA_VERSION);
  });

  /** A copy of the schema folder, with one file's text changed by `edit`. */
  const schemaCopy = (file, edit) => {
    const dir = path.join(scratchDir('fms-bot-schema-'), 'schema');
    fs.cpSync(path.join(ROOT, 'src/schema'), dir, { recursive: true });
    const target = path.join(dir, file);
    fs.writeFileSync(target, edit(fs.readFileSync(target, 'utf8')));
    return dir;
  };

  it('changes when a table is added without a step', () => {
    expect(schemaVersionFor(path.join(ROOT, 'src/schema'))).toBe(SCHEMA_VERSION);
    const added = schemaCopy('tables.js', (text) => text.replace(
      '  // Users table',
      '  database.exec(`CREATE TABLE IF NOT EXISTS discord_notes (user_id TEXT PRIMARY KEY)`);\n\n  // Users table'
    ));
    expect(schemaVersionFor(added)).not.toBe(SCHEMA_VERSION);
  });

  it('is the same on a Windows and a Linux checkout', () => {
    const crlf = schemaCopy('tables.js', (text) => text.replace(/\r?\n/g, '\r\n'));
    const lf = schemaCopy('tables.js', (text) => text.replace(/\r\n/g, '\n'));
    expect(schemaVersionFor(crlf)).toBe(SCHEMA_VERSION);
    expect(schemaVersionFor(lf)).toBe(SCHEMA_VERSION);
  });

  it('does not depend on the order a file system lists the files in', () => {
    const entries = [{ file: 'tables.js', text: 'a' }, { file: 'steps/kind.js', text: 'b' }, { file: 'indexes.js', text: 'c' }];
    expect(hashSchemaFiles([...entries].reverse())).toBe(hashSchemaFiles(entries));
    expect(hashSchemaFiles(entries)).not.toBe(hashSchemaFiles([{ ...entries[0], text: 'z' }, ...entries.slice(1)]));
  });

  it('holds the bot while the database carries another code’s stamp', async () => {
    const shared = new Database(':memory:');
    migrate(shared);
    shared.pragma(`user_version = ${SCHEMA_VERSION + 1}`); // a newer API ran first
    let waits = 0;
    const sleep = async () => {
      waits += 1;
      if (waits > 10) throw new Error('still waiting after the API migrated');
      if (waits === 2) migrate(shared); // the API restarts on this code
    };
    expect(await waitForSchema(shared, { sleep, log: () => {} })).toBe(SCHEMA_VERSION);
    expect(waits).toBe(2);
  });

  it('holds the bot until the API migrates, and the bot changes nothing', async () => {
    const shared = new Database(':memory:');
    const lines = [];
    let waits = 0;
    const sleep = async () => {
      waits += 1;
      if (waits > 10) throw new Error('still waiting after the API migrated');
      expect(shared.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get().n).toBe(0);
      if (waits === 3) migrate(shared); // the API boots
    };

    expect(await waitForSchema(shared, { sleep, log: (line) => lines.push(line) })).toBe(SCHEMA_VERSION);
    expect(waits).toBe(3);
    expect(lines).toEqual([`Waiting for the API to migrate the database: schema 0, need ${SCHEMA_VERSION}.`]);
  });

  it('lets the bot through at once on a current database', async () => {
    const shared = new Database(':memory:');
    migrate(shared);
    const sleep = () => { throw new Error('should not wait'); };
    expect(await waitForSchema(shared, { sleep })).toBe(SCHEMA_VERSION);
  });
});

describe('the bot process', () => {
  it('refuses to start without its env keys, naming each, before it opens the database', () => {
    const dir = scratchDir('fms-bot-env-');
    const missingDb = path.join(dir, 'absent.db');

    const neither = runNode(dir, [BOT], { DB_PATH: missingDb });
    expect(neither.status).toBe(1);
    expect(neither.stderr).toContain('DISCORD_BOT_TOKEN and ANTHROPIC_API_KEY are not set');
    expect(neither.stderr).not.toContain('No database');

    const oneBlank = runNode(dir, [BOT], { DB_PATH: missingDb, DISCORD_BOT_TOKEN: 'token', ANTHROPIC_API_KEY: '  ' });
    expect(oneBlank.status).toBe(1);
    expect(oneBlank.stderr).toContain('ANTHROPIC_API_KEY is not set');
    expect(oneBlank.stderr).not.toContain('DISCORD_BOT_TOKEN');
  });

  it('waits on an old schema without migrating it', async () => {
    const dir = scratchDir('fms-bot-wait-');
    const file = path.join(dir, 'old.db');
    const seed = new Database(file);
    seed.exec('CREATE TABLE users (id TEXT PRIMARY KEY)');
    seed.close();

    const child = spawn(process.execPath, [BOT], {
      cwd: dir,
      env: childEnv(dir, { DB_PATH: file, DISCORD_BOT_TOKEN: 'token', ANTHROPIC_API_KEY: 'key', DISCORD_BOT_DIR: path.join(dir, 'bot') })
    });
    let output = '';
    const exited = new Promise((resolve) => { child.on('exit', resolve); });
    await new Promise((resolve, reject) => {
      const onData = (chunk) => {
        output += chunk;
        if (output.includes('Waiting for the API')) resolve();
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('exit', () => reject(new Error(`bot exited: ${output}`)));
    });
    child.kill();
    await exited;

    const after = new Database(file, { readonly: true });
    expect(schemaVersionOf(after)).toBe(0);
    expect(after.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(({ name }) => name)).toEqual(['users']);
    after.close();
    expect(output).toContain(`schema 0, need ${SCHEMA_VERSION}`);
  });
});

describe('backup and restore under WAL', () => {
  /** Write rows the WAL file still holds when the process ends, as a killed server leaves them. */
  const writeUncheckpointed = (dir, file, username) => {
    const script = `const db=require('better-sqlite3')(process.argv[1]);db.pragma('journal_mode = WAL');db.pragma('wal_autocheckpoint = 0');`
      + `db.prepare("INSERT INTO users (id, username, password) VALUES (?, ?, 'x')").run(process.argv[2], process.argv[2]);process.exit(0)`;
    const result = spawnSync(process.execPath, ['-e', script, file, username], { cwd: ROOT, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(fs.statSync(`${file}-wal`).size).toBeGreaterThan(0);
  };

  const usernames = (file) => {
    const read = new Database(file, { readonly: true });
    const names = read.prepare("SELECT username FROM users WHERE username IN ('in-wal', 'after-backup') ORDER BY username").all().map(({ username }) => username);
    read.close();
    return names;
  };

  it('backs up the rows still in the WAL file, and a restore never replays a stale one', () => {
    const dir = scratchDir('fms-bot-backup-');
    const file = migratedFile(dir);
    writeUncheckpointed(dir, file, 'in-wal');
    const env = { DB_PATH: file, BACKUPS_DIR: path.join(dir, 'backups'), STORAGE_ROOT: path.join(dir, 'storage') };
    // The upload folders a running server always has.
    for (const sub of ['worlds', 'thumbnails', 'avatars', 'pending', 'supporter-private']) {
      fs.mkdirSync(path.join(dir, 'storage', sub), { recursive: true });
    }

    const backup = runNode(dir, [path.join(ROOT, 'src/utils/runBackup.js'), 'kept'], env);
    expect(backup.status, backup.stdout + backup.stderr).toBe(0);
    expect(usernames(path.join(dir, 'backups', 'kept', 'database', 'exotic-dangerous.db'))).toEqual(['in-wal']);

    writeUncheckpointed(dir, file, 'after-backup');
    const restore = runNode(dir, [path.join(ROOT, 'src/utils/runRestore.js'), 'kept'], env);
    expect(restore.status, restore.stdout + restore.stderr).toBe(0);
    expect(usernames(file)).toEqual(['in-wal']);
  });
});
