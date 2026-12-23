import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'module';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import fs from 'fs';
import path from 'path';
import { db, migrate, scratchDir } from './context.js';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * The schema step `server.js` runs before it serves and `npm run init-db` runs before it seeds.
 *
 * A deploy that adds a table or a column must need nothing run by hand: forgetting a migration would
 * otherwise leave the new endpoints answering `no such table` or `no such column`, an outage caused by a
 * step nobody sees until it is missed. These prove the properties that make that safe: it builds a fresh
 * database whole, it brings the oldest database still in the wild to the same shape, it repeats for free,
 * and a step that fails leaves nothing half-done.
 */

/** Every table the schema is responsible for. */
const TABLES = [
  'users', 'worlds', 'comments',
  'messages', 'message_states',
  'policies', 'policy_acceptances', 'agreement_acceptances',
  'feedback', 'feedback_comments', 'feedback_reads', 'feedback_votes',
  'audit_log', 'follows', 'world_likes', 'anonymous_likes', 'install_claims',
  'events', 'event_placements',
  'world_changelog',
  'reports',
  'signals',
  'settings',
  'account_tokens',
  'patreon_links',
  'patreon_pending_links',
  'watermark_marks',
  'hosted_usage',
  'hosted_pause',
  'hosted_provider_spend',
  'discord_usage',
  'discord_ceiling_pause',
  'discord_replies',
  'discord_limit_counts',
  'discord_help_log',
  'funnel_totals',
  'listing_dependencies',
  'listing_compatibility'
];

/**
 * The schema as the oldest database still in the wild has it: every table that later grew a column, in the
 * shape it first shipped with, and nothing that arrived later. Each shape is the current one with the
 * stepped columns taken out, so the only thing between this and the present is the step list.
 */
const OLDEST_SQL = `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    email TEXT,
    status TEXT DEFAULT 'normal',
    account_type TEXT DEFAULT 'normal',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE worlds (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    author_id TEXT NOT NULL,
    thumbnail_file TEXT NOT NULL,
    preview_data TEXT NOT NULL,
    content_file TEXT NOT NULL,
    downloads INTEGER DEFAULT 0,
    comment_count INTEGER DEFAULT 0,
    tags TEXT,
    spoiler INTEGER DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (author_id) REFERENCES users (id)
  );
  CREATE TABLE comments (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    world_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (world_id) REFERENCES worlds (id) ON DELETE CASCADE,
    FOREIGN KEY (author_id) REFERENCES users (id)
  );
  CREATE TABLE world_likes (
    world_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (world_id, user_id),
    FOREIGN KEY (world_id) REFERENCES worlds (id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
  );
  CREATE TABLE feedback (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL DEFAULT 'bug' CHECK (type IN ('bug', 'suggestion')),
    reporter_id TEXT,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    diagnostics TEXT NOT NULL DEFAULT '{}',
    locked_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (reporter_id) REFERENCES users (id) ON DELETE SET NULL
  );
  CREATE TABLE feedback_comments (
    id TEXT PRIMARY KEY,
    feedback_id TEXT NOT NULL,
    author_id TEXT,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (feedback_id) REFERENCES feedback (id) ON DELETE CASCADE,
    FOREIGN KEY (author_id) REFERENCES users (id) ON DELETE SET NULL
  );
  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY,
    action TEXT NOT NULL,
    actor_id TEXT,
    actor_username TEXT,
    actor_was_admin INTEGER NOT NULL DEFAULT 0,
    target_user_id TEXT,
    target_username TEXT,
    target_kind TEXT,
    target_name TEXT,
    snippet TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE events (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL DEFAULT 'announcement' CHECK (type IN ('contest', 'announcement')),
    title TEXT NOT NULL,
    banner_text TEXT NOT NULL,
    body TEXT NOT NULL,
    rules_text TEXT,
    starts_at TEXT NOT NULL,
    ends_at TEXT NOT NULL,
    cancelled_at TEXT,
    start_message_id TEXT,
    end_message_id TEXT,
    winner_message_id TEXT,
    winner_world_id TEXT,
    winner_name TEXT,
    winner_author_name TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (start_message_id) REFERENCES messages (id) ON DELETE SET NULL,
    FOREIGN KEY (end_message_id) REFERENCES messages (id) ON DELETE SET NULL,
    FOREIGN KEY (winner_message_id) REFERENCES messages (id) ON DELETE SET NULL,
    FOREIGN KEY (winner_world_id) REFERENCES worlds (id) ON DELETE SET NULL,
    FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
  );
  CREATE TABLE reports (
    id TEXT PRIMARY KEY,
    reporter_id TEXT,
    target_kind TEXT NOT NULL CHECK (target_kind IN ('listing', 'comment', 'profile')),
    target_id TEXT NOT NULL,
    target_name TEXT,
    target_author_id TEXT,
    target_author_username TEXT,
    target_snippet TEXT,
    category TEXT NOT NULL,
    details TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
    outcome TEXT CHECK (outcome IN ('actioned', 'dismissed')),
    target_gone_at TEXT,
    resolved_at TEXT,
    resolved_by TEXT,
    resolution_note TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (reporter_id) REFERENCES users (id) ON DELETE SET NULL,
    FOREIGN KEY (resolved_by) REFERENCES users (id) ON DELETE SET NULL
  );
`;

