import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import path from 'path';
import { app, request, db, migrate, scratchDir } from './context.js';
import { createUser, authHeader, fromItsOwnAddress } from './helpers.js';

const require = createRequire(import.meta.url);
const { REFERENCES } = require('../src/models/AccountReferences');
const { openDatabase } = require('../src/config/sqlite');
const deleteUser = require('../src/utils/deleteUser');

/**
 * The list of account references against the live schema, and the transaction each operation runs in. What a
 * rename, a merge and an Erasure do is covered in their own suites.
 */

/** What a column that points at an account is called. */
const ACCOUNT_NAME = /(^|_)(user|account|author|owner|creator|sender|recipient|reporter|resolver|reviewer|editor|actor|admin|mod|staff|player|asker|member|follower|followed)(_|$)|username|_by$/;

/** Columns whose name fits and that hold no account. */
const NOT_ACCOUNTS = [
  // The account itself.
  'users.username',
  'users.username_key',
  'users.username_rename_required',
  'users.account_type',
  // What an account was at the time, or how a Notice is signed.
  'audit_log.actor_was_admin',
  'audit_log.actor_role',
  'feedback.reporter_role',
  'feedback_comments.author_role',
  'messages.sender_as',
  // The player's character in the passage, not a person.
  'coref_contributions.player_id',
  // Patreon's own IDs and status.
  'patreon_links.member_status',
  'patreon_links.patreon_user_id',
  'patreon_pending_links.patreon_user_id',
  // Discord user IDs, and what belongs to a Discord message.
  'discord_ceiling_pause.lifted_by',
  'discord_help_log.author_id',
  'discord_ignored_players.player_id',
  'discord_limit_counts.player_id',
  'discord_notes.player_id',
  'discord_reactions.user_id',
  'discord_replies.player_id',
  'discord_replies.player_message_id',
  'discord_saved_answer_posts.author_id',
  'discord_saved_answers.asker_id',
  'discord_saved_answers.used_user_post',
  'discord_threads.asker_id',
  'discord_usage.player_id'
];

const isAccountColumn = (table, column) =>
  !NOT_ACCOUNTS.includes(`${table}.${column}`) && ACCOUNT_NAME.test(column);

/** Every `table.column` in the live schema, with the delete rule of its foreign key to `users`, or null. */
const liveColumns = () => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
  .flatMap(({ name: table }) => {
    const keys = db.prepare(`PRAGMA foreign_key_list(${table})`).all().filter((key) => key.table === 'users');
    return db.prepare(`PRAGMA table_xinfo(${table})`).all().map(({ name: column }) => ({
      table, column, name: `${table}.${column}`, onDelete: keys.find((key) => key.from === column)?.on_delete ?? null
    }));
  });

const unnamedColumns = () => liveColumns()
  .filter(({ table, column, name, onDelete }) => !REFERENCES[name] && (onDelete || isAccountColumn(table, column)))
  .map(({ name }) => name);

describe('the list of account references', () => {
  it('names every column that holds an account', () => {
    expect(unnamedColumns()).toEqual([]);
  });

  it.each([
    ['a foreign key, whatever its name', 'judge TEXT REFERENCES users (id) ON DELETE CASCADE', 'judge'],
    ['an account ID without a foreign key', 'granted_by TEXT', 'granted_by'],
    ['a copy of a username', 'author_name TEXT', 'author_name']
  ])('misses %s until it has an entry', (_label, sql, column) => {
    db.exec(`CREATE TABLE scratch_refs (${sql})`);
    try {
      expect(unnamedColumns()).toEqual([`scratch_refs.${column}`]);
    } finally {
      db.exec('DROP TABLE scratch_refs');
    }
  });

  it('names only columns that exist, each with the delete rule the schema has', () => {
    const live = Object.fromEntries(liveColumns().map(({ name, onDelete }) => [name, onDelete]));
    const listed = Object.fromEntries(Object.entries(REFERENCES).map(([name, { onDelete }]) => [name, onDelete]));

    expect(Object.fromEntries(Object.keys(listed).map((name) => [name, live[name]]))).toEqual(listed);
  });

  it('has a rule for each operation in every entry', () => {
    for (const [name, entry] of Object.entries(REFERENCES)) {
      for (const operation of ['rename', 'merge', 'erase']) expect(entry[operation], `${name} ${operation}`).toBeTruthy();
    }
  });
});

