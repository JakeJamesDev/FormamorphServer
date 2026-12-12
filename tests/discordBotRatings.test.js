import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';

const require = createRequire(import.meta.url);
const DiscordNote = require('../src/models/DiscordNote');
const Setting = require('../src/models/Setting');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT } = require('../src/config/discordBot');
const { FORGET_COMMAND, IGNORE_COMMAND, createBotCore, perform } = require('../src/discordBot/core');
const { SEARCH_PAST_ANSWERS } = require('../src/discordBot/pastAnswers');
const { FIXED_REPLIES } = require('../src/discordBot/persona');
const { sweepDiscordBot } = require('../src/utils/sweepDiscordBot');

const HELP = '123456789012345678';
const USER = '223456789012345678';
const BOT = '323456789012345678';
const ANNA = '423456789012345678';
const BEN = '433456789012345678';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const MINUTE = 60_000;
const DAY = 24 * 60;
const MODEL = 'test-one-topic';
const QUESTION = 'How do I connect LM Studio to Formamorph?';
const MISSED = `${FIXED_REPLIES.missed} <@${USER}>`;

const PRICES = {
  [SONNET]: { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  [HAIKU]: { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }
};
const TABLES = [
  'discord_usage', 'discord_ceiling_pause', 'discord_replies', 'discord_limit_counts', 'discord_help_log', 'discord_notes',
  'discord_reactions', 'discord_answer_sources', 'discord_pairs', 'discord_threads', 'discord_last_forget',
  'discord_ignored_players', 'settings'
];
const SECTION = {
  id: 'Setup#connect-lm-studio', page: 'Setup', heading: 'Connect LM Studio', label: 'Connect LM Studio', trail: ['Setup'],
  text: 'To connect LM Studio, start its server on port 1234.', wikiUrl: 'https://example.test/wiki/Setup#connect-lm-studio'
};
const PACK = { model: MODEL, dims: 2, systemPrompts: { answer: 'unused', lookup: 'You are Morphie.' }, sections: [SECTION], changelog: [] };
const VERDICT = Object.freeze({ isSupportQuestion: true, answerable: true, needsHuman: false, explicit: false, title: 'LM Studio connection' });
const LONG = ['First', 'Second', 'Third'].map((word) => `${word} part. `.repeat(140).trim()).join('\n\n');

const CONNECTED_AT = Date.parse('2026-12-10T12:00:00.000Z');
let clock;
let nextId;

const snowflake = () => `9${String(nextId++).padStart(17, '0')}`;
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
};

/** A bot on a Discord that remembers its posts and the button updates of each press. `answer` gives an answer's output. */
const makeBot = ({ verdict = () => ({}), answer = () => ({}), embed = async () => new Float32Array([1, 0]), threads = true, update = async () => {} } = {}) => {
  const logs = [];
  const posts = [];
  const updates = [];
  const answers = [];
  const post = async (entry) => {
    posts.push({ ...entry, id: snowflake() });
    return posts[posts.length - 1].id;
  };
  const port = {
    openThread: async () => { if (!threads) throw new Error('Missing Permissions'); },
    reply: post,
    send: post,
    react: async () => {},
    respond: async () => {},
    update: async (entry) => { await update(entry); updates.push(entry.components); }
  };
  const core = createBotCore({
    settings: () => Setting.get(DISCORD_BOT),
    writeSettings: (value) => Setting.set(DISCORD_BOT, value),
    helpPack: () => PACK,
    model: {
      complete: async (request) => {
        const usage = { input: 10, output: 10, cacheWrite: 0, cacheRead: 0 };
        if (request.model === HAIKU) return { usage, output: { ...VERDICT, ...verdict(request) } };
        answers.push(request);
        const output = await answer(request, answers.length);
        return { usage, output: { reply: `Answer ${answers.length}`, handoff: false, sectionId: null, pastAnswerIds: [], ...output } };
      }
    },
    embedder: { model: MODEL, embed },
    alert: async () => {},
    now: () => clock,
    log: (line) => logs.push(line),
    schedule: () => ({}),
    cancel: () => {}
  });
  core.connected({ id: BOT, at: CONNECTED_AT });
  const handle = (event) => core.handle(event, (actions) => perform(actions, port, { botId: BOT, now: () => clock, log: (line) => logs.push(line) }));
  return { core, posts, updates, answers, logs, handle };
};

