import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { servingEmbedder } from './discordEmbedder.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT } = require('../src/config/discordBot');
const { FORGET_COMMAND, createBotCore, perform } = require('../src/discordBot/core');
const { NOT_YOURS_TO_SOLVE, SUMMARY_SYSTEM } = require('../src/discordBot/persona');

const HELP = '123456789012345678';
const USER = '223456789012345678';
const BOT = '323456789012345678';
const ANNA = '423456789012345678';
const BEN = '433456789012345678';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const MINUTE = 60_000;
const MODEL = 'test-one-topic';
const QUESTION = 'How do I connect LM Studio to Formamorph?';
const CHECK = '✅';

const PRICES = {
  [SONNET]: { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  [HAIKU]: { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }
};
const TABLES = [
  'discord_usage', 'discord_ceiling_pause', 'discord_replies', 'discord_limit_counts', 'discord_help_log', 'discord_notes',
  'discord_reactions', 'discord_answer_sources', 'discord_pairs', 'discord_threads', 'discord_last_forget',
  'discord_ignored_players', 'discord_saved_answers', 'discord_saved_answer_posts', 'settings'
];
const SECTION = {
  id: 'Setup#connect-lm-studio', page: 'Setup', heading: 'Connect LM Studio', label: 'Connect LM Studio', trail: ['Setup'],
  text: 'To connect LM Studio, start its server on port 1234.', wikiUrl: 'https://example.test/wiki/Setup#connect-lm-studio'
};
const PACK = { model: MODEL, dims: 2, systemPrompts: { answer: 'unused', lookup: 'You are Morphie.' }, sections: [SECTION], changelog: [] };
const VERDICT = Object.freeze({ isSupportQuestion: true, answerable: true, needsHuman: false, explicit: false, title: 'LM Studio connection' });
const SUMMARY = Object.freeze({ solved: true, stillBroken: false, question: 'How do I connect LM Studio?', answer: 'Start its server.', sources: [1, 2] });
const LONG = ['First', 'Second', 'Third'].map((word) => `${word} part. `.repeat(140).trim()).join('\n\n');

const CONNECTED_AT = Date.parse('2026-12-10T12:00:00.000Z');
let clock;
let nextId;

const snowflake = () => `9${String(nextId++).padStart(17, '0')}`;
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
};
const refusal = (code, text) => Object.assign(new Error(text), { code });

/**
 * A Discord that holds messages, buttons and reactions, refuses what the real one refuses, and tells the bot of its
 * own reactions too. `hold.<call>` is a promise that call waits for, and `hold.unreacted` one its answer waits for.
 */
const makeDiscord = () => {
  const messages = new Map();
  const reactions = new Map();
  const archived = new Set();
  const discord = {
    messages, archived, threads: true, hold: {}, failing: {}, notes: [], calls: [], edits: [], send: () => {}, lateEvents: null,
    marksOn: (id) => [...(reactions.get(id) ?? [])],
    /** Every message with the bot's own ✅. */
    marked: () => [...reactions].filter(([, given]) => given.has(`${BOT} ${CHECK}`)).map(([id]) => id),
    parentOf: (channelId) => (channelId === HELP ? null : HELP)
  };
  const call = async (name) => {
    discord.calls.push(name);
    await discord.hold[name];
    if (discord.failing[name]) throw discord.failing[name];
  };
  const open = (channelId, messageId) => {
    if (archived.has(channelId)) throw refusal(50083, 'Thread is archived');
    if (messages.get(messageId)?.channelId !== channelId) throw refusal(10008, 'Unknown Message');
  };
  const emit = async (event) => {
    await discord.lateEvents;
    await discord.send(event);
  };
  discord.toggle = (messageId, userId, emoji, added) => {
    const given = reactions.get(messageId) ?? new Set();
    reactions.set(messageId, given);
    if (given.has(`${userId} ${emoji}`) === added) return null;
    given[added ? 'add' : 'delete'](`${userId} ${emoji}`);
    const { channelId } = messages.get(messageId);
    return emit({ type: 'reaction', channelId, parentId: discord.parentOf(channelId), messageId, userId, emoji, added });
  };
  discord.clear = (messageId, emoji) => {
    for (const each of [...reactions.get(messageId)]) if (emoji === null || each.endsWith(emoji)) reactions.get(messageId).delete(each);
    return emit({ type: 'reactionClear', channelId: messages.get(messageId).channelId, messageId, emoji });
  };
  const post = async (entry) => {
    await call('post');
    archived.delete(entry.channelId);
    const id = snowflake();
    messages.set(id, { ...entry, id });
    return id;
  };
  discord.port = {
    openThread: async () => { if (!discord.threads) throw refusal(50013, 'Missing Permissions'); },
    reply: ({ messageId, ...entry }) => post({ ...entry, replyTo: messageId }),
    send: async (entry) => {
      await call('send');
      return post(entry);
    },
    react: async ({ channelId, messageId, emoji }) => {
      await call('react');
      open(channelId, messageId);
      void discord.toggle(messageId, BOT, emoji, true);
    },
    unreact: async ({ channelId, messageId, emoji }) => {
      await call('unreact');
      open(channelId, messageId);
      void discord.toggle(messageId, BOT, emoji, false);
      await discord.hold.unreacted;
    },
    editButtons: async ({ channelId, messageId, components }) => {
      await call('editButtons');
      open(channelId, messageId);
      discord.edits.push(messageId);
      messages.set(messageId, { ...messages.get(messageId), components });
    }
  };
  return discord;
};

