import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT } = require('../src/config/discordBot');
const { FORGET_COMMAND, createBotCore, perform } = require('../src/discordBot/core');
const { FIXED_REPLIES } = require('../src/discordBot/persona');
const { FIXED_THREAD_NAME, THREAD_NAME_LIMIT } = require('../src/discordBot/text');
const { sweepDiscordBot } = require('../src/utils/sweepDiscordBot');

const HELP = '123456789012345678';
const USER = '223456789012345678';
const BOT = '323456789012345678';
const ANNA = '423456789012345678';
const BEN = '433456789012345678';
const OTHER_BOT = '553456789012345678';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const MINUTE = 60_000;
const DAY = 24 * 60;
const QUESTION = 'How do I connect LM Studio to Formamorph?';

const PRICES = {
  [SONNET]: { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  [HAIKU]: { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }
};
const TABLES = [
  'discord_usage', 'discord_ceiling_pause', 'discord_replies', 'discord_limit_counts', 'discord_help_log',
  'discord_notes', 'discord_reactions', 'discord_pairs', 'discord_threads', 'discord_last_forget', 'settings'
];
const PACK = { systemPrompts: { answer: 'unused', lookup: 'You are Morphie.' }, sections: [], changelog: [] };
const VERDICT = Object.freeze({ isSupportQuestion: true, answerable: true, needsHuman: false, explicit: false, title: 'LM Studio connection' });

/** A model that answers with `Answer <n>`, or `answer`, remembering each request. `verdict` and `onAnswer` get the request. */
const fakeModel = ({ verdict = () => ({}), answer = {}, onAnswer = async () => {} } = {}) => {
  const checks = [];
  const answers = [];
  return {
    checks,
    answers,
    complete: async (request) => {
      const isCheck = request.model === HAIKU;
      (isCheck ? checks : answers).push(request);
      const at = answers.length;
      if (!isCheck) await onAnswer(request);
      return {
        usage: { input: 10, output: 10, cacheWrite: 0, cacheRead: 0 },
        output: isCheck ? { ...VERDICT, ...verdict(request) } : { reply: `Answer ${at}`, handoff: false, sectionId: null, ...answer }
      };
    }
  };
};

const CONNECTED_AT = Date.parse('2026-12-10T12:00:00.000Z');
let clock;
let nextId;

const snowflake = () => `9${String(nextId++).padStart(17, '0')}`;

/** Discord as `perform` sees it: every post by where it went, and the threads on each message. */
const fakeDiscord = ({ openThread = async () => {}, send = async () => {} } = {}) => {
  const posts = [];
  const opened = [];
  const post = (kind) => async (entry) => {
    if (kind === 'send') await send(entry);
    posts.push({ kind, ...entry, id: snowflake() });
    return posts[posts.length - 1].id;
  };
  return {
    posts,
    opened,
    port: {
      openThread: async (entry) => { await openThread(entry); opened.push(entry); },
      reply: post('reply'),
      send: post('send'),
      react: async () => {}
    }
  };
};

const makeCore = ({ model = fakeModel(), discord = fakeDiscord(), fetchThread, schedule } = {}) => {
  const logs = [];
  const log = (line) => logs.push(line);
  const core = createBotCore({
    settings: () => Setting.get(DISCORD_BOT),
    writeSettings: (value) => Setting.set(DISCORD_BOT, value),
    helpPack: () => PACK,
    model,
    alert: async () => {},
    now: () => clock,
    log,
    schedule
  });
  core.connected({ id: BOT, at: CONNECTED_AT, fetchThread });
  /** Hand a message to the core and post what it returns, as the gateway does. */
  const send = (event) => core.handle(event, (actions) => perform(actions, discord.port, { botId: BOT, now: () => clock, log }));
  return { core, model, discord, logs, send };
};

const message = (minutes, extra = {}) => ({
  type: 'message',
  id: snowflake(),
  channelId: HELP,
  parentId: null,
  authorId: ANNA,
  authorIsBot: false,
  content: QUESTION,
  replyTo: null,
  createdAt: CONNECTED_AT + minutes * MINUTE,
  ...extra
});

/** Send a message at `minutes` and wait for its posts. */
const say = async (bot, minutes, extra = {}) => {
  const event = message(minutes, extra);
  clock = new Date(event.createdAt + 3000);
  const before = bot.discord.posts.length;
  const actions = await bot.send(event);
  return { event, actions, posts: bot.discord.posts.slice(before) };
};

const inThread = (threadId, extra = {}) => ({ channelId: threadId, parentId: HELP, ...extra });

const threadEvent = (id, extra = {}) => ({
  type: 'thread', id, parentId: HELP, creatorId: ANNA, starter: null, name: 'Setup', archived: false, ...extra
});

/** What a request showed of the conversation before the newest message. */
const earlierSeen = (request) => [...request.messages[0].content.matchAll(/<earlier from="(\w+)">\n([\s\S]*?)\n<\/earlier>/g)]
  .map(([, from, text]) => `${from}: ${text}`);

const typesOf = (actions) => actions.map(({ type }) => type);
const rows = (table, where = '1', ...params) => db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...params);
const threadRow = (id) => rows('discord_threads', 'thread_id = ?', id)[0];

beforeEach(() => {
  for (const table of TABLES) db.prepare(`DELETE FROM ${table}`).run();
  Setting.set(DISCORD_BOT, {
    ...DISCORD_BOT_DEFAULT, enabled: true, channelId: HELP, userId: USER, prices: PRICES, dailyCeiling: 100, limits: { perHour: 50, perDay: 50 }
  });
  nextId = 1;
});

describe('a post about a channel message', () => {
  it.each([
    ['an answer', {}, 'Answer 1', 'LM Studio connection'],
    ['a hand-off', { needsHuman: true }, `${FIXED_REPLIES.handoff} <@${USER}>`, 'LM Studio connection'],
    ['an explicit decline', { explicit: true, title: 'What they pasted' }, `${FIXED_REPLIES.decline} <@${USER}>`, FIXED_THREAD_NAME]
  ])('opens a thread for %s, and goes in it', async (_, verdict, text, name) => {
    const bot = makeCore({ model: fakeModel({ verdict: () => verdict }) });
    const { event, posts } = await say(bot, 1);

    expect(bot.discord.opened).toEqual([{ channelId: HELP, messageId: event.id, name, autoArchiveMinutes: 4320 }]);
    expect(posts).toMatchObject([{ kind: 'send', channelId: event.id, content: text }]);
    expect(threadRow(event.id)).toMatchObject({ asker_id: ANNA, title: name, archived: 0 });
    expect(rows('discord_replies')).toMatchObject([{ channel_id: event.id, player_message_id: event.id, player_id: ANNA }]);
  });

  it('opens none when the bot stays silent', async () => {
    const bot = makeCore({ model: fakeModel({ verdict: () => ({ isSupportQuestion: false }) }) });
    const { posts } = await say(bot, 1);

    expect([posts, bot.discord.opened, rows('discord_threads')]).toEqual([[], [], []]);
  });

  it('pings nobody as the first post of a thread', async () => {
    const bot = makeCore();
    const { posts } = await say(bot, 1);

    expect(posts[0].allowedMentions).toEqual({ parse: [], users: [], repliedUser: false });
    expect(posts[0].content).not.toContain('<@');
  });

  it('goes in the thread someone opened on the message while the models ran', async () => {
    let bot;
    const event = message(1);
    const model = fakeModel({ onAnswer: () => bot.core.handle(threadEvent(event.id, { creatorId: USER, starter: { authorId: ANNA, isBot: false } })) });
    bot = makeCore({ model });
    clock = new Date(event.createdAt + 3000);
    const actions = await bot.send(event);

    expect(typesOf(actions)).toEqual(['reply']);
    expect(bot.discord.posts).toMatchObject([{ kind: 'send', channelId: event.id }]);
  });

  it('keeps every part of a long answer in the thread', async () => {
    const bot = makeCore();
    const event = message(1);
    const action = { channelId: HELP, messageId: event.id, playerId: ANNA };
    clock = new Date(event.createdAt);
    await perform([
      { type: 'openThread', ...action, name: 'Setup' },
      { type: 'reply', ...action, threadId: event.id, parts: ['one', 'two'], mentionUserId: null }
    ], bot.discord.port, { botId: BOT, now: () => clock });

    expect(bot.discord.posts.map(({ channelId, content }) => [channelId, content])).toEqual([[event.id, 'one'], [event.id, 'two']]);
    expect(rows('discord_help_log', 'channel_id = ?', event.id).map((row) => row.reply_to)).toEqual([null, null]);
  });
});

