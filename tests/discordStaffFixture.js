import { expect } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { servingEmbedder } from './discordEmbedder.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT } = require('../src/config/discordBot');
const { createBotCore, perform } = require('../src/discordBot/core');
const { SUMMARY_SYSTEM } = require('../src/discordBot/persona');

/** A bot with a Discord that has #help, its threads and a staff channel, for the tests of saved answers there. */

const HELP = '123456789012345678';
const STAFF = '523456789012345678';
const OTHER_STAFF = '533456789012345678';
const GUILD = '623456789012345678';
const USER = '223456789012345678';
const BOT = '323456789012345678';
const ANNA = '423456789012345678';
const BEN = '433456789012345678';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const MINUTE = 60_000;
const DAY = 24 * 60;
const QUESTION = 'How do I connect LM Studio to Formamorph?';
const CHECK = '✅';

const PRICES = {
  [SONNET]: { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  [HAIKU]: { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }
};
const TABLES = [
  'discord_usage', 'discord_ceiling_pause', 'discord_replies', 'discord_limit_counts', 'discord_help_log', 'discord_notes',
  'discord_reactions', 'discord_answer_sources', 'discord_pairs', 'discord_threads', 'discord_last_forget',
  'discord_ignored_players', 'discord_saved_answers', 'discord_saved_answer_posts', 'discord_staff_posts', 'settings'
];
const SECTION = {
  id: 'Setup#fonts', page: 'Setup', heading: 'Fonts', label: 'Fonts', trail: ['Setup'], text: 'Pick a font in Settings.',
  wikiUrl: 'https://example.test/wiki/Setup#fonts'
};
const PACK = { model: 'test', dims: 2, systemPrompts: { answer: 'unused', lookup: 'You are Morphie.' }, sections: [SECTION], changelog: [] };
const VERDICT = Object.freeze({ isSupportQuestion: true, answerable: true, needsHuman: false, explicit: false, title: 'LM Studio connection' });
const USAGE = Object.freeze({ input: 10, output: 10, cacheWrite: 0, cacheRead: 0 });
const SOLVED = Object.freeze({
  solved: true, stillBroken: false, question: 'LM Studio refuses the connection.', answer: 'Turn on CORS.', sources: []
});
const REWRITTEN = Object.freeze({ ...SOLVED, answer: 'Update LM Studio.' });
const UNSOLVED = Object.freeze({ ...SOLVED, solved: false, stillBroken: true, answer: 'Try another port.' });

const CONNECTED_AT = Date.parse('2026-12-10T12:00:00.000Z');
let clock;
let nextId;

const snowflake = () => `9${String(nextId++).padStart(17, '0')}`;
const refusal = (code, text) => Object.assign(new Error(text), { code });
const configure = (changes = {}) => Setting.set(DISCORD_BOT, {
  ...DISCORD_BOT_DEFAULT, enabled: true, channelId: HELP, staffChannelId: STAFF, userId: USER, prices: PRICES, dailyCeiling: 100,
  limits: { perHour: 50, perDay: 50 }, ...changes
});

/** A Discord that holds messages and the bot's ✅, with the limits of the real one. `failing.<call>` is an error that call throws, and
 * `during.<call>` runs while it is on its way. `lookup` is what Discord says of a saved answer's source. */
const makeDiscord = () => {
  const discord = {
    messages: new Map(), marks: new Set(), attached: null, failing: {}, during: {}, edits: 0, private: [], lookups: [],
    lookup: ({ messageId }) => ({ type: 'edit', id: messageId, content: 'As it was.', images: [], moreImages: 0, editedAt: null })
  };
  const guard = (name) => { if (discord.failing[name]) throw discord.failing[name]; };
  const open = (channelId, messageId) => {
    if (discord.messages.get(messageId)?.channelId !== channelId) throw refusal(10008, 'Unknown Message');
  };
  const post = async ({ messageId: replyTo, ...entry }) => {
    if (entry.channelId === STAFF || entry.channelId === OTHER_STAFF) guard('staffSend');
    if (entry.content.length > 2000) throw refusal(50035, 'Invalid Form Body');
    const id = snowflake();
    discord.messages.set(id, { ...entry, replyTo, id });
    await discord.during.post?.();
    return id;
  };
  discord.port = {
    openThread: async () => { await discord.during.openThread?.(); },
    reply: post,
    send: post,
    edit: async ({ channelId, messageId, ...entry }) => {
      guard('edit');
      open(channelId, messageId);
      if (entry.content.length > 2000) throw refusal(50035, 'Invalid Form Body');
      discord.edits += 1;
      discord.messages.set(messageId, { ...discord.messages.get(messageId), ...entry });
    },
    remove: async ({ channelId, messageId }) => {
      guard('remove');
      open(channelId, messageId);
      discord.messages.delete(messageId);
    },
    react: async ({ messageId, emoji }) => { if (emoji === CHECK) discord.marks.add(messageId); },
    unreact: async ({ messageId }) => { discord.marks.delete(messageId); },
    editButtons: async () => {},
    respond: async ({ content }) => { discord.private.push(content); }
  };
  return discord;
};

/**
 * A bot whose model gives each summary `summary(n, text)`, each check `verdict(text)`, and each image read `verdict(blocks)`.
 * `bot.summaryTexts`, `bot.checks` and `bot.answers` hold what each of those calls read, and `bot.searches` each guide
 * search. A second bot on the same Discord is a restart.
 */
const makeBot = ({ discord = makeDiscord(), summary = () => SOLVED, verdict = () => VERDICT, onAnswer = async () => {} } = {}) => {
  const bot = { discord, summaries: 0, summaryTexts: [], requests: 0, logs: [], checks: [], answers: [], searches: [] };
  const log = (line) => bot.logs.push(line);
  bot.core = createBotCore({
    settings: () => Setting.get(DISCORD_BOT),
    writeSettings: (value) => Setting.set(DISCORD_BOT, value),
    helpPack: () => PACK,
    model: {
      complete: async (request) => {
        bot.requests += 1;
        if (request.system === SUMMARY_SYSTEM) {
          bot.summaries += 1;
          bot.summaryTexts.push(request.messages[0].content);
          return { usage: USAGE, stopReason: 'end_turn', output: await summary(bot.summaries, request.messages[0].content) };
        }
        const text = request.messages[0].content;
        if (request.model === HAIKU) {
          if (typeof text === 'string') bot.checks.push(text);
          return { usage: USAGE, output: verdict(text) };
        }
        bot.answers.push(text);
        await onAnswer();
        const pastAnswerIds = [...text.matchAll(/<past_answer id="([^"]+)"/g)].map(([, id]) => id);
        return { usage: USAGE, output: { reply: 'Start the server.', handoff: false, sectionId: null, pastAnswerIds } };
      }
    },
    embedder: servingEmbedder({
      model: 'test',
      embed: async (query) => {
        bot.searches.push(query);
        return new Float32Array([1, 0]);
      }
    }),
    alert: async () => {},
    now: () => clock,
    log,
    schedule: () => ({}),
    cancel: () => {}
  });
  bot.post = (actions, extra = {}) => perform(actions, { ...discord.port, ...extra }, { botId: BOT, now: () => clock, log });
  bot.handle = (event, extra = {}) => bot.core.handle(event, (actions) => bot.post(actions, extra));
  bot.core.connected({
    id: BOT,
    at: CONNECTED_AT,
    guildId: () => GUILD,
    // The images of every message an image read asks for again.
    fetch: async () => discord.attached,
    fetchThread: async (id) => ({
      type: 'thread', id, parentId: HELP, creatorId: BOT, starter: { authorId: ANNA, isBot: false }, name: 'LM Studio', archived: true
    }),
    fetchSource: async (source) => {
      discord.lookups.push(source.messageId);
      return discord.lookup(source);
    }
  });
  return bot;
};

const at = (minutes) => { clock = new Date(CONNECTED_AT + minutes * MINUTE); };

/** Send a message at `minutes`, and return its id with the bot's newest post. */
const say = async (bot, minutes, extra = {}) => {
  const event = {
    type: 'message', id: snowflake(), channelId: HELP, parentId: null, authorId: ANNA, authorIsBot: false, content: QUESTION,
    replyTo: null, createdAt: CONNECTED_AT + minutes * MINUTE, ...extra
  };
  at(minutes);
  clock = new Date(clock.getTime() + 3000);
  await bot.handle(event);
  const newest = [...bot.discord.messages.values()].filter(({ channelId }) => ![STAFF, OTHER_STAFF].includes(channelId)).at(-1);
  return { id: event.id, answer: newest };
};
const saysIn = (bot, minutes, threadId, authorId, content) => say(bot, minutes, { channelId: threadId, parentId: HELP, authorId, content });

const hour = async (bot, minutes) => {
  at(minutes);
  await bot.handle({ type: 'hour' });
};

/** Press a button, as the interaction shows it to the person who pressed. Returns their private note, or null. */
const press = async (bot, messageId, userId, action) => {
  let note = null;
  let answered = 0;
  await bot.handle({ type: 'press', messageId, userId, action }, {
    update: async ({ components }) => {
      answered += 1;
      if (components !== null) bot.discord.messages.set(messageId, { ...bot.discord.messages.get(messageId), components });
    },
    respond: async ({ content }) => {
      answered += 1;
      note = content;
    }
  });
  expect(answered).toBe(1);
  return note;
};

const staffPosts = (bot, channelId = STAFF) => [...bot.discord.messages.values()].filter((message) => message.channelId === channelId);
const staffPost = (bot) => {
  const posts = staffPosts(bot);
  expect(posts).toHaveLength(1);
  return posts[0];
};
/** The lines of the one staff post. */
const linesOf = (bot) => staffPost(bot).content.split('\n');
/** The one staff post's buttons, with the color of each. */
const buttonsOf = (bot) => staffPost(bot).components.flatMap((row) => row.components)
  .map(({ custom_id: id, emoji, label, style }) => `${id} ${emoji.name}${label ?? ''} ${{ 2: 'gray', 3: 'green', 4: 'red' }[style]}`);
const UNDECIDED = ['approve ✅ gray', 'reject ❌ gray'];
const APPROVED = ['approve ✅ green', 'reject ❌ gray'];
const REJECTED = ['approve ✅ gray', 'reject ❌ red'];
const approve = (bot, userId = USER) => press(bot, staffPost(bot).id, userId, 'approve');
const reject = (bot, userId = USER) => press(bot, staffPost(bot).id, userId, 'reject');

const savedOf = (threadId) => db.prepare('SELECT state, decided, answer FROM discord_saved_answers WHERE thread_id = ?').get(threadId);
const stateOf = (threadId) => {
  const { state, decided } = savedOf(threadId);
  return decided ? `${state}, decided` : state;
};
const isSolved = (threadId) => db.prepare('SELECT solved FROM discord_threads WHERE thread_id = ?').get(threadId).solved === 1;
/** Whether the next player who asks gets a past answer with their question. */
const isFound = async (bot, minutes) => {
  await say(bot, minutes, { authorId: BEN });
  return bot.answers.at(-1).includes('<past_answer');
};

/** Anna asks, the user fixes it, and the answer is in use a day later. */
const inUse = async (options) => {
  const bot = makeBot(options);
  const { id, answer } = await say(bot, 1);
  await saysIn(bot, 2, id, USER, 'Turn on CORS.');
  await hour(bot, 3 + DAY);
  expect(stateOf(id)).toBe('in_use');
  return { bot, id, answer };
};

/** Anna asks and marks the thread solved herself, which gives a draft. */
const draft = async (options) => {
  const bot = makeBot(options);
  const { id, answer } = await say(bot, 1);
  await press(bot, answer.id, ANNA, 'solve');
  expect(stateOf(id)).toBe('draft');
  return { bot, id, answer };
};

const IMAGE = Object.freeze({ images: [{ id: 'u', url: 'u.png', contentType: 'image/png' }], moreImages: 0 });
/** A call of the user with text that the tests' verdicts find explicit. */
const explicitPost = async (bot, minutes, threadId) => (await saysIn(bot, minutes, threadId, USER, `<@${BOT}> EXPLICIT fix`)).id;
/** A post of one image, which Discord still has when the summary reads it. */
const imagePost = async (bot, minutes, threadId) => {
  bot.discord.attached = IMAGE;
  return (await say(bot, minutes, { channelId: threadId, parentId: HELP, authorId: USER, content: '', ...IMAGE })).id;
};

/** An empty database, a fresh clock and the default setting: run before each test. */
const reset = () => {
  for (const table of TABLES) db.prepare(`DELETE FROM ${table}`).run();
  configure();
  clock = new Date(CONNECTED_AT);
  nextId = 1;
};

export {
  HELP, STAFF, OTHER_STAFF, GUILD, USER, BOT, ANNA, BEN, MINUTE, DAY, QUESTION, CHECK, VERDICT, SOLVED, REWRITTEN, UNSOLVED, CONNECTED_AT,
  refusal, configure, makeDiscord, makeBot, at, say, saysIn, hour, press, staffPosts, staffPost, linesOf, buttonsOf, UNDECIDED, APPROVED,
  REJECTED, IMAGE, explicitPost, imagePost, approve, reject, savedOf, stateOf, isSolved, isFound, inUse, draft, reset
};
