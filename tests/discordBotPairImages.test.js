import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { servingEmbedder } from './discordEmbedder.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT } = require('../src/config/discordBot');
const { FORGET_COMMAND, createBotCore, perform } = require('../src/discordBot/core');
const { IMAGE_READ_SCHEMA, NOTE_SYSTEM } = require('../src/discordBot/persona');
const { SEARCH_PAST_ANSWERS } = require('../src/discordBot/pastAnswers');

/** Image reads when a pair forms (Q10, Q11): the operator's screenshots and unchecked player images. */

const HELP = '123456789012345678';
const USER = '223456789012345678';
const BOT = '323456789012345678';
const ANNA = '423456789012345678';
const BEN = '433456789012345678';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const MINUTE = 60_000;
const MODEL = 'test-bag-of-words';
const DIMS = 64;

const PRICES = {
  [SONNET]: { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  [HAIKU]: { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }
};
const TABLES = [
  'discord_usage', 'discord_ceiling_pause', 'discord_replies', 'discord_limit_counts', 'discord_help_log',
  'discord_notes', 'discord_reactions', 'discord_pairs', 'settings'
];
const PACK = {
  model: MODEL, dims: DIMS, systemPrompts: { answer: 'unused', lookup: 'You are Morphie.' }, changelog: [],
  sections: [{
    id: 'Setup#fonts', page: 'Setup', heading: 'Fonts', label: 'Fonts', trail: ['Setup'],
    text: 'Pick a font in Settings.', wikiUrl: 'https://example.test/wiki/Setup#fonts'
  }]
};
const ANSWERABLE = Object.freeze({ isSupportQuestion: true, answerable: true, needsHuman: false, explicit: false });
const USAGE = { input: 10, output: 10, cacheWrite: 0, cacheRead: 0 };

/** What the fake read writes for each image: the file name's words, so a search can match them. */
const READINGS = {
  'vulkan.png': 'Error dialog: Vulkan device lost while loading the model',
  'runtime.png': 'LM Studio runtime list with Vulkan selected',
  'mention.png': `Discord reply to <@${ANNA}> showing the runtime list`
};

const FILLER = new Set(['how', 'do', 'i', 'the', 'to', 'a', 'it', 'my', 'is', 'in', 'on', 'what', 'and', 'you', 'can', 'for', 'with', 'while']);

/** A normalized bag-of-words vector: texts that share words point the same way. */
const bagOfWords = (text) => {
  const vector = new Float32Array(DIMS);
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (FILLER.has(word)) continue;
    let hash = 0;
    for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) % DIMS;
    vector[hash] += 1;
  }
  const length = Math.hypot(...vector);
  return length > 0 ? vector.map((value) => value / length) : null;
};

const image = (name) => ({ url: `https://cdn.example.test/${name}`, contentType: 'image/png' });
const nameOf = (url) => url.split('/').pop();

/**
 * A model that reads each image as `READINGS` says (or as `read` decides), lets checks through unless the text
 * says EXPLICIT, and answers `Answer <n>`. It remembers each request by role.
 */
const fakeModel = ({ read } = {}) => {
  const reads = [];
  const checks = [];
  const answers = [];
  return {
    reads,
    checks,
    answers,
    complete: async (request) => {
      if (request.schema === IMAGE_READ_SCHEMA) {
        reads.push(request);
        const urls = request.messages[0].content.filter((block) => block.type === 'image').map((block) => block.source.url);
        const result = read ? read(urls) : null;
        if (result instanceof Error) throw result;
        return { usage: USAGE, stopReason: 'end_turn', ...(result ?? { output: { images: urls.map((url) => READINGS[nameOf(url)]), explicit: false } }) };
      }
      if (request.system === NOTE_SYSTEM) return { usage: USAGE, output: { note: 'Note' } };
      if (request.model === HAIKU) {
        checks.push(request);
        return { usage: USAGE, output: { ...ANSWERABLE, explicit: userTurn(request).includes('EXPLICIT') } };
      }
      answers.push(request);
      return { usage: USAGE, output: { reply: `Answer ${answers.length}`, handoff: false, sectionId: null } };
    }
  };
};

const CONNECTED_AT = Date.parse('2026-12-10T12:00:00.000Z');
let clock;
let nextId;
/** What Discord holds now, by message id: its images with fresh links; a missing id is a deleted message. */
let discord;
let fetches;