/** The bot on a Discord, which outlives it: a second bot on the same one is a restart. */
const makeBot = ({ discord = makeDiscord(), verdict = () => ({}), answer = () => ({}) } = {}) => {
  const logs = [];
  const calls = [];
  const core = createBotCore({
    settings: () => Setting.get(DISCORD_BOT),
    writeSettings: (value) => Setting.set(DISCORD_BOT, value),
    helpPack: () => PACK,
    model: {
      complete: async (request) => {
        calls.push(request);
        const usage = { input: 10, output: 10, cacheWrite: 0, cacheRead: 0 };
        if (request.system === SUMMARY_SYSTEM) return { usage, output: SUMMARY };
        if (request.model === HAIKU) return { usage, output: { ...VERDICT, ...verdict(request) } };
        return { usage, output: { reply: 'Start the server.', handoff: false, sectionId: null, pastAnswerIds: [], ...(await answer(request)) } };
      }
    },
    embedder: servingEmbedder({ model: MODEL, embed: async () => new Float32Array([1, 0]) }),
    alert: async () => {},
    now: () => clock,
    log: (line) => logs.push(line),
    schedule: () => ({}),
    cancel: () => {}
  });
  const log = (line) => logs.push(line);
  const handle = (event, extra = {}) => core.handle(event, (actions) => (
    perform(actions, { ...discord.port, ...extra }, { botId: BOT, now: () => clock, log })
  ));
  discord.send = handle;
  core.connected({
    id: BOT,
    at: CONNECTED_AT,
    fetchMark: async ({ messageId }) => {
      await discord.hold.fetchMark;
      if (discord.failing.fetchMark) throw discord.failing.fetchMark;
      return discord.marked().includes(messageId);
    }
  });
  return { core, discord, logs, calls, handle };
};

/** Send a message at `minutes`, and return it with the bot's posts. */
const say = async (bot, minutes, extra = {}) => {
  const event = {
    type: 'message', id: snowflake(), channelId: HELP, parentId: null, authorId: ANNA, authorIsBot: false, content: QUESTION,
    replyTo: null, createdAt: CONNECTED_AT + minutes * MINUTE, ...extra
  };
  clock = new Date(event.createdAt + 3000);
  bot.discord.messages.set(event.id, event);
  bot.discord.archived.delete(event.channelId);
  const before = new Set(bot.discord.messages.keys());
  await bot.handle(event);
  return { event, posts: [...bot.discord.messages.values()].filter(({ id }) => !before.has(id)) };
};

const inThread = (threadId, extra = {}) => ({ channelId: threadId, parentId: HELP, ...extra });

/** What a post's buttons show: each button's action, emoji and label. */
const shown = (bot, post) => (bot.discord.messages.get(post.id).components ?? []).flatMap((row) => row.components)
  .map(({ custom_id: id, emoji, label, style }) => `${id}: ${[emoji.name, label].filter(Boolean).join(' ')}${style === 3 ? ' (green)' : ''}`);