const openDatabase = (file = ':memory:') => {
  const database = new Database(file);
  database.pragma('foreign_keys = ON');
  return database;
};

const oldestDatabase = (file) => {
  const database = openDatabase(file);
  database.exec(OLDEST_SQL);
  return database;
};

const tableNames = (database) => database
  .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
  .all()
  .map((row) => row.name);

const columnNames = (database, table) => database
  .prepare(`PRAGMA table_info(${table})`)
  .all()
  .map((row) => row.name);

const byName = (a, b) => a.name.localeCompare(b.name);

/**
 * Everything about a schema that a query can tell apart, with column order left out: a column added by
 * ALTER lands at the end of its table, and the shape is the same shape wherever it sits.
 */
const shapeOf = (database) => Object.fromEntries(tableNames(database).sort().map((table) => [table, {
  // `table_xinfo`, so a generated column is part of the shape.
  columns: database.prepare(`PRAGMA table_xinfo(${table})`).all()
    .map(({ name, type, notnull, dflt_value, pk, hidden }) => ({ name, type, notnull, dflt_value, pk, hidden }))
    .sort(byName),
  foreignKeys: database.prepare(`PRAGMA foreign_key_list(${table})`).all()
    .map(({ table: to, from, to: column, on_update, on_delete }) => ({ from, to, column, on_update, on_delete }))
    .sort((a, b) => a.from.localeCompare(b.from)),
  indexes: database.prepare(
    "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name = ? AND name NOT LIKE 'sqlite_autoindex%'"
  ).all(table).map((row) => row.name).sort()
}]));

/**
 * Run one of the two callers as its own process, the way an operator does, and collect what it printed.
 *
 * A key given as `undefined` is *removed* from the environment rather than passed as the string
 * "undefined", so a test can run the server with something the worker has but a deploy might not. The repo's
 * `.env` loads from any `cwd`; `ENV_FILE` set to a missing file keeps a developer's own keys out.
 */