const message = (minutes, extra = {}) => ({
  type: 'message', id: snowflake(), channelId: HELP, parentId: null, authorId: ANNA, authorIsBot: false, content: QUESTION,
  replyTo: null, createdAt: CONNECTED_AT + minutes * MINUTE, ...extra
});

/** Send a message at `minutes` and wait for its posts. */
const say = async (bot, minutes, extra = {}) => {
  const event = message(minutes, extra);
  clock = new Date(event.createdAt + 3000);
  const before = bot.posts.length;
  await bot.handle(event);
  return { event, posts: bot.posts.slice(before) };
};

const inThread = (threadId, extra = {}) => ({ channelId: threadId, parentId: HELP, ...extra });

/** Press a button of a post, and return what the post's buttons show after it. */
const press = async (bot, post, userId, action) => {
  await bot.handle({ type: 'press', messageId: post.id, userId, action });
  return bot.updates.at(-1);
};

/** What the rating buttons of a row show: each button's action and its emoji with the count. */
const shown = (components) => components.flatMap((row) => row.components).filter(({ custom_id: id }) => id === 'up' || id === 'down')
  .map(({ custom_id: id, emoji, label }) => `${id}: ${[emoji.name, label].filter((part) => part !== undefined).join(' ')}`);

const forgetMe = (bot, userId) => bot.handle({ type: 'command', name: FORGET_COMMAND, subcommand: null, userId, isAdmin: false });
const rows = (table, where = '1', ...params) => db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...params);
const ratings = () => rows('discord_reactions').map(({ message_id: id, user_id: userId, emoji }) => [id, userId, emoji]);
const sources = () => rows('discord_answer_sources').map(({ answer_id: id, kind, source_id: source }) => [id, kind, source]);
const missedIn = (bot) => bot.posts.filter(({ content }) => content === MISSED);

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

describe('which posts carry rating buttons', () => {
  it('puts them on the last part of a long answer only, with no counts', async () => {
    const bot = makeBot({ answer: () => ({ reply: LONG }) });
    const { posts } = await say(bot, 1);

    expect(posts).toHaveLength(3);
    expect(posts.map((post) => post.components && shown(post.components))).toEqual([undefined, undefined, ['up: 👍', 'down: 👎']]);
  });

  it('puts them on an inline answer when no thread opens', async () => {
    const { posts } = await say(makeBot({ threads: false }), 1);

    expect(posts).toMatchObject([{ channelId: HELP }]);
    expect(shown(posts[0].components)).toEqual(['up: 👍', 'down: 👎']);
  });

  it.each([
    ['a hand-off from the check', { verdict: () => ({ needsHuman: true }) }],
    ['a hand-off from the answer', { answer: () => ({ handoff: true }) }],
    ['a decline', { verdict: () => ({ explicit: true }) }]
  ])('leaves them off %s', async (_, model) => {
    const { posts } = await say(makeBot(model), 1);

    expect(posts).toHaveLength(1);
    expect(shown(posts[0].components)).toEqual([]);
  });
});

