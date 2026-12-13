import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createRequire } from 'module';
import { db, scratchDir } from './context.js';
import { servingEmbedder } from './discordEmbedder.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT } = require('../src/config/discordBot');
const { createBotCore } = require('../src/discordBot/core');
const { createGuideIndex, decodeVector } = require('../src/discordBot/guideSearch');
const { LEAF, MINILM, MODELS, createQueryEmbedder } = require('../src/discordBot/queryEmbedder');

/**
 * The bot's two embedding models, and the change from one to the other while it answers.
 */

const HELP = '123456789012345678';
const USER = '223456789012345678';
const BOT = '323456789012345678';
const ANNA = '423456789012345678';
const BEN = '433456789012345678';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const PRICES = {
  [SONNET]: { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  [HAIKU]: { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }
};
const CONNECTED_AT = Date.parse('2026-12-10T12:00:00.000Z');
const USAGE = { input: 10, output: 10, cacheWrite: 0, cacheRead: 0 };
const DIMS = { [MINILM]: 3, [LEAF]: 4 };
const FLOORS = { guideFloor: 0.5, pastFloor: 0.5 };

/** A vector by topic, so texts match by meaning and share no words. Each model has its own length. */
const vectorFor = (model, text) => {
  const vector = new Float32Array(DIMS[model]);
  vector[/refused|sharing/i.test(text) ? 0 : /font|letters/i.test(text) ? 1 : 2] = 1;
  return vector;
};

const SECTION_ID = 'Setup#sharing';
const packOf = (model) => ({
  model,
  dims: DIMS[model] ?? 5,
  systemPrompts: { answer: 'unused', lookup: 'You are Morphie.' },
  changelog: [],
  sections: [{
    id: SECTION_ID, page: 'Setup', heading: 'Sharing', label: 'Sharing', trail: [], text: 'Turn on cross-origin sharing.',
    wikiUrl: 'https://example.test/wiki/Setup#sharing',
    vector: Buffer.from(vectorFor(DIMS[model] ? model : LEAF, 'sharing').buffer).toString('base64')
  }]
});

const QUESTION = 'It says connection refused, what now?';
const ANSWER = 'Switch cross-origin sharing on.';

/** Something that waits until the test lets it go on. */
const gate = () => {
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  return { opened, open };
};

let nextId;
let minutes;

beforeEach(() => {
  for (const table of ['discord_usage', 'discord_ceiling_pause', 'discord_replies', 'discord_limit_counts', 'discord_help_log', 'discord_threads',
    'discord_notes', 'discord_pairs', 'discord_saved_answers', 'settings']) db.prepare(`DELETE FROM ${table}`).run();
  Setting.set(DISCORD_BOT, {
    ...DISCORD_BOT_DEFAULT, enabled: true, channelId: HELP, userId: USER, prices: PRICES, dailyCeiling: 100, limits: { perHour: 50, perDay: 50 }
  });
  nextId = 1;
  minutes = 0;
});

/**
 * A running bot with both models. `loads` counts each model's loads, `down` holds the models that do not load, and
 * `onEmbed` runs before each embed.
 */
const makeBot = ({ pack = packOf(MINILM) } = {}) => {
  const bot = { pack, loads: { [MINILM]: 0, [LEAF]: 0 }, down: new Set(), onEmbed: async () => {}, answers: [], logs: [] };
  const entry = (model) => ({
    queryPrefix: '',
    ...FLOORS,
    load: async () => {
      bot.loads[model] += 1;
      if (bot.down.has(model)) throw new Error('offline');
      return async (text) => {
        await bot.onEmbed(model, text);
        return vectorFor(model, text);
      };
    }
  });
  const log = (line) => bot.logs.push(line);
  bot.embedder = createQueryEmbedder({ models: { [MINILM]: entry(MINILM), [LEAF]: entry(LEAF) }, log });
  bot.core = createBotCore({
    settings: () => Setting.get(DISCORD_BOT),
    writeSettings: (value) => Setting.set(DISCORD_BOT, value),
    helpPack: () => bot.pack,
    model: {
      complete: async (request) => {
        if (request.model === HAIKU) return { usage: USAGE, output: { isSupportQuestion: true, answerable: true, needsHuman: false, explicit: false } };
        bot.answers.push(request.messages[0].content);
        return { usage: USAGE, output: { reply: 'Try that.', handoff: false, sectionId: null } };
      }
    },
    embedder: bot.embedder,
    alert: async () => {},
    now: () => new Date(CONNECTED_AT + minutes * 60_000 + 3000),
    log,
    schedule: () => ({}),
    cancel: () => {}
  });
  bot.core.connected({ id: BOT, at: CONNECTED_AT });
  /** What the hourly sync does, with a new pack or the one it has. */
  bot.sync = (next = bot.pack) => {
    bot.pack = next;
    return bot.core.followModel(next?.model ?? null);
  };
  return bot;
};

const say = async (bot, extra) => {
  minutes += 1;
  const event = {
    type: 'message', id: `9${String(nextId++).padStart(17, '0')}`, channelId: HELP, parentId: null, authorId: ANNA, authorIsBot: false,
    replyTo: null, hasImage: false, createdAt: CONNECTED_AT + minutes * 60_000, ...extra
  };
  await bot.core.handle(event);
  return event;
};

/** Anna asks and the user answers, which makes a pair. */
const teach = async (bot, { question = QUESTION, answer = ANSWER } = {}) => {
  const asked = await say(bot, { content: question });
  return say(bot, { authorId: USER, content: answer, replyTo: asked.id });
};

/** What a question of Ben finds: the guide by meaning, and past answers. It shares no word with the guide. */
const finds = async (bot, content = 'My link is refused again') => {
  await say(bot, { authorId: BEN, content });
  const request = bot.answers.at(-1);
  return { guide: request.includes(`<section id="${SECTION_ID}">`), past: request.includes(`<answer>\n${ANSWER}\n</answer>`) };
};
const BOTH = { guide: true, past: true };
const PAST_ONLY = { guide: false, past: true };

/** Each pair's model name, with the models its vectors have the length of. */
const pairModels = () => db.prepare('SELECT vector_model, question_vector, answer_vector FROM discord_pairs ORDER BY id').all().map((row) => (
  [row.vector_model, ...[row.question_vector, row.answer_vector].map((blob) => (
    Object.keys(DIMS).find((model) => DIMS[model] * 4 === blob?.length) ?? null
  ))]
));
const whole = (model) => [model, model, model];

describe('the LEAF model', () => {
  const FIXTURE = require('./fixtures/discordHelpPack.json');
  // LEAF's vectors of the same sections and questions, made by the bot's loader, as one signed byte per number.
  const VECTORS = require('./fixtures/discordHelpPackLeaf.json');
  const unit = (base64) => {
    const values = Float32Array.from(new Int8Array(new Uint8Array(Buffer.from(base64, 'base64')).buffer));
    const length = Math.hypot(...values);
    return values.map((value) => value / length);
  };
  const PACK = {
    ...FIXTURE, model: LEAF, dims: VECTORS.dims,
    sections: FIXTURE.sections.map((section) => ({ ...section, vector: Buffer.from(unit(VECTORS.sections[section.id]).buffer).toString('base64') }))
  };
  const IMPORT = 'how do I import a world someone sent me';
  const LM_STUDIO = 'How do I connect a local AI server like LM Studio?';
  const leaf = () => servingEmbedder({ model: LEAF, traits: MODELS[LEAF], embed: async (text) => unit(VECTORS.queries[text.replace(MODELS[LEAF].queryPrefix, '')]) });

  it('finds guide sections by meaning, at its own minimum', async () => {
    const index = createGuideIndex(PACK);

    expect(index.keyword(IMPORT, 1)).toEqual(['Feedback#correct-formamorphs-text']);
    expect(index.semantic(await leaf().query(IMPORT), 2)).toContain('Library#how-to-import-a-world');
    // The third section scores 0.69.
    expect(index.semantic(await leaf().query(LM_STUDIO), 10)).toEqual([
      'Connect-Your-Own-AI#how-to-connect-lm-studio', 'Install-on-Android#how-to-use-a-model-on-your-pc'
    ]);
    expect(index.semantic(await leaf().query('purple monkey dishwasher'), 10)).toEqual([]);
  });

  it('never compares a vector of one model with a pack of the other', async () => {
    const vector = { ...await leaf().query(IMPORT), model: MINILM };
    expect(createGuideIndex(PACK).semantic(vector, 5)).toEqual([]);
    expect(createGuideIndex(FIXTURE).semantic({ model: LEAF, ...FLOORS, values: decodeVector(FIXTURE.queries[IMPORT]) }, 5)).toEqual([]);
  });

  it('puts its prefix on a question and not on a past answer', async () => {
    const seen = [];
    const embedder = createQueryEmbedder({ models: { [LEAF]: { ...MODELS[LEAF], load: async () => async (text) => { seen.push(text); return new Float32Array([1]); } } }, log: () => {} });
    const loaded = await embedder.load(LEAF);
    await loaded.embedQuery('a question');
    await loaded.embedDocument('an answer');

    expect(seen).toEqual(['Represent this sentence for searching relevant passages: a question', 'an answer']);
  });

  it('does not load when its graph file cannot be fetched, and leaves no file behind', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network down'));
    try {
      const dir = scratchDir('fms-bot-models-');
      const logs = [];
      expect(await createQueryEmbedder({ dir, log: (line) => logs.push(line) }).load(LEAF)).toBeNull();
      expect(logs).toEqual([expect.stringContaining('network down')]);
      expect(require('fs').readdirSync(dir)).toEqual([]);
    } finally {
      fetched.mockRestore();
    }
  });
});