describe('the thread name', () => {
  const nameFor = async (title) => {
    const bot = makeCore({ model: fakeModel({ verdict: () => ({ title }) }) });
    await say(bot, 1);
    return bot.discord.opened[0].name;
  };

  it.each([
    ['empty', ''],
    ['missing', undefined],
    ['only signs', ' … !! '],
    ['a member mention', `Help for <@${ANNA}>`],
    ['a channel mention', `See <#${HELP}>`],
    ['@everyone', 'LM Studio @everyone'],
    ['a link', 'Error at https://example.test/page'],
    ['a bare web address', 'Error at www.example.test'],
    ['an invite', 'Join discord.gg/abcdef']
  ])('is the fixed one when the title is %s', async (_, title) => {
    expect(await nameFor(title)).toBe(FIXED_THREAD_NAME);
  });

  it('cuts a long title at a word, and keeps it on one line', async () => {
    const name = await nameFor('LM Studio refuses\nthe connection from the Android app on the same home network');

    expect(name).toBe('LM Studio refuses the connection from the Android app on the');
    expect(name.length).toBeLessThanOrEqual(THREAD_NAME_LIMIT);
  });

  it('never ends in half an emoji', async () => {
    const kept = 'x'.repeat(THREAD_NAME_LIMIT - 1);

    expect(await nameFor(`${kept}🔌 refused`)).toBe(kept);
  });
});

describe('when a thread cannot open', () => {
  it('replies inline, and logs the error', async () => {
    const bot = makeCore({ discord: fakeDiscord({ openThread: async () => { throw new Error('Missing Permissions'); } }) });
    const { event, posts } = await say(bot, 1);

    expect(posts).toMatchObject([{ kind: 'reply', channelId: HELP, messageId: event.id, content: 'Answer 1' }]);
    expect(bot.logs).toEqual([expect.stringContaining('Missing Permissions')]);
    expect(rows('discord_threads')).toEqual([]);
    expect(rows('discord_replies')).toMatchObject([{ channel_id: HELP }]);
  });

  it('replies inline when it opens but takes no post, and the channel follow-up still knows the question', async () => {
    const bot = makeCore({ discord: fakeDiscord({ send: async () => { throw new Error('Cannot send in threads'); } }) });
    const { event, posts } = await say(bot, 1);
    expect(posts).toMatchObject([{ kind: 'reply', channelId: HELP, messageId: event.id }]);
    expect(bot.logs).toEqual([expect.stringContaining('Cannot send in threads')]);

    await say(bot, 2, { content: 'It still says connection refused.' });
    expect(earlierSeen(bot.model.answers[1])).toEqual([`asker: ${QUESTION}`, 'morphie: Answer 1']);
  });
});

describe('a thread as the conversation', () => {
  it('answers a follow-up a day later, which sees the question and the posts before it', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    await say(bot, 5, inThread(event.id, { content: 'Port 1234 is refused, what now?' }));
    const late = await say(bot, DAY, inThread(event.id, { content: 'It broke again after the update.' }));

    expect(typesOf(late.actions)).toEqual(['reply']);
    expect(late.posts).toMatchObject([{ kind: 'reply', channelId: event.id, messageId: late.event.id }]);
    const seen = [`asker: ${QUESTION}`, 'morphie: Answer 1', 'asker: Port 1234 is refused, what now?', 'morphie: Answer 2'];
    expect(earlierSeen(bot.model.answers[2])).toEqual(seen);
    expect(earlierSeen(bot.model.checks[2])).toEqual(seen);
  });

  it('gives the models the question and the newest 20 posts', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    for (let n = 1; n <= 12; n += 1) await say(bot, 1 + n, inThread(event.id, { content: `Still stuck, attempt ${n}.` }));
    const seen = earlierSeen(bot.model.answers.at(-1));

    expect(seen).toHaveLength(21);
    expect([seen[0], seen[1], seen.at(-1)]).toEqual([`asker: ${QUESTION}`, 'asker: Still stuck, attempt 2.', 'morphie: Answer 12']);
  });

  it('is the same after a restart', async () => {
    const first = makeCore();
    const { event } = await say(first, 1);
    const second = makeCore();
    await say(second, DAY, inThread(event.id, { content: 'It broke again after the update.' }));

    expect(earlierSeen(second.model.answers[0])).toEqual([`asker: ${QUESTION}`, 'morphie: Answer 1']);
  });

  it('stays the user\'s once they reply to the player there, past 10 quiet minutes', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    const followUp = await say(bot, 2, inThread(event.id, { content: 'Port 1234 is refused, what now?' }));
    await say(bot, 3, inThread(event.id, { authorId: USER, content: 'Turn on CORS.', replyTo: followUp.event.id }));

    expect((await say(bot, DAY, inThread(event.id, { content: 'Where is that CORS setting?' }))).actions).toEqual([]);
  });

  it('is left by a new channel question, which opens a second thread', async () => {
    const bot = makeCore();
    const first = await say(bot, 1);
    const second = await say(bot, 2, { content: 'And how do I import a world file?' });

    expect(bot.discord.opened.map(({ messageId }) => messageId)).toEqual([first.event.id, second.event.id]);
    expect(second.posts).toMatchObject([{ kind: 'send', channelId: second.event.id }]);
    expect(earlierSeen(bot.model.answers[1])).toEqual([]);
  });

  it('does not hold the player\'s next channel question when the user replied to the old one in the channel', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    await say(bot, 2, { authorId: USER, content: 'Turn on CORS.', replyTo: event.id });

    expect(typesOf((await say(bot, 3, { content: 'And how do I import a world file?' })).actions)).toEqual(['openThread', 'reply']);
  });

  it('makes no pair of a 👍\'d answer in it', async () => {
    const bot = makeCore();
    const { posts } = await say(bot, 1);
    await bot.core.handle({ type: 'press', messageId: posts[0].id, userId: ANNA, action: 'up' });

    expect([rows('discord_reactions').length, rows('discord_pairs')]).toEqual([1, []]);
  });
});