describe('a press', () => {
  it('counts for each member, takes a rating back, and moves one to the other button', async () => {
    const bot = makeBot();
    const { posts: [answer] } = await say(bot, 1);

    expect(shown(await press(bot, answer, BEN, 'up'))).toEqual(['up: 👍 1', 'down: 👎']);
    expect(shown(await press(bot, answer, USER, 'up'))).toEqual(['up: 👍 2', 'down: 👎']);
    expect(shown(await press(bot, answer, BEN, 'down'))).toEqual(['up: 👍 1', 'down: 👎 1']);
    expect(ratings()).toEqual([[answer.id, USER, '👍'], [answer.id, BEN, '👎']]);
    expect(shown(await press(bot, answer, BEN, 'down'))).toEqual(['up: 👍 1', 'down: 👎']);
    expect(ratings()).toEqual([[answer.id, USER, '👍']]);
  });

  it('on a three-part answer makes the whole answer a past answer', async () => {
    const bot = makeBot({ answer: (_, n) => (n === 1 ? { reply: LONG } : {}) });
    const { event, posts } = await say(bot, 1);
    await press(bot, posts[2], ANNA, 'up');

    expect(rows('discord_pairs')).toMatchObject([{ kind: 'bot', question_id: event.id, answer_id: posts[0].id }]);
    await say(bot, 30, { authorId: BEN });
    for (const part of posts) expect(bot.answers[1].messages[0].content).toContain(part.content);
  });

  it('counts on an answer from before a restart', async () => {
    const { posts: [answer] } = await say(makeBot(), 1);
    clock = new Date(CONNECTED_AT + 100 * DAY * MINUTE);

    expect(shown(await press(makeBot(), answer, BEN, 'up'))).toEqual(['up: 👍 1', 'down: 👎']);
  });

  /** Anna's 👍 on her answer, stopped where its pair is embedded; `release` lets it go on. */
  const whileEmbedding = async () => {
    const vector = new Float32Array([1, 0]);
    const waiting = [];
    let held = false;
    const bot = makeBot({ embed: () => (held ? new Promise((resolve) => { waiting.push(() => resolve(vector)); }) : vector) });
    const { posts: [answer] } = await say(bot, 1);
    held = true;
    const pressed = press(bot, answer, ANNA, 'up');
    await settle();
    expect(waiting).toHaveLength(1);
    return { bot, answer, pressed, release: () => { held = false; waiting.forEach((resume) => resume()); } };
  };

  it('updates the buttons before the pair is embedded', async () => {
    const { bot, pressed, release } = await whileEmbedding();

    expect(bot.updates.map(shown)).toEqual([['up: 👍 1', 'down: 👎']]);
    expect(rows('discord_pairs')).toEqual([]);
    release();
    await pressed;
    expect(rows('discord_pairs')).toHaveLength(1);
  });

  it('taken back while its pair is embedded leaves no pair', async () => {
    const { bot, answer, pressed, release } = await whileEmbedding();
    const back = press(bot, answer, ANNA, 'up');
    await settle();
    release();
    await Promise.all([pressed, back]);

    expect(ratings()).toEqual([]);
    expect(rows('discord_pairs')).toEqual([]);
  });

  it.each([
    ['the player runs /forget-me', (bot) => forgetMe(bot, ANNA)],
    ['the answer is deleted', (bot, answer) => bot.core.handle({ type: 'delete', ids: [answer.id] })]
  ])('leaves no pair when %s while it is embedded', async (_, erase) => {
    const { bot, answer, pressed, release } = await whileEmbedding();
    await erase(bot, answer);
    release();
    await pressed;

    expect(rows('discord_pairs')).toEqual([]);
  });

  it('keeps its rating and still calls the user when Discord refuses the button update', async () => {
    const bot = makeBot({ update: async () => { throw new Error('Unknown interaction'); } });
    const { posts: [answer] } = await say(bot, 1);
    await press(bot, answer, ANNA, 'down');

    expect(ratings()).toEqual([[answer.id, ANNA, '👎']]);
    expect(missedIn(bot)).toHaveLength(1);
    expect(bot.logs).toContainEqual(expect.stringContaining('Unknown interaction'));
  });

  it.each([
    ['a post the bot has no row of', 'up', async () => ({ id: snowflake() })],
    ['a button it does not know', 'constructor', async (bot) => (await say(bot, 1)).posts[0]]
  ])('on %s is acknowledged and stores nothing', async (_, action, postOf) => {
    const bot = makeBot();

    expect(await press(bot, await postOf(bot), BEN, action)).toBeNull();
    expect(ratings()).toEqual([]);
  });

  it('while the bot is disabled stores no rating, and still takes one back', async () => {
    const bot = makeBot();
    const { posts: [answer] } = await say(bot, 1);
    await press(bot, answer, ANNA, 'up');
    configure({ enabled: false });

    expect(await press(bot, answer, BEN, 'up')).toBeNull();
    expect(await press(bot, answer, ANNA, 'down')).toBeNull();
    expect(ratings()).toEqual([[answer.id, ANNA, '👍']]);
    expect(shown(await press(bot, answer, ANNA, 'up'))).toEqual(['up: 👍', 'down: 👎']);
    expect(rows('discord_pairs')).toEqual([]);
  });
});