describe('a change of model while the bot runs', () => {
  it('finds past answers before, during and after it, and the guide by keywords during it', async () => {
    const bot = makeBot();
    await bot.sync();
    await teach(bot);
    expect(await finds(bot)).toEqual(BOTH);

    const held = gate();
    bot.onEmbed = async (model) => { if (model === LEAF) await held.opened; };
    const change = bot.sync(packOf(LEAF));
    await vi.waitFor(() => expect(bot.loads[LEAF]).toBe(1));
    expect(await finds(bot)).toEqual(PAST_ONLY);
    expect(pairModels()).toEqual([whole(MINILM)]);

    held.open();
    await change;
    expect(pairModels()).toEqual([whole(LEAF)]);
    expect(await finds(bot)).toEqual(BOTH);
  });

  it('changes every past answer over in one step, with those that came or changed meanwhile', async () => {
    const bot = makeBot();
    await bot.sync();
    await teach(bot);
    const edited = await teach(bot, { question: 'How do I make the font bigger?', answer: 'Old text.' });

    const held = gate();
    const reached = gate();
    let embeds = 0;
    bot.onEmbed = async (model) => {
      if (model !== LEAF) return;
      embeds += 1;
      // The second pair's first text: the first pair is done and not stored.
      if (embeds === 3) { reached.open(); await held.opened; }
    };
    const change = bot.sync(packOf(LEAF));
    await reached.opened;
    expect(pairModels()).toEqual([whole(MINILM), whole(MINILM)]);
    await bot.core.handle({ type: 'edit', id: edited.id, content: 'The letters slider is in Settings.' });
    await teach(bot, { question: 'Where is the font menu?', answer: 'Under letters.' });
    held.open();
    await change;

    expect(pairModels()).toEqual([whole(LEAF), whole(LEAF), whole(LEAF)]);
    const answerOf = db.prepare('SELECT answer_vector FROM discord_pairs WHERE answer_id = ?').get(edited.id).answer_vector;
    expect([...new Float32Array(new Uint8Array(answerOf).buffer)]).toEqual([0, 1, 0, 0]);
  });

  it('stores a pair whose embed spans it with the vectors and the name of one model, and the next sync embeds it again', async () => {
    const bot = makeBot();
    await bot.sync();
    const held = gate();
    const reached = gate();
    bot.onEmbed = async (model, text) => { if (model === MINILM && text === ANSWER) { reached.open(); await held.opened; } };
    const taught = teach(bot);
    await reached.opened;
    await bot.sync(packOf(LEAF));
    expect(bot.embedder.current().name).toBe(LEAF);
    held.open();
    await taught;
    expect(pairModels()).toEqual([whole(MINILM)]);

    // The pack did not change.
    await bot.sync();
    expect(pairModels()).toEqual([whole(LEAF)]);
    expect(await finds(bot)).toEqual(BOTH);
  });

  it('finds past answers for a question whose embed spans it', async () => {
    const bot = makeBot();
    await bot.sync();
    await teach(bot);
    const held = gate();
    const reached = gate();
    bot.onEmbed = async (model, text) => { if (model === MINILM && text.includes('My link')) { reached.open(); await held.opened; } };
    const found = finds(bot);
    await reached.opened;
    await bot.sync(packOf(LEAF));
    held.open();

    // It began with the old pack, so only its guide search is by keywords.
    expect(await found).toEqual(PAST_ONLY);
  });

  it.each([['question', 'bigger'], ['answer', 'slider']])('keeps the old model while the %s of one past answer cannot be embedded', async (_, word) => {
    const bot = makeBot();
    await bot.sync();
    await teach(bot);
    await teach(bot, { question: 'How do I make the font bigger?', answer: 'The letters slider.' });
    bot.onEmbed = async (model, text) => { if (model === LEAF && text.includes(word)) throw new Error('out of memory'); };
    await bot.sync(packOf(LEAF));
    expect(pairModels()).toEqual([whole(MINILM), whole(MINILM)]);
    expect(await finds(bot)).toEqual(PAST_ONLY);

    bot.onEmbed = async () => {};
    await bot.sync();
    expect(pairModels()).toEqual([whole(LEAF), whole(LEAF)]);
  });

  it('is not held up by a saved answer whose text an edit cleared', async () => {
    const bot = makeBot();
    await bot.sync();
    await teach(bot);
    db.prepare(`
      INSERT INTO discord_saved_answers (thread_id, question, answer, state, used_user_post, created_at, updated_at, rewriting)
      VALUES ('1', '', '', 'in_use', 1, '2026-12-10', '2026-12-10', 1)
    `).run();
    await bot.sync(packOf(LEAF));

    expect(pairModels()).toEqual([whole(LEAF)]);
    expect(bot.embedder.current().name).toBe(LEAF);
  });

  it('is not held up by a pair whose only answer is a blank image reading', async () => {
    const bot = makeBot();
    await bot.sync();
    await teach(bot);
    const blank = await teach(bot, { answer: 'Later blank.' });
    db.prepare(`UPDATE discord_help_log SET content = '', transcription = '{"images":[""],"notRead":0}' WHERE message_id = ?`).run(blank.id);
    await bot.sync(packOf(LEAF));

    expect(pairModels()[0]).toEqual(whole(LEAF));
    expect(await finds(bot)).toEqual(BOTH);
  });

  it('is given up for a newer pack that names the old model again', async () => {
    const bot = makeBot();
    await bot.sync();
    await teach(bot);
    const held = gate();
    const reached = gate();
    bot.onEmbed = async (model) => { if (model === LEAF) { reached.open(); await held.opened; } };
    const change = bot.sync(packOf(LEAF));
    await reached.opened;
    const served = vi.spyOn(bot.embedder, 'serve');
    const back = bot.sync(packOf(MINILM));
    held.open();
    await Promise.all([change, back]);

    expect(served.mock.calls.map(([{ name }]) => name)).not.toContain(LEAF);
    expect(pairModels()).toEqual([whole(MINILM)]);
    expect(await finds(bot)).toEqual(BOTH);
  });
});