const fetchImages = async ({ channelId, messageId }) => {
  fetches.push({ channelId, messageId });
  const held = discord.get(messageId);
  if (held instanceof Error) throw held;
  return held ?? null;
};

const makeCore = (model = fakeModel()) => {
  const core = createBotCore({
    settings: () => Setting.get(DISCORD_BOT),
    writeSettings: (value) => Setting.set(DISCORD_BOT, value),
    helpPack: () => PACK,
    model,
    embedder: servingEmbedder({ model: MODEL, embed: async (text) => bagOfWords(text) }),
    alert: async () => {},
    now: () => clock,
    log: () => {},
    schedule: () => ({}),
    cancel: () => {}
  });
  core.connected({ id: BOT, at: CONNECTED_AT, fetch: fetchImages });
  return { core, model };
};

/** A server where the bot may not open threads, so its answers stay in the channel, under the channel's conversation rule. */
const noThreads = async () => { throw new Error('Missing Permissions'); };

const snowflake = () => `9${String(nextId++).padStart(17, '0')}`;

/** Hand a message, `minutes` after the gateway went live, to the core; Discord keeps its images. */
const say = async (core, minutes, extra = {}) => {
  const event = {
    type: 'message', id: snowflake(), channelId: HELP, parentId: null, authorId: ANNA, authorIsBot: false,
    content: 'How do I connect LM Studio to Formamorph?', replyTo: null, images: [], moreImages: 0,
    createdAt: CONNECTED_AT + minutes * MINUTE, ...extra
  };
  discord.set(event.id, { images: event.images, moreImages: event.moreImages });
  clock = new Date(event.createdAt + 3000);
  const actions = await core.handle(event);
  const post = async () => snowflake();
  await perform(actions, { openThread: noThreads, reply: post, send: post, react: async () => {} }, { botId: BOT, now: () => clock, log: () => {} });
  return event;
};

const userTurn = (request) => request.messages[0].content;
const logRow = (id) => db.prepare('SELECT * FROM discord_help_log WHERE message_id = ?').get(id);
const transcriptionOf = (id) => JSON.parse(logRow(id)?.transcription ?? 'null');
const pairs = () => db.prepare('SELECT kind, question_id AS questionId, answer_id AS answerId FROM discord_pairs').all();
const reading = (text, n = 1, of = 1) => `<image_reading image="${n}" of="${of}">\n${text}\n</image_reading>`;

const configure = (changes = {}) => Setting.set(DISCORD_BOT, {
  ...DISCORD_BOT_DEFAULT, enabled: true, channelId: HELP, userId: USER, prices: PRICES, dailyCeiling: 100,
  limits: { perHour: 50, perDay: 50 }, ...changes
});

/** Anna asks and the bot answers; the operator steps in, so Anna's screenshot after it is held and never checked. */
const heldScreenshot = async (core, { content = '', images = [image('vulkan.png')] } = {}) => {
  const first = await say(core, 1);
  await say(core, 2, { authorId: USER, content: 'Which runtime do you use?', replyTo: first.id });
  return say(core, 3, { content, images });
};

/** Ben asks something only the Vulkan readings share words with. */
const benAsksAboutVulkan = (core, minutes = 30) => say(core, minutes, { authorId: BEN, content: 'Vulkan device lost, model will not load' });

beforeEach(() => {
  for (const table of TABLES) db.prepare(`DELETE FROM ${table}`).run();
  configure();
  nextId = 1;
  discord = new Map();
  fetches = [];
});