describe('a foreign key without an entry', () => {
  const withUnnamedKey = async (user, run) => {
    db.exec('CREATE TABLE scratch_refs (user_id TEXT REFERENCES users (id) ON DELETE CASCADE)');
    db.prepare('INSERT INTO scratch_refs VALUES (?)').run(user.id);
    try {
      await run();
    } finally {
      db.exec('DROP TABLE scratch_refs');
    }
  };

  it('stops no rename', async () => {
    const user = createUser({ username: 'wren hallow!', renameRequired: true });

    await withUnnamedKey(user, async () => {
      const res = await fromItsOwnAddress(
        request(app).post('/api/auth/username').set(authHeader(user)).send({ username: 'wren_hallow' })
      );
      expect(res.status).toBe(200);
    });
  });

  it('stops no Erasure, and its delete rule applies', async () => {
    const user = createUser({ username: 'wren_hallow' });

    await withUnnamedKey(user, async () => {
      expect((await deleteUser('wren_hallow')).success).toBe(true);
      expect(db.prepare('SELECT * FROM scratch_refs').all()).toEqual([]);
    });
  });
});

describe('while another process writes', () => {
  const ROOT = fileURLToPath(new URL('..', import.meta.url));

  /** Says `ready`, runs one operation as its caller does, then prints the username that it read. */
  const CHILD = `
    const { writeSync } = require('fs');
    const [operation, root] = process.argv.slice(1);
    const references = require(root + '/src/models/AccountReferences');
    const { eraseUser } = require(root + '/src/utils/eraseUser');
    require(root + '/src/utils/fileStorage').initStorage();
    writeSync(1, 'ready ');
    const run = {
      rename: async () => references.rename('main', 'wren_chosen'),
      merge: async () => references.merge('spare', 'main', { dryRun: false }).into,
      erase: () => eraseUser({ id: 'main' })
    }[operation];
    run().then((account) => writeSync(1, account.username));
  `;

  const seed = () => {
    const dir = scratchDir('fms-refs-');
    const file = path.join(dir, 'live.db');
    const database = openDatabase(file);
    migrate(database);
    database.prepare(`
      INSERT INTO users (id, username, password, username_rename_required)
      VALUES ('main', 'wren_hallow', '*', 1), ('spare', 'wren_spare', '*', 0)
    `).run();
    return { dir, file, database };
  };

  // A transaction that starts with a read fails here: its view is stale once the other write commits.
  it.each(['rename', 'merge', 'erase'])('a %s waits, then uses the account as that write left it', async (operation) => {
    const { dir, file, database } = seed();
    database.exec("BEGIN IMMEDIATE; UPDATE users SET username = 'wren_meanwhile' WHERE id = 'main'");

    const child = spawn(process.execPath, ['-e', CHILD, operation, ROOT], {
      env: { ...process.env, DB_PATH: file, STORAGE_ROOT: dir }
    });
    let output = '';
    child.stderr.on('data', (chunk) => { output += chunk; });
    const exited = new Promise((resolve) => { child.once('close', resolve); });
    const ready = new Promise((resolve) => {
      child.stdout.on('data', (chunk) => { output += chunk; if (output.includes('ready')) resolve(); });
    });
    try {
      await Promise.race([ready, exited]);
      // Long enough for the child to reach the lock.
      await new Promise((resolve) => { setTimeout(resolve, 200); });
      expect(output).toBe('ready ');
    } finally {
      database.exec('COMMIT');
      await exited;
      database.close();
    }

    expect(output).toBe('ready wren_meanwhile');
  });
});
