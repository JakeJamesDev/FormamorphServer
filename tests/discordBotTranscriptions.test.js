import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { servingEmbedder } from './discordEmbedder.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const DiscordHelpLog = require('../src/models/DiscordHelpLog');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT } = require('../src/config/discordBot');
const { createBotCore, perform } = require('../src/discordBot/core');
const { IMAGE_READ_SCHEMA, NOTE_SYSTEM } = require('../src/discordBot/persona');

const HELP = '123456789012345678';
const USER = '223456789012345678';
const BOT = '323456789012345678';
const ANNA = '423456789012345678';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const MINUTE = 60_000;

const PRICES = {
  [SONNET]: { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  [HAIKU]: { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }
};
const PACK = { systemPrompts: { answer: 'unused', lookup: 'You are Morphie.' }, sections: [], changelog: [] };
const ANSWERABLE = Object.freeze({ isSupportQuestion: true, answerable: true, needsHuman: false, explicit: false });
const USAGE = { input: 10, output: 10, cacheWrite: 0, cacheRead: 0 };

const READING = 'Error: connection refused on port 1234';
const SECOND = 'Settings > Models: LM Studio, port 4321';
const BLOCK = `<image_reading image="1" of="1">\n${READING}\n</image_reading>`;
const SHOT = { id: '700000000000000001', url: 'https://cdn.discordapp.com/attachments/1/2/shot.png', contentType: 'image/png' };
const SHOT_2 = { id: '700000000000000002', url: 'https://cdn.discordapp.com/attachments/1/2/settings.png', contentType: 'image/png' };

const userTurn = (request) => request.messages[0].content;
/** The message a check or answer is about, without the earlier ones. */
const newest = (request) => userTurn(request).split('<player_message>').pop();
const hasImageBlock = (request) => request.messages.some(({ content }) => Array.isArray(content) && content.some((block) => block.type === 'image'));

/**
 * A model that reads each image as READING, lets every check through unless `verdict` says otherwise, answers
 * `Answer <n>` and writes `Note <n>`. `calls` holds every request; `reads`, `checks`, `answers` and `notes` by role.
 */
const fakeModel = ({ verdict = () => ANSWERABLE, onRead, onCheck, explicitRead = false } = {}) => {
  const box = { calls: [], reads: [], checks: [], answers: [], notes: [] };
  box.complete = async (request) => {
    box.calls.push(request);
    if (request.schema === IMAGE_READ_SCHEMA) {
      box.reads.push(request);
      if (onRead) await onRead(request);
      // The first image reads as READING, any other as SECOND.
      const images = request.messages[0].content.filter((block) => block.type === 'image').map((_, at) => (at === 0 ? READING : SECOND));
      return { usage: USAGE, output: { images, explicit: explicitRead }, stopReason: 'end_turn' };
    }
    if (request.system === NOTE_SYSTEM) {
      box.notes.push(request);
      return { usage: USAGE, output: { note: `Note ${box.notes.length}` } };
    }
    if (request.model === HAIKU) {
      box.checks.push(request);
      if (onCheck) await onCheck(request);
      return { usage: USAGE, output: verdict(request) };
    }
    box.answers.push(request);
    return { usage: USAGE, output: { reply: `Answer ${box.answers.length}`, handoff: false, sectionId: null } };
  };
  return box;
};

const CONNECTED_AT = Date.parse('2026-12-10T12:00:00.000Z');
let clock;
let nextId;
let timers;

const schedule = (fn, ms) => {
  const timer = { fn, at: clock.getTime() + ms, done: false };
  timers.push(timer);
  return timer;
};
const cancel = (timer) => { timer.done = true; };

/** Move the clock to `minutes` after the gateway went live and run every timer due by then. */
const advance = async (minutes) => {
  clock = new Date(CONNECTED_AT + minutes * MINUTE);
  for (;;) {
    const due = timers.filter((timer) => !timer.done && timer.at <= clock.getTime()).sort((a, b) => a.at - b.at)[0];
    if (!due) return;
    due.done = true;
    due.fn();
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
  }
};

const makeCore = (model = fakeModel(), onEmbed = () => {}) => {
  const queries = [];
  const core = createBotCore({
    settings: () => Setting.get(DISCORD_BOT),
    writeSettings: (value) => Setting.set(DISCORD_BOT, value),
    helpPack: () => PACK,
    model,
    embedder: servingEmbedder({ model: 'test', embed: async (query) => { queries.push(query); await onEmbed(); return null; } }),
    alert: async () => {},
    now: () => clock,
    log: () => {},
    schedule,
    cancel
  });
  core.connected({ id: BOT, at: CONNECTED_AT });
  return { core, model, queries };
};

/** A server where the bot may not open threads, so its answers stay in the channel, under the channel's conversation rule. */
const noThreads = async () => { throw new Error('Missing Permissions'); };

const snowflake = () => `9${String(nextId++).padStart(17, '0')}`;

/** A message `minutes` after the gateway went live, as the gateway maps it. */
const message = (minutes, extra = {}) => ({
  type: 'message',
  id: snowflake(),
  channelId: HELP,
  parentId: null,
  authorId: ANNA,
  authorIsBot: false,
  content: 'How do I connect LM Studio to Formamorph?',
  replyTo: null,
  images: [],
  moreImages: 0,
  createdAt: CONNECTED_AT + minutes * MINUTE,
  ...extra
});

/** Hand a message to the core and post what it returns 3 seconds later. */
const say = async (core, minutes, extra = {}) => {
  const event = message(minutes, extra);
  clock = new Date(event.createdAt + 3000);
  const actions = await core.handle(event);
  const posted = [];
  const post = async () => {
    const id = snowflake();
    posted.push(id);
    return id;
  };
  await perform(actions, { openThread: noThreads, reply: post, send: post, react: async () => {} }, { botId: BOT, now: () => clock, log: () => {} });
  return { event, actions, posted };
};

const screenshot = { content: '', images: [SHOT] };
const row = (id) => DiscordHelpLog.get(id);

beforeEach(() => {
  for (const table of ['discord_usage', 'discord_ceiling_pause', 'discord_replies', 'discord_limit_counts', 'discord_help_log', 'discord_notes', 'discord_pairs', 'settings']) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  Setting.set(DISCORD_BOT, {
    ...DISCORD_BOT_DEFAULT, enabled: true, channelId: HELP, userId: USER, prices: PRICES, dailyCeiling: 100, limits: { perHour: 50, perDay: 50 }
  });
  nextId = 1;
  timers = [];
});

describe('a transcription later in the conversation', () => {
  it('reaches the next answer, check and search as labeled blocks of the image-only message', async () => {
    const { core, model, queries } = makeCore();
    await say(core, 1, screenshot);
    await say(core, 3, { content: 'I restarted it, same thing.' });

    expect(model.answers).toHaveLength(2);
    expect(userTurn(model.answers[1])).toContain(`<earlier from="asker">\n${BLOCK}\n</earlier>`);
    expect(userTurn(model.checks[1])).toContain(`<earlier from="asker">\n${BLOCK}\n</earlier>`);
    expect(queries[1]).toBe(`${READING}\nI restarted it, same thing.`);
    // The second turn is read from the log: one image read in all.
    expect(model.reads).toHaveLength(1);
  });

  it('follows its typed text inside the earlier block', async () => {
    const { core, model } = makeCore();
    await say(core, 1, { content: 'LM Studio will not connect, see the screenshot', images: [SHOT] });
    await say(core, 3, { content: 'I restarted it, same thing.' });

    expect(userTurn(model.answers[1])).toContain(`<earlier from="asker">\nLM Studio will not connect, see the screenshot\n${BLOCK}\n</earlier>`);
  });

  it('goes into the note input after the member line', async () => {
    const { core, model } = makeCore();
    await say(core, 1, screenshot);
    await say(core, 3, { content: 'I restarted it, same thing.' });
    await advance(20);

    expect(model.notes).toHaveLength(1);
    expect(userTurn(model.notes[0])).toContain(`Member:\n${BLOCK}\nMorphie: Answer 1\nMember: I restarted it, same thing.`);
  });

  it.each([
    ['explicit', () => ({ ...ANSWERABLE, explicit: true })],
    ['failed', () => null]
  ])('of a message screened %s reaches no later turn and no note', async (screen, verdict) => {
    const first = { content: 'Why does my story stop here?', images: [SHOT] };
    const model = fakeModel({ verdict: (request) => (newest(request).includes('story stop') ? verdict() : ANSWERABLE) });
    const { core } = makeCore(model);
    await say(core, 1);
    const withheld = await say(core, 2, first);
    expect(row(withheld.event.id)).toMatchObject({ screen, transcription: { images: [READING], notRead: 0 } });
    await say(core, 3, { content: 'It still says connection refused.' });
    await advance(20);

    // The conversation reached the last turn, without the withheld message.
    expect(userTurn(model.answers.at(-1))).toContain('<earlier from="morphie">\nAnswer 1\n</earlier>');
    const followUp = model.checks.findLast((request) => newest(request).includes('It still says'));
    const later = [followUp, model.answers.at(-1), model.notes.at(-1)].map(userTurn);
    expect(later.every((text) => !text.includes(READING))).toBe(true);
  });
});

describe('an edit that removes the images', () => {
  it('clears the stored transcription and drops the screen of a message the bot did not answer', async () => {
    const model = fakeModel({ verdict: () => ({ ...ANSWERABLE, isSupportQuestion: false }) });
    const { core } = makeCore(model);
    const { event } = await say(core, 1, { content: 'Look at my new character sheet!', images: [SHOT] });
    expect(row(event.id)).toMatchObject({ screen: 'clean', transcription: { images: [READING], notRead: 0, ids: [SHOT.id] } });

    await core.handle({ type: 'edit', id: event.id, content: event.content, images: [], moreImages: 0 });

    expect(row(event.id)).toMatchObject({ screen: null, transcription: { images: [], notRead: 0 } });
  });

  it('keeps the transcription when the images stay', async () => {
    const model = fakeModel({ verdict: () => ({ ...ANSWERABLE, isSupportQuestion: false }) });
    const { core } = makeCore(model);
    const { event } = await say(core, 1, { content: 'Look at my new character sheet!', images: [SHOT] });
    await core.handle({ type: 'edit', id: event.id, content: event.content, images: [SHOT], moreImages: 0 });

    expect(row(event.id)).toMatchObject({ screen: 'clean', transcription: { images: [READING], notRead: 0 } });
  });

  it('after the bot replied is not taken (Q38)', async () => {
    const { core } = makeCore();
    const { event } = await say(core, 1, { content: 'LM Studio will not connect, see the screenshot', images: [SHOT] });
    await core.handle({ type: 'edit', id: event.id, content: event.content, images: [], moreImages: 0 });

    expect(row(event.id).transcription).toEqual({ images: [READING], notRead: 0, ids: [SHOT.id] });
  });

  it('during the read leaves no transcription, and an image-only message stays silent', async () => {
    let core;
    const event = message(1, screenshot);
    const model = fakeModel({ onRead: () => core.handle({ type: 'edit', id: event.id, content: '', images: [], moreImages: 0 }) });
    ({ core } = makeCore(model));
    clock = new Date(event.createdAt + 3000);

    expect(await core.handle(event)).toEqual([]);
    expect(row(event.id).transcription).toEqual({ images: [], notRead: 0 });
    expect(model.checks).toHaveLength(0);
  });

  it('during the read answers the typed question on its text alone', async () => {
    let core;
    const event = message(1, { content: 'LM Studio will not connect, see the screenshot', images: [SHOT] });
    const model = fakeModel({ onRead: () => core.handle({ type: 'edit', id: event.id, content: event.content, images: [], moreImages: 0 }) });
    ({ core } = makeCore(model));
    clock = new Date(event.createdAt + 3000);

    expect((await core.handle(event)).map(({ type }) => type)).toEqual(['openThread', 'reply']);
    expect(model.calls.filter((request) => request !== model.reads[0]).some((request) => userTurn(request).includes(READING))).toBe(false);
    expect(row(event.id)).toMatchObject({ screen: 'clean', transcription: { images: [], notRead: 0 } });
  });

  it('during the check gets one check of its own, on text, and the answer sees no reading', async () => {
    let core;
    const event = message(1, { content: 'LM Studio will not connect, see the screenshot', images: [SHOT] });
    const model = fakeModel({
      onCheck: () => (model.checks.length === 1
        ? core.handle({ type: 'edit', id: event.id, content: event.content, images: [], moreImages: 0 })
        : undefined)
    });
    ({ core } = makeCore(model));
    clock = new Date(event.createdAt + 3000);
    await core.handle(event);

    expect(model.checks).toHaveLength(2);
    expect(newest(model.checks[0])).toContain(READING);
    expect(newest(model.checks[1])).not.toContain('<image_reading');
    expect(userTurn(model.answers[0])).toBe(`<player_message>\n${event.content}\n</player_message>`);
    expect(row(event.id)).toMatchObject({ screen: 'clean', transcription: { images: [], notRead: 0 } });
  });

  it('during the check of an image-only message leaves it silent and unscreened', async () => {
    let core;
    const event = message(1, screenshot);
    const model = fakeModel({ onCheck: () => core.handle({ type: 'edit', id: event.id, content: '', images: [], moreImages: 0 }) });
    ({ core } = makeCore(model));
    clock = new Date(event.createdAt + 3000);

    expect(await core.handle(event)).toEqual([]);
    expect(model.checks).toHaveLength(1);
    expect(row(event.id)).toMatchObject({ screen: null, transcription: { images: [], notRead: 0 } });
  });
});

describe('an edit that removes the images, before the verdict', () => {
  it('during an explicit read neither marks nor declines, and the typed question is answered on its text', async () => {
    let core;
    const event = message(1, { content: 'LM Studio will not connect, see the screenshot', images: [SHOT] });
    const model = fakeModel({
      explicitRead: true,
      onRead: () => core.handle({ type: 'edit', id: event.id, content: event.content, images: [], moreImages: 0 })
    });
    ({ core } = makeCore(model));
    clock = new Date(event.createdAt + 3000);
    const [, action] = await core.handle(event);

    expect(action.parts[0]).toBe('Answer 1');
    expect(row(event.id)).toMatchObject({ screen: 'clean', transcription: { images: [], notRead: 0 } });
  });

  it('during the search leaves the readings out of the first check', async () => {
    let core;
    const event = message(1, { content: 'LM Studio will not connect, see the screenshot', images: [SHOT] });
    const model = fakeModel();
    ({ core } = makeCore(model, () => core.handle({ type: 'edit', id: event.id, content: event.content, images: [], moreImages: 0 })));
    clock = new Date(event.createdAt + 3000);
    await core.handle(event);

    expect(model.checks).toHaveLength(1);
    expect(newest(model.checks[0])).not.toContain('<image_reading');
    expect(row(event.id)).toMatchObject({ screen: 'clean', transcription: { images: [], notRead: 0 } });
  });
});

describe('an edit that removes some of the images', () => {
  const twoShots = { content: 'LM Studio will not connect, see the screenshots', images: [SHOT, SHOT_2] };
  const notAnswered = () => fakeModel({ verdict: () => ({ ...ANSWERABLE, isSupportQuestion: false }) });

  it('drops only the readings of the removed images, and the screen', async () => {
    const { core } = makeCore(notAnswered());
    const { event } = await say(core, 1, twoShots);
    expect(row(event.id).transcription).toEqual({ images: [READING, SECOND], notRead: 0, ids: [SHOT.id, SHOT_2.id] });

    await core.handle({ type: 'edit', id: event.id, content: event.content, images: [SHOT_2], moreImages: 0 });

    expect(row(event.id)).toMatchObject({ screen: null, transcription: { images: [SECOND], notRead: 0, ids: [SHOT_2.id] } });
  });

  it('keeps the not-read count as stored', async () => {
    const { core } = makeCore(notAnswered());
    const { event } = await say(core, 1, { ...twoShots, moreImages: 3 });
    await core.handle({ type: 'edit', id: event.id, content: event.content, images: [SHOT], moreImages: 3 });

    expect(row(event.id).transcription).toEqual({ images: [READING], notRead: 3, ids: [SHOT.id] });
  });

  it('drops the not-read count when the unread image is removed', async () => {
    const { core } = makeCore(notAnswered());
    const { event } = await say(core, 1, { ...twoShots, moreImages: 1 });
    expect(row(event.id).transcription).toEqual({ images: [READING, SECOND], notRead: 1, ids: [SHOT.id, SHOT_2.id] });

    await core.handle({ type: 'edit', id: event.id, content: event.content, images: [SHOT, SHOT_2], moreImages: 0 });

    expect(row(event.id).transcription).toEqual({ images: [READING, SECOND], notRead: 0, ids: [SHOT.id, SHOT_2.id] });
  });

  it('clears readings stored without ids in full', async () => {
    const { core } = makeCore(notAnswered());
    const noIds = [SHOT, SHOT_2].map(({ url, contentType }) => ({ url, contentType }));
    const { event } = await say(core, 1, { ...twoShots, images: noIds });
    expect(row(event.id).transcription).toEqual({ images: [READING, SECOND], notRead: 0 });

    await core.handle({ type: 'edit', id: event.id, content: event.content, images: [noIds[1]], moreImages: 0 });

    expect(row(event.id)).toMatchObject({ screen: null, transcription: { images: [], notRead: 0 } });
  });

  it('during the read stores only the readings of the images left', async () => {
    let core;
    const event = message(1, twoShots);
    const model = fakeModel({ onRead: () => core.handle({ type: 'edit', id: event.id, content: event.content, images: [SHOT_2], moreImages: 0 }) });
    ({ core } = makeCore(model));
    clock = new Date(event.createdAt + 3000);
    await core.handle(event);

    expect(row(event.id).transcription).toEqual({ images: [SECOND], notRead: 0, ids: [SHOT_2.id] });
    expect(userTurn(model.answers[0])).toContain(`<image_reading image="1" of="1">\n${SECOND}\n</image_reading>\n</player_message>`);
    expect(model.calls.filter((request) => request !== model.reads[0]).some((request) => userTurn(request).includes(READING))).toBe(false);
  });

  it('during the check gets one check of its own with the readings left', async () => {
    let core;
    const event = message(1, twoShots);
    const model = fakeModel({
      onCheck: () => (model.checks.length === 1
        ? core.handle({ type: 'edit', id: event.id, content: event.content, images: [SHOT_2], moreImages: 0 })
        : undefined)
    });
    ({ core } = makeCore(model));
    clock = new Date(event.createdAt + 3000);
    await core.handle(event);

    expect(model.checks).toHaveLength(2);
    expect(newest(model.checks[1])).toContain(SECOND);
    expect(newest(model.checks[1])).not.toContain(READING);
    expect(userTurn(model.answers[0])).not.toContain(READING);
    expect(row(event.id)).toMatchObject({ screen: 'clean', transcription: { images: [SECOND], notRead: 0, ids: [SHOT_2.id] } });
  });
});

describe('a recheck', () => {
  it('after a text edit during the check reads the stored transcription, and no image', async () => {
    let core;
    const event = message(1, { content: 'see the screenshot', images: [SHOT] });
    const model = fakeModel({
      onCheck: () => (model.checks.length === 1
        ? core.handle({ type: 'edit', id: event.id, content: 'LM Studio will not connect, see the screenshot', images: [SHOT], moreImages: 0 })
        : undefined)
    });
    ({ core } = makeCore(model));
    clock = new Date(event.createdAt + 3000);
    await core.handle(event);

    expect(model.checks).toHaveLength(2);
    expect(newest(model.checks[1])).toContain(`LM Studio will not connect, see the screenshot\n${BLOCK}`);
    expect(model.reads).toHaveLength(1);
    expect(model.calls.filter(hasImageBlock)).toEqual(model.reads);
  });

  it('of a pair question reads its stored transcription, and no image', async () => {
    const model = fakeModel();
    const { core } = makeCore(model);
    const anna = await say(core, 1);
    await say(core, 2, { authorId: USER, content: 'Try port 1234.', replyTo: anna.event.id });
    // Held by the user, so the bot does not read it; the stored reading stands in for a pair-time read.
    const held = await say(core, 3, { content: 'same error, see the screenshot', images: [SHOT] });
    DiscordHelpLog.setTranscription(held.event.id, { images: [READING], notRead: 0 });
    await say(core, 4, { authorId: USER, content: 'Turn on CORS in LM Studio.', replyTo: held.event.id });
    await core.screenPastAnswers();

    const recheck = model.checks.find((request) => newest(request).includes('same error'));
    expect(newest(recheck)).toContain(`same error, see the screenshot\n${BLOCK}`);
    expect(row(held.event.id).screen).toBe('clean');
    expect(model.calls.some(hasImageBlock)).toBe(false);
  });
});