describe('two messages sent before the first post', () => {
  /** Anna's second message arrives while the first one is at the answer model. */
  const burst = async (second, { verdict, onSecond = async () => {}, discord } = {}) => {
    let bot;
    let sending;
    const [one, two] = [message(1), message(1.1, second)];
    const model = fakeModel({
      verdict,
      onAnswer: async () => {
        if (sending) return;
        sending = bot.send(two);
        await onSecond(bot, two);
        // Time for a second message that did not wait its turn to overtake.
        for (let i = 0; i < 10; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
      }
    });
    bot = makeCore({ model, discord });
    clock = new Date(two.createdAt + 3000);
    await bot.send(one);
    await sending;
    return { bot, one, two };
  };

  it('open one thread, and the second is answered in it after the first', async () => {
    const { bot, one, two } = await burst({ content: 'It says connection refused on port 1234.' });

    expect(bot.discord.opened).toHaveLength(1);
    expect(bot.discord.posts.map(({ channelId, content }) => [channelId, content])).toEqual([[one.id, 'Answer 1'], [one.id, 'Answer 2']]);
    expect(earlierSeen(bot.model.answers[1])).toEqual([`asker: ${QUESTION}`, 'morphie: Answer 1']);
    expect(rows('discord_help_log', 'message_id = ?', two.id)).toMatchObject([{ channel_id: HELP, thread_id: one.id }]);

    await say(bot, DAY, inThread(one.id, { content: 'It broke again after the update.' }));
    expect(earlierSeen(bot.model.answers[2])).toEqual([
      `asker: ${QUESTION}`, 'asker: It says connection refused on port 1234.', 'morphie: Answer 1', 'morphie: Answer 2'
    ]);
  });

  it('open a second thread when the first is deleted before the second answer', async () => {
    let bot;
    const [one, two] = [message(1), message(1.1, { content: 'It says connection refused on port 1234.' })];
    const model = fakeModel({
      onAnswer: async () => { if (bot.model.answers.length === 2) await bot.core.handle({ type: 'threadDelete', id: one.id }); }
    });
    bot = makeCore({ model });
    clock = new Date(two.createdAt + 3000);
    await Promise.all([bot.send(one), bot.send(two)]);

    expect(bot.discord.opened.map(({ messageId }) => messageId)).toEqual([one.id, two.id]);
    expect(bot.discord.posts.at(-1)).toMatchObject({ kind: 'send', channelId: two.id, content: 'Answer 2' });
  });

  it('stay one thread when a resume replays the second while the first is answered', async () => {
    const { bot, one, two } = await burst({ content: 'It says connection refused on port 1234.', missed: true });

    expect(bot.discord.posts).toHaveLength(1);
    expect(rows('discord_help_log', 'message_id = ?', two.id)[0].thread_id).toBe(one.id);
  });

  it('keep a second one too short to answer in the conversation', async () => {
    const { bot, one, two } = await burst({ content: 'v3.11' });

    expect(bot.discord.posts).toHaveLength(1);
    expect(rows('discord_help_log', 'message_id = ?', two.id)[0].thread_id).toBe(one.id);
  });

  it('open the thread on the second when the first gets silence', async () => {
    const bot = makeCore({ model: fakeModel({ verdict: (request) => ({ isSupportQuestion: request.messages[0].content.includes('LM Studio') }) }) });
    const [one, two] = [message(1, { content: 'Hello everyone, I am new here!' }), message(1.1)];
    clock = new Date(two.createdAt + 3000);
    await Promise.all([bot.send(one), bot.send(two)]);

    expect(bot.discord.opened.map(({ messageId }) => messageId)).toEqual([two.id]);
    expect(rows('discord_help_log', 'message_id = ?', one.id)[0].thread_id).toBeNull();
  });

  it('read an edit made to the second while it waits', async () => {
    // Too short to answer before the edit.
    const { bot } = await burst({ content: 'refused' }, {
      onSecond: ({ core }, two) => core.handle({ type: 'edit', id: two.id, content: 'It says connection refused on port 4321.' })
    });

    expect(bot.model.checks[1].messages[0].content).toContain('<player_message>\nIt says connection refused on port 4321.\n</player_message>');
  });

  it('drop a second one deleted while it waits', async () => {
    const shot = { id: 'shot', url: 'https://cdn.discordapp.com/attachments/1/2/shot.png', contentType: 'image/png' };
    const { bot } = await burst({ content: 'It says connection refused.', images: [shot], moreImages: 0 }, {
      onSecond: ({ core }, two) => core.handle({ type: 'delete', ids: [two.id] })
    });

    // The image read runs on the check model, so it would count here.
    expect([bot.model.checks.length, bot.discord.posts.length]).toEqual([1, 1]);
  });

  it('leave the second unanswered when the bot is switched off while it waits', async () => {
    const { bot } = await burst({ content: 'It says connection refused on port 1234.' }, {
      onSecond: () => Setting.set(DISCORD_BOT, { ...Setting.get(DISCORD_BOT), enabled: false })
    });

    expect(bot.model.checks).toHaveLength(1);
  });

  it('stay one conversation when the second is read only after a reconnect', async () => {
    const bot = makeCore();
    const [one, two] = [message(1), message(1.1, { content: 'It says connection refused on port 1234.', missed: true })];
    clock = new Date(two.createdAt + 3000);
    await bot.send(one);
    await bot.send(two);

    await say(bot, DAY, inThread(one.id, { content: 'It broke again after the update.' }));
    expect(earlierSeen(bot.model.checks[1])).toContain('asker: It says connection refused on port 1234.');
  });

  it('still get the second answer when posting the first one fails', async () => {
    const bot = makeCore();
    const [one, two] = [message(1), message(1.1, { content: 'How do I import a world file?' })];
    clock = new Date(two.createdAt + 3000);
    const first = bot.core.handle(one, async () => { throw new Error('Discord is down'); });
    const second = bot.send(two);

    await expect(first).rejects.toThrow('Discord is down');
    expect(typesOf(await second)).toEqual(['openThread', 'reply']);
  });

  it('let another player through meanwhile', async () => {
    const bot = makeCore();
    clock = new Date(CONNECTED_AT + 2 * MINUTE);
    const stuck = bot.core.handle(message(1), () => new Promise(() => {}));
    const ben = await bot.send(message(1.1, { authorId: BEN }));

    expect(typesOf(ben)).toEqual(['openThread', 'reply']);
    expect(await Promise.race([stuck, Promise.resolve('waiting')])).toBe('waiting');
  });
});

describe('a thread opened by hand', () => {
  /** The asker the bot stores for a thread event. */
  const askerOf = async (bot, id, extra) => {
    await bot.core.handle(threadEvent(id, extra));
    return threadRow(id).asker_id;
  };
  const by = (authorId, isBot = false) => ({ authorId, isBot });

  it('on a player\'s message has that player as the asker, whoever opened it', async () => {
    const greets = (request) => /<player_message>\nHello/.test(request.messages[0].content);
    const bot = makeCore({ model: fakeModel({ verdict: (request) => ({ isSupportQuestion: !greets(request) }) }) });
    const { event } = await say(bot, 1, { content: 'Hello everyone, I am new here!' });

    expect(await askerOf(bot, event.id, { creatorId: USER, starter: by(ANNA) })).toBe(ANNA);
    const asked = await say(bot, 2, inThread(event.id));
    expect(asked.posts).toMatchObject([{ kind: 'reply', channelId: event.id }]);
  });

  it('by the operator on their own message has no asker, and the bot stays silent there', async () => {
    const bot = makeCore();
    const id = snowflake();

    expect(await askerOf(bot, id, { creatorId: USER, starter: by(USER) })).toBeNull();
    expect((await say(bot, 2, inThread(id))).actions).toEqual([]);
    expect(bot.model.checks).toEqual([]);
  });

  it('with no message has its creator as the asker, and none when that is the operator', async () => {
    const bot = makeCore();

    expect(await askerOf(bot, snowflake(), { creatorId: BEN })).toBe(BEN);
    expect(await askerOf(bot, snowflake(), { creatorId: USER })).toBeNull();
  });

  it('on one of the bot\'s inline answers has the player it was for, and on another bot\'s message its creator', async () => {
    const bot = makeCore({ discord: fakeDiscord({ openThread: async () => { throw new Error('Missing Permissions'); } }) });
    const { posts } = await say(bot, 1);

    expect(await askerOf(bot, posts[0].id, { creatorId: BEN, starter: by(BOT, true) })).toBe(ANNA);
    expect(await askerOf(bot, snowflake(), { creatorId: BEN, starter: by(OTHER_BOT, true) })).toBe(BEN);

    await say(bot, DAY, inThread(posts[0].id, { content: 'It broke again after the update.' }));
    expect(earlierSeen(bot.model.answers[1])).toEqual([`asker: ${QUESTION}`, 'morphie: Answer 1']);
  });

  it('is read from Discord at its first message when no event told of it', async () => {
    const id = snowflake();
    const asked = [];
    const bot = makeCore({ fetchThread: async (threadId) => { asked.push(threadId); return threadEvent(threadId); } });

    expect((await say(bot, 1, inThread(id))).posts).toHaveLength(1);
    await say(bot, 2, inThread(id, { content: 'Port 1234 is refused, what now?' }));
    expect(asked).toEqual([id]);
  });

  it('gets silence and a log line when Discord does not return it, and an answer once it does', async () => {
    const id = snowflake();
    let down = true;
    const bot = makeCore({ fetchThread: async () => { if (down) throw new Error('503'); return threadEvent(id); } });

    expect((await say(bot, 1, inThread(id))).actions).toEqual([]);
    expect(bot.logs).toEqual([expect.stringContaining('503')]);
    down = false;
    expect((await say(bot, 2, inThread(id))).posts).toHaveLength(1);
  });
});

describe('what the bot keeps of a thread', () => {
  it('follows its archive state and name, and keeps its asker', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    await bot.core.handle(threadEvent(event.id, { creatorId: BOT, name: 'Renamed', archived: true }));
    makeCore();

    expect(threadRow(event.id)).toMatchObject({ asker_id: ANNA, title: 'Renamed', archived: 1 });
    await bot.core.handle(threadEvent(event.id, { creatorId: BOT, name: 'Renamed', archived: false }));
    expect(threadRow(event.id).archived).toBe(0);
  });

  it('leaves out threads of other channels, and new ones while the bot is disabled', async () => {
    const bot = makeCore();
    await bot.core.handle(threadEvent(snowflake(), { parentId: '623456789012345678' }));
    Setting.set(DISCORD_BOT, { ...Setting.get(DISCORD_BOT), enabled: false });
    await bot.core.handle(threadEvent(snowflake()));

    expect(rows('discord_threads')).toEqual([]);
  });

  it('goes with a deleted thread: its posts and its row, and not the channel\'s messages or another thread', async () => {
    const bot = makeCore();
    const gone = await say(bot, 1);
    const followUp = await say(bot, 2, inThread(gone.event.id, { content: 'Port 1234 is refused, what now?' }));
    const kept = await say(bot, 3, { authorId: BEN });
    await bot.core.handle({ type: 'threadDelete', id: gone.event.id });

    expect(rows('discord_help_log').map((row) => row.message_id)).toEqual([gone.event.id, kept.event.id, kept.posts[0].id]);
    expect(rows('discord_help_log', 'message_id IN (?, ?)', followUp.event.id, followUp.posts[0].id)).toEqual([]);
    expect(rows('discord_threads').map((row) => row.thread_id)).toEqual([kept.event.id]);
  });

  it('lets go of a channel message that had joined a deleted thread', async () => {
    const bot = makeCore();
    const [one, two] = [message(1), message(1.1, { content: 'It says connection refused on port 1234.' })];
    clock = new Date(two.createdAt + 3000);
    await Promise.all([bot.send(one), bot.send(two)]);
    const threadIdOf = () => rows('discord_help_log', 'message_id = ?', two.id)[0].thread_id;

    expect(threadIdOf()).toBe(one.id);
    await bot.core.handle({ type: 'threadDelete', id: one.id });
    expect(threadIdOf()).toBeNull();
  });

  it('loses the player and the title to /forget-me, for good', async () => {
    const bot = makeCore();
    const anna = await say(bot, 1);
    const ben = await say(bot, 2, { authorId: BEN });
    await bot.core.handle({ type: 'command', name: FORGET_COMMAND, subcommand: null, userId: ANNA, isAdmin: false });
    // The next change Discord reports carries the name again.
    await bot.core.handle(threadEvent(anna.event.id, { starter: { authorId: ANNA, isBot: false }, name: 'LM Studio connection', archived: true }));

    expect(threadRow(anna.event.id)).toMatchObject({ asker_id: null, title: null, archived: 1 });
    expect(threadRow(ben.event.id)).toMatchObject({ asker_id: BEN, title: 'LM Studio connection' });
  });

  it('gets no erased post back from the history a reconnect reads', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    const followUp = await say(bot, 2, inThread(event.id, { content: 'Port 1234 is refused, what now?' }));
    await bot.core.handle({ type: 'command', name: FORGET_COMMAND, subcommand: null, userId: ANNA, isAdmin: false });
    const restarted = makeCore();
    for (const old of [event, followUp.event]) await restarted.send({ ...old, missed: true });
    expect(rows('discord_help_log')).toEqual([]);

    const later = message(10, inThread(event.id, { authorId: BEN, missed: true }));
    await restarted.send(later);
    expect(rows('discord_help_log').map((row) => row.message_id)).toEqual([later.id]);
  });

  it('expires 180 days after its last post', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    await say(bot, 100 * DAY, inThread(event.id, { content: 'It broke again after the update.' }));
    const at = (days) => new Date(CONNECTED_AT + days * DAY * MINUTE).toISOString();

    sweepDiscordBot(at(279));
    expect(threadRow(event.id)).toBeDefined();
    sweepDiscordBot(at(281));
    expect(threadRow(event.id)).toBeUndefined();
  });

  it('counts a channel message that belongs to it as a post', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    await say(bot, 100 * DAY, { authorId: USER, content: 'Did that work?', replyTo: event.id });

    sweepDiscordBot(new Date(CONNECTED_AT + 279 * DAY * MINUTE).toISOString());
    expect(threadRow(event.id)).toBeDefined();
  });
});