describe('the operator\'s screenshots (Q10)', () => {
  it('a screenshot-only reply forms a pair whose answer holds the reading, found by what it shows', async () => {
    const { core, model } = makeCore();
    const anna = await say(core, 1, { content: 'Which runtime should LM Studio use on my AMD card?' });
    const reply = await say(core, 2, { authorId: USER, content: '', images: [image('runtime.png')], replyTo: anna.id });

    expect(pairs()).toEqual([{ kind: 'user', questionId: anna.id, answerId: reply.id }]);
    expect(transcriptionOf(reply.id)).toEqual({ images: [READINGS['runtime.png']], notRead: 0 });
    // Its own links came with the event: only the question was fetched.
    expect(fetches).toEqual([{ channelId: HELP, messageId: anna.id }]);

    await say(core, 30, { authorId: BEN, content: 'Which LM Studio runtime list option, Vulkan?' });
    expect(userTurn(model.answers.at(-1))).toContain(`<answer>\n${reading(READINGS['runtime.png'])}\n</answer>`);
  });

  it('an explicit screenshot is not stored, and the reply keeps its typed text', async () => {
    const model = fakeModel({ read: () => ({ output: { images: ['…'], explicit: true } }) });
    const { core } = makeCore(model);
    const anna = await say(core, 1);
    const reply = await say(core, 2, { authorId: USER, content: 'Turn on CORS in LM Studio.', images: [image('runtime.png')], replyTo: anna.id });

    expect(model.reads).toHaveLength(1);
    expect(logRow(reply.id)).toMatchObject({ content: 'Turn on CORS in LM Studio.', transcription: null, image_read_owed: null });
    expect(pairs()).toEqual([{ kind: 'user', questionId: anna.id, answerId: reply.id }]);
  });
});

describe('a player question no check read (Q11)', () => {
  it('a held screenshot question is read when the operator answers it, and its pair check covers the reading', async () => {
    const { core, model } = makeCore();
    const held = await heldScreenshot(core);
    expect(model.reads).toHaveLength(0);

    const reply = await say(core, 4, { authorId: USER, content: 'Switch LM Studio to the CPU runtime.', replyTo: held.id });

    expect(fetches).toContainEqual({ channelId: HELP, messageId: held.id });
    expect(transcriptionOf(held.id)).toEqual({ images: [READINGS['vulkan.png']], notRead: 0 });
    expect(pairs()).toContainEqual({ kind: 'user', questionId: held.id, answerId: reply.id });
    expect(userTurn(model.checks.at(-1))).toContain(reading(READINGS['vulkan.png']));
    expect(logRow(held.id).screen).toBe('clean');

    await benAsksAboutVulkan(core);
    expect(userTurn(model.answers.at(-1))).toContain(`<question>\n${reading(READINGS['vulkan.png'])}\n</question>`);
  });

  it('is read with the fresh links Discord returns, not the ones it arrived with', async () => {
    const { core, model } = makeCore();
    const held = await heldScreenshot(core);
    discord.set(held.id, { images: [{ url: 'https://cdn.example.test/fresh/vulkan.png', contentType: 'image/png' }], moreImages: 0 });
    await say(core, 4, { authorId: USER, content: 'Switch to the CPU runtime.', replyTo: held.id });

    expect(model.reads[0].messages[0].content).toContainEqual({ type: 'image', source: { type: 'url', url: 'https://cdn.example.test/fresh/vulkan.png' } });
  });

  it('an explicit image leaves the pair, and the operator\'s reply stays', async () => {
    const model = fakeModel({ read: () => ({ output: { images: ['…'], explicit: true } }) });
    const { core } = makeCore(model);
    const held = await heldScreenshot(core);
    const reply = await say(core, 4, { authorId: USER, content: 'Please do not post that here.', replyTo: held.id });

    expect(logRow(held.id)).toMatchObject({ screen: 'explicit', transcription: null });
    expect(pairs()).toContainEqual({ kind: 'user', questionId: null, answerId: reply.id });
  });

  it('a question a check found clean is checked again once a later read adds its reading', async () => {
    const model = fakeModel({ read: () => new Error('read down') });
    const { core } = makeCore(model);
    const held = await heldScreenshot(core, { content: 'Model will not load, see screenshot' });
    await say(core, 4, { authorId: USER, content: 'Switch to the CPU runtime.', replyTo: held.id });
    expect(logRow(held.id).screen).toBe('clean');
    const checks = model.checks.length;

    const fixed = fakeModel();
    const again = makeCore(fixed).core;
    await again.screenPastAnswers();

    expect(transcriptionOf(held.id)).toEqual({ images: [READINGS['vulkan.png']], notRead: 0 });
    expect(fixed.checks).toHaveLength(1);
    expect(userTurn(fixed.checks[0])).toContain(`Model will not load, see screenshot\n${reading(READINGS['vulkan.png'])}`);
    expect(logRow(held.id).screen).toBe('clean');
    expect(model.checks).toHaveLength(checks);
  });

  it('a question deleted while it is read leaves the operator\'s answer alone', async () => {
    let core;
    let heldId;
    const model = fakeModel({
      read: (urls) => {
        void core.handle({ type: 'delete', ids: [heldId] });
        return { output: { images: urls.map((url) => READINGS[nameOf(url)]), explicit: false } };
      }
    });
    ({ core } = makeCore(model));
    heldId = (await heldScreenshot(core)).id;
    const reply = await say(core, 4, { authorId: USER, content: 'Switch to the CPU runtime.', replyTo: heldId });

    expect(model.reads).toHaveLength(1);
    expect(pairs().filter(({ answerId }) => answerId === reply.id)).toEqual([{ kind: 'user', questionId: null, answerId: reply.id }]);
  });

  it('a message its check already read is not read again', async () => {
    const { core, model } = makeCore();
    const anna = await say(core, 1, { content: '', images: [image('vulkan.png')] });
    expect(model.reads).toHaveLength(1);
    await say(core, 2, { authorId: USER, content: 'Switch to the CPU runtime.', replyTo: anna.id });

    expect(model.reads).toHaveLength(1);
    expect(fetches).toEqual([]);
  });

  it('a message deleted from Discord is never read', async () => {
    const { core, model } = makeCore();
    const held = await heldScreenshot(core);
    discord.delete(held.id);
    await say(core, 4, { authorId: USER, content: 'Switch to the CPU runtime.', replyTo: held.id });
    await core.screenPastAnswers();

    expect(fetches).toContainEqual({ channelId: HELP, messageId: held.id });
    expect(model.reads).toHaveLength(0);
    expect(logRow(held.id)).toMatchObject({ transcription: null, image_read_owed: null });
  });
});