const RATINGS = ['up: 👍', 'down: 👎'];
const MARK = 'solve: ✅ Mark solved';
const SOLVED = 'reopen: ✅ Solved (green)';

/** Press a button by its id, as Discord sends it, and wait until the bot's own reactions came back as events. */
const pressId = async (bot, post, userId, action) => {
  await bot.handle({ type: 'press', messageId: post.id, userId, action }, {
    update: async ({ components }) => {
      if (bot.discord.failing.update) throw bot.discord.failing.update;
      if (components !== null) bot.discord.messages.set(post.id, { ...bot.discord.messages.get(post.id), components });
    },
    respond: async ({ content }) => bot.discord.notes.push({ userId, content })
  });
  await settle();
};

/** Press the Mark solved button a post shows now. */
const press = async (bot, post, userId) => {
  const ids = shown(bot, post).map((each) => each.split(':')[0]).filter((id) => id === 'solve' || id === 'reopen');
  expect(ids).toHaveLength(1);
  await pressId(bot, post, userId, ids[0]);
};

const react = async (bot, message, userId, added = true, emoji = CHECK) => {
  await bot.discord.toggle(message.id, userId, emoji, added);
  await settle();
};

const threadOpened = (bot, extra) => bot.handle({ type: 'thread', parentId: HELP, creatorId: ANNA, starter: null, name: 'Setup', archived: false, ...extra });
const threadRow = (id) => db.prepare('SELECT * FROM discord_threads WHERE thread_id = ?').get(id);
const isSolved = (id) => threadRow(id).solved === 1;

/** Archive a thread in Discord, which tells the bot. */
const archive = async (bot, id) => {
  bot.discord.archived.add(id);
  await threadOpened(bot, { id, archived: true });
};

const configure = (changes = {}) => Setting.set(DISCORD_BOT, {
  ...DISCORD_BOT_DEFAULT, enabled: true, channelId: HELP, userId: USER, prices: PRICES, dailyCeiling: 100,
  limits: { perHour: 50, perDay: 50 }, ...changes
});

beforeEach(() => {
  for (const table of TABLES) db.prepare(`DELETE FROM ${table}`).run();
  configure();
  clock = new Date(CONNECTED_AT);
  nextId = 1;
});

describe('which posts carry Mark solved', () => {
  it('is an answer, beside its ratings, on its last part only', async () => {
    const bot = makeBot({ answer: () => ({ reply: LONG }) });
    const { posts } = await say(bot, 1);

    expect(posts.map((post) => shown(bot, post))).toEqual([[], [], [...RATINGS, MARK]]);
  });

  it.each([
    ['a hand-off from the check', { verdict: () => ({ needsHuman: true }) }],
    ['a hand-off from the answer', { answer: () => ({ handoff: true }) }],
    ['a decline', { verdict: () => ({ explicit: true }) }]
  ])('is %s, with no ratings', async (_, model) => {
    const bot = makeBot(model);
    const { posts } = await say(bot, 1);

    expect(posts.map((post) => shown(bot, post))).toEqual([[MARK]]);
  });

  it("is the line after the asker's 👎, taken from the answer", async () => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    await pressId(bot, answer, ANNA, 'down');
    const line = [...bot.discord.messages.values()].at(-1);

    expect(line).toMatchObject({ channelId: event.id });
    expect([shown(bot, answer), shown(bot, line)]).toEqual([['up: 👍', 'down: 👎 1'], [MARK]]);
  });

  it.each([
    ['no thread opens', (discord) => { discord.threads = false; }],
    ['the thread takes no post', (discord) => { discord.failing.send = refusal(50013, 'Missing Permissions'); }]
  ])('is never an answer in the channel, when %s', async (_, refuse) => {
    const bot = makeBot();
    refuse(bot.discord);
    const { posts: [answer] } = await say(bot, 1);

    expect([answer.channelId, shown(bot, answer)]).toEqual([HELP, RATINGS]);
  });

  it('is only the newest one, with the state of the thread, and both answers keep their ratings', async () => {
    const bot = makeBot();
    const { event, posts: [first] } = await say(bot, 1);
    await pressId(bot, first, BEN, 'up');
    await press(bot, first, ANNA);
    const { posts: [second] } = await say(bot, 2, inThread(event.id));

    expect([shown(bot, first), shown(bot, second)]).toEqual([['up: 👍 1', 'down: 👎'], [...RATINGS, SOLVED]]);
    await pressId(bot, second, BEN, 'down');
    await pressId(bot, first, USER, 'up');
    expect([shown(bot, first), shown(bot, second)]).toEqual([['up: 👍 2', 'down: 👎'], ['up: 👍', 'down: 👎 1', SOLVED]]);
  });

  it('is right on a post that was on its way when the state changed', async () => {
    const bot = makeBot();
    const { event, posts: [first] } = await say(bot, 1);
    let release;
    bot.discord.hold.post = new Promise((resolve) => { release = resolve; });
    const saying = say(bot, 2, inThread(event.id));
    await settle();
    await press(bot, first, ANNA);
    release();
    const { posts: [second] } = await saying;

    expect([shown(bot, first), shown(bot, second)]).toEqual([RATINGS, [...RATINGS, SOLVED]]);
  });
});