/** The newest message of a request, with its tag. */
const newestSeen = (request) => request.messages[0].content.match(/<player_message[\s\S]*$/)[0];

/** The verdict for a post by what it holds: explicit for EXPLICIT, a person for CRASH, and none for BROKEN. */
const judging = (request) => {
  const text = newestSeen(request);
  if (text.includes('BROKEN')) return { explicit: null };
  return { explicit: text.includes('EXPLICIT'), needsHuman: text.includes('CRASH') };
};

const CALL = `<@${BOT}> which port does it use?`;

describe('another member in a thread', () => {
  it('gets no answer and no model call, and the asker\'s next answer saw the post', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    const ben = await say(bot, 2, inThread(event.id, { authorId: BEN, content: 'Same problem here, which port is it?' }));
    expect([ben.actions, bot.model.checks.length]).toEqual([[], 1]);

    const anna = await say(bot, 3, inThread(event.id, { content: 'Port 1234 is refused, what now?' }));
    expect(typesOf(anna.actions)).toEqual(['reply']);
    expect(earlierSeen(bot.model.answers[1])).toEqual([
      `asker: ${QUESTION}`, 'morphie: Answer 1', 'member: Same problem here, which port is it?'
    ]);
    expect(newestSeen(bot.model.answers[1])).toMatch(/^<player_message>\n/);
  });

  it('has the post checked once, when an answer first needs it', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    const ben = await say(bot, 2, inThread(event.id, { authorId: BEN, content: 'Same problem here, which port is it?' }));
    expect(rows('discord_help_log', 'message_id = ?', ben.event.id)[0].screen).toBeNull();
    await say(bot, 3, inThread(event.id, { content: 'Port 1234 is refused, what now?' }));
    await say(bot, 4, inThread(event.id, { content: 'Port 4321 is refused too.' }));

    expect(bot.model.checks.filter((request) => newestSeen(request).includes('Same problem here'))).toHaveLength(1);
    expect(rows('discord_usage', 'message_id = ?', ben.event.id)).toMatchObject([{ kind: 'check', player_id: BEN }]);
  });

  it.each([
    ['explicit', 'EXPLICIT story text pasted here'],
    ['failed', 'BROKEN text the check cannot sort']
  ])('never has a post screened %s in an answer request', async (screen, content) => {
    const bot = makeCore({ model: fakeModel({ verdict: judging }) });
    const { event } = await say(bot, 1);
    const ben = await say(bot, 2, inThread(event.id, { authorId: BEN, content }));
    await say(bot, 3, inThread(event.id, { content: 'Port 1234 is refused, what now?' }));
    await say(bot, 4, inThread(event.id, { authorId: BEN, content: CALL }));

    expect(rows('discord_help_log', 'message_id = ?', ben.event.id)[0].screen).toBe(screen);
    expect(bot.model.answers).toHaveLength(3);
    expect(bot.model.answers.filter((request) => request.messages[0].content.includes(content))).toEqual([]);
  });

  it('leaves out a post edited while its check ran', async () => {
    let bot;
    let ben;
    const model = fakeModel({
      verdict: (request) => {
        if (newestSeen(request).includes('Same problem')) void bot.core.handle({ type: 'edit', id: ben.event.id, content: 'EXPLICIT edited in' });
        return judging(request);
      }
    });
    bot = makeCore({ model });
    const { event } = await say(bot, 1);
    ben = await say(bot, 2, inThread(event.id, { authorId: BEN, content: 'Same problem here, which port is it?' }));
    await say(bot, 3, inThread(event.id, { content: 'Port 1234 is refused, what now?' }));

    expect(earlierSeen(model.answers[1])).toEqual([`asker: ${QUESTION}`, 'morphie: Answer 1']);
  });

  it('gets no answer made when the check of their post reaches the spend ceiling', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    await say(bot, 2, inThread(event.id, { authorId: BEN, content: 'Same problem here, which port is it?' }));
    // Room for the next message's own check, and not for one more.
    const [{ spent }] = db.prepare('SELECT SUM(cost_micros) AS spent FROM discord_usage').all();
    const [{ cost }] = db.prepare("SELECT cost_micros AS cost FROM discord_usage WHERE kind = 'check'").all();
    Setting.set(DISCORD_BOT, { ...Setting.get(DISCORD_BOT), dailyCeiling: (spent + 2 * cost) / 1e6 });
    const next = await say(bot, 3, inThread(event.id, { content: 'Port 1234 is refused, what now?' }));

    expect([next.actions, bot.model.checks.length, bot.model.answers.length]).toEqual([[], 3, 1]);
  });

  it('leaves out a post deleted while the models ran', async () => {
    let bot;
    let ben;
    const model = fakeModel({
      verdict: (request) => {
        if (newestSeen(request).includes('Port 1234')) void bot.core.handle({ type: 'delete', ids: [ben.event.id] });
        return {};
      }
    });
    bot = makeCore({ model });
    const { event } = await say(bot, 1);
    ben = await say(bot, 2, inThread(event.id, { authorId: BEN, content: 'Same problem here, which port is it?' }));
    await say(bot, 3, inThread(event.id, { content: 'Port 1234 is refused, what now?' }));

    expect(earlierSeen(model.answers[1])).toEqual([`asker: ${QUESTION}`, 'morphie: Answer 1']);
  });

  it('shows the images of a post no check read as not read, and reads none of them', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    const shot = (id) => ({ id, url: `https://cdn.discordapp.com/attachments/1/2/${id}.png`, contentType: 'image/png' });
    await say(bot, 2, inThread(event.id, { authorId: BEN, content: 'It looks like this for me', images: [shot('a'), shot('b')], moreImages: 1 }));
    await say(bot, 2.5, inThread(event.id, { authorId: BEN, content: '', images: [shot('c')], moreImages: 0 }));
    const cut = await say(bot, 2.6, inThread(event.id, { authorId: BEN, content: 'One shot was wrong', images: [shot('d')], moreImages: 0 }));
    await bot.core.handle({ type: 'edit', id: cut.event.id, content: 'One shot was wrong', images: [], moreImages: 0 });
    const trimmed = await say(bot, 2.7, inThread(event.id, { authorId: BEN, content: 'These two', images: [shot('e'), shot('f')], moreImages: 0 }));
    await bot.core.handle({ type: 'edit', id: trimmed.event.id, content: 'These two', images: [shot('e')], moreImages: 0 });
    await say(bot, 3, inThread(event.id, { authorId: BEN, content: `<@${BOT}> see my screenshots above` }));

    expect(earlierSeen(bot.model.answers[1]).slice(2)).toEqual([
      'member: It looks like this for me\n<image_reading not_read="3">\n3 images were not read.\n</image_reading>',
      'member: <image_reading not_read="1">\n1 image was not read.\n</image_reading>',
      'member: One shot was wrong',
      'member: These two\n<image_reading not_read="1">\n1 image was not read.\n</image_reading>'
    ]);
    // The question, the call, and the three posts with text: no image read, and no check of an empty post.
    expect(bot.model.checks).toHaveLength(5);
  });
});