describe('a gated or failed pair-time read', () => {
  const gates = [
    ['a pause', () => configure({ paused: true })],
    ['the ceiling', () => configure({ dailyCeiling: null })],
    ['a missing price', () => configure({ prices: { [SONNET]: PRICES[SONNET] } })]
  ];

  it.each(gates)('under %s runs no read, forms the pair, and the hourly recheck reads it once later', async (_, close) => {
    const { core, model } = makeCore();
    const held = await heldScreenshot(core);
    close();
    const reply = await say(core, 4, { authorId: USER, content: 'Switch to the CPU runtime.', replyTo: held.id });

    expect(model.reads).toHaveLength(0);
    expect(pairs()).toContainEqual({ kind: 'user', questionId: held.id, answerId: reply.id });
    await core.screenPastAnswers();
    expect(model.reads).toHaveLength(0);

    configure();
    await core.screenPastAnswers();
    await core.screenPastAnswers();
    expect(model.reads).toHaveLength(1);
    expect(transcriptionOf(held.id)).toEqual({ images: [READINGS['vulkan.png']], notRead: 0 });
    // The pair's vectors now hold the reading.
    await benAsksAboutVulkan(core);
    expect(userTurn(model.answers.at(-1))).toContain(`<question>\n${reading(READINGS['vulkan.png'])}\n</question>`);
  });

  it('a failed read forms the pair without it, and the recheck tries once more, never again', async () => {
    let down = true;
    const model = fakeModel({ read: () => (down ? new Error('read down') : null) });
    const { core } = makeCore(model);
    const held = await heldScreenshot(core);
    const reply = await say(core, 4, { authorId: USER, content: '', images: [image('runtime.png')], replyTo: held.id });

    expect(model.reads).toHaveLength(2);
    expect(pairs()).toContainEqual({ kind: 'user', questionId: held.id, answerId: reply.id });
    await core.screenPastAnswers();
    await core.screenPastAnswers();
    expect(model.reads).toHaveLength(4);
    expect(logRow(held.id).image_read_owed).toBeNull();

    down = false;
    await core.screenPastAnswers();
    expect(model.reads).toHaveLength(4);
  });

  it('leaves a screenshot-only question with no reading unchecked, and the operator\'s answer searchable alone', async () => {
    const model = fakeModel({ read: () => new Error('read down') });
    const { core } = makeCore(model);
    const held = await heldScreenshot(core);
    const checks = model.checks.length;
    await say(core, 4, { authorId: USER, content: 'Vulkan device lost means switch to the CPU runtime.', replyTo: held.id });
    await core.screenPastAnswers();

    expect(model.checks).toHaveLength(checks);
    await benAsksAboutVulkan(core);
    expect(userTurn(model.answers.at(-1))).toMatch(/<past_answer id="\d+" from="operator">\n<answer>\nVulkan device lost means switch to the CPU runtime\.\n<\/answer>/);
  });

  it('is dropped, unread, once its question left the pair', async () => {
    const model = fakeModel({ read: () => new Error('read down') });
    const { core } = makeCore(model);
    const held = await heldScreenshot(core, { content: 'Model will not load, see screenshot' });
    const reply = await say(core, 4, { authorId: USER, content: 'Switch to the CPU runtime.', replyTo: held.id });
    await core.handle({ type: 'edit', id: held.id, content: 'EXPLICIT pasted story, model will not load' });
    expect(pairs()).toContainEqual({ kind: 'user', questionId: null, answerId: reply.id });

    await core.screenPastAnswers();
    expect(model.reads).toHaveLength(1);
    expect(logRow(held.id).image_read_owed).toBeNull();
  });

  it('is not retried by the checks an operator message or an edit runs', async () => {
    const model = fakeModel({ read: () => new Error('read down') });
    const { core } = makeCore(model);
    const held = await heldScreenshot(core);
    await say(core, 4, { authorId: USER, content: 'Switch to the CPU runtime.', replyTo: held.id });
    await say(core, 5, { authorId: USER, content: 'Anyone else seeing this?' });
    await core.handle({ type: 'edit', id: held.id, content: 'Model will not load' });

    expect(model.reads).toHaveLength(1);
    expect(logRow(held.id).image_read_owed).toBe(1);
  });

  it('a screenshot-only reply whose read failed joins the past answers once the recheck reads it', async () => {
    let down = true;
    const model = fakeModel({ read: () => (down ? new Error('read down') : null) });
    const { core } = makeCore(model);
    const anna = await say(core, 1, { content: 'Which runtime should LM Studio use on my AMD card?' });
    await say(core, 2, { authorId: USER, content: '', images: [image('runtime.png')], replyTo: anna.id });
    const ask = () => say(core, 30, { authorId: BEN, content: 'Which LM Studio runtime list option, Vulkan?' });
    await ask();
    expect(userTurn(model.answers.at(-1))).not.toContain('<past_answer');

    down = false;
    await core.screenPastAnswers();
    await ask();
    expect(userTurn(model.answers.at(-1))).toContain(`<answer>\n${reading(READINGS['runtime.png'])}\n</answer>`);
  });
});