describe('a press on Mark solved', () => {
  it.each([['the asker', ANNA], ['the user', USER]])('by %s marks the thread and its question solved, and a second one reopens both', async (_, who) => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    const calls = bot.calls.length;
    await press(bot, answer, who);
    expect([shown(bot, answer), bot.discord.marked(), isSolved(event.id)]).toEqual([[...RATINGS, SOLVED], [event.id], true]);

    await press(bot, answer, who);
    expect([shown(bot, answer), bot.discord.marked(), isSolved(event.id)]).toEqual([[...RATINGS, MARK], [], false]);

    await press(bot, answer, who);
    expect([shown(bot, answer), bot.discord.marked(), isSolved(event.id)]).toEqual([[...RATINGS, SOLVED], [event.id], true]);
    expect(bot.discord.notes).toEqual([]);
    // The summary of the first one; nothing new was posted since.
    expect(bot.calls.slice(calls).map(({ system }) => system)).toEqual([SUMMARY_SYSTEM]);
  });

  it('by another member shows them the private note and changes nothing, in either state', async () => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    await press(bot, answer, BEN);
    expect([shown(bot, answer), bot.discord.marked(), isSolved(event.id)]).toEqual([[...RATINGS, MARK], [], false]);

    await press(bot, answer, ANNA);
    await press(bot, answer, BEN);
    expect([shown(bot, answer), bot.discord.marked(), isSolved(event.id)]).toEqual([[...RATINGS, SOLVED], [event.id], true]);
    expect(bot.discord.notes).toEqual([{ userId: BEN, content: NOT_YOURS_TO_SOLVE }, { userId: BEN, content: NOT_YOURS_TO_SOLVE }]);
  });

  it('in a thread whose asker ran /forget-me works for the user only', async () => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    await bot.handle({ type: 'command', name: FORGET_COMMAND, subcommand: null, userId: ANNA, isAdmin: false }, { respond: async () => {} });
    await press(bot, answer, ANNA);
    expect([bot.discord.notes, isSolved(event.id)]).toEqual([[{ userId: ANNA, content: NOT_YOURS_TO_SOLVE }], false]);

    await press(bot, answer, USER);
    expect([bot.discord.marked(), isSolved(event.id)]).toEqual([[event.id], true]);
  });

  it('on a button that shows an outdated state does what the button says', async () => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    await react(bot, event, USER);
    await pressId(bot, answer, ANNA, 'solve');

    expect([shown(bot, answer), bot.discord.marked(), isSolved(event.id)]).toEqual([[...RATINGS, SOLVED], [event.id], true]);
  });

  it('works while the bot is paused', async () => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    configure({ paused: true });
    await press(bot, answer, ANNA);

    expect([bot.discord.marked(), isSolved(event.id)]).toEqual([[event.id], true]);
  });

  it('changes nothing while the bot is disabled', async () => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    configure({ enabled: false });
    await press(bot, answer, ANNA);

    expect([shown(bot, answer), bot.discord.marked(), isSolved(event.id), bot.discord.notes]).toEqual([[...RATINGS, MARK], [], false, []]);
  });

  it('still marks the question when Discord refuses the button update', async () => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    bot.discord.failing.update = refusal(10062, 'Unknown interaction');
    await press(bot, answer, ANNA);

    expect([bot.discord.marked(), isSolved(event.id)]).toEqual([[event.id], true]);
    expect(bot.logs).toEqual([expect.stringContaining('Unknown interaction')]);
  });
});