describe('a call in a thread', () => {
  const ROLE = '663456789012345678';
  const calls = [
    ['a mention', () => ({ content: CALL })],
    ['a mention, nickname form', () => ({ content: `<@!${BOT}> which port does it use?` })],
    ['a mention of her own role', () => ({ content: `<@&${ROLE}> which port does it use?` })],
    ['a Reply to her post', ({ posts }) => ({ content: 'Which port does it use then?', replyTo: posts[0].id })]
  ];
  const withRole = (options) => {
    const bot = makeCore(options);
    bot.core.connected({ id: BOT, at: CONNECTED_AT, roleId: () => ROLE });
    return bot;
  };

  it.each(calls)('by %s gets another member one answer, and their next post none', async (_, extra) => {
    const bot = withRole();
    const asked = await say(bot, 1);
    const call = await say(bot, 2, inThread(asked.event.id, { authorId: BEN, ...extra(asked) }));

    expect(call.posts).toMatchObject([{ kind: 'reply', channelId: asked.event.id, messageId: call.event.id, content: 'Answer 2' }]);
    expect(newestSeen(bot.model.answers[1])).toMatch(/^<player_message from="member">\n/);
    expect((await say(bot, 3, inThread(asked.event.id, { authorId: BEN, content: 'Port 1234 is refused, what now?' }))).actions).toEqual([]);
  });

  it.each(calls)('by %s gets the asker one answer while the operator is in, and their next post none', async (_, extra) => {
    const bot = withRole();
    const asked = await say(bot, 1);
    await say(bot, 2, inThread(asked.event.id, { authorId: USER, content: 'Which version do you run?' }));
    const call = await say(bot, 3, inThread(asked.event.id, extra(asked)));

    expect(call.posts).toMatchObject([{ content: 'Answer 2' }]);
    expect(earlierSeen(bot.model.answers[1])).toContain('operator: Which version do you run?');
    expect((await say(bot, 4, inThread(asked.event.id, { content: 'Port 1234 is refused, what now?' }))).actions).toEqual([]);
  });

  it.each([
    ['@everyone', '@everyone which port does it use?'],
    ['another role', '<@&773456789012345678> which port does it use?'],
    ['another member', `<@${ANNA}> which port does it use?`]
  ])('is not a mention of %s', async (_, content) => {
    const bot = withRole();
    const { event } = await say(bot, 1);

    expect((await say(bot, 2, inThread(event.id, { authorId: BEN, content }))).actions).toEqual([]);
  });

  it('by a Reply still counts after /forget-me deleted what she stored of the post', async () => {
    const bot = makeCore();
    const { event, posts } = await say(bot, 1);
    await bot.core.handle({ type: 'command', name: FORGET_COMMAND, subcommand: null, userId: ANNA, isAdmin: false });
    const reply = { authorId: BEN, content: 'Which port does it use then?', replyTo: posts[0].id };

    expect((await say(bot, 2, inThread(event.id, { ...reply, replyToAuthorId: ANNA }))).actions).toEqual([]);
    expect((await say(bot, 3, inThread(event.id, { ...reply, replyToAuthorId: BOT }))).posts).toHaveLength(1);
  });

  it('may be a mention alone, which the models read as her name', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    const call = await say(bot, 2, inThread(event.id, { authorId: BEN, content: `<@${BOT}>` }));
    await say(bot, 3, inThread(event.id, { content: 'Port 1234 is refused, what now?' }));

    expect(call.posts).toHaveLength(1);
    const seen = '<player_message from="member">\n@Morphie\n</player_message>';
    expect([newestSeen(bot.model.checks[1]), newestSeen(bot.model.answers[1])]).toEqual([seen, seen]);
    expect(earlierSeen(bot.model.answers[2])).toContain('member: @Morphie');
  });

  it('counts toward the limits of the member who called', async () => {
    Setting.set(DISCORD_BOT, { ...Setting.get(DISCORD_BOT), limits: { perHour: 1, perDay: 1 } });
    const bot = makeCore();
    const { event } = await say(bot, 1);
    const first = await say(bot, 2, inThread(event.id, { authorId: BEN, content: CALL }));
    const second = await say(bot, 3, inThread(event.id, { authorId: BEN, content: CALL }));

    expect(rows('discord_limit_counts', "kind = 'answer'").map((row) => row.player_id)).toEqual([ANNA, BEN]);
    expect([typesOf(first.actions), typesOf(second.actions)]).toEqual([['reply'], ['react']]);
  });

  it('works in a thread with no asker', async () => {
    const bot = makeCore();
    const id = snowflake();
    await bot.core.handle(threadEvent(id, { creatorId: USER, starter: { authorId: USER, isBot: false } }));

    expect((await say(bot, 1, inThread(id, { content: CALL }))).posts).toHaveLength(1);
    expect((await say(bot, 2, inThread(id))).actions).toEqual([]);
  });

  it('brings along the post it replies to, when that is older than the newest 20', async () => {
    const bot = makeCore();
    const { event, posts } = await say(bot, 1);
    for (let n = 1; n <= 11; n += 1) await say(bot, 1 + n, inThread(event.id, { content: `Still stuck, attempt ${n}.` }));
    await say(bot, 20, inThread(event.id, { authorId: BEN, content: 'Which port does it use then?', replyTo: posts[0].id }));
    const seen = earlierSeen(bot.model.answers.at(-1));

    expect(seen).toHaveLength(21);
    expect([seen[0], seen[1], seen[2]]).toEqual([`asker: ${QUESTION}`, 'morphie: Answer 1', 'morphie: Answer 3']);
  });

  it('waits for the answer before it in the thread, and sees it and the operator\'s later post, not a member\'s', async () => {
    let bot;
    let calling;
    let threadId;
    const model = fakeModel({
      onAnswer: async () => {
        if (bot.model.answers.length !== 2) return;
        calling = bot.send(message(2.1, inThread(threadId, { authorId: BEN, content: CALL })));
        void bot.send(message(2.2, inThread(threadId, { content: 'Never mind, I found it.' })));
        void bot.send(message(2.3, inThread(threadId, { authorId: USER, content: 'It is port 1234.' })));
        for (let i = 0; i < 10; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
      }
    });
    bot = makeCore({ model });
    threadId = (await say(bot, 1)).event.id;
    await say(bot, 2, inThread(threadId, { content: `<@${BOT}> port 1234 is refused, what now?` }));
    await calling;

    const seen = earlierSeen(model.answers[2]);
    expect(seen).toEqual(expect.arrayContaining(['morphie: Answer 2', 'operator: It is port 1234.']));
    expect(seen).not.toContain('asker: Never mind, I found it.');
  });
});