describe('a model that does not load', () => {
  it('leaves the old one serving past answers, and a later sync repairs it without a restart', async () => {
    const bot = makeBot();
    await bot.sync();
    await teach(bot);
    bot.down.add(LEAF);
    await bot.sync(packOf(LEAF));
    await bot.sync();
    expect(bot.loads[LEAF]).toBe(2);
    expect(await finds(bot)).toEqual(PAST_ONLY);

    bot.down.clear();
    await bot.sync();
    expect(pairModels()).toEqual([whole(LEAF)]);
    expect(await finds(bot)).toEqual(BOTH);
  });

  it('is repaired by a later sync when none serves yet, with the pairs stored meanwhile', async () => {
    const bot = makeBot();
    bot.down.add(MINILM);
    await bot.core.openModel(MINILM);
    await bot.sync();
    await teach(bot);
    expect(pairModels()).toEqual([[null, null, null]]);

    bot.down.clear();
    await bot.sync();
    expect(pairModels()).toEqual([whole(MINILM)]);
    expect(await finds(bot)).toEqual(BOTH);
  });
});

describe('the pack\'s model name', () => {
  it('that is unknown leaves the guide to keywords, and past answers as they are', async () => {
    const bot = makeBot();
    await bot.sync();
    await teach(bot);
    await bot.sync(packOf('someone/a-newer-model'));
    await bot.sync();

    expect(await finds(bot)).toEqual(PAST_ONLY);
    expect(pairModels()).toEqual([whole(MINILM)]);
    expect(bot.logs.filter((line) => line.includes('someone/a-newer-model'))).toHaveLength(1);
    await bot.sync(packOf(LEAF));
    expect(await finds(bot)).toEqual(BOTH);
  });

  it('that goes back to the older model changes everything back', async () => {
    const bot = makeBot({ pack: packOf(LEAF) });
    await bot.sync();
    await teach(bot);
    expect(pairModels()).toEqual([whole(LEAF)]);
    await bot.sync(packOf(MINILM));

    expect(pairModels()).toEqual([whole(MINILM)]);
    expect(await finds(bot)).toEqual(BOTH);
  });
});

