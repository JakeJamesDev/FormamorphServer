import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const step = require('../src/schema/steps/discordScreen');
const transcriptionStep = require('../src/schema/steps/discordTranscription');
const threadIdStep = require('../src/schema/steps/discordThreadId');
const threadCallsStep = require('../src/schema/steps/discordThreadCalls');
const solvedStep = require('../src/schema/steps/discordSolved');
const judgedStep = require('../src/schema/steps/discordJudged');
const staffStep = require('../src/schema/steps/discordStaff');
const erasedStep = require('../src/schema/steps/discordErased');
const failuresStep = require('../src/schema/steps/discordScreenFailures');
const owedStep = require('../src/schema/steps/discordImageReadOwed');

/** The #help log and reply counts as a live server holds them before the check's verdict had a column. */
const LEGACY_SQL = `
  CREATE TABLE discord_limit_counts (
    id INTEGER PRIMARY KEY,
    player_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    limit_window TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE discord_help_log (
    message_id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    content TEXT NOT NULL,
    reply_to TEXT,
    created_at TEXT NOT NULL
  );
`;

describe('the discordScreen step', () => {
  it('marks each logged message from the reply its check led to, and leaves the rest unchecked', () => {
    const database = new Database(':memory:');
    database.exec(LEGACY_SQL);
    const log = database.prepare("INSERT INTO discord_help_log VALUES (?, 'c', 'p', 'text', NULL, '2026-12-01')");
    const count = database.prepare("INSERT INTO discord_limit_counts (player_id, message_id, kind, created_at) VALUES ('p', ?, ?, '2026-12-01')");
    for (const id of ['declined', 'answered', 'handed', 'image', 'over', 'silent']) log.run(id);
    count.run('declined', 'decline');
    count.run('answered', 'answer');
    count.run('handed', 'handoff');
    count.run('image', 'image');
    count.run('over', 'reaction');

    expect(step.apply(database)).toBe(true);
    const screens = Object.fromEntries(database.prepare('SELECT message_id, screen FROM discord_help_log').all()
      .map((row) => [row.message_id, row.screen]));
    expect(screens).toEqual({ declined: 'explicit', answered: 'clean', handed: 'clean', image: null, over: null, silent: null });
    expect(step.apply(database)).toBe(false);
  });
});

describe('the discordImageReadOwed step', () => {
  it('adds an unset owed-read mark to each logged message, once', () => {
    const database = new Database(':memory:');
    database.exec(LEGACY_SQL);
    database.prepare("INSERT INTO discord_help_log VALUES ('m', 'c', 'p', 'text', NULL, '2026-12-01')").run();

    expect(owedStep.apply(database)).toBe(true);
    expect(database.prepare('SELECT image_read_owed FROM discord_help_log').get()).toEqual({ image_read_owed: null });
    expect(owedStep.apply(database)).toBe(false);
  });
});

describe('the discordScreenFailures step', () => {
  it('starts each logged message at no failure and keeps its verdict, once', () => {
    const database = new Database(':memory:');
    database.exec(LEGACY_SQL);
    database.exec('ALTER TABLE discord_help_log ADD COLUMN screen TEXT');
    const log = database.prepare("INSERT INTO discord_help_log VALUES (?, 'c', 'p', 'text', NULL, '2026-12-01', ?)");
    for (const screen of ['failed', 'explicit', 'clean', null]) log.run(`m-${screen}`, screen);

    expect(failuresStep.apply(database)).toBe(true);
    expect(database.prepare('SELECT screen, screen_failures FROM discord_help_log ORDER BY rowid').all())
      .toEqual(['failed', 'explicit', 'clean', null].map((screen) => ({ screen, screen_failures: 0 })));
    database.prepare("UPDATE discord_help_log SET screen_failures = 2 WHERE screen = 'failed'").run();
    expect(failuresStep.apply(database)).toBe(false);
    expect(database.prepare("SELECT screen_failures FROM discord_help_log WHERE screen = 'failed'").get()).toEqual({ screen_failures: 2 });
  });
});

describe('the discordThreadId step', () => {
  it('adds an unset thread to each logged message, once', () => {
    const database = new Database(':memory:');
    database.exec(LEGACY_SQL);
    database.prepare("INSERT INTO discord_help_log VALUES ('m', 'c', 'p', 'text', NULL, '2026-12-01')").run();

    expect(threadIdStep.apply(database)).toBe(true);
    expect(database.prepare('SELECT thread_id FROM discord_help_log').get()).toEqual({ thread_id: null });
    expect(threadIdStep.apply(database)).toBe(false);
  });
});