describe('what else arrives for an answer', () => {
  it('an emoji reaction, on or off, changes nothing', async () => {
    const bot = makeBot();
    const { posts: [answer] } = await say(bot, 1);
    const reaction = { type: 'reaction', channelId: answer.channelId, parentId: HELP, messageId: answer.id, userId: ANNA, emoji: '👍' };

    expect(await bot.core.handle({ ...reaction, added: true })).toEqual([]);
    expect(ratings()).toEqual([]);
    expect(rows('discord_pairs')).toEqual([]);

    await press(bot, answer, ANNA, 'up');
    await bot.core.handle({ ...reaction, added: false });
    await bot.core.handle({ type: 'reactionClear', channelId: answer.channelId, messageId: answer.id, emoji: null });
    expect(ratings()).toHaveLength(1);
    expect(rows('discord_pairs')).toHaveLength(1);
  });

  it('an edit event for it leaves the logged text as the bot wrote it', async () => {
    const bot = makeBot();
    const { posts: [answer] } = await say(bot, 1);
    await bot.core.handle({ type: 'edit', id: answer.id, content: '', images: [], moreImages: 0 });

    expect(rows('discord_help_log', 'message_id = ?', answer.id)[0].content).toBe('Answer 1');
  });
});

describe("the asker's 👎", () => {
  it('replies to the answer in the thread with a mention of the user alone, once per thread', async () => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    const { posts: [second] } = await say(bot, 2, inThread(event.id));
    await press(bot, answer, ANNA, 'down');

    expect(missedIn(bot)).toEqual([{
      channelId: event.id, messageId: answer.id, content: MISSED, id: expect.any(String), components: expect.any(Array),
      allowedMentions: { parse: [], users: [USER], repliedUser: false }
    }]);

    await press(bot, answer, ANNA, 'down');
    await press(bot, answer, ANNA, 'down');
    await press(bot, second, ANNA, 'down');
    expect(missedIn(bot)).toHaveLength(1);
  });

  it('uses the one hand-off of the thread, also after a restart', async () => {
    let needsHuman = false;
    const model = { verdict: () => ({ needsHuman }) };
    const first = makeBot(model);
    const { event, posts: [answer] } = await say(first, 1);
    await press(first, answer, ANNA, 'down');
    needsHuman = true;

    const bot = makeBot(model);
    expect((await say(bot, 2, inThread(event.id))).posts).toEqual([]);
  });

  it('pings nobody when the thread already had a hand-off', async () => {
    let needsHuman = false;
    const bot = makeBot({ verdict: () => ({ needsHuman }) });
    const { event, posts: [answer] } = await say(bot, 1);
    needsHuman = true;
    expect((await say(bot, 2, inThread(event.id))).posts).toHaveLength(1);
    await press(bot, answer, ANNA, 'down');

    expect(missedIn(bot)).toEqual([]);
    expect(ratings()).toHaveLength(1);
  });

  it.each([
    ['posted in the thread', (event) => inThread(event.id)],
    ['replied to the question in the channel', (event) => ({ replyTo: event.id })]
  ])('pings nobody when the user %s', async (_, where) => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    await say(bot, 2, { authorId: USER, content: 'Turn on CORS first.', ...where(event) });
    await press(bot, answer, ANNA, 'down');

    expect(missedIn(bot)).toEqual([]);
  });

  it('is the only press that pings: not a 👍, and not a 👎 from another member, whose own answer it may be, or the user', async () => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    const { posts: [toBen] } = await say(bot, 2, inThread(event.id, { authorId: BEN, content: `<@${BOT}> what about my setup?` }));
    await press(bot, answer, ANNA, 'up');
    await press(bot, answer, BEN, 'down');
    await press(bot, toBen, BEN, 'down');
    await press(bot, answer, USER, 'down');
    expect(missedIn(bot)).toEqual([]);

    await press(bot, toBen, ANNA, 'down');
    expect(missedIn(bot)).toMatchObject([{ messageId: toBen.id }]);
  });

  it('works for an ignored asker, whose next plain post still gets no answer', async () => {
    const bot = makeBot();
    const { event, posts: [answer] } = await say(bot, 1);
    await bot.handle({ type: 'command', name: IGNORE_COMMAND, subcommand: null, userId: ANNA, isAdmin: false });
    await press(bot, answer, ANNA, 'down');

    expect(missedIn(bot)).toHaveLength(1);
    expect((await say(bot, 2, inThread(event.id))).posts).toEqual([]);
  });

  it('on an inline answer is stored and posts nothing', async () => {
    const bot = makeBot({ threads: false });
    const { posts: [answer] } = await say(bot, 1);
    await press(bot, answer, ANNA, 'down');

    expect(ratings()).toEqual([[answer.id, ANNA, '👎']]);
    expect(bot.posts).toHaveLength(1);
  });

  it.each([
    ['the answer itself', ({ posts }) => posts[0].id, { authorId: BOT, isBot: true }],
    ['a later part of it', ({ posts }) => posts[2].id, { authorId: BOT, isBot: true }],
    ['the question', ({ event }) => event.id, { authorId: ANNA, isBot: false }]
  ])('on an inline answer posts the line in a thread opened by hand on %s, once', async (_, startedOn, starter) => {
    const bot = makeBot({ threads: false, answer: () => ({ reply: LONG }) });
    const asked = await say(bot, 1);
    const id = startedOn(asked);
    await bot.handle({ type: 'thread', id, parentId: HELP, creatorId: BEN, starter, name: 'Setup', archived: false });
    const answer = asked.posts[2];
    await press(bot, answer, BEN, 'down');
    expect(missedIn(bot)).toEqual([]);
    for (let presses = 0; presses < 3; presses += 1) await press(bot, answer, ANNA, 'down');

    expect(missedIn(bot)).toMatchObject([{ channelId: id }]);
    // Discord takes no reply reference across channels.
    expect(missedIn(bot)[0]).not.toHaveProperty('messageId');
    expect(rows('discord_threads')).toMatchObject([{ thread_id: id, handed_off: 1 }]);
  });

  it.each([
    ['paused', () => configure({ paused: true }), () => configure()],
    ['over the ceiling', () => configure({ dailyCeiling: 0.000001 }), () => { clock = new Date(clock.getTime() + DAY * MINUTE); configure(); }]
  ])('while the bot is %s is stored without the line, and a later one posts it', async (_, stop, resume) => {
    const bot = makeBot();
    const { posts: [answer] } = await say(bot, 1);
    stop();
    expect(shown(await press(bot, answer, ANNA, 'down'))).toEqual(['up: 👍', 'down: 👎 1']);
    expect(missedIn(bot)).toEqual([]);

    resume();
    await press(bot, answer, ANNA, 'down');
    expect(missedIn(bot)).toEqual([]);
    await press(bot, answer, ANNA, 'down');
    expect(missedIn(bot)).toHaveLength(1);
  });

  /** Anna's second post in her thread is at the answer model when `during` runs. */
  const whileAnswering = async (during, output = {}) => {
    const bot = makeBot({
      answer: async (_, n) => {
        if (n === 1) return {};
        await during(bot);
        await settle();
        return output;
      }
    });
    const { event, posts: [answer] } = await say(bot, 1);
    const work = [];
    bot.first = answer;
    bot.pressing = (action) => { work.push(press(bot, answer, ANNA, action)); };
    await say(bot, 2, inThread(event.id));
    await Promise.all(work);
    return bot;
  };

  it('waits for an answer in progress, and posts nothing when that one hands off', async () => {
    const bot = await whileAnswering((each) => each.pressing('down'), { handoff: true });

    expect(bot.posts).toHaveLength(2);
    expect(missedIn(bot)).toEqual([]);
    expect(ratings()).toHaveLength(1);
  });

  it('taken back before the line is posted leaves the hand-off unused', async () => {
    const bot = await whileAnswering(async (each) => {
      each.pressing('down');
      await settle();
      each.pressing('down');
    });
    expect(missedIn(bot)).toEqual([]);

    await press(bot, bot.first, ANNA, 'down');
    expect(missedIn(bot)).toHaveLength(1);
  });

  it("pairs the user's Reply to the line with the rated question, however late the 👎 came", async () => {
    const fixText = 'Pick the Vulkan runtime.';
    // The check finds no question in the user's fix, so the bot stays silent on that call.
    const bot = makeBot({ verdict: ({ messages: [{ content }] }) => ({ isSupportQuestion: !content.endsWith(`${fixText}\n</player_message>`) }) });
    const { event } = await say(bot, 1);
    const { event: asked, posts: [toBen] } = await say(bot, 2, inThread(event.id, { authorId: BEN, content: `<@${BOT}> what about the CUDA runtime?` }));
    clock = new Date(clock.getTime() + 60 * MINUTE);
    await press(bot, toBen, ANNA, 'down');
    const [line] = missedIn(bot);
    const { event: fix } = await say(bot, 70, inThread(event.id, { authorId: USER, content: fixText, replyTo: line.id }));

    expect(rows('discord_pairs')).toMatchObject([{ kind: 'user', question_id: asked.id, answer_id: fix.id }]);
  });

  it('owes the asker no new note after a restart', async () => {
    const bot = makeBot();
    const { posts: [answer] } = await say(bot, 1);
    DiscordNote.write({ playerId: ANNA, note: 'Uses LM Studio.', coveredUntil: clock.toISOString(), updatedAt: clock.toISOString() });
    clock = new Date(clock.getTime() + 60 * MINUTE);
    await press(bot, answer, ANNA, 'down');
    expect(missedIn(bot)).toHaveLength(1);

    expect(DiscordNote.pending()).toEqual([]);
    await say(bot, 70, { content: 'How do I import a world file?' });
    expect(DiscordNote.pending()).toEqual([ANNA]);
  });

  it('leaves the line out of the past answer a 👍 makes', async () => {
    const bot = makeBot();
    const { posts: [answer] } = await say(bot, 1);
    await press(bot, answer, ANNA, 'down');
    await press(bot, answer, ANNA, 'up');
    await say(bot, 30, { authorId: BEN });

    const { content } = bot.answers.at(-1).messages[0];
    expect(content).toContain('<answer>\nAnswer 1\n</answer>');
    expect(content).not.toContain(FIXED_REPLIES.missed);
  });
});