describe('past answers with readings', () => {
  it('the past-answer tool returns readings with their labels', async () => {
    const results = [];
    const model = fakeModel();
    const { core } = makeCore(model);
    model.complete = ((complete) => async (request) => {
      if (request.tools && userTurn(request).includes('font')) results.push(await request.runTool(SEARCH_PAST_ANSWERS, { search: 'Vulkan device lost' }));
      return complete(request);
    })(model.complete);
    const held = await heldScreenshot(core);
    await say(core, 4, { authorId: USER, content: 'Switch to the CPU runtime.', replyTo: held.id });
    await say(core, 30, { authorId: BEN, content: 'Where do I pick a font for stories?' });

    expect(results[0].content).toContain(`<question>\n${reading(READINGS['vulkan.png'])}\n</question>`);
  });
});

describe('/forget-me (Q12)', () => {
  it('leaves no player transcription and no player mention in the operator\'s transcriptions', async () => {
    const { core } = makeCore();
    const held = await heldScreenshot(core);
    const reply = await say(core, 4, { authorId: USER, content: `<@${ANNA}> use this one`, images: [image('mention.png')], replyTo: held.id });
    expect(transcriptionOf(held.id)).not.toBeNull();

    await core.handle({ type: 'command', name: FORGET_COMMAND, subcommand: null, userId: ANNA, isAdmin: false });

    expect(db.prepare('SELECT COUNT(*) AS n FROM discord_help_log WHERE author_id = ?').get(ANNA).n).toBe(0);
    expect(logRow(reply.id).content).toBe('@player use this one');
    expect(transcriptionOf(reply.id)).toEqual({ images: ['Discord reply to @player showing the runtime list'], notRead: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM discord_help_log WHERE instr(transcription, ?) > 0').get(ANNA).n).toBe(0);
  });
});