describe('the operator in a thread', () => {
  it('stops her for the asker\'s later posts with one plain post, also after a restart', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    await say(bot, 2, inThread(event.id, { authorId: USER, content: 'Which version do you run?' }));

    expect((await say(bot, 3, inThread(event.id, { content: 'Version 3.11, on Windows.' }))).actions).toEqual([]);
    const restarted = makeCore();
    expect((await say(restarted, DAY, inThread(event.id, { content: 'It broke again after the update.' }))).actions).toEqual([]);
    expect([bot.model.checks.length, restarted.model.checks.length]).toEqual([1, 0]);
  });

  it('leaves that player\'s new channel question with her', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    await say(bot, 2, inThread(event.id, { authorId: USER, content: `<@${ANNA}> which version do you run?` }));

    expect(typesOf((await say(bot, 3, { content: 'And how do I import a world file?' })).actions)).toEqual(['openThread', 'reply']);
  });

  it('gets one answer to a call, with no limit slot, no note and no ping', async () => {
    const planned = [];
    const bot = makeCore({ model: fakeModel({ verdict: judging }), schedule: (fn) => { planned.push(fn); return planned.length; } });
    const { event } = await say(bot, 1);
    planned.length = 0;
    const take = await say(bot, 2, inThread(event.id, { authorId: USER, content: `<@${BOT}> can you take this one?` }));
    const crash = await say(bot, 3, inThread(event.id, { authorId: USER, content: `<@${BOT}> is the CRASH known?` }));

    expect(take.posts).toMatchObject([{ kind: 'reply', channelId: event.id, messageId: take.event.id, content: 'Answer 2' }]);
    expect(newestSeen(bot.model.answers[1])).toBe('<player_message from="operator">\n@Morphie can you take this one?\n</player_message>');
    expect(earlierSeen(bot.model.answers[1])).toEqual([`asker: ${QUESTION}`, 'morphie: Answer 1']);
    expect(crash.posts).toMatchObject([{ content: FIXED_REPLIES.handoff, allowedMentions: { users: [] } }]);
    expect(rows('discord_limit_counts').map((row) => row.player_id)).toEqual([ANNA]);
    expect(planned).toEqual([]);
    expect((await say(bot, 4, inThread(event.id, { content: 'Version 3.11, on Windows.' }))).actions).toEqual([]);

    db.prepare('DELETE FROM discord_replies WHERE player_id = ?').run(ANNA);
    makeCore({ schedule: (fn) => { planned.push(fn); return planned.length; } }).core.restoreNotes();
    expect(planned).toEqual([]);
  });

  it('gets no answer to a call in the channel, outside a thread', async () => {
    const bot = makeCore();

    expect((await say(bot, 1, { authorId: USER, content: CALL })).actions).toEqual([]);
    expect(bot.model.checks).toEqual([]);
  });

  it('makes no pair with a reply to the asker, or with a call she answers', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    const followUp = await say(bot, 2, inThread(event.id, { content: 'Port 1234 is refused, what now?' }));
    const reply = (content) => inThread(event.id, { authorId: USER, content, replyTo: followUp.event.id });
    await say(bot, 3, reply(`<@${BOT}> can you take this one?`));
    expect(rows('discord_pairs')).toEqual([]);

    await say(bot, 4, reply('Turn on CORS.'));
    expect(rows('discord_pairs')).toEqual([]);
  });

  it.each([
    ['a correction, which she leaves alone', 'That is wrong, turn on CORS.', 0],
    ['a question, which she answers', 'Which section says that?', 1]
  ])('may Reply to her post with %s, and neither makes a pair', async (_, content, answered) => {
    const bot = makeCore({ model: fakeModel({ verdict: (request) => ({ isSupportQuestion: !newestSeen(request).includes('That is wrong') }) }) });
    const { event, posts } = await say(bot, 1);
    await say(bot, 2, inThread(event.id, { content: 'Port 1234 is refused, what now?' }));
    const reply = await say(bot, 3, inThread(event.id, { authorId: USER, content, replyTo: posts[0].id }));

    expect([reply.posts.length, rows('discord_pairs').length]).toEqual([answered, 0]);
  });

  /** The operator steps in while the answer to Anna's next message is written. */
  const steppingIn = async ({ asks, operator, threadFirst }) => {
    let bot;
    let first = null;
    const model = fakeModel({
      onAnswer: async (request) => {
        if (newestSeen(request).includes('refused')) await bot.send(message(5, operator({ first, asked: rows('discord_help_log').at(-1).message_id })));
      }
    });
    bot = makeCore({ model });
    if (threadFirst) first = (await say(bot, 1)).event.id;
    const asked = await say(bot, 4, asks(first));
    return { bot, asked, first };
  };
  const refused = 'It says connection refused on port 1234.';

  it.each([
    ['posts in the thread', { threadFirst: true, asks: (id) => inThread(id, { content: refused }), operator: ({ first }) => inThread(first, { authorId: USER, content: 'I have this one.' }) }],
    ['replies to the question in the channel', { threadFirst: false, asks: () => ({ content: refused }), operator: ({ asked }) => ({ authorId: USER, content: 'Turn on CORS.', replyTo: asked }) }]
  ])('makes her drop the answer she is writing when they %s, and gives the slot back', async (_, scene) => {
    const { bot, asked } = await steppingIn(scene);

    expect(bot.model.answers.some((request) => newestSeen(request).includes(refused))).toBe(true);
    expect([asked.actions, asked.posts]).toEqual([[], []]);
    expect(rows('discord_limit_counts', 'message_id = ?', asked.event.id)).toEqual([]);
  });

  it('makes her drop the first answer when they reply to the player\'s second message, which waits', async () => {
    let bot;
    let second;
    const two = message(1.1, { content: refused });
    const model = fakeModel({
      onAnswer: async () => {
        second = bot.send(two);
        await bot.send(message(1.2, { authorId: USER, content: 'Turn on CORS.', replyTo: two.id }));
      }
    });
    bot = makeCore({ model });
    const first = await say(bot, 1);
    await second;

    expect([model.answers.length, first.actions, bot.discord.posts]).toEqual([1, [], []]);
  });

  it('leaves her the answer she is writing when they reply to another player\'s message, which waits', async () => {
    let bot;
    let waitingBen;
    const ben = [message(1.1, { authorId: BEN }), message(1.2, { authorId: BEN, content: refused })];
    const model = fakeModel({
      onAnswer: async () => {
        if (waitingBen) return;
        waitingBen = ben.map((each) => bot.send(each));
        await bot.send(message(1.3, { authorId: USER, content: 'Turn on CORS.', replyTo: ben[1].id }));
      }
    });
    bot = makeCore({ model });
    const anna = await say(bot, 1);
    await Promise.all(waitingBen);

    expect(anna.posts.filter(({ channelId }) => channelId === anna.event.id)).toHaveLength(1);
  });

  it('does not stop the answer to a call she is writing', async () => {
    const { asked } = await steppingIn({
      threadFirst: true,
      asks: (id) => inThread(id, { content: `<@${BOT}> ${refused}` }),
      operator: ({ first }) => inThread(first, { authorId: USER, content: 'I have this one.' })
    });

    expect(asked.posts).toHaveLength(1);
  });
});