describe('what an answer used', () => {
  const idsIn = (text) => [...text.matchAll(/<past_answer id="([^"]+)"/g)].map(([, id]) => id);

  /** Anna asks twice in her thread and the user replies there; then Ben asks, and his answer returns `output(ids it was given)`. */
  const afterPair = async (output, { content = QUESTION, ...model } = {}) => {
    let fix;
    const bot = makeBot({
      ...model,
      answer: async (request, n) => (n < 3 ? {} : output(idsIn(request.messages[0].content), { request, bot, fix }))
    });
    const { event } = await say(bot, 1);
    const again = await say(bot, 2, inThread(event.id));
    fix = await say(bot, 3, inThread(event.id, { authorId: USER, content: 'Turn on CORS.', replyTo: again.event.id }));
    expect(rows('discord_pairs')).toMatchObject([{ kind: 'user', answer_id: fix.event.id }]);
    const ben = await say(bot, 30, { authorId: BEN, content });
    return { bot, fix, ben };
  };

  it('is stored on the post with the buttons, without an id it was not given', async () => {
    const { fix, ben } = await afterPair((ids) => ({ reply: LONG, sectionId: SECTION.id, pastAnswerIds: [...ids, ...ids, '999', 'Setup'] }));

    expect(ben.posts).toHaveLength(3);
    expect(sources()).toEqual([
      [ben.posts[2].id, 'pair', fix.event.id],
      [ben.posts[2].id, 'section', SECTION.id]
    ]);
  });

  it('holds a past answer only the search tool returned', async () => {
    let found;
    const { fix, ben } = await afterPair(async (ids, { request }) => {
      found = { request: ids, tool: idsIn((await request.runTool(SEARCH_PAST_ANSWERS, { search: 'LM Studio CORS' })).content) };
      return { pastAnswerIds: found.tool };
    }, { content: 'Where do I change the font?', embed: async (text) => new Float32Array(text.includes('font') ? [0, 1] : [1, 0]) });

    expect(found).toEqual({ request: [], tool: [expect.any(String)] });
    expect(sources()).toEqual([[ben.posts[0].id, 'pair', fix.event.id]]);
  });

  it.each([
    ['names none', () => ({ pastAnswerIds: [] })],
    ['leaves the list out', () => ({ pastAnswerIds: undefined })],
    ['names a section that does not exist', () => ({ sectionId: 'Setup#nowhere' })],
    ['hands off', (ids) => ({ handoff: true, sectionId: SECTION.id, pastAnswerIds: ids })]
  ])('is empty when the model %s', async (_, output) => {
    let given;
    const { ben } = await afterPair((ids) => { given = ids; return output(ids); });

    expect(given).toHaveLength(1);
    expect(ben.posts).toHaveLength(1);
    expect(sources()).toEqual([]);
  });

  it('leaves out a past answer deleted while the model ran', async () => {
    let given;
    const { ben } = await afterPair(async (ids, { bot, fix }) => {
      given = ids;
      await bot.core.handle({ type: 'delete', ids: [fix.event.id] });
      return { pastAnswerIds: ids };
    });

    expect(given).toHaveLength(1);
    expect(ben.posts).toHaveLength(1);
    expect(sources()).toEqual([]);
  });

  it('goes with the answer, and with the past answer, when either is deleted in Discord', async () => {
    const use = (ids) => ({ sectionId: SECTION.id, pastAnswerIds: ids });
    const { bot, fix, ben } = await afterPair(use);
    await bot.core.handle({ type: 'delete', ids: [fix.event.id] });
    expect(sources()).toEqual([[ben.posts[0].id, 'section', SECTION.id]]);

    await bot.core.handle({ type: 'delete', ids: [ben.posts[0].id] });
    expect(sources()).toEqual([]);
  });
});