describe("the user's ✅", () => {
  it.each([
    ['the question', ({ asked }) => asked.event],
    ["the player's post in the thread", ({ followUp }) => followUp.event],
    ["the bot's post in the thread", ({ asked }) => asked.posts[0]]
  ])('on %s marks the thread solved, with the ✅ on the question and the newest button green', async (_, target) => {
    const bot = makeBot();
    const asked = await say(bot, 1);
    const followUp = await say(bot, 2, inThread(asked.event.id));
    await react(bot, target({ asked, followUp }), USER);

    expect(isSolved(asked.event.id)).toBe(true);
    expect(bot.discord.marked()).toEqual([asked.event.id]);
    expect([shown(bot, asked.posts[0]), shown(bot, followUp.posts[0])]).toEqual([RATINGS, [...RATINGS, SOLVED]]);
  });

  it('counts on a channel message that joined the thread', async () => {
    const bot = makeBot();
    let release;
    bot.discord.hold.post = new Promise((resolve) => { release = resolve; });
    const first = say(bot, 1);
    const second = say(bot, 1.1, { content: 'It says the connection was refused.' });
    await settle();
    release();
    const { event } = await first;
    const joined = (await second).event;
    await react(bot, joined, USER);

    expect(bot.discord.marked()).toEqual([event.id]);
  });

  it.each([
    ['another member', BEN, CHECK],
    ['the asker', ANNA, CHECK],
    ['the user with another emoji', USER, '👍']
  ])('does nothing as a reaction by %s', async (_, who, emoji) => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    await react(bot, event, who, true, emoji);
    await react(bot, answer, who, true, emoji);

    expect([isSolved(event.id), bot.discord.marked(), bot.discord.edits]).toEqual([false, [], []]);
  });

  it('does nothing on a message with no thread, or while the bot is disabled', async () => {
    const bot = makeBot({ verdict: () => ({ isSupportQuestion: false }) });
    const { event } = await say(bot, 1);
    await react(bot, event, USER);
    expect(bot.discord.marked()).toEqual([]);

    const other = makeBot({ discord: bot.discord });
    const asked = await say(other, 30);
    configure({ enabled: false });
    await react(other, asked.event, USER);
    expect([isSolved(asked.event.id), other.discord.marked()]).toEqual([false, []]);
  });

  it('taken off again changes nothing', async () => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    await react(bot, event, USER);
    // Discord would say that hers still stands.
    bot.discord.failing.fetchMark = refusal(0, '503 Service Unavailable');
    await react(bot, event, USER, false);

    expect([isSolved(event.id), bot.discord.marked(), shown(bot, answer)]).toEqual([true, [event.id], [...RATINGS, SOLVED]]);
  });
});