/** A thread someone opened on her inline answer, with the question she answered. */
const inlineThread = async () => {
  const bot = makeCore({ discord: fakeDiscord({ openThread: async () => { throw new Error('Missing Permissions'); } }) });
  const { event, posts } = await say(bot, 1);
  await bot.core.handle(threadEvent(posts[0].id, { creatorId: BEN, starter: { authorId: BOT, isBot: true } }));
  return { bot, asked: event.id, threadId: posts[0].id };
};

describe('the operator\'s Reply in the channel', () => {
  it('to a question with a thread holds that thread, and makes no pair', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    const reply = await say(bot, 2, { authorId: USER, content: `<@${ANNA}> turn on CORS.`, replyTo: event.id });

    expect(rows('discord_pairs')).toEqual([]);
    expect(rows('discord_help_log', 'message_id = ?', reply.event.id)[0].thread_id).toBe(event.id);
    expect((await say(bot, 3, inThread(event.id, { content: 'Where is that CORS setting?' }))).actions).toEqual([]);
    // Their mention in it holds no channel conversation.
    expect(typesOf((await say(bot, 4, { content: 'And how do I import a world file?' })).actions)).toEqual(['openThread', 'reply']);
    await say(bot, 5, inThread(event.id, { content: `<@${BOT}> where is that CORS setting?` }));
    expect(earlierSeen(bot.model.answers.at(-1))).toContain(`operator: <@${ANNA}> turn on CORS.`);
  });

  it('to a question with no thread makes a pair', async () => {
    const bot = makeCore({ model: fakeModel({ verdict: () => ({ isSupportQuestion: false }) }) });
    const { event } = await say(bot, 1);
    const reply = await say(bot, 2, { authorId: USER, content: 'Turn on CORS.', replyTo: event.id });

    expect(rows('discord_pairs')).toMatchObject([{ kind: 'user', question_id: event.id, answer_id: reply.event.id }]);
  });

  it('from before the thread existed keeps its pair, and the thread is held', async () => {
    const bot = makeCore({ model: fakeModel({ verdict: (request) => ({ isSupportQuestion: !newestSeen(request).includes(QUESTION) }) }) });
    const { event } = await say(bot, 1);
    await say(bot, 2, { authorId: USER, content: 'Turn on CORS.', replyTo: event.id });
    await bot.core.handle(threadEvent(event.id, { creatorId: USER, starter: { authorId: ANNA, isBot: false } }));

    expect((await say(bot, 3, inThread(event.id, { content: 'Where is that CORS setting?' }))).actions).toEqual([]);
    expect(rows('discord_pairs')).toHaveLength(1);
  });

  it('to a question whose inline answer has a thread holds that thread, and makes no pair', async () => {
    const { bot, asked, threadId } = await inlineThread();
    await say(bot, 3, { authorId: USER, content: 'Turn on CORS.', replyTo: asked });

    expect(rows('discord_pairs')).toEqual([]);
    expect((await say(bot, 4, inThread(threadId, { content: 'Where is that CORS setting?' }))).actions).toEqual([]);
  });

  it('that calls her gets its answer in the thread', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    const call = await say(bot, 2, { authorId: USER, content: CALL, replyTo: event.id });

    expect(call.posts).toMatchObject([{ kind: 'send', channelId: event.id, content: 'Answer 2', allowedMentions: { users: [] } }]);
  });

  it('missed while she was offline still holds the thread, and a missed call gets no late answer', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    expect((await say(bot, 2, { authorId: USER, content: CALL, replyTo: event.id, missed: true })).actions).toEqual([]);

    expect((await say(bot, 3, inThread(event.id, { content: 'Where is that CORS setting?' }))).actions).toEqual([]);
    expect(rows('discord_pairs')).toEqual([]);
  });
});

