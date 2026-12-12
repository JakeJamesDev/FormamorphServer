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

/** A model that answers with `Answer <n>`, remembering each request. `verdict` and `onAnswer` get the request. */
const fakeModel = ({ verdict = () => ({}), onAnswer = async () => {} } = {}) => {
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
        output: isCheck ? { ...VERDICT, ...verdict(request) } : { reply: `Answer ${at}`, handoff: false, sectionId: null }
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

const makeCore = ({ model = fakeModel(), discord = fakeDiscord(), fetchThread } = {}) => {
  const logs = [];
  const log = (line) => logs.push(line);
  const core = createBotCore({
    settings: () => Setting.get(DISCORD_BOT),
    writeSettings: (value) => Setting.set(DISCORD_BOT, value),
    helpPack: () => PACK,
    model,
    alert: async () => {},
    now: () => clock,
    log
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
    expect(earlierSeen(bot.model.answers[1])).toEqual([`player: ${QUESTION}`, 'morphie: Answer 1']);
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
    const seen = [`player: ${QUESTION}`, 'morphie: Answer 1', 'player: Port 1234 is refused, what now?', 'morphie: Answer 2'];
    expect(earlierSeen(bot.model.answers[2])).toEqual(seen);
    expect(earlierSeen(bot.model.checks[2])).toEqual(seen);
  });

  it('gives the models the question and the newest 20 posts', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    for (let n = 1; n <= 12; n += 1) await say(bot, 1 + n, inThread(event.id, { content: `Still stuck, attempt ${n}.` }));
    const seen = earlierSeen(bot.model.answers.at(-1));

    expect(seen).toHaveLength(21);
    expect([seen[0], seen[1], seen.at(-1)]).toEqual([`player: ${QUESTION}`, 'player: Still stuck, attempt 2.', 'morphie: Answer 12']);
  });

  it('is the same after a restart', async () => {
    const first = makeCore();
    const { event } = await say(first, 1);
    const second = makeCore();
    await say(second, DAY, inThread(event.id, { content: 'It broke again after the update.' }));

    expect(earlierSeen(second.model.answers[0])).toEqual([`player: ${QUESTION}`, 'morphie: Answer 1']);
  });

  it('stays the user\'s once they reply to the player there, past 10 quiet minutes', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    const followUp = await say(bot, 2, inThread(event.id, { content: 'Port 1234 is refused, what now?' }));
    await say(bot, 3, inThread(event.id, { authorId: USER, content: 'Turn on CORS.', replyTo: followUp.event.id }));

    expect((await say(bot, DAY, inThread(event.id, { content: 'Where is that CORS setting?' }))).actions).toEqual([]);
  });

  it('leaves another member\'s posts out of the asker\'s conversation', async () => {
    const bot = makeCore();
    const { event } = await say(bot, 1);
    await say(bot, 2, inThread(event.id, { authorId: BEN, content: 'Same problem here, which port is it?' }));
    await say(bot, 3, inThread(event.id, { content: 'Port 1234 is refused, what now?' }));

    expect(earlierSeen(bot.model.answers[2])).toEqual([`player: ${QUESTION}`, 'morphie: Answer 1']);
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

  it('makes a 👍\'d answer in it a past answer, as in the channel', async () => {
    const bot = makeCore();
    const { event, posts } = await say(bot, 1);
    await bot.core.handle({ type: 'reaction', messageId: posts[0].id, userId: ANNA, userIsBot: false, emoji: '👍', added: true });

    expect(rows('discord_pairs')).toMatchObject([{ kind: 'bot', question_id: event.id, answer_id: posts[0].id }]);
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
    expect(earlierSeen(bot.model.answers[1])).toEqual([`player: ${QUESTION}`, 'morphie: Answer 1']);
    expect(rows('discord_help_log', 'message_id = ?', two.id)).toMatchObject([{ channel_id: HELP, thread_id: one.id }]);

    await say(bot, DAY, inThread(one.id, { content: 'It broke again after the update.' }));
    expect(earlierSeen(bot.model.answers[2])).toEqual([
      `player: ${QUESTION}`, 'player: It says connection refused on port 1234.', 'morphie: Answer 1', 'morphie: Answer 2'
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
    // No check read it, so only the check sees it.
    expect(earlierSeen(bot.model.checks[1])).toContain('player: It says connection refused on port 1234.');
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
    expect(earlierSeen(bot.model.answers[1])).toEqual([`player: ${QUESTION}`, 'morphie: Answer 1']);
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
});