describe("the removal of the bot's ✅", () => {
  const solvedThread = async (bot = makeBot()) => {
    const { event, posts: [answer] } = await say(bot, 1);
    await press(bot, answer, ANNA);
    expect(bot.discord.marked()).toEqual([event.id]);
    bot.discord.edits.length = 0;
    return { bot, event, answer };
  };

  it.each([
    ['one reaction', (bot, event) => bot.discord.toggle(event.id, BOT, CHECK, false)],
    ['all reactions', (bot, event) => bot.discord.clear(event.id, null)],
    ['every ✅', (bot, event) => bot.discord.clear(event.id, CHECK)]
  ])('as %s reopens the thread, and it can be solved again', async (_, remove) => {
    const { bot, event, answer } = await solvedThread();
    await remove(bot, event);
    await settle();
    expect([isSolved(event.id), shown(bot, answer)]).toEqual([false, [...RATINGS, MARK]]);
    expect(bot.discord.calls).not.toContain('unreact');

    await press(bot, answer, ANNA);
    expect([isSolved(event.id), bot.discord.marked()]).toEqual([true, [event.id]]);
  });

  it('is not the removal of another emoji, or of hers from another message', async () => {
    const { bot, event, answer } = await solvedThread();
    await react(bot, event, BEN, true, '🎉');
    await bot.discord.clear(event.id, '🎉');
    await react(bot, answer, BOT);
    await react(bot, answer, BOT, false);

    expect([isSolved(event.id), bot.discord.marked()]).toEqual([true, [event.id]]);
  });

  it('by the bot itself causes no second change', async () => {
    const { bot, event, answer } = await solvedThread();
    bot.discord.failing.fetchMark = refusal(0, 'Asked Discord for nothing');
    await press(bot, answer, ANNA);

    expect([isSolved(event.id), bot.discord.marked(), bot.discord.edits, bot.logs]).toEqual([false, [], [], []]);
  });

  it('by the bot itself, told of after the thread was solved again, leaves it solved', async () => {
    const { bot, event, answer } = await solvedThread();
    let deliver;
    bot.discord.lateEvents = new Promise((resolve) => { deliver = resolve; });
    await press(bot, answer, ANNA);
    expect(bot.discord.marked()).toEqual([]);
    await press(bot, answer, ANNA);
    deliver();
    await settle();

    expect([isSolved(event.id), bot.discord.marked(), shown(bot, answer)]).toEqual([true, [event.id], [...RATINGS, SOLVED]]);
  });

  it.each([
    ['before Discord takes the removal', 'unreact'],
    ['after Discord takes it and before the bot knows', 'unreacted']
  ])('by the bot itself, with a new press on Mark solved %s, ends solved', async (_, step) => {
    const { bot, event, answer } = await solvedThread();
    let release;
    bot.discord.hold[step] = new Promise((resolve) => { release = resolve; });
    const reopening = press(bot, answer, ANNA);
    await settle();
    const solving = press(bot, answer, ANNA);
    await settle();
    release();
    await Promise.all([reopening, solving]);

    expect([isSolved(event.id), bot.discord.marked(), shown(bot, answer)]).toEqual([true, [event.id], [...RATINGS, SOLVED]]);
  });

  it.each([
    ["the user's own ✅", (bot, { event }) => react(bot, event, USER)],
    ['two presses', async (bot, { answer }) => {
      const reopening = pressId(bot, answer, ANNA, 'reopen');
      await settle();
      await Promise.all([reopening, pressId(bot, answer, ANNA, 'solve')]);
    }]
  ])('is outdone by %s right after it', async (_, solveAgain) => {
    const { bot, event, answer } = await solvedThread();
    let release;
    bot.discord.hold.fetchMark = new Promise((resolve) => { release = resolve; });
    const removing = react(bot, event, BOT, false);
    await settle();
    const solving = solveAgain(bot, { event, answer });
    await settle();
    await settle();
    release();
    await Promise.all([removing, solving]);

    expect([isSolved(event.id), bot.discord.marked(), shown(bot, answer)]).toEqual([true, [event.id], [...RATINGS, SOLVED]]);
  });

  it('counts when Discord cannot say whether the ✅ is there', async () => {
    const { bot, event } = await solvedThread();
    bot.discord.failing.fetchMark = refusal(0, '503 Service Unavailable');
    await react(bot, event, BOT, false);

    expect(isSolved(event.id)).toBe(false);
    expect(bot.logs).toEqual([expect.stringContaining('503')]);
  });

  it('is recorded while the bot is disabled', async () => {
    const { bot, event, answer } = await solvedThread();
    configure({ enabled: false });
    await react(bot, event, BOT, false);

    expect([isSolved(event.id), shown(bot, answer)]).toEqual([false, [...RATINGS, MARK]]);
  });

  /** Catch-up tells that it read a question in #help without the ✅ of its thread, when the core had counted `rulings`. */
  const tellsLost = (bot, id, rulings) => bot.handle({ type: 'unmarked', threadId: id, channelId: HELP, messageId: id, rulings });

  it('while the bot was offline reopens the thread at the reconnect', async () => {
    const { bot, event, answer } = await solvedThread();
    bot.discord.send = () => {};
    await react(bot, event, BOT, false);
    const restarted = makeBot({ discord: bot.discord });
    expect(isSolved(event.id)).toBe(true);
    await tellsLost(restarted, event.id, restarted.core.rulingsOf(event.id));

    expect([isSolved(event.id), shown(restarted, answer)]).toEqual([false, [...RATINGS, MARK]]);
  });

  it('is not read into a ✅ that is there again after the read', async () => {
    const { bot, event, answer } = await solvedThread();
    const rulings = bot.core.rulingsOf(event.id);
    await press(bot, answer, ANNA);
    await press(bot, answer, ANNA);
    await tellsLost(bot, event.id, rulings);

    expect(isSolved(event.id)).toBe(true);
  });
});

