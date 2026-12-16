import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT } = require('../src/config/discordBot');
const { createBotCore } = require('../src/discordBot/core');
const { CHECK_SCHEMA, IMAGE_READ_SCHEMA, NOTE_SCHEMA, SUMMARY_SCHEMA } = require('../src/discordBot/persona');
const DiscordHelpLog = require('../src/models/DiscordHelpLog');

/** The Player note and the summary as metered calls: a setting change after the probe refuses the call. */

const HELP = '123456789012345678';
const USER = '223456789012345678';
const BOT = '323456789012345678';
const ANNA = '423456789012345678';
const THREAD = '523456789012345678';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const MINUTE = 60_000;
const DAY = 24 * 60;
const PRICES = {
  [SONNET]: { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  [HAIKU]: { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }
};
const TABLES = [
  'discord_usage', 'discord_ceiling_pause', 'discord_replies', 'discord_limit_counts', 'discord_help_log', 'discord_notes',
  'discord_threads', 'discord_saved_answers', 'discord_saved_answer_posts', 'settings'
];
const PACK = { systemPrompts: { answer: 'unused', lookup: 'You are Morphie.' }, sections: [], changelog: [] };
const VERDICT = Object.freeze({ isSupportQuestion: true, answerable: true, needsHuman: false, explicit: false, title: 'LM Studio' });
const USAGE = { input: 10, output: 10, cacheWrite: 0, cacheRead: 0 };
const UNSOLVED = Object.freeze({ solved: false, stillBroken: true, question: 'LM Studio refuses.', answer: 'Try another port.', sources: [] });
const CONNECTED_AT = Date.parse('2026-12-10T12:00:00.000Z');

let clock;
let nextId;
let timers;
let logs;

const snowflake = () => `9${String(nextId++).padStart(17, '0')}`;
const configure = (changes = {}) => Setting.set(DISCORD_BOT, {
  ...DISCORD_BOT_DEFAULT, enabled: true, channelId: HELP, userId: USER, prices: PRICES, dailyCeiling: 100,
  limits: { perHour: 50, perDay: 50 }, ...changes
});

const fakeModel = () => {
  const calls = [];
  return {
    of: (kind) => calls.filter((call) => call === kind),
    complete: async ({ schema }) => {
      const kind = new Map([[CHECK_SCHEMA, 'check'], [NOTE_SCHEMA, 'note'], [SUMMARY_SCHEMA, 'summary']]).get(schema) ?? 'answer';
      calls.push(kind);
      const output = {
        check: VERDICT, note: { note: 'Uses LM Studio.' }, summary: UNSOLVED, answer: { reply: 'Open **Settings**.', handoff: false, sectionId: null }
      }[kind];
      return { usage: USAGE, stopReason: 'end_turn', output };
    }
  };
};

/** A setting that reads as switched off `once`, on the next read, after `arm()`. */
const offForOneRead = () => {
  const read = {
    armed: false,
    arm: () => { read.armed = true; },
    settings: () => {
      const value = Setting.get(DISCORD_BOT);
      if (!read.armed) return value;
      read.armed = false;
      return { ...value, enabled: false };
    }
  };
  return read;
};

const makeCore = (model, { settings = () => Setting.get(DISCORD_BOT), roleId = () => null, fetch = null } = {}) => {
  const core = createBotCore({
    settings,
    writeSettings: (value) => Setting.set(DISCORD_BOT, value),
    helpPack: () => PACK,
    model,
    alert: async () => {},
    now: () => clock,
    log: (line) => logs.push(line),
    schedule: (fn) => { timers.push(fn); return fn; },
    cancel: (fn) => { timers = timers.filter((timer) => timer !== fn); }
  });
  // The core reads the bot's role to name its mention, which it does between a gate and the call.
  core.connected({ id: BOT, at: CONNECTED_AT, roleId, fetch });
  return core;
};

const say = (core, minutes, extra = {}) => {
  const createdAt = CONNECTED_AT + minutes * MINUTE;
  clock = new Date(createdAt + 3000);
  return core.handle({
    type: 'message', id: snowflake(), channelId: THREAD, parentId: HELP, authorId: ANNA, authorIsBot: false,
    content: 'How do I connect LM Studio to Formamorph?', replyTo: null, images: [], moreImages: 0, createdAt, ...extra
  });
};

const hour = (core, minutes) => {
  clock = new Date(CONNECTED_AT + minutes * MINUTE);
  return core.handle({ type: 'hour' });
};

const threadRow = () => db.prepare('SELECT * FROM discord_threads WHERE thread_id = ?').get(THREAD);
const noteUsage = () => db.prepare("SELECT * FROM discord_usage WHERE kind = 'note'").all();
const notes = () => db.prepare('SELECT * FROM discord_notes').all();

const IMAGES = [{ id: '1', url: 'https://cdn.example.test/error.png', contentType: 'image/png' }];
/** A screenshot in the thread that no read took. */
const unreadScreenshot = (core) => say(core, 3, { content: 'Here is the error.', images: IMAGES, missed: true });
const screenshotRow = () => db.prepare('SELECT * FROM discord_help_log WHERE image_count > 0').get();

/** A thread a day quiet, with the user's fix in it, so the hourly run summarizes it. `missed` leaves Anna's post unchecked. */
const quietThread = async (core, { missed = false } = {}) => {
  await core.handle({ type: 'thread', id: THREAD, parentId: HELP, creatorId: ANNA, starter: null, name: 'Setup', archived: false });
  await say(core, 1, { missed });
  await say(core, 2, { authorId: USER, content: 'Turn on CORS.' });
};

beforeEach(() => {
  for (const table of TABLES) db.prepare(`DELETE FROM ${table}`).run();
  configure();
  clock = new Date(CONNECTED_AT);
  nextId = 1;
  timers = [];
  logs = [];
});

afterEach(() => vi.restoreAllMocks());

describe('a summary the setting refuses after the probe', () => {
  it('counts no try and sets no retry time, and the next run writes it', async () => {
    const model = fakeModel();
    const read = offForOneRead();
    let armed = false;
    const core = makeCore(model, { settings: read.settings, roleId: () => { if (armed) { armed = false; read.arm(); } return null; } });
    await quietThread(core);

    // Every post is checked already, so the bot names its mention first while it builds the summary.
    armed = true;
    await hour(core, DAY + 10);
    expect(armed).toBe(false);
    expect(read.armed).toBe(false);
    expect(model.of('summary')).toHaveLength(0);
    expect(noteUsage()).toEqual([]);
    expect(threadRow()).toMatchObject({ summary_tries: 0, screen_tries: 0, summary_tried_at: null, summary_at: null, judged_id: null });
    expect(logs).toEqual([]);

    await hour(core, DAY + 10);
    expect(model.of('summary')).toHaveLength(1);
    expect(noteUsage()).toHaveLength(1);
  });
});

describe('a summary whose check the setting refuses after the probe', () => {
  it('stops there, though the next read allows calls again', async () => {
    const model = fakeModel();
    const read = offForOneRead();
    let armed = false;
    const core = makeCore(model, { settings: read.settings, roleId: () => { if (armed) { armed = false; read.arm(); } return null; } });
    await quietThread(core, { missed: true });

    // The screening names the mention to build the check, before the check reads the setting.
    armed = true;
    await hour(core, DAY + 10);
    expect(armed).toBe(false);
    expect(read.armed).toBe(false);
    expect(model.of('check')).toHaveLength(0);
    expect(model.of('summary')).toHaveLength(0);
    expect(threadRow()).toMatchObject({ summary_tries: 0, screen_tries: 0, summary_tried_at: null });
  });
});

describe('a summary whose image read the setting refuses', () => {
  const stopped = (model) => {
    expect(model.of('summary')).toHaveLength(0);
    expect(threadRow()).toMatchObject({ summary_tries: 0, screen_tries: 0, summary_tried_at: null });
    expect(screenshotRow()).toMatchObject({ image_read_owed: 1, transcription: null });
  };

  it('counts no try when a pause lifts right after the probe said no', async () => {
    const model = fakeModel();
    const core = makeCore(model);
    await quietThread(core);
    await unreadScreenshot(core);
    const setOwed = DiscordHelpLog.setImageReadOwed;
    // The read is marked owed right after its probe, and the pause lifts there.
    vi.spyOn(DiscordHelpLog, 'setImageReadOwed').mockImplementation((...args) => {
      configure();
      return setOwed(...args);
    });
    configure({ paused: true });
    await hour(core, DAY + 10);

    stopped(model);
  });

  it('counts no try when the call is refused after the fetch', async () => {
    const model = fakeModel();
    const read = offForOneRead();
    const fetch = async () => {
      read.arm();
      return { images: IMAGES, moreImages: 0 };
    };
    const core = makeCore(model, { settings: read.settings, fetch });
    await quietThread(core);
    await unreadScreenshot(core);
    await hour(core, DAY + 10);

    expect(read.armed).toBe(false);
    stopped(model);
  });
});

describe('a summary paused after an image read failed', () => {
  it('counts no screening try', async () => {
    const model = fakeModel();
    const complete = model.complete;
    model.complete = async (request) => {
      if (request.schema !== IMAGE_READ_SCHEMA) return complete(request);
      configure({ paused: true });
      throw new Error('overloaded');
    };
    const core = makeCore(model, { fetch: async () => ({ images: IMAGES, moreImages: 0 }) });
    await quietThread(core);
    await unreadScreenshot(core);
    await hour(core, DAY + 10);

    expect(logs).toContain('Discord bot: the image read failed (overloaded).');
    expect(model.of('summary')).toHaveLength(0);
    expect(threadRow()).toMatchObject({ summary_tries: 0, screen_tries: 0, summary_tried_at: null });
  });
});

describe('a note the setting refuses after the probe', () => {
  it('writes no note and no usage row', async () => {
    const model = fakeModel();
    const core = makeCore(model);
    await quietThread(core);
    const noteSource = DiscordHelpLog.noteSource;
    let reads = 0;
    // The note reads its conversation again after the probe, just before its call.
    vi.spyOn(DiscordHelpLog, 'noteSource').mockImplementation((query) => {
      reads += 1;
      if (reads === 2) configure({ enabled: false });
      return noteSource(query);
    });
    clock = new Date(CONNECTED_AT + 60 * MINUTE);
    timers.at(-1)();
    await vi.waitFor(() => expect(reads).toBe(2));
    // Let the note run finish after its refused call.
    await new Promise((resolve) => { setImmediate(resolve); });

    expect(model.of('note')).toHaveLength(0);
    expect(notes()).toEqual([]);
    expect(noteUsage()).toEqual([]);
    expect(logs).toEqual([]);
  });
});