describe('after a hand-off in a thread', () => {
  const crash = (id, extra = {}) => inThread(id, { content: 'CRASH again, with the same log.', ...extra });
  const PING = { users: [USER] };

  /** A thread whose first message got a hand-off or a decline. */
  const handedOff = async (content) => {
    const bot = makeCore({ model: fakeModel({ verdict: judging }) });
    const { event, posts } = await say(bot, 1, { content });
    expect(posts).toMatchObject([{ allowedMentions: PING }]);
    return { bot, id: event.id };
  };

  it.each([
    ['a hand-off', 'It shows a CRASH on every start.'],
    ['a decline', 'EXPLICIT story text pasted here']
  ])('%s: the next hand-off and explicit verdicts post nothing and ping nobody, also after a restart', async (_, content) => {
    const { bot, id } = await handedOff(content);
    const restarted = makeCore({ model: fakeModel({ verdict: judging }) });

    for (const each of [bot, restarted]) {
      expect((await say(each, 2, crash(id))).actions).toEqual([]);
      expect((await say(each, 3, crash(id, { content: 'EXPLICIT story text once more' }))).actions).toEqual([]);
    }
    expect(rows('discord_limit_counts')).toHaveLength(1);
  });

  it('silences a hand-off that the answer model gives', async () => {
    const bot = makeCore({ model: fakeModel({ verdict: judging, answer: { reply: 'I am not sure, so a human helps.', handoff: true, sectionId: null } }) });
    const { event, posts } = await say(bot, 1);
    const next = await say(bot, 2, inThread(event.id, { content: 'Port 1234 is refused, what now?' }));

    expect([posts.length, bot.model.answers.length, next.actions]).toEqual([1, 2, []]);
  });

  it('answers the asker\'s next post that she can answer', async () => {
    const { bot, id } = await handedOff('It shows a CRASH on every start.');
    await say(bot, 2, crash(id));

    expect((await say(bot, 3, inThread(id, { content: 'Port 1234 is refused, what now?' }))).posts).toMatchObject([{ content: 'Answer 1' }]);
  });

  it('pings again for a call', async () => {
    const { bot, id } = await handedOff('It shows a CRASH on every start.');
    const call = await say(bot, 2, crash(id, { authorId: BEN, content: `<@${BOT}> I get this CRASH too.` }));

    expect(call.posts).toMatchObject([{ content: `${FIXED_REPLIES.handoff} <@${USER}>`, allowedMentions: PING }]);
  });

  it('counts one that went in the channel because the thread took no post', async () => {
    let locked = false;
    const bot = makeCore({
      model: fakeModel({ verdict: judging }),
      discord: fakeDiscord({ send: async () => { if (locked) throw new Error('Thread is locked'); } })
    });
    const { event } = await say(bot, 1);
    locked = true;
    const reply = { content: 'CRASH again, with the same log.', replyTo: event.id };

    expect((await say(bot, 2, reply)).posts).toMatchObject([{ kind: 'reply', channelId: HELP, allowedMentions: { users: [ANNA, USER] } }]);
    expect((await say(bot, 3, reply)).actions).toEqual([]);
  });

  it('pings once in each thread', async () => {
    const { bot } = await handedOff('It shows a CRASH on every start.');

    expect((await say(bot, 2, { content: 'Another CRASH, in the editor.' })).posts).toMatchObject([{ allowedMentions: PING }]);
  });
});

describe('a player\'s Reply in the channel', () => {
  it('to their older question is answered in that thread and pings them', async () => {
    const bot = makeCore();
    const old = await say(bot, 1);
    await say(bot, 2, { content: 'And how do I import a world file?' });
    const reply = await say(bot, DAY, { content: 'It broke again after the update.', replyTo: old.event.id });

    expect(bot.discord.opened).toHaveLength(2);
    expect(reply.posts).toMatchObject([{
      kind: 'send', channelId: old.event.id, content: `<@${ANNA}> Answer 3`, allowedMentions: { parse: [], users: [ANNA] }
    }]);
    expect(earlierSeen(bot.model.answers[2])).toEqual([`asker: ${QUESTION}`, 'morphie: Answer 1']);

    await say(bot, DAY + 1, inThread(old.event.id, { content: 'Port 1234 is refused, what now?' }));
    expect(earlierSeen(bot.model.answers[3])).toContain('asker: It broke again after the update.');
  });

  it('to a question whose inline answer has a thread is answered in that thread', async () => {
    const { bot, asked, threadId } = await inlineThread();

    expect((await say(bot, DAY, { content: 'It broke again after the update.', replyTo: asked })).posts)
      .toMatchObject([{ kind: 'send', channelId: threadId, allowedMentions: { users: [ANNA] } }]);
  });

  it('to a later message of that thread goes there too', async () => {
    const bot = makeCore();
    const old = await say(bot, 1);
    const reply = await say(bot, DAY, { content: 'It broke again after the update.', replyTo: old.event.id });
    const next = await say(bot, 2 * DAY, { content: 'And once more, after a restart.', replyTo: reply.event.id });

    expect(next.posts).toMatchObject([{ channelId: old.event.id, allowedMentions: { users: [ANNA] } }]);
  });

  it('that hands off pings them and the operator', async () => {
    const bot = makeCore({ model: fakeModel({ verdict: judging }) });
    const old = await say(bot, 1);
    const reply = await say(bot, DAY, { content: 'Now I get a CRASH on every start.', replyTo: old.event.id });

    expect(reply.posts).toMatchObject([{ content: `<@${ANNA}> ${FIXED_REPLIES.handoff} <@${USER}>`, allowedMentions: { users: [ANNA, USER] } }]);
  });

  it('gets silence when the operator is in that thread', async () => {
    const bot = makeCore();
    const old = await say(bot, 1);
    await say(bot, 2, inThread(old.event.id, { authorId: USER, content: 'Which version do you run?' }));

    expect((await say(bot, DAY, { content: 'It broke again after the update.', replyTo: old.event.id })).actions).toEqual([]);
  });

  it('pings nobody when the thread just opened for the message it replies to', async () => {
    const bot = makeCore();
    const one = message(1);
    const two = message(1.1, { content: 'It says connection refused on port 1234.', replyTo: one.id });
    clock = new Date(two.createdAt + 3000);
    await Promise.all([bot.send(one), bot.send(two)]);

    expect(bot.discord.posts.at(-1)).toMatchObject({ channelId: one.id, content: 'Answer 2', allowedMentions: { users: [] } });
  });

  it.each([
    ['', 'Same problem here, which port is it?'],
    [', also when it mentions her', CALL]
  ])('to another player\'s question opens a thread of their own%s', async (_, content) => {
    const bot = makeCore();
    const anna = await say(bot, 1);
    const ben = await say(bot, 2, { authorId: BEN, content, replyTo: anna.event.id });

    expect(bot.discord.opened.map(({ messageId }) => messageId)).toEqual([anna.event.id, ben.event.id]);
    expect(ben.posts).toMatchObject([{ channelId: ben.event.id, allowedMentions: { users: [] } }]);
    expect(threadRow(ben.event.id).asker_id).toBe(BEN);
  });
});

describe('the channel discussion', () => {
  it('does not silence a channel follow-up that belongs to the asker\'s thread', async () => {
    const bot = makeCore({ model: fakeModel({ verdict: (request) => ({ continuesDiscussion: request.messages[0].content.includes('connection refused') }) }) });
    const { event } = await say(bot, 1);
    await say(bot, 2, { authorId: BEN, content: 'How do I import a world file?' });
    await say(bot, 3, { content: 'It still says connection refused.', replyTo: event.id });

    expect(bot.model.answers).toHaveLength(3);
  });
});