describe('/forget-me and retention', () => {
  /** Anna 👍s her answer, Ben's answer uses it, and each rates the other's. */
  const history = async (bot) => {
    const anna = await say(bot, 1);
    await press(bot, anna.posts[0], ANNA, 'up');
    const ben = await say(bot, 100 * DAY, { authorId: BEN });
    await press(bot, anna.posts[0], BEN, 'down');
    await press(bot, ben.posts[0], ANNA, 'up');
    await press(bot, ben.posts[0], BEN, 'up');
    return { anna, ben };
  };
  const using = () => makeBot({
    answer: (request) => ({
      sectionId: SECTION.id, pastAnswerIds: [...request.messages[0].content.matchAll(/<past_answer id="([^"]+)"/g)].map(([, id]) => id)
    })
  });

  it("deletes a player's ratings, the ratings of their answers, and the uses of their answers", async () => {
    const bot = using();
    const { anna, ben } = await history(bot);
    expect(sources()).toContainEqual([ben.posts[0].id, 'pair', anna.posts[0].id]);
    await forgetMe(bot, ANNA);

    expect(ratings()).toEqual([[ben.posts[0].id, BEN, '👍']]);
    expect(sources()).toEqual([[ben.posts[0].id, 'section', SECTION.id]]);
    // The post still stands in Discord with its buttons.
    expect(await press(bot, anna.posts[0], BEN, 'up')).toBeNull();
    expect(shown(await press(bot, ben.posts[0], USER, 'up'))).toEqual(['up: 👍 2', 'down: 👎']);
  });

  it('sweeps ratings and uses with the answer they belong to, and keeps newer ones', async () => {
    const { ben } = await history(using());
    const at = (days) => new Date(CONNECTED_AT + days * DAY * MINUTE).toISOString();
    sweepDiscordBot(at(179));
    expect(ratings()).toHaveLength(4);
    expect(sources()).toHaveLength(3);

    sweepDiscordBot(at(181));
    expect(ratings()).toEqual([[ben.posts[0].id, ANNA, '👍'], [ben.posts[0].id, BEN, '👍']]);
    expect(sources()).toEqual([[ben.posts[0].id, 'section', SECTION.id]]);

    sweepDiscordBot(at(281));
    expect([ratings(), sources()]).toEqual([[], []]);
  });
});