describe('the discordThreadCalls step', () => {
  it('gives each stored thread no hand-off and each logged message an unknown image count, once', () => {
    const database = new Database(':memory:');
    database.exec(LEGACY_SQL);
    database.exec(`
      CREATE TABLE discord_threads (
        thread_id TEXT PRIMARY KEY, asker_id TEXT, title TEXT, archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
      );
      INSERT INTO discord_threads (thread_id, created_at) VALUES ('t', '2026-12-01');
      INSERT INTO discord_help_log VALUES ('m', 'c', 'p', 'text', NULL, '2026-12-01');
    `);

    expect(threadCallsStep.apply(database)).toBe(true);
    expect(database.prepare('SELECT handed_off FROM discord_threads').get()).toEqual({ handed_off: 0 });
    expect(database.prepare('SELECT image_count FROM discord_help_log').get()).toEqual({ image_count: null });
    expect(threadCallsStep.apply(database)).toBe(false);
  });
});

describe('the discordSolved step', () => {
  it('leaves each stored thread unsolved, with no ✅ and no button, and each post unrated, once', () => {
    const database = new Database(':memory:');
    database.exec(`
      CREATE TABLE discord_threads (thread_id TEXT PRIMARY KEY, created_at TEXT NOT NULL);
      CREATE TABLE discord_replies (message_id TEXT PRIMARY KEY, created_at TEXT NOT NULL);
      INSERT INTO discord_threads VALUES ('t', '2026-12-01');
      INSERT INTO discord_replies VALUES ('m', '2026-12-01');
    `);

    expect(solvedStep.apply(database)).toBe(true);
    expect(database.prepare('SELECT solved, mark_channel_id, mark_id, button_post_id FROM discord_threads').get())
      .toEqual({ solved: 0, mark_channel_id: null, mark_id: null, button_post_id: null });
    expect(database.prepare('SELECT rated FROM discord_replies').get()).toEqual({ rated: 0 });
    expect(solvedStep.apply(database)).toBe(false);
  });
});

describe('the discordJudged step', () => {
  it('leaves each stored thread never judged, with no summary owed and no rejection, once', () => {
    const database = new Database(':memory:');
    database.exec(`
      CREATE TABLE discord_threads (thread_id TEXT PRIMARY KEY, created_at TEXT NOT NULL);
      INSERT INTO discord_threads VALUES ('t', '2026-12-01');
    `);

    expect(judgedStep.apply(database)).toBe(true);
    expect(database.prepare('SELECT * FROM discord_threads').get()).toEqual({
      thread_id: 't', created_at: '2026-12-01', judged_id: null, judged_at: null, written_id: null, summary_owed: 0,
      summary_at: null, summary_tried_at: null, summary_tries: 0, screen_tries: 0, rejected_id: null
    });
    expect(judgedStep.apply(database)).toBe(false);
  });
});

describe('the discordStaff step', () => {
  it('leaves each saved answer with no post of a decision and no reopened thread, once', () => {
    const database = new Database(':memory:');
    database.exec(`
      CREATE TABLE discord_saved_answers (thread_id TEXT PRIMARY KEY);
      INSERT INTO discord_saved_answers VALUES ('t');
    `);

    expect(staffStep.apply(database)).toBe(true);
    expect(database.prepare('SELECT * FROM discord_saved_answers').get()).toEqual({ thread_id: 't', decided_post_id: null, reopened_thread: 0 });
    expect(staffStep.apply(database)).toBe(false);
  });
});

describe('the discordErased step', () => {
  it('leaves each thread and saved answer with nothing erased, edited or out of use, once', () => {
    const database = new Database(':memory:');
    database.exec(`
      CREATE TABLE discord_threads (thread_id TEXT PRIMARY KEY);
      CREATE TABLE discord_saved_answers (thread_id TEXT PRIMARY KEY);
      CREATE TABLE discord_staff_posts (message_id TEXT PRIMARY KEY);
      INSERT INTO discord_threads VALUES ('t');
      INSERT INTO discord_saved_answers VALUES ('t');
      INSERT INTO discord_staff_posts VALUES ('p');
    `);

    expect(erasedStep.apply(database)).toBe(true);
    expect(database.prepare('SELECT * FROM discord_threads').get()).toEqual({ thread_id: 't', erased_id: null, edited_id: null });
    expect(database.prepare('SELECT * FROM discord_saved_answers').get())
      .toEqual({ thread_id: 't', rewriting: 0, edited_id: null, left_use_at: null, asker_id: null });
    expect(database.prepare('SELECT * FROM discord_staff_posts').get()).toEqual({ message_id: 'p', must_clear: 0 });
    expect(erasedStep.apply(database)).toBe(false);
  });
});

describe('the discordTranscription step', () => {
  it('adds an empty transcription to each logged message, once', () => {
    const database = new Database(':memory:');
    database.exec(LEGACY_SQL);
    database.prepare("INSERT INTO discord_help_log VALUES ('m', 'c', 'p', 'text', NULL, '2026-12-01')").run();

    expect(transcriptionStep.apply(database)).toBe(true);
    expect(database.prepare('SELECT transcription FROM discord_help_log').get()).toEqual({ transcription: null });
    expect(transcriptionStep.apply(database)).toBe(false);
  });
});