describe('the model at start', () => {
  it('is none without a pack', async () => {
    const bot = makeBot({ pack: null });
    await bot.core.openModel(null);
    await bot.sync();
    expect(bot.loads).toEqual({ [MINILM]: 0, [LEAF]: 0 });

    await bot.sync(packOf(LEAF));
    expect(bot.loads).toEqual({ [MINILM]: 0, [LEAF]: 1 });
    expect(bot.embedder.current().name).toBe(LEAF);
  });

  it('is the one of the stored past answers, until the change to the pack\'s is done', async () => {
    const first = makeBot();
    await first.sync();
    await teach(first);

    const bot = makeBot({ pack: packOf(LEAF) });
    bot.down.add(LEAF);
    await bot.core.openModel(LEAF);
    await bot.sync();
    expect(await finds(bot)).toEqual(PAST_ONLY);

    bot.down.clear();
    await bot.sync();
    expect(await finds(bot)).toEqual(BOTH);
    expect(bot.loads[MINILM]).toBe(1);
  });

  it('is MiniLM for an unknown pack model with nothing stored', async () => {
    const bot = makeBot({ pack: packOf('someone/a-newer-model') });
    await bot.core.openModel('someone/a-newer-model');
    await bot.sync();
    await teach(bot);

    expect(await finds(bot)).toEqual(PAST_ONLY);
  });
});