const runScript = (script, env, { until, cwd = ROOT } = {}) => new Promise((resolve, reject) => {
  const childEnv = { ...process.env, ...env };
  for (const [key, value] of Object.entries(childEnv)) if (value === undefined) delete childEnv[key];

  const child = spawn(process.execPath, [path.resolve(ROOT, script)], {
    cwd,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  const timer = setTimeout(() => {
    child.kill();
    reject(new Error(`${script} did not finish; output so far:\n${output}`));
  }, 15000);
  const onData = (chunk) => {
    output += chunk;
    if (until && output.includes(until)) {
      clearTimeout(timer);
      // Resolve on exit: a dying process still holds the WAL files, so opening the database before then races it.
      child.once('exit', () => resolve({ code: null, output }));
      child.kill();
    }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('exit', (code) => { clearTimeout(timer); resolve({ code, output }); });
  child.on('error', (error) => { clearTimeout(timer); reject(error); });
});

/** A scratch directory holding a database file on the oldest schema, for a process of its own to migrate. */
const oldestOnDisk = () => {
  const dir = scratchDir('fms-schema-');
  const file = path.join(dir, 'old.db');
  oldestDatabase(file).close();
  return { dir, file };
};

describe('the schema step', () => {
  it('creates every table on a fresh database', () => {
    const names = tableNames(db);

    for (const table of TABLES) expect(names).toContain(table);
  });

  it('applies the tables, the seeded rows and the indexes to a fresh database, and nothing to it twice', () => {
    const fresh = openDatabase();

    expect(migrate(fresh)).toEqual(['tables', 'ageGate', 'privacyPolicy', 'placeholderUser', 'usernameTwins', 'hostedGrants', 'hiddenGems', 'hostedRefusals', 'activeInstalls', 'activeInstallTotals', 'mailLog', 'storageDays', 'corefContributions', 'supporterSchedule', 'markPicks', 'installLanguages', 'activeInstallLanguageTotals', 'signalNetworkHash', 'addressBlocks', 'listingFormat', 'tierHistory', 'refusedRequests', 'translationCorrections', 'contributorAgreement', 'translationReview', 'translationModeration', 'linkMemberStatus', 'hostedRefusalPromptType', 'placementAuthors', 'indexes']);
    expect(migrate(fresh)).toEqual([]);

    fresh.close();
  });

  it('seeds the reserved placeholder account, which no password can sign in as', () => {
    // Where a departing account's listings and comments go when they choose to leave the work behind. Both
    // author columns are NOT NULL, so this row is what makes that path possible at all.
    const fresh = openDatabase();
    migrate(fresh);

    const placeholder = fresh.prepare("SELECT * FROM users WHERE username = '[deleted user]'").get();
    expect(placeholder.id).toBe('00000000-0000-4000-8000-000000000000');
    expect(placeholder.status).toBe('system');
    expect(placeholder.password).not.toHaveLength(60); // nothing bcrypt can match

    fresh.close();
  });

  it('seeds the Privacy Policy switched off, and never overwrites it afterwards', () => {
    // The row ships disabled so this server can deploy ahead of the client that answers it; enabling it is
    // the cutover. A boot that overwrote an edited row would undo the owner's wording, or the cutover.
    const fresh = openDatabase();
    migrate(fresh);

    const seeded = fresh.prepare("SELECT * FROM policies WHERE id = 'privacy_policy'").get();
    expect(seeded.enabled).toBe(0);
    expect(seeded.acceptance_version).toBe(2);
    expect(seeded.body).toContain('**Last updated: 22 December 2026**');
    expect(seeded.body).toContain('**Your email address is optional.**');
    expect(seeded.body).toContain('**Your text corrections.**');
    expect(seeded.body).toContain('Once verified, it can also receive password-reset links.');
    expect(seeded.body).toContain('**Amazon SES** (Amazon Web Services, in the United States) delivers verification and password-reset email.');

    // The collection an Anonymous Like makes, which the route may not start before this text is live.
    expect(seeded.body).toContain('\n## Liking while signed out\n');
    expect(seeded.body).toContain('a salted hash of your network address, and a coarse browser family');
    expect(seeded.body).toContain('**We blank the hash and the browser family after 90 days.**');
    expect(seeded.body).toContain('press the heart again on the same copy of the app');
    expect(seeded.body).toContain('**Signing in links your Install to your account**');
    expect(seeded.body).toContain('## Counting active installs');
    expect(seeded.body).toContain('turn off **Daily Check-In**');

    // The Network Kind, which collection may not store before this text is live.
    expect(seeded.body).toContain('\n## The kind of network behind a like\n');
    expect(seeded.body).toContain('**the kind of network the like came from**: a VPN, a hosting network, or Tor.');
    expect(seeded.body).toContain('**lists kept on our own server**. Your address is never sent to anyone');
    expect(seeded.body).toContain('**We blank the kind after 90 days.**');
    expect(seeded.body).toContain('[IPLocate.io](https://www.iplocate.io) under [CC BY-SA 4.0]');
    expect(seeded.body).toContain('- **The address hash and browser family beside a like you gave while signed out:** 90 days.');
    expect(seeded.body).toContain('- **The kind of network beside a like:** 90 days. The like itself stays.');

    fresh.prepare("UPDATE policies SET enabled = 1, body = 'The owner rewrote this.' WHERE id = 'privacy_policy'").run();
    expect(migrate(fresh)).toEqual([]);

    const edited = fresh.prepare("SELECT enabled, body FROM policies WHERE id = 'privacy_policy'").get();
    expect(edited).toEqual({ enabled: 1, body: 'The owner rewrote this.' });

    fresh.close();
  });

  it('seeds the fixed adult-content warning at version one', () => {
    const fresh = openDatabase();
    migrate(fresh);

    const seeded = fresh.prepare("SELECT * FROM policies WHERE id = 'age_gate'").get();
    expect(seeded.enabled).toBe(1);
    expect(seeded.acceptance_version).toBe(1);
    expect(seeded.title).toBe('Adult Content Ahead');
    expect(seeded.body).toContain('at least 18 years old');

    fresh.close();
  });

  it('brings the oldest schema up to the current one, shape for shape', () => {
    // The drift guard. Two paths produce the current schema: the tables step on a fresh database, and
    // every column step on an old one. A column that reaches one path and not the other is the outage
    // this exists to prevent.
    const fresh = openDatabase();
    const legacy = oldestDatabase();

    migrate(fresh);
    migrate(legacy);

    expect(shapeOf(legacy)).toEqual(shapeOf(fresh));
    expect(migrate(legacy)).toEqual([]);

    fresh.close();
    legacy.close();
  });

  it('drops the preview column from an old database, and reports nothing the second time', () => {
    // The column held a base64 copy of the thumbnail already on disk, and nothing ever read it back. The
    // step is the only thing between a live database that still carries it and the fresh shape that does
    // not, so it has to fire once and then be a no-op forever after.
    const legacy = oldestDatabase();
    expect(columnNames(legacy, 'worlds')).toContain('preview_data');

    expect(migrate(legacy)).toContain('dropPreviewData');

    expect(columnNames(legacy, 'worlds')).not.toContain('preview_data');
    expect(migrate(legacy)).toEqual([]);

    legacy.close();
  });

  it('gives an existing like table the claim column, and every stored like a null in it', () => {
    // A live database has a `world_likes` that shipped before Claims existed, so the fresh table's own
    // shape never reaches it. Every like already in it was given as an account, which is what the null
    // says, and the staff view reads the column to tell those from the ones a Claim moved.
    const legacy = oldestDatabase();
    legacy.exec(`
      INSERT INTO users (id, username, password) VALUES ('u1', 'liker', 'x');
      INSERT INTO worlds (id, name, description, author_id, thumbnail_file, preview_data, content_file)
        VALUES ('w1', 'Sedge Landing', 'd', 'u1', 't', '', 'c');
      INSERT INTO world_likes (world_id, user_id, created_at) VALUES ('w1', 'u1', '2026-01-01T00:00:00Z');
    `);
    expect(columnNames(legacy, 'world_likes')).not.toContain('claimed_at');

    expect(migrate(legacy)).toContain('likeClaims');

    expect(legacy.prepare('SELECT claimed_at FROM world_likes').get().claimed_at).toBeNull();
    expect(migrate(legacy)).toEqual([]);

    legacy.close();
  });

  it('gives an existing database the changelog count, set from the entries each listing already has', () => {
    // Without the count, every listing with entries from before the column would read as having none.
    const legacy = oldestDatabase();
    legacy.exec(`
      CREATE TABLE world_changelog (
        id TEXT PRIMARY KEY,
        world_id TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        entry_date TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (world_id) REFERENCES worlds (id) ON DELETE CASCADE
      );
      INSERT INTO users (id, username, password) VALUES ('u1', 'author', 'x');
      INSERT INTO worlds (id, name, description, author_id, thumbnail_file, preview_data, content_file, updated_at)
        VALUES ('w-two', 'Sedge Landing', 'd', 'u1', 't', '', 'c', '2026-01-01T00:00:00.000Z'),
               ('w-none', 'Second Landing', 'd', 'u1', 't', '', 'c', '2026-01-01T00:00:00.000Z');
      INSERT INTO world_changelog (id, world_id, title, body, entry_date, created_at, updated_at)
        VALUES ('e1', 'w-two', 'Update 1', 'b', '2026-08-01', 'x', 'x'),
               ('e2', 'w-two', 'Update 2', 'b', '2026-08-02', 'x', 'x');
    `);
    expect(columnNames(legacy, 'worlds')).not.toContain('changelog_count');

    expect(migrate(legacy)).toContain('changelogCount');

    const counts = legacy.prepare('SELECT id, changelog_count, updated_at FROM worlds ORDER BY id').all();
    expect(counts).toEqual([
      { id: 'w-none', changelog_count: 0, updated_at: '2026-01-01T00:00:00.000Z' },
      { id: 'w-two', changelog_count: 2, updated_at: '2026-01-01T00:00:00.000Z' }
    ]);

    // Once only: a later boot must not count again over a live counter.
    legacy.prepare("UPDATE worlds SET changelog_count = 7 WHERE id = 'w-two'").run();
    expect(migrate(legacy)).toEqual([]);
    expect(legacy.prepare("SELECT changelog_count FROM worlds WHERE id = 'w-two'").get().changelog_count).toBe(7);

    legacy.close();
  });

  it('flags each open report whose target is gone, and no other, once', () => {
    const legacy = oldestDatabase();
    legacy.exec(`
      INSERT INTO users (id, username, password) VALUES ('u-live', 'author', 'x');
      INSERT INTO worlds (id, name, description, author_id, thumbnail_file, preview_data, content_file)
        VALUES ('w-live', 'Sedge Landing', 'd', 'u-live', 't', '', 'c');
      INSERT INTO comments (id, content, world_id, author_id) VALUES ('c-live', 'A remark', 'w-live', 'u-live');
    `);
    const insert = legacy.prepare(`
      INSERT INTO reports (id, target_kind, target_id, category, status, target_gone_at, created_at)
      VALUES (?, ?, ?, 'spam', ?, ?, '2026-08-01T00:00:00.000Z')
    `);
    // A missing target carries the id of a live row of another kind, so a lookup in the wrong table shows.
    insert.run('gone-listing', 'listing', 'c-live', 'open', null);
    insert.run('gone-comment', 'comment', 'u-live', 'open', null);
    insert.run('gone-profile', 'profile', 'w-live', 'open', null);
    insert.run('live-listing', 'listing', 'w-live', 'open', null);
    insert.run('live-comment', 'comment', 'c-live', 'open', null);
    insert.run('live-profile', 'profile', 'u-live', 'open', null);
    insert.run('resolved', 'listing', 'w-gone', 'resolved', null);
    insert.run('flagged', 'listing', 'w-gone', 'open', '2026-08-02T00:00:00.000Z');
    const before = new Date().toISOString();

    expect(migrate(legacy)).toContain('reportTargetsGone');

    const flags = () => Object.fromEntries(legacy.prepare('SELECT id, target_gone_at FROM reports').all()
      .map((row) => [row.id, row.target_gone_at]));
    const after = flags();
    for (const id of ['gone-listing', 'gone-comment', 'gone-profile']) {
      expect(after[id] >= before && after[id] <= new Date().toISOString(), id).toBe(true);
    }
    expect(after).toMatchObject({
      'live-listing': null,
      'live-comment': null,
      'live-profile': null,
      resolved: null,
      flagged: '2026-08-02T00:00:00.000Z'
    });
    expect(legacy.prepare("SELECT DISTINCT status FROM reports WHERE id <> 'resolved'").all()).toEqual([{ status: 'open' }]);

    expect(migrate(legacy)).toEqual([]);
    expect(flags()).toEqual(after);

    legacy.close();
  });

  it('runs the podium rebuild before the framing column, or the rebuild would drop it', () => {
    // The one pair of steps with an order between them: the podium step rebuilds `events` from a fixed
    // column list, so a column added to that table before it goes with the old table.
    const legacy = oldestDatabase();

    migrate(legacy);

    const columns = columnNames(legacy, 'events');
    expect(columns).toContain('poster_placement');
    expect(columns).not.toContain('winner_name');

    legacy.close();
  });

  it('links the winner of a database from before the podium to its account', () => {
    // No listing, so only the match by name links it. That match runs in the boot that adds the column.
    const legacy = oldestDatabase();
    // The oldest shape leaves out `messages`, which an event points at.
    legacy.pragma('foreign_keys = OFF');
    legacy.exec(`
      INSERT INTO users (id, username, password) VALUES ('u1', 'sedgewright', 'x');
      INSERT INTO events (id, type, title, banner_text, body, starts_at, ends_at, winner_name, winner_author_name, created_at, updated_at)
        VALUES ('e1', 'contest', 'Autumn Ruins', 'b', 'b', '2025-10-01', '2025-10-31', 'The Long Thaw', 'sedgewright', '2025-10-01', '2025-11-02');
    `);
    legacy.pragma('foreign_keys = ON');

    migrate(legacy);

    expect(legacy.prepare('SELECT place, world_name, author_id, author_name FROM event_placements').all())
      .toEqual([{ place: 1, world_name: 'The Long Thaw', author_id: 'u1', author_name: 'sedgewright' }]);

    legacy.close();
  });

  it('leaves existing rows alone when it runs again', () => {
    // Every boot after the first re-runs this, so it has to be a no-op over real data. `setup.js` clears
    // the seeded policy after each test, so put the database back to current before asking for nothing.
    migrate(db);
    db.prepare("INSERT INTO users (id, username, password) VALUES ('u-keep', 'keeper', 'x')").run();

    expect(migrate(db)).toEqual([]);

    expect(db.prepare("SELECT username FROM users WHERE id = 'u-keep'").get().username).toBe('keeper');
  });

  it('rolls a failed step back whole, names it, and runs nothing after it', () => {
    // A column that differs from a stepped one only in case slips past the name check and fails at the
    // ALTER, after the step has already added its first two columns. Those two must not survive: a step
    // that half-applies leaves a database no later run can recognize.
    const legacy = oldestDatabase();
    legacy.exec('ALTER TABLE worlds ADD COLUMN Quarantine_Extended INTEGER');

    expect(() => migrate(legacy)).toThrow(/quarantine/);

    const worlds = columnNames(legacy, 'worlds');
    expect(worlds).toContain('kind'); // the step before it stays applied
    expect(worlds).not.toContain('quarantined_at'); // its own work is rolled back
    expect(columnNames(legacy, 'users')).not.toContain('avatar_file'); // the step after it never ran

    legacy.close();
  });

  it('gives an existing account the suspension end, leaving a standing suspension with no end', () => {
    // Accounts suspended before this column stay suspended until staff decide otherwise.
    const legacy = oldestDatabase();
    legacy.prepare("INSERT INTO users (id, username, password, status) VALUES ('u-held', 'held', 'x', 'suspended')").run();

    expect(migrate(legacy)).toContain('suspensionEnd');

    expect(legacy.prepare("SELECT status, suspended_until FROM users WHERE id = 'u-held'").get())
      .toEqual({ status: 'suspended', suspended_until: null });

    legacy.close();
  });

  it('counts every existing listing as approved and live since it was created, once', () => {
    // Launch starts with an empty queue. A later boot must not fill the listed time a pending listing
    // holds empty on purpose.
    const legacy = oldestDatabase();
    legacy.exec(`
      INSERT INTO users (id, username, password) VALUES ('u1', 'author', 'x');
      INSERT INTO worlds (id, name, description, author_id, thumbnail_file, preview_data, content_file, created_at)
        VALUES ('w1', 'Sedge Landing', 'd', 'u1', 't', '', 'c', '2025-06-01 12:00:00');
    `);

    expect(migrate(legacy)).toEqual(expect.arrayContaining(['moderationState', 'auditTarget']));
    expect(legacy.prepare("SELECT moderation_state, moderation_queued_at, listed_at FROM worlds WHERE id = 'w1'").get())
      .toEqual({ moderation_state: 'approved', moderation_queued_at: null, listed_at: '2025-06-01 12:00:00' });

    legacy.prepare("UPDATE worlds SET moderation_state = 'pending', listed_at = NULL WHERE id = 'w1'").run();
    expect(migrate(legacy)).toEqual([]);
    expect(legacy.prepare("SELECT moderation_state, listed_at FROM worlds WHERE id = 'w1'").get())
      .toEqual({ moderation_state: 'pending', listed_at: null });

    legacy.close();
  });

  it('leaves every existing account untrusted', () => {
    const legacy = oldestDatabase();
    legacy.prepare("INSERT INTO users (id, username, password) VALUES ('u1', 'author', 'x')").run();

    expect(migrate(legacy)).toContain('trustedAt');
    expect(legacy.prepare("SELECT trusted_at FROM users WHERE id = 'u1'").get()).toEqual({ trusted_at: null });
    expect(migrate(legacy)).toEqual([]);

    legacy.close();
  });

  it('gives every existing account an empty Account Language', () => {
    const legacy = oldestDatabase();
    legacy.prepare("INSERT INTO users (id, username, password) VALUES ('u1', 'author', 'x')").run();

    expect(migrate(legacy)).toContain('accountLanguage');
    expect(legacy.prepare("SELECT language FROM users WHERE id = 'u1'").get()).toEqual({ language: null });
    expect(migrate(legacy)).toEqual([]);

    legacy.close();
  });

  it('leaves every existing listing unpinned', () => {
    const legacy = oldestDatabase();
    legacy.prepare("INSERT INTO users (id, username, password) VALUES ('u1', 'author', 'x')").run();
    legacy.prepare(
      "INSERT INTO worlds (id, name, description, author_id, thumbnail_file, preview_data, content_file) VALUES ('w1', 'World', 'd', 'u1', 't', '', 'c')"
    ).run();

    expect(migrate(legacy)).toContain('pinnedAt');
    expect(legacy.prepare("SELECT pinned_at FROM worlds WHERE id = 'w1'").get()).toEqual({ pinned_at: null });
    expect(migrate(legacy)).toEqual([]);

    legacy.close();
  });

  it('numbers the threads already there in creation order, ties broken by id, once', () => {
    const legacy = oldestDatabase();
    legacy.exec(`
      INSERT INTO feedback (id, type, title, category, body, created_at, updated_at) VALUES
        ('t-late', 'bug', 'Late', 'crash', 'b', '2026-03-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z'),
        ('t-b', 'suggestion', 'Tied b', 'gameplay', 'b', '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z'),
        ('t-a', 'suggestion', 'Tied a', 'gameplay', 'b', '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z'),
        ('t-first', 'bug', 'First', 'crash', 'b', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    `);

    expect(migrate(legacy)).toContain('feedbackNumber');

    const numbered = legacy.prepare('SELECT id, number FROM feedback ORDER BY number').all();
    expect(numbered).toEqual([
      { id: 't-first', number: 1 },
      { id: 't-a', number: 2 },
      { id: 't-b', number: 3 },
      { id: 't-late', number: 4 }
    ]);

    // The counter starts at the highest backfilled number, so the next thread is 5.
    expect(legacy.prepare('SELECT last_number FROM feedback_sequence').get()).toEqual({ last_number: 4 });

    // Once only: a later boot must not renumber over live numbers.
    legacy.prepare("UPDATE feedback SET number = 9 WHERE id = 't-first'").run();
    expect(migrate(legacy)).toEqual([]);
    expect(legacy.prepare("SELECT number FROM feedback WHERE id = 't-first'").get().number).toBe(9);
    expect(legacy.prepare('SELECT last_number FROM feedback_sequence').get()).toEqual({ last_number: 4 });

    legacy.close();
  });

  it('refuses a second thread with a number already taken', () => {
    const fresh = openDatabase();
    migrate(fresh);
    const insert = fresh.prepare(`
      INSERT INTO feedback (id, title, category, body, number, created_at, updated_at)
      VALUES (?, 't', 'other', 'b', ?, 'x', 'x')
    `);
    insert.run('a', 1);

    expect(() => insert.run('b', 1)).toThrow(/UNIQUE/);

    fresh.close();
  });

  it('gives the audit log a target id, null on every entry already there', () => {
    const legacy = oldestDatabase();
    legacy.exec("INSERT INTO audit_log (action, created_at) VALUES ('listing_deleted', '2025-06-01T00:00:00.000Z')");

    migrate(legacy);

    expect(legacy.prepare('SELECT target_id FROM audit_log').get()).toEqual({ target_id: null });

    legacy.close();
  });

  it('rolls the podium rebuild back whole when it fails partway', () => {
    // The one step that carries its own transaction. A leftover scratch table makes the rebuild throw
    // after the rename and the new column have already run; both must be gone afterwards.
    const legacy = oldestDatabase();
    legacy.exec('CREATE TABLE events_rebuilt (id TEXT PRIMARY KEY)');

    expect(() => migrate(legacy)).toThrow(/eventPlacements/);

    const events = columnNames(legacy, 'events');
    expect(events).toContain('poster_color'); // the step before it stays applied
    expect(events).toContain('winner_message_id'); // its rename is rolled back
    expect(events).not.toContain('results_announced_at'); // its column is rolled back
    expect(legacy.pragma('foreign_keys', { simple: true })).toBe(1); // enforcement is restored

    legacy.close();
  });

  it('gives an existing database the verification column, the token table and the unique address', () => {
    // The one migration in this feature that could fail on the live database: it constrains a column that
    // has been there, unconstrained, since the first release. Nothing ever wrote to it, so the index goes
    // on without a data pass — and once it is on, the constraint is the database's rather than a check
    // some route has to remember to make.
    const legacy = oldestDatabase();

    expect(migrate(legacy)).toContain('emailVerification');

    expect(columnNames(legacy, 'users')).toContain('email_verified_at');
    expect(tableNames(legacy)).toContain('account_tokens');
    legacy.prepare("INSERT INTO users (id, username, password, email) VALUES ('u-1', 'first', 'x', 'One@Example.test')").run();
    expect(() => legacy
      .prepare("INSERT INTO users (id, username, password, email) VALUES ('u-2', 'second', 'x', 'one@example.TEST')")
      .run()).toThrow(/UNIQUE/);
    // Most accounts have no address at all, and the index must not make the second of them a duplicate.
    legacy.prepare("INSERT INTO users (id, username, password) VALUES ('u-3', 'third', 'x')").run();
    legacy.prepare("INSERT INTO users (id, username, password) VALUES ('u-4', 'fourth', 'x')").run();

    legacy.close();
  });

  it('stamps every existing address as set at the migration, unmarked, once', () => {
    // A bounce for a mail sent before the migration then marks nothing, the safe side for an address
    // that may have changed since.
    const legacy = oldestDatabase();
    legacy.prepare("INSERT INTO users (id, username, password, email) VALUES ('u-old', 'old', 'x', 'old@example.test')").run();
    const before = new Date().toISOString();

    expect(migrate(legacy)).toContain('emailMarker');

    const row = legacy.prepare("SELECT email_set_at, email_marker, email_marked_at FROM users WHERE id = 'u-old'").get();
    expect(row.email_set_at >= before).toBe(true);
    expect(row).toMatchObject({ email_marker: null, email_marked_at: null });
    expect(migrate(legacy)).not.toContain('emailMarker');

    legacy.close();
  });

  it('takes an outstanding link with the account it belongs to', () => {
    // Erasure deletes the user row and leaves the rest to the cascades. A verification link that outlived
    // its account would be a row pointing at nothing that an erased address could still be proven with.
    const legacy = oldestDatabase();
    migrate(legacy);
    legacy.prepare("INSERT INTO users (id, username, password) VALUES ('u-1', 'first', 'x')").run();
    legacy.prepare(`
      INSERT INTO account_tokens (id, user_id, purpose, token_hash, expires_at, created_at)
      VALUES ('t-1', 'u-1', 'verify', 'a-hash', '2099-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    `).run();

    legacy.prepare("DELETE FROM users WHERE id = 'u-1'").run();

    expect(legacy.prepare('SELECT COUNT(*) AS count FROM account_tokens').get().count).toBe(0);

    legacy.close();
  });

  it('indexes the columns the catalog filters on', () => {
    const indexes = db
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='worlds'")
      .all()
      .map((row) => row.name);

    expect(indexes).toEqual(expect.arrayContaining(['idx_worlds_kind', 'idx_worlds_quarantine', 'idx_worlds_contest']));
  });

  describe('the reserved-name step', () => {
    /** Runs the boot and keeps what it printed. */
    const boot = (database) => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const applied = migrate(database);
        return { applied, lines: log.mock.calls.map(([line]) => line) };
      } finally {
        log.mockRestore();
      }
    };

    const flaggedIds = (database) => database
      .prepare('SELECT id FROM users WHERE username_rename_required = 1 ORDER BY id')
      .all()
      .map((row) => row.id);

    /** A current database holding accounts made before the list. Rows are `[id, username, role, status]`. */
    const withAccounts = (rows) => {
      const database = openDatabase();
      migrate(database);
      const insert = database.prepare(
        'INSERT INTO users (id, username, password, account_type, status) VALUES (?, ?, ?, ?, ?)'
      );
      for (const row of rows) insert.run(row[0], row[1], 'x', row[2], row[3] ?? 'normal');
      return database;
    };

    it('flags each non-staff holder of a folded reserved name, and logs the count', () => {
      const database = withAccounts([
        ['capitals', 'Admin', 'normal'],
        ['suspended', 'formamorph', 'normal', 'suspended'],
        ['no-role', 'SYSTEM', null],
        ['contains', 'adminfan', 'normal'],
        ['split', 'ad min', 'normal'],
        ['similar', 'mod-team', 'normal']
      ]);

      expect(boot(database)).toEqual({
        applied: ['reservedNames'],
        lines: ['Schema: reservedNames flagged 3 accounts for rename', 'Schema: applied reservedNames']
      });
      expect(flaggedIds(database)).toEqual(['capitals', 'no-role', 'suspended']);
      database.close();
    });

    it('never flags a staff account that holds a listed name', () => {
      const database = withAccounts([
        ['a-mod', 'Mod', 'mod'],
        ['a-dev', 'official', 'dev'],
        ['an-admin', 'ADMINISTRATOR', 'admin']
      ]);

      expect(boot(database)).toEqual({ applied: [], lines: [] });
      expect(flaggedIds(database)).toEqual([]);
      database.close();
    });

    it('changes and logs nothing on the next boot, and leaves the rename gate setting alone', () => {
      const database = withAccounts([['holder', 'Staff', 'normal'], ['root', 'admin', 'admin']]);
      const settings = () => database.prepare('SELECT * FROM settings ORDER BY key').all();
      const before = settings();
      boot(database);

      expect(boot(database)).toEqual({ applied: [], lines: [] });
      expect(flaggedIds(database)).toEqual(['holder']);
      expect(settings()).toEqual(before);
      database.close();
    });

    it('flags an account demoted from staff on the next boot, and keeps the flag on one made staff', () => {
      const database = withAccounts([['demoted', 'support', 'mod'], ['promoted', 'Staff', 'normal']]);
      boot(database);
      database.prepare("UPDATE users SET account_type = 'normal' WHERE id = 'demoted'").run();
      database.prepare("UPDATE users SET account_type = 'mod' WHERE id = 'promoted'").run();

      expect(boot(database).applied).toEqual(['reservedNames']);
      expect(flaggedIds(database)).toEqual(['demoted', 'promoted']);
      database.close();
    });
  });

  it('does not seed the admin account', () => {
    // The seed is deliberately left out of the boot path: a server that invents an account with a
    // default password on every boot is a hazard, and `npm run init-db` still does it on a new install.
    // The reserved placeholder is the only row a migration ever puts in this table, and it can't log in.
    db.prepare('DELETE FROM users').run();

    migrate(db);

    const seeded = db.prepare('SELECT username FROM users').all().map((row) => row.username);
    expect(seeded).toEqual(['[deleted user]']);
  });

  it('is followed, before the server listens, by the lift of every ended suspension', async () => {
    const dir = scratchDir('fms-lift-');
    const file = path.join(dir, 'boot.db');
    const before = openDatabase(file);
    migrate(before);
    before.prepare(`INSERT INTO users (id, username, password, status, suspended_until)
      VALUES ('ended', 'ended-account', 'x', 'suspended', ?)`).run(new Date(Date.now() - 60_000).toISOString());
    before.close();

    await runScript('src/server.js', {
      DB_PATH: file,
      STORAGE_ROOT: path.join(dir, 'storage'),
      PORT: '0',
      NODE_ENV: 'test'
    }, { until: 'Server running' });

    const after = openDatabase(file);
    expect(after.prepare("SELECT status, suspended_until FROM users WHERE id = 'ended'").get())
      .toEqual({ status: 'normal', suspended_until: null });
    after.close();
  }, 20000);

  it('is what the server runs before it listens', async () => {
    const { dir, file } = oldestOnDisk();

    const { output } = await runScript('src/server.js', {
      DB_PATH: file,
      STORAGE_ROOT: path.join(dir, 'storage'),
      PORT: '0',
      NODE_ENV: 'test'
    }, { until: 'Server running' });

    expect(output).not.toContain('Schema setup failed');
    const migrated = openDatabase(file);
    expect(columnNames(migrated, 'worlds')).toContain('kind');
    expect(tableNames(migrated)).toContain('reports');
    // The seeded policy reaches a real deploy, not only the suite's own migrate.
    expect(migrated.prepare("SELECT enabled FROM policies WHERE id = 'privacy_policy'").get().enabled).toBe(0);
    // Serving never invents an owner: the seed belongs to init-db alone. The placeholder is not one.
    expect(migrated.prepare("SELECT COUNT(*) AS count FROM users WHERE status <> 'system'").get().count).toBe(0);
    migrated.close();
  }, 20000);

  it('refuses to start at all without the Signal salt, before it touches the database', async () => {
    // Worth stopping for: an unsalted hash of an address is a lookup table away from the address, so a
    // deploy that forgets the salt must not write one row. `ENV_FILE` names a missing file so the repo's own `.env` cannot hand the salt back.
    const { dir, file } = oldestOnDisk();

    const { code, output } = await runScript('src/server.js', {
      SIGNAL_SALT: undefined,
      ENV_FILE: path.join(dir, '.env'),
      DB_PATH: file,
      STORAGE_ROOT: path.join(dir, 'storage'),
      PORT: '0',
      NODE_ENV: 'test'
    }, { cwd: dir });

    expect(code).toBe(1);
    expect(output).toContain('SIGNAL_SALT is not set');
    expect(output).not.toContain('Server running');
    // Nothing ran: the schema step is after the check, so the oldest database is still the oldest.
    const untouched = openDatabase(file);
    expect(tableNames(untouched)).not.toContain('signals');
    expect(columnNames(untouched, 'worlds')).not.toContain('kind');
    untouched.close();
  }, 20000);

  it('refuses to start without the token secret, which would answer every session 401', async () => {
    const { dir, file } = oldestOnDisk();

    const { code, output } = await runScript('src/server.js', {
      JWT_SECRET: undefined,
      ENV_FILE: path.join(dir, '.env'),
      DB_PATH: file,
      STORAGE_ROOT: path.join(dir, 'storage'),
      PORT: '0',
      NODE_ENV: 'test'
    }, { cwd: dir });

    expect(code).toBe(1);
    expect(output).toContain('JWT_SECRET is not set');
    expect(output).not.toContain('Server running');
  }, 20000);

  it('starts with the salt set', async () => {
    // The other half of the guard: it refuses for the one reason and not because it refuses.
    const { dir, file } = oldestOnDisk();

    const { output } = await runScript('src/server.js', {
      SIGNAL_SALT: 'a-boot-salt',
      DB_PATH: file,
      STORAGE_ROOT: path.join(dir, 'storage'),
      PORT: '0',
      NODE_ENV: 'test'
    }, { until: 'Server running', cwd: dir });

    expect(output).toContain('Server running');
  }, 20000);

  it('is what init-db runs, ahead of the admin seed', async () => {
    const { dir, file } = oldestOnDisk();

    const { code, output } = await runScript('src/utils/initDb.js', {
      DB_PATH: file,
      STORAGE_ROOT: path.join(dir, 'storage'),
      ADMIN_USERNAME: 'owner',
      ADMIN_PASSWORD: 'a-real-password-for-tests',
      ADMIN_EMAIL: 'owner@example.com'
    });

    expect(code, output).toBe(0);
    const migrated = openDatabase(file);
    expect(columnNames(migrated, 'users')).toContain('token_version');
    expect(migrated.prepare("SELECT account_type FROM users WHERE username = 'owner'").get().account_type).toBe('admin');
    migrated.close();
  }, 20000);
});
