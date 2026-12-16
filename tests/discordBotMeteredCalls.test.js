import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT } = require('../src/config/discordBot');
const { IGNORE_COMMAND, createBotCore } = require('../src/discordBot/core');
const { CHECK_SCHEMA, IMAGE_READ_SCHEMA } = require('../src/discordBot/persona');
const { LIMIT_EMOJI } = require('../src/discordBot/limits');

/** The answer and the image reads as metered calls: a setting change during a run refuses the next call. */

const HELP = '123456789012345678';
const USER = '223456789012345678';
const BOT = '323456789012345678';
const ANNA = '423456789012345678';
const THREAD = '523456789012345678';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const MINUTE = 60_000;
const PRICES = {
  [SONNET]: { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  [HAIKU]: { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }
};
const TABLES = [
  'discord_usage', 'discord_ceiling_pause', 'discord_replies', 'discord_limit_counts', 'discord_help_log', 'discord_notes',
  'discord_reactions', 'discord_pairs', 'discord_threads', 'discord_ignored_players', 'settings'
];
const PACK = { systemPrompts: { answer: 'unused', lookup: 'You are Morphie.' }, sections: [], changelog: [] };
const VERDICT = Object.freeze({ isSupportQuestion: true, answerable: true, needsHuman: false, explicit: false, title: 'LM Studio' });
const USAGE = { input: 10, output: 10, cacheWrite: 0, cacheRead: 0 };
const QUESTION = 'How do I connect LM Studio to Formamorph?';
const EXPLICIT = 'A pasted scene that no model may see again.';
const IMAGES = [{ id: '1', url: 'https://cdn.example.test/error.png', contentType: 'image/png' }];
const CONNECTED_AT = Date.parse('2026-12-10T12:00:00.000Z');

let clock;
let nextId;

const snowflake = () => `9${String(nextId++).padStart(17, '0')}`;
const configure = (changes = {}) => Setting.set(DISCORD_BOT, {
  ...DISCORD_BOT_DEFAULT, enabled: true, channelId: HELP, userId: USER, prices: PRICES, dailyCeiling: 100,
  limits: { perHour: 50, perDay: 50 }, ...changes
});
const change = (changes) => Setting.set(DISCORD_BOT, { ...Setting.get(DISCORD_BOT), ...changes });

/**
 * A model that reads each image (as explicit with `explicitImages`), passes each check unless `verdict` says
 * otherwise, and answers. `on.<kind>` runs during the call of that kind, with how many of that kind ran.
 */
const fakeModel = ({ verdict = () => ({}), explicitImages = false, on = {} } = {}) => {
  const calls = [];
  const of = (kind) => calls.filter((call) => call.kind === kind);
  return {
    calls,
    of,
    complete: async (request) => {
      const kind = request.schema === IMAGE_READ_SCHEMA ? 'read' : request.schema === CHECK_SCHEMA ? 'check' : 'answer';
      const content = request.messages[0].content;
      calls.push({ kind, content });
      await on[kind]?.(of(kind).length, content);
      const output = {
        read: { images: (Array.isArray(content) ? content : []).filter((block) => block.type === 'image').map(() => 'An error dialog'), explicit: explicitImages },
        check: { ...VERDICT, ...verdict(content) },
        answer: { reply: 'Open **Settings**.', handoff: false, sectionId: null }
      }[kind];
      return { usage: USAGE, stopReason: 'end_turn', output };
    }
  };
};

const makeCore = (model, { fetch, settings = () => Setting.get(DISCORD_BOT) } = {}) => {
  const core = createBotCore({
    settings,
    writeSettings: (value) => Setting.set(DISCORD_BOT, value),
    helpPack: () => PACK,
    model,
    alert: async () => {},
    now: () => clock,
    log: () => {},
    schedule: () => ({}),
    cancel: () => {}
  });
  core.connected({ id: BOT, at: CONNECTED_AT, ...(fetch ? { fetch } : {}) });
  return core;
};

/** Hand Anna's message, `minutes` after the gateway went live, to the core. */
const say = async (core, minutes, extra = {}) => {
  const event = {
    type: 'message', id: snowflake(), channelId: HELP, parentId: null, authorId: ANNA, authorIsBot: false, content: QUESTION,
    replyTo: null, images: [], moreImages: 0, createdAt: CONNECTED_AT + minutes * MINUTE, ...extra
  };
  clock = new Date(event.createdAt + 3000);
  return { event, actions: await core.handle(event) };
};

const ownThread = (core) => core.handle({ type: 'thread', id: THREAD, parentId: HELP, creatorId: ANNA, starter: null, name: 'Setup', archived: false });
const inThread = { channelId: THREAD, parentId: HELP };
const replies = (actions) => actions.filter(({ type }) => type === 'reply');
const logRow = (id) => db.prepare('SELECT * FROM discord_help_log WHERE message_id = ?').get(id);
const limitRows = () => db.prepare('SELECT * FROM discord_limit_counts').all();

beforeEach(() => {
  for (const table of TABLES) db.prepare(`DELETE FROM ${table}`).run();
  configure();
  clock = new Date(CONNECTED_AT);
  nextId = 1;
});

describe('the answer call', () => {
  it('is refused by a switch-off after the check, posts nothing, and gives the limit slot back', async () => {
    // The answer's screening checks the earlier post second, and the bot is switched off during it.
    const model = fakeModel({ on: { check: (n) => { if (n === 2) change({ enabled: false }); } } });
    const core = makeCore(model);
    await ownThread(core);
    await say(core, 1, { ...inThread, content: 'My LM Studio port is 1234.', missed: true });
    const { actions } = await say(core, 2, inThread);

    expect(model.of('check')).toHaveLength(2);
    expect(model.of('answer')).toHaveLength(0);
    expect(actions).toEqual([]);
    expect(limitRows()).toEqual([]);
  });
});

describe('a switch-off or a pause during the check or the image read', () => {
  const NONE = {};
  const OFF = { enabled: false };
  const PAUSED = { paused: true };

  it.each([
    ['a decline after the check, with nothing changed, posts', { explicit: true }, NONE, 1],
    ['a decline after a switch-off posts nothing', { explicit: true }, OFF, 0],
    ['a decline after an admin pause posts nothing', { explicit: true }, PAUSED, 0],
    ['a hand-off after the check, with nothing changed, posts', { needsHuman: true }, NONE, 1],
    ['a hand-off after a switch-off posts nothing', { needsHuman: true }, OFF, 0],
    ['a hand-off after an admin pause posts nothing', { needsHuman: true }, PAUSED, 0]
  ])('%s', async (_, verdict, during, count) => {
    const model = fakeModel({ verdict: () => verdict, on: { check: () => change(during) } });
    const core = makeCore(model);
    await ownThread(core);

    expect(replies((await say(core, 1, inThread)).actions)).toHaveLength(count);
  });

  it.each([
    ['with nothing changed, posts', NONE, 1],
    ['after a switch-off posts nothing', OFF, 0],
    ['after an admin pause posts nothing', PAUSED, 0]
  ])('a decline of explicit images %s', async (_, during, count) => {
    const model = fakeModel({ explicitImages: true, on: { read: () => change(during) } });
    const core = makeCore(model);
    await ownThread(core);

    expect(replies((await say(core, 1, { ...inThread, images: IMAGES })).actions)).toHaveLength(count);
    expect(model.of('check')).toHaveLength(0);
  });
});

describe('a call by an ignored player whose earlier posts hold nothing clean', () => {
  const ignoreMe = (core) => core.handle({ type: 'command', name: IGNORE_COMMAND, subcommand: null, userId: ANNA, isAdmin: false });
  const CALL = `<@${BOT}> can you help with this?`;

  it.each([
    ['the earlier check crosses the ceiling', { dailyCeiling: 0.00005 }, null],
    ['the bot is switched off during the earlier check', {}, { enabled: false }]
  ])('reads no image when %s, and stores nothing for the call', async (_, setting, during) => {
    configure(setting);
    const model = fakeModel({
      verdict: (content) => ({ explicit: content.includes(EXPLICIT) }),
      on: { check: () => { if (during) change(during); } }
    });
    const core = makeCore(model);
    await ignoreMe(core);
    await say(core, 1, { content: EXPLICIT });
    const { event, actions } = await say(core, 2, { content: CALL, images: IMAGES });

    expect(model.calls.map(({ kind }) => kind)).toEqual(['check']);
    expect(actions).toEqual([]);
    expect(logRow(event.id)).toMatchObject({ transcription: null, screen: null });
    expect(limitRows()).toEqual([]);
  });

  it('stops at a refused read even when the switch is back on right after it', async () => {
    // The switch goes off for one setting read, the image read's gate, and is back on for every read after it.
    let offOnce = false;
    const settings = () => {
      const value = Setting.get(DISCORD_BOT);
      if (!offOnce) return value;
      offOnce = false;
      return { ...value, enabled: false };
    };
    const model = fakeModel({
      verdict: (content) => ({ explicit: content.includes(EXPLICIT) }),
      on: { check: (n) => { if (n === 1) offOnce = true; } }
    });
    const core = makeCore(model, { settings });
    await ignoreMe(core);
    await say(core, 1, { content: EXPLICIT });
    const { event, actions } = await say(core, 2, { content: `<@${BOT}> ${QUESTION}`, images: IMAGES });

    expect(offOnce).toBe(false);
    expect(model.calls.map(({ kind }) => kind)).toEqual(['check']);
    expect(actions).toEqual([]);
    expect(logRow(event.id)).toMatchObject({ transcription: null, screen: null });
  });
});

describe('a message over the limit', () => {
  it.each([
    ['every model priced gets the limit reaction', PRICES, [LIMIT_EMOJI]],
    ['the answer model unpriced gets no reaction', { [HAIKU]: PRICES[HAIKU] }, []]
  ])('with %s', async (_, prices, emojis) => {
    configure({ limits: { perHour: 1, perDay: 50 } });
    const core = makeCore(fakeModel());
    await ownThread(core);
    expect(replies((await say(core, 1, inThread)).actions)).toHaveLength(1);
    change({ prices });
    const { actions } = await say(core, 2, { ...inThread, content: 'It still says connection refused, what now?' });

    expect(actions.filter(({ type }) => type === 'react').map(({ emoji }) => emoji)).toEqual(emojis);
  });
});

describe('an owed image read the setting refuses after the probe', () => {
  it('stays owed on the hourly recheck, and a later recheck reads it', async () => {
    let during = null;
    let held;
    const fetches = [];
    const fetch = async ({ messageId }) => {
      if (messageId !== held.event.id) return { images: [], moreImages: 0 };
      fetches.push(messageId);
      if (during) change(during);
      return { images: IMAGES, moreImages: 0 };
    };
    const model = fakeModel();
    const core = makeCore(model, { fetch });
    // The operator steps in, so Anna's screenshot after it is held; the pair forms while the bot is paused.
    const first = await say(core, 1);
    await say(core, 2, { authorId: USER, content: 'Which runtime do you use?', replyTo: first.event.id });
    held = await say(core, 3, { content: '', images: IMAGES });
    change({ paused: true });
    await say(core, 4, { authorId: USER, content: 'Switch to the CPU runtime.', replyTo: held.event.id });
    change({ paused: false });
    expect(logRow(held.event.id).image_read_owed).toBe(1);

    during = { enabled: false };
    await core.screenPastAnswers();
    expect(fetches).toEqual([held.event.id]);
    expect(model.of('read')).toHaveLength(0);
    expect(logRow(held.event.id).image_read_owed).toBe(1);

    during = null;
    change({ enabled: true });
    await core.screenPastAnswers();
    expect(model.of('read')).toHaveLength(1);
    expect(JSON.parse(logRow(held.event.id).transcription).images).toEqual(['An error dialog']);
  });
});