describe('where the ✅ goes', () => {
  it("is the player's message for a thread on an answer in the channel", async () => {
    const bot = makeBot();
    bot.discord.threads = false;
    const { event, posts: [inline] } = await say(bot, 1);
    await threadOpened(bot, { id: inline.id, starter: { authorId: BOT, isBot: true } });
    const { posts: [answer] } = await say(bot, 2, inThread(inline.id));
    await press(bot, answer, ANNA);
    expect(bot.discord.marked()).toEqual([event.id]);

    await press(bot, answer, ANNA);
    expect(bot.discord.marked()).toEqual([]);
    await react(bot, inline, USER);
    expect(bot.discord.marked()).toEqual([event.id]);
  });

  /** Ben's question is the first post of a thread he opened on no message. */
  const bareThread = async (bot) => {
    const id = snowflake();
    await threadOpened(bot, { id, creatorId: BEN });
    const { event: first, posts: [answer] } = await say(bot, 1, inThread(id, { authorId: BEN }));
    return { id, first, answer };
  };

  it('is the first post of a thread with no message in #help, and its removal there reopens the thread', async () => {
    const bot = makeBot();
    const { id, first, answer } = await bareThread(bot);
    await press(bot, answer, BEN);
    expect([bot.discord.marked(), isSolved(id)]).toEqual([[first.id], true]);

    await react(bot, first, BOT, false);
    expect([isSolved(id), shown(bot, answer)]).toEqual([false, [...RATINGS, MARK]]);
    await press(bot, answer, BEN);
    await press(bot, answer, BEN);
    expect([bot.discord.marked(), isSolved(id), bot.logs]).toEqual([[], false, []]);
  });

  it('is nowhere for such a thread once it is archived, with no error', async () => {
    const bot = makeBot();
    const { id, answer } = await bareThread(bot);
    await archive(bot, id);
    await press(bot, answer, BEN);

    expect([bot.discord.marked(), isSolved(id), bot.logs]).toEqual([[], true, []]);
  });

  it('stays on the first post of such a thread reopened while archived, until it is solved and reopened again', async () => {
    const bot = makeBot();
    const { id, first, answer } = await bareThread(bot);
    await press(bot, answer, BEN);
    await archive(bot, id);
    await press(bot, answer, BEN);
    expect([isSolved(id), bot.discord.marked(), bot.logs]).toEqual([false, [first.id], []]);

    const { posts: [next] } = await say(bot, 5000, inThread(id, { authorId: BEN }));
    await threadOpened(bot, { id, archived: false });
    await press(bot, next, BEN);
    await press(bot, next, BEN);
    expect([isSolved(id), bot.discord.marked()]).toEqual([false, []]);
  });

  it('is not set again in an archived thread, where Discord takes none', async () => {
    const bot = makeBot();
    const { id, first, answer } = await bareThread(bot);
    await press(bot, answer, BEN);
    await archive(bot, id);
    await pressId(bot, answer, BEN, 'solve');

    expect([isSolved(id), bot.discord.marked(), bot.logs]).toEqual([true, [first.id], []]);
  });

  it('moves to the first post when the question is deleted', async () => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    await press(bot, answer, ANNA);
    bot.discord.messages.delete(event.id);
    await bot.handle({ type: 'delete', ids: [event.id] });
    expect([isSolved(event.id), bot.discord.marksOn(answer.id)]).toEqual([true, [`${BOT} ${CHECK}`]]);

    await press(bot, answer, ANNA);
    expect([isSolved(event.id), bot.discord.marksOn(answer.id), bot.logs]).toEqual([false, [], []]);
  });

  it('goes with no error when the question is gone and nothing told the bot', async () => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    await press(bot, answer, ANNA);
    bot.discord.messages.delete(event.id);
    await press(bot, answer, ANNA);

    expect([isSolved(event.id), bot.logs]).toEqual([false, []]);
  });

  it('is shared by a thread on the question and one on the inline answer to it, until both are reopened or someone takes it off', async () => {
    const bot = makeBot();
    bot.discord.threads = false;
    const { event, posts: [inline] } = await say(bot, 1);
    const answerIn = async (id, minutes, starter) => {
      await threadOpened(bot, { id, starter });
      return (await say(bot, minutes, inThread(id))).posts[0];
    };
    const onInline = await answerIn(inline.id, 2, { authorId: BOT, isBot: true });
    const onQuestion = await answerIn(event.id, 3, { authorId: ANNA, isBot: false });
    await press(bot, onInline, ANNA);
    await press(bot, onQuestion, ANNA);
    await press(bot, onInline, ANNA);
    expect([isSolved(inline.id), isSolved(event.id), bot.discord.marked()]).toEqual([false, true, [event.id]]);

    await press(bot, onInline, ANNA);
    await react(bot, event, BOT, false);
    expect([isSolved(inline.id), isSolved(event.id)]).toEqual([false, false]);
  });

  it('is nowhere when Discord refuses it, and the thread is still solved', async () => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    bot.discord.failing.react = refusal(50013, 'Missing Permissions');
    await press(bot, answer, ANNA);

    expect([bot.discord.marked(), isSolved(event.id), shown(bot, answer)]).toEqual([[], true, [...RATINGS, SOLVED]]);
    expect(bot.logs).toEqual([expect.stringContaining('Missing Permissions')]);
  });

  it('stays when Discord refuses its removal, and the next reopening takes it off', async () => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    await press(bot, answer, ANNA);
    bot.discord.failing.unreact = refusal(0, '503 Service Unavailable');
    await press(bot, answer, ANNA);
    expect(bot.discord.marked()).toEqual([event.id]);

    delete bot.discord.failing.unreact;
    await press(bot, answer, ANNA);
    await press(bot, answer, ANNA);
    expect([bot.discord.marked(), isSolved(event.id)]).toEqual([[], false]);
  });
});

describe('an archived thread', () => {
  it('is reopened by the removal of the ✅, with no edit in it, and the next post shows the new state', async () => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    await press(bot, answer, ANNA);
    await archive(bot, event.id);
    await react(bot, event, BOT, false);
    expect([isSolved(event.id), shown(bot, answer), bot.discord.edits, bot.logs]).toEqual([false, [...RATINGS, SOLVED], [], []]);

    const { posts: [next] } = await say(bot, 5000, inThread(event.id));
    expect([shown(bot, answer), shown(bot, next)]).toEqual([RATINGS, [...RATINGS, MARK]]);
  });

  it("is solved by the user's ✅ on the question, with no edit in it", async () => {
    const bot = makeBot();
    const { event } = await say(bot, 1);
    await archive(bot, event.id);
    await react(bot, event, USER);

    expect([isSolved(event.id), bot.discord.marked(), bot.discord.edits, bot.logs]).toEqual([true, [event.id], [], []]);
  });
});

describe('a restart', () => {
  it('keeps the solved state, the button and the ✅', async () => {
    const before = makeBot();
    const { event, posts: [first] } = await say(before, 1);
    await press(before, first, ANNA);

    const bot = makeBot({ discord: before.discord });
    const { posts: [second] } = await say(bot, 2, inThread(event.id));
    expect([shown(bot, first), shown(bot, second)]).toEqual([RATINGS, [...RATINGS, SOLVED]]);

    const again = makeBot({ discord: before.discord });
    await press(again, second, ANNA);
    expect([isSolved(event.id), again.discord.marked(), shown(again, second)]).toEqual([false, [], [...RATINGS, MARK]]);
  });
});
