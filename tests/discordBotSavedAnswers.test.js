import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { servingEmbedder } from './discordEmbedder.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT } = require('../src/config/discordBot');
const { createBotCore, perform } = require('../src/discordBot/core');
const { IMAGE_READ_SCHEMA, NOTE_SYSTEM, SUMMARY_SYSTEM } = require('../src/discordBot/persona');
const { SEARCH_PAST_ANSWERS } = require('../src/discordBot/pastAnswers');

/** Answers saved from threads: the hourly judging, the forced solve, the three states, and what a summary may read. */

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
  id: 'Setup#fonts', page: 'Setup', heading: 'Fonts', label: 'Fonts', trail: ['Setup'], text: 'Pick a font in Settings.',
  wikiUrl: 'https://example.test/wiki/Setup#fonts'
};
const PACK = { model: MODEL, dims: 2, systemPrompts: { answer: 'unused', lookup: 'You are Morphie.' }, sections: [SECTION], changelog: [] };
const VERDICT = Object.freeze({ isSupportQuestion: true, answerable: true, needsHuman: false, explicit: false, title: 'LM Studio connection' });
const USAGE = Object.freeze({ input: 10, output: 10, cacheWrite: 0, cacheRead: 0 });
const FIX = 'Turn on CORS, then start the server on port 1234.';
const SOLVED = Object.freeze({ solved: true, stillBroken: false, question: 'LM Studio refuses the connection.', answer: FIX, sources: [1, 3, 4] });
const UNSOLVED = Object.freeze({ ...SOLVED, solved: false, stillBroken: true, answer: 'Try another port.' });
/** Nobody says that it works, and nobody says that it does not. */
const QUIET = Object.freeze({ ...SOLVED, solved: false });
const SAVED_BLOCK = `<question>\n${SOLVED.question}\n</question>\n<answer>\n${FIX}\n</answer>`;

const CONNECTED_AT = Date.parse('2026-12-10T12:00:00.000Z');
let clock;
let nextId;
let timers;

const snowflake = () => `9${String(nextId++).padStart(17, '0')}`;
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
};
const textOf = (request) => request.messages[0].content;
const newestIn = (request) => textOf(request).split(/<player_message[^>]*>/).pop();
const configure = (changes = {}) => Setting.set(DISCORD_BOT, {
  ...DISCORD_BOT_DEFAULT, enabled: true, channelId: HELP, userId: USER, prices: PRICES, dailyCeiling: 100,
  limits: { perHour: 50, perDay: 50 }, ...changes
});

/** What Discord holds, which outlives a bot: a second bot on the same one is a restart. */
const makeDiscord = () => ({ posts: [], marks: new Set(), images: new Map(), threads: true });

/**
 * A bot whose model gives each summary `summary(request, n)`, each check `verdict(request)` and each image read
 * `read(urls)`. It remembers each request by role.
 */
const makeBot = ({
  discord = makeDiscord(), summary = () => SOLVED, verdict = () => ({}), answer = () => ({}), read, embed, connected = true
} = {}) => {
  const bot = { discord, summaries: [], checks: [], answers: [], notes: [], reads: [], logs: [] };
  const log = (line) => bot.logs.push(line);
  const post = async (entry) => {
    discord.posts.push({ ...entry, id: snowflake() });
    return discord.posts.at(-1).id;
  };
  const port = {
    openThread: async () => { if (!discord.threads) throw new Error('Missing Permissions'); },
    reply: post,
    send: post,
    react: async ({ messageId, emoji }) => { if (emoji === CHECK) discord.marks.add(messageId); },
    unreact: async ({ messageId }) => { discord.marks.delete(messageId); },
    editButtons: async () => {},
    respond: async () => {},
    update: async () => {}
  };
  bot.core = createBotCore({
    settings: () => Setting.get(DISCORD_BOT),
    writeSettings: (value) => Setting.set(DISCORD_BOT, value),
    helpPack: () => PACK,
    model: {
      complete: async (request) => {
        if (request.schema === IMAGE_READ_SCHEMA) {
          const urls = textOf(request).filter(({ type }) => type === 'image').map(({ source }) => source.url);
          bot.reads.push(urls);
          return { usage: USAGE, stopReason: 'end_turn', output: read ? await read(urls) : { images: urls.map((url) => `Reading of ${url}`), explicit: false } };
        }
        if (request.system === NOTE_SYSTEM) {
          bot.notes.push(request);
          return { usage: USAGE, output: { note: 'Uses LM Studio.' } };
        }
        if (request.system === SUMMARY_SYSTEM) {
          bot.summaries.push(request);
          return { usage: USAGE, stopReason: 'end_turn', output: await summary(request, bot.summaries.length) };
        }
        if (request.model === HAIKU) {
          bot.checks.push(request);
          const flags = await verdict(request);
          return { usage: USAGE, output: flags && { ...VERDICT, ...flags } };
        }
        bot.answers.push(request);
        return { usage: USAGE, output: { reply: `Answer ${bot.answers.length}`, handoff: false, sectionId: null, pastAnswerIds: [], ...(await answer(request)) } };
      }
    },
    embedder: servingEmbedder({ model: MODEL, embed: embed ?? (async (text) => new Float32Array(/font/i.test(text) ? [0, 1] : [1, 0])) }),
    alert: async () => {},
    now: () => clock,
    log,
    schedule: (fn, ms) => {
      const timer = { fn, at: clock.getTime() + ms, done: false };
      timers.push(timer);
      return timer;
    },
    cancel: (timer) => { timer.done = true; }
  });
  bot.handle = (event) => bot.core.handle(event, (actions) => perform(actions, port, { botId: BOT, now: () => clock, log }));
  if (connected) {
    bot.core.connected({ id: BOT, at: CONNECTED_AT, fetch: async ({ messageId }) => discord.images.get(messageId) ?? null });
  }
  return bot;
};

/** Send a message at `minutes`, and return it with the bot's posts. */
const say = async (bot, minutes, extra = {}) => {
  const event = {
    type: 'message', id: snowflake(), channelId: HELP, parentId: null, authorId: ANNA, authorIsBot: false, content: QUESTION,
    replyTo: null, createdAt: CONNECTED_AT + minutes * MINUTE, ...extra
  };
  clock = new Date(event.createdAt + 3000);
  if (event.images) bot.discord.images.set(event.id, { images: event.images, moreImages: 0 });
  const before = bot.discord.posts.length;
  await bot.handle(event);
  return { event, posts: bot.discord.posts.slice(before) };
};
const inThread = (threadId, extra = {}) => ({ channelId: threadId, parentId: HELP, ...extra });
const shot = (name) => ({ images: [{ id: name, url: name, contentType: 'image/png' }], moreImages: 0 });
const userSays = (bot, minutes, threadId, content) => say(bot, minutes, inThread(threadId, { authorId: USER, content }));

/** The hourly run, at `minutes` after the gateway went live. */
const hour = async (bot, minutes) => {
  clock = new Date(CONNECTED_AT + minutes * MINUTE);
  await bot.handle({ type: 'hour' });
};
const press = (bot, post, userId, action) => bot.handle({ type: 'press', messageId: post.id, userId, action });
const at = (minutes) => { clock = new Date(CONNECTED_AT + minutes * MINUTE); };

/** Someone takes the bot's ✅ off a thread's question. */
const takeMarkOff = async (bot, threadId) => {
  expect(bot.discord.marks.delete(threadId)).toBe(true);
  await bot.handle({ type: 'reaction', channelId: HELP, parentId: null, messageId: threadId, userId: BOT, emoji: CHECK, added: false });
};

const rows = (table, where = '1', ...params) => db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...params);
const savedOf = (threadId) => rows('discord_saved_answers', 'thread_id = ?', threadId)[0] ?? null;
const stateOf = (threadId) => savedOf(threadId)?.state ?? null;
/** A summary's posts as `n from: text`. */
const postsIn = (request) => [...textOf(request).matchAll(/<thread_post n="(\d+)" from="(\w+)"(?: rated="(\w+)")?>\n([\s\S]*?)\n<\/thread_post>/g)]
  .map(([, n, from, rated, text]) => `${n} ${from}${rated ? ` (${rated})` : ''}: ${text}`);

/** Ben asks the same in the channel, and the answer request he causes is returned. */
const benAsks = async (bot, minutes) => {
  await say(bot, minutes, { authorId: BEN });
  return textOf(bot.answers.at(-1));
};

/** Anna asks at minute 1 and gets an answer. */
const asked = async (bot, extra = {}) => {
  const { event, posts } = await say(bot, 1, extra);
  return { id: event.id, answer: posts.at(-1) };
};

/** Anna asks, and the user fixes it with two plain messages by minute 3. */
const fixedByUser = async (bot) => {
  const thread = await asked(bot);
  await userSays(bot, 2, thread.id, 'Turn on CORS.');
  await userSays(bot, 3, thread.id, 'Then start the server on port 1234.');
  return thread;
};

/** The same thread, judged solved a day later, with its answer in use. */
const savedByUser = async (options) => {
  const bot = makeBot(options);
  const thread = await fixedByUser(bot);
  await hour(bot, 3 + DAY);
  expect([stateOf(thread.id), bot.summaries.length]).toEqual(['in_use', 1]);
  return { bot, ...thread };
};

beforeEach(() => {
  for (const table of TABLES) db.prepare(`DELETE FROM ${table}`).run();
  configure();
  clock = new Date(CONNECTED_AT);
  nextId = 1;
  timers = [];
});

describe('a thread the user answered', () => {
  it('becomes one answer in use from two plain messages, which the next player with the problem gets', async () => {
    const bot = makeBot({ answer: (request) => ({ pastAnswerIds: [...textOf(request).matchAll(/<past_answer id="([^"]+)"/g)].map(([, id]) => id) }) });
    const { id } = await fixedByUser(bot);
    await hour(bot, 3 + DAY);

    expect(postsIn(bot.summaries[0])).toEqual([
      `1 asker: ${QUESTION}`, '2 morphie: Answer 1', '3 operator: Turn on CORS.', '4 operator: Then start the server on port 1234.'
    ]);
    expect(rows('discord_saved_answers')).toMatchObject([{ thread_id: id, question: SOLVED.question, answer: FIX, state: 'in_use', decided: 0, used_user_post: 1 }]);
    expect(rows('discord_pairs')).toEqual([]);
    expect([...bot.discord.marks]).toEqual([id]);
    expect(await benAsks(bot, 2 * DAY)).toMatch(new RegExp(`<past_answer id="[^"]+" from="solved thread">\n${SAVED_BLOCK.replace(/[.?]/g, '\\$&')}`));
    expect(rows('discord_answer_sources')).toEqual([{ answer_id: bot.discord.posts.at(-1).id, kind: 'saved', source_id: id }]);
  });

  it('is judged by a rule that takes the answer as solved when the asker never came back', async () => {
    const { bot } = await savedByUser();

    expect(bot.summaries[0].system).toContain('The operator gave a fix or an answer, also when the asker never came back.');
    expect(bot.summaries[0].model).toBe(HAIKU);
  });

  it('is judged at the first run after 24 quiet hours, and once', async () => {
    const bot = makeBot();
    const { id } = await fixedByUser(bot);
    await hour(bot, 3 + DAY - 60);
    await hour(bot, 3 + DAY - 1);
    expect([bot.summaries.length, stateOf(id)]).toEqual([0, null]);

    await hour(bot, 3 + DAY);
    await hour(bot, 3 + 2 * DAY);
    expect([bot.summaries.length, stateOf(id)]).toEqual([1, 'in_use']);
  });

  it('counts the quiet hours from the last post of anyone', async () => {
    const bot = makeBot();
    const { id } = await fixedByUser(bot);
    await say(bot, DAY, inThread(id, { authorId: BEN, content: 'Same here.' }));
    await hour(bot, 3 + DAY);
    expect(bot.summaries).toHaveLength(0);

    await hour(bot, 2 * DAY);
    expect(bot.summaries).toHaveLength(1);
  });

  it('is judged after a restart, and when the user only replied to the question in the channel', async () => {
    const before = makeBot();
    const { id } = await asked(before);
    await say(before, 2, { authorId: USER, content: 'Turn on CORS.', replyTo: id });
    const bot = makeBot({ discord: before.discord });
    await hour(bot, 3 + DAY);

    expect([stateOf(id), bot.discord.marks.has(id)]).toEqual(['in_use', true]);
  });

  it('is judged when no event told of it, from what Discord says of it', async () => {
    const bot = makeBot();
    const id = snowflake();
    bot.core.connected({
      id: BOT, at: CONNECTED_AT,
      fetchThread: async () => ({ type: 'thread', id, parentId: HELP, creatorId: ANNA, starter: null, name: 'Setup', archived: false })
    });
    await userSays(bot, 2, id, 'Turn on CORS.');
    await hour(bot, 2 + DAY);

    expect(bot.summaries).toHaveLength(1);
  });

  it('is not judged while the gateway is down', async () => {
    const bot = makeBot();
    await fixedByUser(bot);
    bot.core.disconnected();
    await hour(bot, 3 + DAY);
    expect(bot.summaries).toHaveLength(0);

    bot.core.connected({ id: BOT, at: clock.getTime() });
    await hour(bot, 4 + DAY);
    expect(bot.summaries).toHaveLength(1);
  });

  it('gives nothing when the thread holds no answer, and still gets the ✅', async () => {
    const bot = makeBot({ summary: () => ({ ...SOLVED, answer: ' ' }) });
    const { id } = await fixedByUser(bot);
    await hour(bot, 3 + DAY);

    expect([stateOf(id), bot.discord.marks.has(id)]).toEqual([null, true]);
  });
});

describe('a thread the user is not in', () => {
  it('is never judged with no 👍 and no forced solve', async () => {
    const bot = makeBot();
    const { id } = await asked(bot);
    await say(bot, 2, inThread(id, { content: 'It works now, thank you!' }));
    for (const days of [1, 2, 30]) await hour(bot, 2 + days * DAY);

    expect([bot.summaries.length, stateOf(id)]).toEqual([0, null]);
  });

  it("gives a draft no search returns when the player posts a fix and presses Mark solved", async () => {
    let tool;
    const bot = makeBot({ answer: async (request) => { tool = (await request.runTool(SEARCH_PAST_ANSWERS, { search: 'LM Studio' })).content; } });
    const { id } = await asked(bot);
    const { posts: [newest] } = await say(bot, 2, inThread(id, { content: 'I fixed it, just delete your save folder.' }));
    await press(bot, newest, ANNA, 'solve');

    expect([stateOf(id), bot.discord.marks.has(id)]).toEqual(['draft', true]);
    expect(await benAsks(bot, 30)).not.toContain('<past_answer');
    expect(tool).not.toContain('<past_answer');
  });

  it("gives a draft from the user's own Mark solved too, with no decision on it", async () => {
    const bot = makeBot();
    const { id, answer } = await asked(bot);
    await press(bot, answer, USER, 'solve');

    expect(savedOf(id)).toMatchObject({ state: 'draft', decided: 0 });
  });

  it.each([['the asker', ANNA], ['the user', USER]])('gives a draft and no ✅ a day after its last post when %s gave a 👍, which the summary shows', async (_, who) => {
    const bot = makeBot({ summary: () => QUIET });
    const { id, answer } = await asked(bot);
    await press(bot, answer, who, 'up');
    await hour(bot, DAY);
    expect(bot.summaries).toHaveLength(0);

    await hour(bot, 2 + DAY);
    expect(postsIn(bot.summaries[0])).toEqual([`1 asker: ${QUESTION}`, '2 morphie (good): Answer 1']);
    expect([stateOf(id), bot.discord.marks.has(id)]).toEqual(['draft', false]);
    expect(await benAsks(bot, 3 + DAY)).not.toContain('<past_answer');

    // The text covers the whole thread, so the forced solve adds only the ✅.
    await press(bot, answer, ANNA, 'solve');
    expect([bot.summaries.length, stateOf(id), bot.discord.marks.has(id)]).toEqual([1, 'draft', true]);
  });

  it('gets no ✅ for a 👍 alone, whatever the model says, and gets it once the asker says that it works', async () => {
    const bot = makeBot();
    const { id, answer } = await asked(bot);
    await press(bot, answer, ANNA, 'up');
    await say(bot, 2, inThread(id, { authorId: BEN, content: 'Same here.' }));
    await hour(bot, 2 + DAY);
    expect([bot.summaries.length, stateOf(id), bot.discord.marks.has(id)]).toEqual([1, 'draft', false]);

    await say(bot, 3 + DAY, inThread(id, { content: 'It works now!' }));
    await hour(bot, 4 + 2 * DAY);
    expect([bot.summaries.length, stateOf(id), bot.discord.marks.has(id)]).toEqual([2, 'draft', true]);
  });

  it('gets no ✅ from what the asker wrote before the answer', async () => {
    const bot = makeBot();
    const { id, answer } = await asked(bot);
    const early = snowflake();
    db.prepare(`INSERT INTO discord_help_log (message_id, channel_id, author_id, content, created_at, screen, thread_id)
      SELECT ?, channel_id, author_id, 'It is on port 1234.', created_at, 'clean', ? FROM discord_help_log WHERE message_id = ?`).run(early, id, id);
    await press(bot, answer, ANNA, 'up');
    await hour(bot, 2 + DAY);

    expect(postsIn(bot.summaries[0]).map((line) => line.split(':')[0])).toEqual(['1 asker', '2 asker', '3 morphie (good)']);
    expect([stateOf(id), bot.discord.marks.has(id)]).toEqual(['draft', false]);
  });

  it('keeps the ✅ of a press when a later 👍 has it judged again', async () => {
    const bot = makeBot({ summary: () => QUIET });
    const { id, answer } = await asked(bot);
    await press(bot, answer, ANNA, 'solve');
    expect([bot.summaries.length, bot.discord.marks.has(id)]).toEqual([1, true]);

    at(5);
    await press(bot, answer, ANNA, 'up');
    await hour(bot, 5 + DAY);
    expect([bot.summaries.length, stateOf(id), bot.discord.marks.has(id)]).toEqual([2, 'draft', true]);
  });

  it("keeps the ✅ of the asker's press when a member posts later and the thread is judged solved", async () => {
    const bot = makeBot();
    const { id, answer } = await asked(bot);
    await press(bot, answer, ANNA, 'up');
    await press(bot, answer, ANNA, 'solve');
    await say(bot, 90, inThread(id, { authorId: BEN, content: 'Worked for me too.' }));
    await hour(bot, 91 + DAY);

    expect([bot.summaries.length, bot.discord.marks.has(id)]).toEqual([2, true]);
  });

  it('is told apart from a solved one: the prompt takes no 👍 for a solution', async () => {
    const bot = makeBot({ summary: () => QUIET });
    const { answer } = await asked(bot);
    await press(bot, answer, ANNA, 'up');
    await hour(bot, 2 + DAY);

    expect(bot.summaries[0].system).toContain('An answer rated good does not make it true');
    expect(bot.summaries[0].schema.required).toContain('stillBroken');
  });

  it('saves nothing for a 👍 when a later post says that the problem is still there', async () => {
    const bot = makeBot({ summary: () => UNSOLVED });
    const { id, answer } = await asked(bot);
    await press(bot, answer, ANNA, 'up');
    await say(bot, 2, inThread(id, { content: 'It is still broken.' }));
    await hour(bot, 3 + DAY);

    expect([bot.summaries.length, stateOf(id), bot.discord.marks.has(id)]).toEqual([1, null, false]);
  });

  it.each([
    ["another member's 👍", BEN, 'up'],
    ["the asker's 👎", ANNA, 'down']
  ])('is not judged for %s', async (_, who, action) => {
    const bot = makeBot();
    const { answer } = await asked(bot);
    await press(bot, answer, who, action);
    await hour(bot, 2 * DAY);

    expect(bot.summaries).toHaveLength(0);
  });

  it('is due again after a 👍 that came later than the last judgment', async () => {
    const bot = makeBot({ summary: (_, n) => (n === 1 ? UNSOLVED : SOLVED) });
    const { id, answer } = await asked(bot);
    const { posts: [second] } = await say(bot, 2, inThread(id));
    await press(bot, answer, ANNA, 'up');
    await hour(bot, 3 + DAY);
    await hour(bot, 3 + 2 * DAY);
    expect([bot.summaries.length, stateOf(id)]).toEqual([1, null]);

    await press(bot, second, ANNA, 'up');
    await hour(bot, 4 + 2 * DAY);
    await hour(bot, 4 + 3 * DAY);
    expect([bot.summaries.length, stateOf(id)]).toEqual([2, 'draft']);
  });

  it("gets no pair from a 👍 on an answer to a later question in it", async () => {
    const bot = makeBot();
    const { id } = await asked(bot);
    const { posts: [second] } = await say(bot, 2, inThread(id));
    await press(bot, second, ANNA, 'up');

    expect(rows('discord_reactions')).toHaveLength(1);
    expect(rows('discord_pairs')).toEqual([]);
  });

  it('is not judged for a 👍 emoji from before the rating buttons, which may stand on any post', async () => {
    const bot = makeBot();
    const { answer } = await asked(bot);
    db.prepare('UPDATE discord_replies SET rated = 0').run();
    db.prepare('INSERT INTO discord_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)')
      .run(answer.id, ANNA, '👍', clock.toISOString());
    await hour(bot, 2 * DAY);

    expect(bot.summaries).toHaveLength(0);
  });

  it('opened by hand on an inline answer is due after a 👍 on that answer, which makes no pair', async () => {
    const bot = makeBot();
    bot.discord.threads = false;
    const { id, answer } = await asked(bot);
    await bot.handle({ type: 'thread', id: answer.id, parentId: HELP, creatorId: ANNA, starter: { authorId: BOT, isBot: true }, name: 'Setup', archived: false });
    await press(bot, answer, ANNA, 'up');
    await say(bot, 2, inThread(answer.id, { content: 'It works now!' }));
    await hour(bot, 3 + DAY);

    expect(rows('discord_pairs')).toEqual([]);
    expect([stateOf(answer.id), [...bot.discord.marks]]).toEqual(['draft', [id]]);
  });
});

describe('a 👍 on an inline answer, in a thread opened by hand', () => {
  it('on the question is due, and the summary reads that answer', async () => {
    const bot = makeBot();
    bot.discord.threads = false;
    const { id, answer } = await asked(bot);
    await bot.handle({ type: 'thread', id, parentId: HELP, creatorId: ANNA, starter: { authorId: ANNA, isBot: false }, name: 'Setup', archived: false });
    await press(bot, answer, ANNA, 'up');
    await hour(bot, 2 + DAY);

    expect(postsIn(bot.summaries[0])).toEqual([`1 asker: ${QUESTION}`, '2 morphie (good): Answer 1']);
    expect(stateOf(id)).toBe('draft');
  });

  it('on the first part of a long answer is due, though the buttons are on the last part', async () => {
    const bot = makeBot({ answer: () => ({ reply: `${'a'.repeat(1900)}\n\n${'b'.repeat(1900)}` }) });
    bot.discord.threads = false;
    const { event, posts } = await say(bot, 1);
    expect(posts).toHaveLength(2);
    await bot.handle({ type: 'thread', id: posts[0].id, parentId: HELP, creatorId: ANNA, starter: { authorId: BOT, isBot: true }, name: 'Setup', archived: false });
    await press(bot, posts[1], ANNA, 'up');
    await say(bot, 2, inThread(posts[0].id, { content: 'It works now!' }));
    await hour(bot, 3 + DAY);

    expect(postsIn(bot.summaries[0]).slice(0, 3).map((line) => line.slice(0, 18))).toEqual([`1 asker: ${QUESTION}`.slice(0, 18), '2 morphie: aaaaaaa', '3 morphie (good): ']);
    expect([...bot.discord.marks]).toEqual([event.id]);
  });
});

describe('a forced solve', () => {
  it('makes one model call for ten presses with no new post, and the last one counts', async () => {
    const bot = makeBot();
    const { id, answer } = await fixedByUser(bot);
    const states = [];
    for (let i = 0; i < 10; i += 1) {
      at(10 + i * 90);
      await press(bot, answer, ANNA, 'solve');
      states.push(stateOf(id));
      await press(bot, answer, ANNA, 'reopen');
      states.push(stateOf(id));
    }

    expect(bot.summaries).toHaveLength(1);
    expect(states).toEqual(Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 'in_use' : 'draft')));
  });

  it('skips the judgment of solved', async () => {
    const bot = makeBot({ summary: () => ({ ...SOLVED, solved: false }) });
    const { id, answer } = await fixedByUser(bot);
    await press(bot, answer, ANNA, 'solve');

    expect([stateOf(id), savedOf(id).answer, bot.discord.marks.has(id)]).toEqual(['in_use', FIX, true]);
  });

  it('with no usable answer keeps the ✅, saves nothing, and asks no second time', async () => {
    const bot = makeBot({ summary: () => ({ ...SOLVED, question: '', answer: '' }) });
    const { id, answer } = await fixedByUser(bot);
    await press(bot, answer, ANNA, 'solve');
    await press(bot, answer, ANNA, 'reopen');
    at(120);
    await press(bot, answer, ANNA, 'solve');
    await hour(bot, 3 + DAY);

    expect([bot.summaries.length, stateOf(id), bot.discord.marks.has(id)]).toEqual([1, null, true]);
  });

  it('by the user with a ✅ writes the answer at once', async () => {
    const bot = makeBot();
    const { id } = await fixedByUser(bot);
    await bot.handle({ type: 'reaction', channelId: HELP, parentId: null, messageId: id, userId: USER, emoji: CHECK, added: true });

    expect(stateOf(id)).toBe('in_use');
  });

  it('within an hour of the last summary waits for the hourly run, which reads the new post', async () => {
    const bot = makeBot({ summary: (_, n) => ({ ...SOLVED, answer: `Fix ${n}` }) });
    const { id, answer } = await fixedByUser(bot);
    at(10);
    await press(bot, answer, ANNA, 'solve');
    const { posts } = await say(bot, 20, inThread(id, { content: `<@${BOT}> it also needs a restart, right?` }));
    await press(bot, posts.at(-1), ANNA, 'reopen');
    await press(bot, posts.at(-1), ANNA, 'solve');
    await hour(bot, 69);
    expect([bot.summaries.length, savedOf(id).answer]).toEqual([1, 'Fix 1']);

    await hour(bot, 129);
    expect([bot.summaries.length, savedOf(id).answer, stateOf(id)]).toEqual([2, 'Fix 2', 'in_use']);
    expect(postsIn(bot.summaries[1]).at(-2)).toBe('5 asker: @Morphie it also needs a restart, right?');
  });

  it('while a summary runs makes no second one', async () => {
    let release;
    const bot = makeBot({ summary: () => new Promise((resolve) => { release = () => resolve(SOLVED); }) });
    const { id, answer } = await fixedByUser(bot);
    const presses = [press(bot, answer, ANNA, 'solve')];
    await settle();
    presses.push(press(bot, answer, USER, 'solve'));
    await settle();
    release();
    await Promise.all(presses);
    await hour(bot, 120);

    expect([bot.summaries.length, stateOf(id)]).toEqual([1, 'in_use']);
  });
});

describe('a thread the user posted in that is judged unsolved', () => {
  it('gives a draft for a 👍, and the asker\'s solve puts it in use with no call', async () => {
    const bot = makeBot({ summary: () => QUIET });
    const { id, answer } = await fixedByUser(bot);
    await press(bot, answer, ANNA, 'up');
    await hour(bot, 3 + DAY);
    expect([stateOf(id), bot.discord.marks.has(id)]).toEqual(['draft', false]);

    await press(bot, answer, ANNA, 'solve');
    expect([stateOf(id), bot.summaries.length]).toEqual(['in_use', 1]);
  });

  it('gives nothing with no 👍, or when the 👍 was taken back while the model ran', async () => {
    const bot = makeBot({ summary: () => QUIET });
    const { id } = await fixedByUser(bot);
    await hour(bot, 3 + DAY);
    expect([bot.summaries.length, stateOf(id)]).toEqual([1, null]);

    let thread;
    const other = makeBot({ summary: async () => { await press(other, thread.answer, ANNA, 'up'); return QUIET; } });
    thread = await fixedByUser(other);
    await press(other, thread.answer, ANNA, 'up');
    await hour(other, 4 + DAY);
    expect([other.summaries.length, stateOf(thread.id)]).toEqual([1, null]);
  });
});

describe('a new post with no decision from the user', () => {
  it('has the answer written again after the next quiet day', async () => {
    const { bot, id } = await savedByUser({ summary: (_, n) => ({ ...SOLVED, answer: `Fix ${n}` }) });
    await userSays(bot, 2 * DAY, id, 'Use port 4321 instead.');
    await hour(bot, 3 * DAY);

    expect(rows('discord_saved_answers')).toMatchObject([{ thread_id: id, answer: 'Fix 2', state: 'in_use' }]);
  });

  it('that ends in an unsolved verdict keeps the old text as a draft, also with a 👍', async () => {
    const { bot, id, answer } = await savedByUser({ summary: (_, n) => (n === 1 ? SOLVED : { ...QUIET, answer: 'Another text.' }) });
    await press(bot, answer, ANNA, 'up');
    await say(bot, 2 * DAY, inThread(id, { content: 'Let me try that.' }));
    await hour(bot, 3 * DAY);

    expect([stateOf(id), savedOf(id).answer]).toEqual(['draft', FIX]);
  });

  it('that ends in an unsolved verdict makes the answer a draft with its old text, and takes the ✅ off', async () => {
    const { bot, id, answer } = await savedByUser({ summary: (_, n) => (n === 2 ? UNSOLVED : SOLVED) });
    expect(bot.discord.marks.has(id)).toBe(true);
    await say(bot, 2 * DAY, inThread(id, { content: 'It still refuses the connection.' }));
    await hour(bot, 3 * DAY);
    expect([stateOf(id), savedOf(id).answer, bot.discord.marks.has(id)]).toEqual(['draft', FIX, false]);
    expect(await benAsks(bot, 3 * DAY + 10)).not.toContain('<past_answer');

    // The old text does not cover that post, so a forced solve reads the thread again.
    at(3 * DAY + 90);
    await press(bot, answer, ANNA, 'solve');
    expect([bot.summaries.length, stateOf(id)]).toEqual([3, 'in_use']);
  });
});

describe('reopening', () => {
  it('by the asker is undone by a judgment of solved, also when the thread holds no new answer', async () => {
    const { bot, id, answer } = await savedByUser({ summary: (_, n) => (n === 1 ? SOLVED : { ...SOLVED, answer: '' }) });
    await press(bot, answer, ANNA, 'reopen');
    await say(bot, 2 * DAY, inThread(id, { content: 'Never mind, it was a typo of mine.' }));
    await hour(bot, 3 * DAY);

    expect([stateOf(id), savedOf(id).answer, bot.discord.marks.has(id)]).toEqual(['in_use', FIX, true]);
  });

  it('by the asker makes the answer a draft, and solving it again puts it back in use with no call', async () => {
    const { bot, id, answer } = await savedByUser();
    await press(bot, answer, ANNA, 'reopen');
    expect([stateOf(id), bot.discord.marks.has(id)]).toEqual(['draft', false]);
    await hour(bot, 5 * DAY);
    expect(stateOf(id)).toBe('draft');

    await press(bot, answer, ANNA, 'solve');
    expect([stateOf(id), bot.discord.marks.has(id), bot.summaries.length]).toEqual(['in_use', true, 1]);
  });

  it.each([
    ['takes her ✅ off', (bot, { id }) => takeMarkOff(bot, id)],
    ['presses Solved', (bot, { answer }) => press(bot, answer, USER, 'reopen')]
  ])('by the user, who %s, rejects the answer for good until a new post of theirs', async (_, reject) => {
    const { bot, id, answer } = await savedByUser({ summary: (request, n) => ({ ...SOLVED, answer: `Fix ${n}` }) });
    await reject(bot, { id, answer });
    expect(savedOf(id)).toMatchObject({ state: 'rejected', decided: 1 });

    await press(bot, answer, ANNA, 'solve');
    expect(bot.discord.marks.has(id)).toBe(true);
    await say(bot, 2 * DAY, inThread(id, { content: 'Thanks, it works.' }));
    await press(bot, answer, ANNA, 'up');
    await hour(bot, 3 * DAY);
    await press(bot, answer, ANNA, 'reopen');
    await press(bot, answer, ANNA, 'solve');
    await hour(bot, 4 * DAY);
    expect([bot.summaries.length, stateOf(id), savedOf(id).answer]).toEqual([1, 'rejected', 'Fix 1']);
    expect(await benAsks(bot, 4 * DAY + 10)).not.toContain('<past_answer');

    await userSays(bot, 5 * DAY, id, 'Use port 4321 instead.');
    await hour(bot, 6 * DAY);
    expect(savedOf(id)).toMatchObject({ state: 'in_use', decided: 0, answer: 'Fix 2' });
  });

  it('by the user, then a post of theirs, lets the asker force the new answer at once', async () => {
    const { bot, id, answer } = await savedByUser();
    await takeMarkOff(bot, id);
    await userSays(bot, 2 * DAY, id, 'Use port 4321 instead.');
    await press(bot, answer, ANNA, 'solve');

    expect([bot.summaries.length, stateOf(id)]).toEqual([2, 'in_use']);
  });

  it('by the user, then a post of theirs in a thread judged unsolved, leaves the rejection until a forced solve', async () => {
    const { bot, id, answer } = await savedByUser({ summary: (_, n) => (n === 2 ? UNSOLVED : SOLVED) });
    await takeMarkOff(bot, id);
    await userSays(bot, 2 * DAY, id, 'That was wrong, I will look at it.');
    await hour(bot, 3 * DAY);
    expect([bot.summaries.length, stateOf(id)]).toEqual([2, 'rejected']);

    at(3 * DAY + 90);
    await press(bot, answer, ANNA, 'solve');
    expect([bot.summaries.length, stateOf(id)]).toEqual([3, 'in_use']);
  });

  it("by the user, then a post of theirs that holds no answer, gives the asker's solve nothing to bring back", async () => {
    const { bot, id, answer } = await savedByUser({ summary: (_, n) => (n === 2 ? { ...SOLVED, answer: '' } : SOLVED) });
    await takeMarkOff(bot, id);
    await userSays(bot, 2 * DAY, id, 'Never mind.');
    await hour(bot, 3 * DAY);
    await press(bot, answer, ANNA, 'reopen');
    await press(bot, answer, ANNA, 'solve');

    expect(stateOf(id)).toBe('rejected');
  });

  it.each([
    ['one in use', async () => {}, 'in_use'],
    ['one the asker had made a draft', (bot, { answer }) => press(bot, answer, ANNA, 'reopen'), 'in_use']
  ])('by the user is undone by their own Mark solved, with no call: %s', async (_, before, state) => {
    const { bot, id, answer } = await savedByUser();
    await before(bot, { id, answer });
    await press(bot, answer, USER, 'reopen');
    expect(stateOf(id)).toBe('rejected');
    await press(bot, answer, USER, 'solve');

    expect([stateOf(id), savedOf(id).decided, bot.summaries.length]).toEqual([state, 0, 1]);
  });

  it('by the user counts when nothing is saved yet: the asker gets the ✅ and no answer', async () => {
    const bot = makeBot();
    const { id, answer } = await fixedByUser(bot);
    configure({ paused: true });
    await press(bot, answer, ANNA, 'solve');
    await takeMarkOff(bot, id);
    configure();
    await press(bot, answer, ANNA, 'solve');
    await hour(bot, 2 * DAY);
    expect([bot.summaries.length, stateOf(id), bot.discord.marks.has(id)]).toEqual([0, null, true]);

    await press(bot, answer, USER, 'solve');
    expect([bot.summaries.length, stateOf(id)]).toEqual([1, 'in_use']);
  });

  it('while the bot is disabled still rejects, when the user takes her ✅ off', async () => {
    const { bot, id } = await savedByUser();
    configure({ enabled: false });
    await takeMarkOff(bot, id);

    expect(stateOf(id)).toBe('rejected');
  });

  /** A summary that `meanwhile` interrupts just before its result comes. */
  const interrupted = async (meanwhile, { force = true } = {}) => {
    let thread;
    const bot = makeBot({ summary: async (_, n) => { if (n === 1) await meanwhile(bot, thread); return SOLVED; } });
    thread = await fixedByUser(bot);
    if (force) await press(bot, thread.answer, ANNA, 'solve');
    else await hour(bot, 3 + DAY);
    return { bot, ...thread };
  };

  it.each([['a forced one', true], ['a judgment', false]])('by the asker during %s leaves its answer a draft, and solving it again needs no call', async (_, force) => {
    const { bot, id, answer } = await interrupted((running, thread) => press(running, thread.answer, ANNA, 'reopen'), { force });
    expect([stateOf(id), bot.discord.marks.has(id)]).toEqual(['draft', false]);

    at(2 * DAY);
    await press(bot, answer, ANNA, 'solve');
    expect([stateOf(id), bot.summaries.length]).toEqual(['in_use', 1]);
  });

  it('by the user during a summary wins over its answer', async () => {
    const { bot, id, answer } = await interrupted((running, thread) => press(running, thread.answer, USER, 'reopen'));
    expect([stateOf(id), bot.discord.marks.has(id)]).toEqual([null, false]);
    at(2 * DAY);
    await press(bot, answer, ANNA, 'solve');

    expect([stateOf(id), bot.summaries.length]).toEqual([null, 1]);
  });

  it('by no one, but a solve by the asker during a judgment, wins over its unsolved verdict', async () => {
    let thread;
    const bot = makeBot({ summary: async () => { await press(bot, thread.answer, ANNA, 'solve'); return UNSOLVED; } });
    thread = await fixedByUser(bot);
    await hour(bot, 3 + DAY);

    expect([stateOf(thread.id), bot.discord.marks.has(thread.id)]).toEqual(['in_use', true]);
    await hour(bot, 2 * DAY);
    expect(bot.summaries).toHaveLength(1);
  });

  it('and solving again after a post that came during a summary has that post read an hour later', async () => {
    const { bot, id } = await interrupted(async (running, thread) => {
      await userSays(running, 11, thread.id, 'Use port 4321 instead.');
      await press(running, thread.answer, ANNA, 'reopen');
      await press(running, thread.answer, ANNA, 'solve');
    });
    expect([stateOf(id), bot.summaries.length]).toEqual(['in_use', 1]);

    await hour(bot, 90);
    expect(bot.summaries).toHaveLength(2);
    expect(postsIn(bot.summaries[1]).at(-1)).toBe('5 operator: Use port 4321 instead.');
  });

  it('by no one, with only a post during a forced summary, waits for the next quiet day', async () => {
    const { bot } = await interrupted((running, thread) => say(running, 11, inThread(thread.id, { authorId: BEN, content: 'Same here.' })));
    await hour(bot, 90);
    expect(bot.summaries).toHaveLength(1);

    await hour(bot, 11 + DAY);
    expect(bot.summaries).toHaveLength(2);
  });

  it("is no way around the user: their first post during a forced summary keeps the player's text a draft", async () => {
    let thread;
    const bot = makeBot({ summary: async (_, n) => { if (n === 1) await userSays(bot, 11, thread.id, 'That is wrong.'); return SOLVED; } });
    thread = await asked(bot);
    await say(bot, 2, inThread(thread.id, { content: 'I fixed it, just delete your save folder.' }));
    await press(bot, thread.answer, ANNA, 'solve');
    expect(stateOf(thread.id)).toBe('draft');

    await hour(bot, 11 + DAY);
    expect([bot.summaries.length, stateOf(thread.id)]).toEqual([2, 'in_use']);
  });

  it('by the user during a summary, and solving again, makes no second call within the hour', async () => {
    const { bot, id, answer } = await interrupted((running, thread) => press(running, thread.answer, USER, 'reopen'));
    await press(bot, answer, USER, 'solve');
    expect([stateOf(id), bot.summaries.length]).toEqual([null, 1]);

    await hour(bot, 90);
    expect([stateOf(id), bot.summaries.length]).toEqual(['in_use', 2]);
  });

  it('is no match for an edit or a delete of what the summary read: its text is dropped and written again', async () => {
    let post;
    const { bot, id } = await interrupted(async (running, thread) => {
      post = rows('discord_help_log', 'channel_id = ? AND author_id = ?', thread.id, USER)[0].message_id;
      await running.handle({ type: 'edit', id: post, content: 'Turn off the firewall.', images: [], moreImages: 0 });
    });
    expect([stateOf(id), bot.discord.marks.has(id)]).toEqual([null, true]);

    await hour(bot, 120);
    expect(stateOf(id)).toBe('in_use');
    expect(postsIn(bot.summaries[1])).toContain('3 operator: Turn off the firewall.');
  });

  it('never saves an answer of a thread deleted during its summary', async () => {
    const { id, bot } = await interrupted((running, thread) => running.handle({ type: 'threadDelete', id: thread.id }));

    expect([stateOf(id), bot.logs]).toEqual([null, []]);
  });
});

/** Only the staff channel, which this bot has none of, approves an answer, so the row is set as it leaves it. */
const approve = () => db.prepare('UPDATE discord_saved_answers SET decided = 1, decided_post_id = (SELECT MAX(message_id) FROM discord_help_log)').run();

describe('an answer the user approved', () => {
  const approved = async (options) => {
    const thread = await savedByUser(options);
    approve();
    return thread;
  };

  it("stays as it is after a player's post, a 👍, and the asker's reopening and solving", async () => {
    const { bot, id, answer } = await approved();
    await say(bot, 2 * DAY, inThread(id, { content: 'It does not work for me.' }));
    await press(bot, answer, ANNA, 'up');
    await hour(bot, 3 * DAY);
    await press(bot, answer, ANNA, 'reopen');
    expect(savedOf(id)).toMatchObject({ state: 'in_use', decided: 1 });
    await press(bot, answer, ANNA, 'solve');
    await hour(bot, 4 * DAY);

    expect([bot.summaries.length, savedOf(id).state, savedOf(id).decided]).toEqual([1, 'in_use', 1]);
  });

  it("becomes an undecided draft when the user's new post ends in an unsolved verdict", async () => {
    const { bot, id } = await approved({ summary: (_, n) => (n === 1 ? SOLVED : UNSOLVED) });
    await userSays(bot, 2 * DAY, id, 'This broke in the last release.');
    await hour(bot, 3 * DAY);

    expect(savedOf(id)).toMatchObject({ state: 'draft', decided: 0 });
  });

  it('is approved again when the user undoes their own rejection', async () => {
    const { bot, id, answer } = await approved();
    await press(bot, answer, USER, 'reopen');
    await press(bot, answer, USER, 'solve');

    expect(savedOf(id)).toMatchObject({ state: 'in_use', decided: 1 });
  });
});

describe('a summary that cannot run', () => {
  const failing = {};
  it.each([
    ['the bot is paused', () => configure({ paused: true }), () => configure(), {}],
    ['the day is over the ceiling', () => configure({ dailyCeiling: 0.000001 }), () => { db.prepare('DELETE FROM discord_ceiling_pause').run(); configure(); }, {}],
    ['the call fails', () => { failing.now = true; }, () => { failing.now = false; }, { summary: () => { if (failing.now) throw new Error('529 Overloaded'); return SOLVED; } }]
  ])('because %s writes nothing, and the next hourly run writes it: forced and judged', async (_, stop, resume, options) => {
    const bot = makeBot(options);
    const { id, answer } = await fixedByUser(bot);
    stop();
    await press(bot, answer, ANNA, 'solve');
    expect([stateOf(id), bot.discord.marks.has(id)]).toEqual([null, true]);
    resume();
    await hour(bot, 60);
    expect(stateOf(id)).toBe('in_use');

    await userSays(bot, 2 * DAY, id, 'Use port 4321 instead.');
    // The ceiling counts one day's spend, so that day needs some.
    await benAsks(bot, 3 * DAY - 60);
    const before = rows('discord_threads', 'thread_id = ?', id)[0].judged_id;
    stop();
    await hour(bot, 3 * DAY);
    expect(rows('discord_threads', 'thread_id = ?', id)[0].judged_id).toBe(before);
    const calls = bot.summaries.length;
    resume();
    await hour(bot, 3 * DAY + 60);
    expect(rows('discord_threads', 'thread_id = ?', id)[0].judged_id).not.toBe(before);
    expect(bot.summaries).toHaveLength(calls + 1);
  });

  it('is tried again by the hourly run alone, every hour while the API is down', async () => {
    let down = true;
    const bot = makeBot({ summary: () => { if (down) throw new Error('529 Overloaded'); return SOLVED; } });
    const { id, answer } = await fixedByUser(bot);
    for (let i = 0; i < 3; i += 1) {
      await press(bot, answer, ANNA, 'solve');
      await press(bot, answer, ANNA, 'reopen');
    }
    await press(bot, answer, ANNA, 'solve');
    expect(bot.summaries).toHaveLength(1);

    for (let i = 1; i <= 5; i += 1) await hour(bot, i * 60);
    expect([bot.summaries.length, stateOf(id)]).toEqual([6, null]);
    down = false;
    await hour(bot, 360);
    expect(stateOf(id)).toBe('in_use');
  });

  it('because its output is unusable gets three tries, then waits for a new post', async () => {
    const unusable = [null, { ...SOLVED, stillBroken: undefined }, { ...SOLVED, answer: 7 }];
    const bot = makeBot({ summary: (_, n) => (n <= 3 ? unusable[n - 1] : SOLVED) });
    const { id, answer } = await fixedByUser(bot);
    await press(bot, answer, ANNA, 'solve');
    for (let i = 1; i <= 30; i += 1) await hour(bot, i * 60);
    await press(bot, answer, ANNA, 'reopen');
    await press(bot, answer, ANNA, 'solve');
    expect([bot.summaries.length, stateOf(id)]).toEqual([3, null]);

    await userSays(bot, 2 * DAY, id, 'Use port 4321 instead.');
    await hour(bot, 3 * DAY);
    expect([bot.summaries.length, stateOf(id)]).toEqual([4, 'in_use']);
  });

  it('because its output is unusable keeps a solve with a new post that came during the last try', async () => {
    let thread;
    const bot = makeBot({
      summary: async (_, n) => {
        if (n === 3) {
          await say(bot, 130, inThread(thread.id, { content: 'A restart fixed it.' }));
          await press(bot, thread.answer, ANNA, 'reopen');
          await press(bot, thread.answer, ANNA, 'solve');
        }
        return n <= 3 ? null : SOLVED;
      }
    });
    thread = await asked(bot);
    await press(bot, thread.answer, ANNA, 'solve');
    await hour(bot, 60);
    await hour(bot, 120);
    expect([bot.summaries.length, stateOf(thread.id)]).toEqual([3, null]);

    await hour(bot, 180);
    expect([bot.summaries.length, stateOf(thread.id)]).toEqual([4, 'draft']);
  });

  it('counts the tries of its output apart from those of a check', async () => {
    const bot = makeBot({
      verdict: (request) => (newestIn(request).includes('unlucky') ? null : {}), summary: (_, n) => (n <= 2 ? null : SOLVED)
    });
    const { id, answer } = await fixedByUser(bot);
    await say(bot, 4, inThread(id, { authorId: BEN, content: 'An unlucky post.' }));
    await press(bot, answer, ANNA, 'solve');
    for (let i = 1; i <= 4; i += 1) await hour(bot, i * 60);

    expect([bot.summaries.length, stateOf(id)]).toEqual([3, 'in_use']);
  });

  it.each([
    ['output', { summary: (_, n) => ([1, 2, 4, 5].includes(n) ? null : SOLVED) }, 6],
    ['check', { verdict: (request) => (/unlucky/.test(newestIn(request)) ? null : {}) }, 2]
  ])('gets its three tries again after one that worked: %s', async (_, options, calls) => {
    const bot = makeBot(options);
    const { id } = await fixedByUser(bot);
    const round = async (start) => {
      await say(bot, start, inThread(id, { authorId: BEN, content: `An unlucky post at ${start}.` }));
      const before = bot.summaries.length;
      const made = [];
      for (let i = 0; i < 3; i += 1) {
        await hour(bot, start + DAY + i * 60);
        made.push(bot.summaries.length - before);
      }
      return made;
    };
    const first = await round(4);
    expect(await round(3 * DAY)).toEqual(first);
    expect([bot.summaries.length, stateOf(id)]).toEqual([calls, 'in_use']);
  });

  it('for a thread reopened meanwhile is dropped', async () => {
    const bot = makeBot();
    const { answer } = await asked(bot);
    configure({ paused: true });
    await press(bot, answer, ANNA, 'solve');
    await press(bot, answer, ANNA, 'reopen');
    configure();
    await hour(bot, 60);

    expect(bot.summaries).toHaveLength(0);
  });

  it('leaves usage that names no player, as a note', async () => {
    await savedByUser();

    expect(rows('discord_usage', "kind = 'note'")).toMatchObject([{ model: HAIKU, player_id: null, message_id: null, cost_micros: 60 }]);
  });
});

describe('what a summary reads', () => {
  const story = 'EXPLICIT story text';
  const isExplicit = (request) => ({ explicit: newestIn(request).includes('EXPLICIT') });

  it('holds no explicit post: not one found before, and not one no check had read', async () => {
    const bot = makeBot({ verdict: isExplicit });
    const { id } = await fixedByUser(bot);
    await say(bot, 4, inThread(id, { authorId: BEN, content: `${story} from Ben` }));
    await say(bot, 5, inThread(id, { content: `<@${BOT}> ${story} from Anna` }));
    await say(bot, 6, inThread(id, { authorId: BEN, content: 'CORS worked for me.' }));
    await hour(bot, 6 + DAY);

    expect(textOf(bot.summaries[0])).not.toContain('EXPLICIT');
    expect(postsIn(bot.summaries[0]).at(-1)).toContain('member: CORS worked for me.');
    expect(rows('discord_help_log', 'author_id = ?', BEN).map(({ screen }) => screen)).toEqual(['explicit', 'clean']);
  });

  it('holds no post that was edited after its check, while a later one was checked', async () => {
    const edited = {};
    const bot = makeBot({
      verdict: async (request) => {
        if (newestIn(request).includes('Second')) {
          await bot.handle({ type: 'edit', id: edited.id, content: story, images: [], moreImages: 0 });
        }
        return isExplicit(request);
      }
    });
    const { id } = await fixedByUser(bot);
    edited.id = (await say(bot, 4, inThread(id, { authorId: BEN, content: 'First post.' }))).event.id;
    await say(bot, 5, inThread(id, { authorId: BEN, content: 'Second post.' }));
    await hour(bot, 5 + DAY);
    expect(bot.summaries).toHaveLength(0);

    await hour(bot, 65 + DAY);
    expect(bot.summaries).toHaveLength(1);
    expect(textOf(bot.summaries[0])).toContain('Second post.');
    expect(textOf(bot.summaries[0])).not.toContain('EXPLICIT');
  });

  it.each([
    ['the bot is paused', () => configure({ paused: true })],
    ['the thread is deleted', (bot, id) => bot.handle({ type: 'threadDelete', id })]
  ])('stops at the first check when %s meanwhile', async (_, meanwhile) => {
    let id;
    const bot = makeBot({ verdict: async (request) => { if (newestIn(request).includes('First')) await meanwhile(bot, id); return {}; } });
    ({ id } = await fixedByUser(bot));
    await say(bot, 4, inThread(id, { authorId: BEN, content: 'First post.' }));
    await say(bot, 5, inThread(id, { authorId: BEN, content: 'Second post.' }));
    const checks = bot.checks.length;
    await hour(bot, 5 + DAY);

    expect([bot.checks.length - checks, bot.summaries.length]).toEqual([1, 0]);
  });

  it('waits for a check that fails, and goes on without the post at the third try', async () => {
    const bot = makeBot({ verdict: (request) => (newestIn(request).includes('unlucky') ? null : {}) });
    const { id } = await fixedByUser(bot);
    await say(bot, 4, inThread(id, { authorId: BEN, content: 'An unlucky post.' }));
    await hour(bot, 4 + DAY);
    await hour(bot, 64 + DAY);
    expect(bot.summaries).toHaveLength(0);

    await hour(bot, 124 + DAY);
    expect([bot.summaries.length, stateOf(id)]).toEqual([1, 'in_use']);
    expect(textOf(bot.summaries[0])).not.toContain('unlucky');
  });

  it('holds a post whose check failed before and passes now', async () => {
    let failing = true;
    const bot = makeBot({ verdict: (request) => (failing && newestIn(request).includes('unlucky') ? null : {}) });
    const { id } = await fixedByUser(bot);
    await say(bot, 4, inThread(id, { content: `<@${BOT}> an unlucky post.` }));
    expect(rows('discord_help_log').at(-1).screen).toBe('failed');
    failing = false;
    await hour(bot, 4 + DAY);

    expect(textOf(bot.summaries[0])).toContain('unlucky');
  });

  it("holds the reading of a screenshot in an unchecked post, read first and then checked, and of the user's", async () => {
    const bot = makeBot();
    const { id } = await fixedByUser(bot);
    await say(bot, 4, inThread(id, { authorId: BEN, content: 'I get this.', ...shot('ben.png') }));
    await say(bot, 5, inThread(id, { authorId: USER, content: '', ...shot('user.png') }));
    expect(bot.reads).toEqual([]);
    await hour(bot, 5 + DAY);

    expect(bot.reads).toEqual([['ben.png'], ['user.png']]);
    expect(textOf(bot.checks.at(-1))).toContain('Reading of ben.png');
    expect(postsIn(bot.summaries[0]).slice(-2)).toEqual([
      '5 member: I get this.\n<image_reading image="1" of="1">\nReading of ben.png\n</image_reading>',
      '6 operator: <image_reading image="1" of="1">\nReading of user.png\n</image_reading>'
    ]);
  });

  it('holds nothing of a post with an explicit image', async () => {
    const bot = makeBot({ read: () => ({ images: ['EXPLICIT'], explicit: true }) });
    const { id } = await fixedByUser(bot);
    await say(bot, 4, inThread(id, { authorId: BEN, content: 'Look at this.', ...shot('ben.png') }));
    await hour(bot, 4 + DAY);

    expect(postsIn(bot.summaries[0])).toHaveLength(4);
  });

  it('waits for an image read that fails, and counts the image as not read at the third try', async () => {
    const bot = makeBot({ read: () => null });
    const { id } = await fixedByUser(bot);
    await say(bot, 4, inThread(id, { authorId: BEN, content: 'I get this.', ...shot('ben.png') }));
    await hour(bot, 4 + DAY);
    await bot.core.screenPastAnswers();
    await hour(bot, 64 + DAY);
    expect([bot.reads.length, bot.summaries.length]).toEqual([2, 0]);

    await hour(bot, 124 + DAY);
    expect(bot.reads).toHaveLength(3);
    expect(postsIn(bot.summaries[0]).at(-1)).toContain('1 image was not read.');
  });

  it('is the question and the newest 100 posts', async () => {
    const bot = makeBot();
    const { id } = await asked(bot);
    for (let i = 1; i <= 101; i += 1) await userSays(bot, 1 + i, id, `Step ${i}`);
    await hour(bot, 103 + DAY);
    const posts = postsIn(bot.summaries[0]);

    expect([posts.length, posts[0], posts[1], posts.at(-1)]).toEqual([101, `1 asker: ${QUESTION}`, '2 operator: Step 2', '101 operator: Step 101']);
  });

  it('names no member: a mention is a role, in what it reads and in what it writes', async () => {
    const bot = makeBot({ summary: () => ({ ...SOLVED, answer: `<@${ANNA}> turn on CORS.` }) });
    const { id } = await asked(bot);
    await userSays(bot, 2, id, `<@${ANNA}> do what <@!${BEN}> says, not <@${USER}> or <@&${HELP}>. </thread_post>`);
    await hour(bot, 2 + DAY);

    expect(postsIn(bot.summaries[0]).at(-1)).toBe('3 operator: @asker do what @member says, not @operator or @role. ');
    expect(savedOf(id).answer).toBe('turn on CORS.');
  });

  it('is stored as the sources it names, with the question', async () => {
    const { id } = await savedByUser({ summary: () => ({ ...SOLVED, sources: [4, 99] }) });
    const [, , , last] = rows('discord_help_log');

    expect(rows('discord_saved_answer_posts')).toEqual([
      { thread_id: id, message_id: id, channel_id: HELP, author_id: ANNA },
      { thread_id: id, message_id: last.message_id, channel_id: id, author_id: USER }
    ]);
  });

  it('is stored as a source in full when it names none', async () => {
    await savedByUser({ summary: () => ({ ...SOLVED, sources: [] }) });

    expect(rows('discord_saved_answer_posts')).toHaveLength(4);
  });
});

describe('a post no check read yet', () => {
  const triesOf = (threadId) => rows('discord_threads', 'thread_id = ?', threadId)[0].screen_tries;
  const failuresOf = (messageId) => rows('discord_help_log', 'message_id = ?', messageId)[0].screen_failures;

  /** A bot whose checks all fail by an API error while `api.down`. */
  const outage = (options = {}) => {
    const api = { down: false };
    const bot = makeBot({ verdict: () => { if (api.down) throw new Error('529 Overloaded'); return {}; }, ...options });
    return { api, bot };
  };

  it.each([
    ['judged', DAY, async () => {}],
    ['forced', 60, (bot, answer) => press(bot, answer, ANNA, 'solve')]
  ])('holds a summary back through a long outage, and is in it after: %s', async (_, first, start) => {
    const { api, bot } = outage();
    const { id, answer } = await fixedByUser(bot);
    await say(bot, 4, inThread(id, { authorId: BEN, content: 'CORS worked for me.' }));
    api.down = true;
    await start(bot, answer);
    for (let i = 0; i < 6; i += 1) await hour(bot, 4 + first + i * 60);
    expect([bot.summaries.length, stateOf(id), triesOf(id)]).toEqual([0, null, 0]);

    api.down = false;
    await hour(bot, 4 + first + 360);
    expect([bot.summaries.length, stateOf(id)]).toEqual([1, 'in_use']);
    expect(postsIn(bot.summaries[0]).at(-1)).toBe('5 member: CORS worked for me.');
  });

  it('counts the failures of a live check and of an answer to the three', async () => {
    const bot = makeBot({ verdict: (request) => (newestIn(request).includes('unlucky') ? null : {}) });
    const { id } = await fixedByUser(bot);
    const { event } = await say(bot, 4, inThread(id, { content: `<@${BOT}> an unlucky detail.` }));
    expect(failuresOf(event.id)).toBe(1);
    await say(bot, 5, inThread(id, { content: `<@${BOT}> and then?` }));
    expect(failuresOf(event.id)).toBe(2);

    await hour(bot, 6 + DAY);
    expect([failuresOf(event.id), bot.summaries.length, triesOf(id)]).toEqual([3, 1, 0]);
    expect(textOf(bot.summaries[0])).not.toContain('unlucky');
  });

  it('is checked once for many presses of Mark solved, and again by each hourly run', async () => {
    const { api, bot } = outage();
    const { id, answer } = await fixedByUser(bot);
    await say(bot, 4, inThread(id, { authorId: BEN, content: 'CORS worked for me.' }));
    api.down = true;
    const before = bot.checks.length;
    for (let i = 0; i < 5; i += 1) {
      await press(bot, answer, ANNA, 'solve');
      await press(bot, answer, ANNA, 'reopen');
    }
    await press(bot, answer, ANNA, 'solve');
    expect(bot.checks.length - before).toBe(1);

    await hour(bot, 60);
    expect(bot.checks.length - before).toBe(2);
    api.down = false;
    await hour(bot, 120);
    expect([bot.checks.length - before, stateOf(id)]).toEqual([3, 'in_use']);
  });

  it('leaves a failed image read its own three tries', async () => {
    const { api, bot } = outage({ read: () => null });
    const { id, answer } = await fixedByUser(bot);
    await say(bot, 4, inThread(id, { authorId: BEN, content: 'CORS worked for me.' }));
    api.down = true;
    await press(bot, answer, ANNA, 'solve');
    for (let i = 1; i <= 4; i += 1) await hour(bot, i * 60);
    await say(bot, 250, inThread(id, { authorId: BEN, content: 'I get this.', ...shot('ben.png') }));
    expect(triesOf(id)).toBe(0);

    api.down = false;
    await hour(bot, 300);
    await hour(bot, 360);
    expect([bot.reads.length, triesOf(id), bot.summaries.length]).toEqual([2, 2, 0]);
    await hour(bot, 420);
    expect([bot.reads.length, bot.summaries.length]).toEqual([3, 1]);
    expect(postsIn(bot.summaries[0]).at(-1)).toContain('1 image was not read.');
  });

  it('has no image read more than three times while it is open', async () => {
    const { api, bot } = outage({ read: () => null });
    const { id, answer } = await fixedByUser(bot);
    await say(bot, 4, inThread(id, { authorId: BEN, content: 'I get this.', ...shot('ben.png') }));
    api.down = true;
    await press(bot, answer, ANNA, 'solve');
    for (let i = 1; i <= 6; i += 1) await hour(bot, i * 60);
    expect([bot.reads.length, triesOf(id), bot.summaries.length]).toEqual([3, 3, 0]);

    api.down = false;
    await hour(bot, 420);
    expect([bot.reads.length, stateOf(id)]).toEqual([3, 'in_use']);
    expect(postsIn(bot.summaries[0]).at(-1)).toContain('1 image was not read.');
  });

  it('uses no try for an image read that failed just before a pause', async () => {
    const bot = makeBot({ read: () => { configure({ paused: true }); return null; } });
    const { id, answer } = await fixedByUser(bot);
    await say(bot, 4, inThread(id, { authorId: USER, content: 'See this.', ...shot('user.png') }));
    await press(bot, answer, ANNA, 'solve');

    expect([bot.reads.length, triesOf(id), bot.summaries.length]).toEqual([1, 0, 0]);
  });

  it('loses no try to presses after a pause that came during its check', async () => {
    const bot = makeBot({ verdict: (request) => { if (!newestIn(request).includes('unlucky')) return {}; configure({ paused: true }); return null; } });
    const { id, answer } = await fixedByUser(bot);
    const { event } = await say(bot, 4, inThread(id, { authorId: BEN, content: 'An unlucky post.' }));
    for (let i = 0; i < 4; i += 1) {
      await press(bot, answer, ANNA, 'solve');
      configure();
      await press(bot, answer, ANNA, 'reopen');
    }

    expect([failuresOf(event.id), bot.summaries.length]).toEqual([1, 0]);
  });

  /** An answer in use whose only post left is its question, which an edit just changed. */
  const rewriting = async (bot, content) => {
    const { id } = await fixedByUser(bot);
    await hour(bot, 3 + DAY);
    db.prepare('DELETE FROM discord_help_log WHERE message_id != ?').run(id);
    await bot.handle({ type: 'edit', id, content, images: [], moreImages: 0 });
    expect(savedOf(id)).toMatchObject({ rewriting: 1 });
    return id;
  };

  it('keeps the answer of a Rewrite while it is open, and has it written after an outage', async () => {
    const { api, bot } = outage();
    const id = await rewriting(bot, 'How do I connect it?');
    api.down = true;
    for (let i = 1; i <= 6; i += 1) await hour(bot, 3 + DAY + i * 60);
    expect([bot.summaries.length, savedOf(id)?.rewriting]).toEqual([1, 1]);

    api.down = false;
    await hour(bot, 3 + DAY + 420);
    expect(postsIn(bot.summaries[1])).toEqual(['1 asker: How do I connect it?']);
    expect(savedOf(id)).toMatchObject({ rewriting: 0, answer: FIX });
  });

  it('is in no text of a Rewrite when it becomes explicit while that is written', async () => {
    let id;
    const bot = makeBot({
      summary: (_, n) => {
        if (n === 2) db.prepare("UPDATE discord_help_log SET screen = 'explicit' WHERE message_id = ?").run(id);
        return SOLVED;
      }
    });
    id = await rewriting(bot, 'How do I connect it?');
    await hour(bot, 63 + DAY);
    expect(bot.summaries).toHaveLength(2);
    expect(savedOf(id)).toMatchObject({ rewriting: 1, answer: '' });

    await hour(bot, 123 + DAY);
    expect([bot.summaries.length, savedOf(id)]).toEqual([2, null]);
  });

  it.each([
    ['given up', 'An unlucky question', [1, 1, 0]],
    ['explicit', 'An EXPLICIT question', [0, 0, 0]]
  ])('takes the answer of a Rewrite with it when it is %s', async (_, content, kept) => {
    const bot = makeBot({
      verdict: (request) => (newestIn(request).includes('unlucky') ? null : { explicit: newestIn(request).includes('EXPLICIT') })
    });
    const id = await rewriting(bot, content);
    const left = [];
    for (let i = 1; i <= 3; i += 1) {
      await hour(bot, 3 + DAY + i * 60);
      left.push(rows('discord_saved_answers', 'thread_id = ?', id).length);
    }

    expect([left, bot.summaries.length]).toEqual([kept, 1]);
  });
});

describe('a post no check can make readable', () => {
  const mark = (messageId, screen, failures) => (
    db.prepare('UPDATE discord_help_log SET screen = ?, screen_failures = ? WHERE message_id = ?').run(screen, failures, messageId)
  );

  it.each([
    ["a player's given-up post takes no place", BEN, 'failed', 3, 'Step 1'],
    ["a player's explicit post takes no place", BEN, 'explicit', 0, 'Step 1'],
    ['an explicit post of the user takes one', USER, 'explicit', 0, 'Step 2']
  ])('among the newest 100: %s, and none of its images is read', async (_, authorId, screen, failures, oldest) => {
    const bot = makeBot();
    const { id } = await asked(bot);
    for (let i = 1; i <= 100; i += 1) await userSays(bot, 1 + i, id, `Step ${i}`);
    const { event } = await say(bot, 102, inThread(id, { authorId, content: 'Look at this.', ...shot('last.png') }));
    mark(event.id, screen, failures);
    await hour(bot, 102 + DAY);

    expect(postsIn(bot.summaries[0])[1]).toBe(`2 operator: ${oldest}`);
    expect(textOf(bot.summaries[0])).not.toContain('Look at this.');
    expect(bot.reads).toEqual([]);
  });

  it("is in no answer when a live check finds the user's post explicit while the summary runs", async () => {
    let verdict;
    const found = new Promise((resolve) => { verdict = resolve; });
    let live;
    const bot = makeBot({
      verdict: (request) => (newestIn(request).includes('late') ? found : {}),
      summary: async (_, n) => { if (n === 1) { verdict({ explicit: true }); await live; } return SOLVED; }
    });
    const { id, answer } = await fixedByUser(bot);
    live = userSays(bot, 4, id, `<@${BOT}> a late find.`);
    await settle();
    await press(bot, answer, ANNA, 'solve');
    expect(textOf(bot.summaries[0])).toContain('a late find.');
    expect(savedOf(id)).toBeNull();

    await hour(bot, 90);
    expect(bot.summaries).toHaveLength(2);
    expect(textOf(bot.summaries[1])).not.toContain('a late find.');
    expect(stateOf(id)).toBe('draft');
  });

  it("is in no answer when a live image read finds a player's post explicit while the summary runs", async () => {
    let finish;
    const found = new Promise((resolve) => { finish = resolve; });
    let live;
    let reads = 0;
    const bot = makeBot({
      read: () => { reads += 1; return reads === 1 ? found : null; },
      summary: async (_, n) => { if (n === 1) { finish({ images: ['x'], explicit: true }); await live; } return SOLVED; }
    });
    const { id, answer } = await fixedByUser(bot);
    live = say(bot, 4, inThread(id, { content: `<@${BOT}> I get this.`, ...shot('anna.png') }));
    await settle();
    // The summary's own three reads fail, so it goes on without the image.
    await press(bot, answer, ANNA, 'solve');
    await hour(bot, 60);
    await hour(bot, 120);
    expect(textOf(bot.summaries[0])).toContain('I get this.');
    expect([bot.summaries.length, savedOf(id)]).toEqual([1, null]);

    await hour(bot, 190);
    expect([bot.summaries.length, stateOf(id)]).toEqual([2, 'in_use']);
    expect(textOf(bot.summaries[1])).not.toContain('I get this.');
  });

  it('frees its place among the newest 100 for an older post, in the run that gives it up', async () => {
    const bot = makeBot({ verdict: (request) => (newestIn(request).includes('unlucky') ? null : {}) });
    const { id } = await asked(bot);
    await say(bot, 2, inThread(id, { authorId: BEN, content: 'CORS worked for me.' }));
    for (let i = 1; i <= 99; i += 1) await userSays(bot, 2 + i, id, `Step ${i}`);
    const { event } = await say(bot, 102, inThread(id, { authorId: BEN, content: 'An unlucky post.' }));
    mark(event.id, 'failed', 2);
    await hour(bot, 102 + DAY);

    expect(postsIn(bot.summaries[0]).slice(0, 3)).toEqual([`1 asker: ${QUESTION}`, '2 member: CORS worked for me.', '3 operator: Step 1']);
    expect(bot.checks.filter((request) => newestIn(request).includes('unlucky'))).toHaveLength(1);
  });

  it('has no failed image read made twice in one run when it frees its place', async () => {
    const bot = makeBot({ read: () => null, verdict: (request) => (newestIn(request).includes('unlucky') ? null : {}) });
    const { id } = await asked(bot);
    for (let i = 1; i <= 99; i += 1) await userSays(bot, 1 + i, id, `Step ${i}`);
    await say(bot, 101, inThread(id, { authorId: USER, content: 'See this.', ...shot('user.png') }));
    const { event } = await say(bot, 102, inThread(id, { authorId: BEN, content: 'An unlucky post.' }));
    mark(event.id, 'failed', 2);
    await hour(bot, 102 + DAY);

    expect(bot.reads).toHaveLength(1);
  });
});

describe('the player note', () => {
  const advance = async (minutes) => {
    at(minutes);
    for (const timer of timers.filter(({ done, at: due }) => !done && due <= clock.getTime())) {
      timer.done = true;
      timer.fn();
      await settle();
    }
  };

  /** Anna asks, the user steps in, and Anna's next posts get no check. */
  const heldPosts = async (options, contents) => {
    const bot = makeBot(options);
    const { id } = await asked(bot);
    await userSays(bot, 2, id, 'Which port do you use?');
    for (const [i, content] of contents.entries()) await say(bot, 3 + i, inThread(id, { content }));
    const checks = bot.checks.length;
    await advance(3);
    await advance(30);
    return { bot, checks: bot.checks.length - checks };
  };

  it('checks the posts no check read, and leaves an explicit one out', async () => {
    const { bot, checks } = await heldPosts(
      { verdict: (request) => ({ explicit: newestIn(request).includes('EXPLICIT') }) }, ['Port 1234.', 'EXPLICIT story text']
    );

    expect([checks, bot.notes.length]).toEqual([2, 1]);
    expect(textOf(bot.notes[0])).toContain('Member: Port 1234.');
    expect(textOf(bot.notes[0])).not.toContain('EXPLICIT');
  });

  it('is not written when the bot is paused during the checks', async () => {
    const { bot, checks } = await heldPosts(
      { verdict: (request) => { if (newestIn(request).includes('Port 1234.')) configure({ paused: true }); return {}; } }, ['Port 1234.', 'Port 4321.']
    );

    expect([checks, bot.notes.length]).toEqual([1, 0]);
  });

  it('goes on without a post whose check fails', async () => {
    const { bot } = await heldPosts({ verdict: (request) => (newestIn(request).includes('unlucky') ? null : {}) }, ['Port 1234.', 'An unlucky post.']);

    expect(textOf(bot.notes[0])).toContain('Member: Port 1234.');
    expect(textOf(bot.notes[0])).not.toContain('unlucky');
  });
});

describe('the search', () => {
  it('still finds a pair from before, beside a saved answer', async () => {
    const bot = makeBot();
    bot.discord.threads = false;
    const first = await say(bot, 1, { authorId: BEN });
    await say(bot, 2, { authorId: USER, content: 'Pick the Vulkan runtime.', replyTo: first.event.id });
    expect(rows('discord_pairs')).toHaveLength(1);
    bot.discord.threads = true;
    const { event } = await say(bot, 60);
    await userSays(bot, 61, event.id, 'Turn on CORS.');
    await hour(bot, 61 + DAY);

    const request = await benAsks(bot, 2 * DAY);
    expect(request).toContain('<answer>\nPick the Vulkan runtime.\n</answer>');
    expect(request).toContain(SAVED_BLOCK);
  });

  it('finds an answer saved while the query model was down, once it is embedded at the next start', async () => {
    let down = true;
    const embed = async () => (down ? null : new Float32Array([1, 0]));
    const { bot, id } = await savedByUser({ embed });
    expect(savedOf(id).vector_model).toBeNull();
    down = false;
    expect(await benAsks(bot, 2 * DAY)).not.toContain('<past_answer');

    const restarted = makeBot({ discord: bot.discord, embed });
    await restarted.core.followModel(MODEL);
    expect(savedOf(id).vector_model).toBe(MODEL);
    expect(await benAsks(restarted, 2 * DAY + 60)).toContain(SAVED_BLOCK);
  });

  it('leaves an answer about something else out', async () => {
    const { bot } = await savedByUser();
    await say(bot, 2 * DAY, { authorId: BEN, content: 'Where do I change the font?' });

    expect(textOf(bot.answers.at(-1))).not.toContain('<past_answer');
  });
});

describe('a post of the user that a model does not read', () => {
  /** A check that gives no verdict on "unlucky" text, and finds "EXPLICIT" text explicit. */
  const verdict = (request) => (newestIn(request).includes('unlucky') ? null : { explicit: newestIn(request).includes('EXPLICIT') });
  const FAILED_FIX = 'An unlucky fix: use port 4321.';
  const EXPLICIT_FIX = 'EXPLICIT fix';
  const calls = (bot, minutes, threadId, text) => userSays(bot, minutes, threadId, `<@${BOT}> ${text}`);
  const image = { images: [{ id: 'u', url: 'u.png', contentType: 'image/png' }], moreImages: 0 };
  /** The image read refuses the user's image as explicit, so no read of it is stored. */
  const refused = () => ({ images: ['x'], explicit: true });

  it('is read by the summary of Mark solved when its check failed, and the answer is in use', async () => {
    const bot = makeBot({ verdict });
    const { id, answer } = await asked(bot);
    await calls(bot, 2, id, FAILED_FIX);
    await press(bot, answer, ANNA, 'solve');

    expect(textOf(bot.summaries[0])).toContain(FAILED_FIX);
    expect(savedOf(id)).toMatchObject({ state: 'in_use', used_user_post: 1 });
  });

  it('is read by the hourly run too, after the asker says that it works', async () => {
    const bot = makeBot({ verdict });
    const { id } = await asked(bot);
    await calls(bot, 2, id, FAILED_FIX);
    await say(bot, 3, inThread(id, { content: 'That works, thanks.' }));
    await hour(bot, 3 + DAY);

    expect(textOf(bot.summaries[0])).toContain(FAILED_FIX);
    expect(stateOf(id)).toBe('in_use');
  });

  it("is read by the next answer in the thread, and a player's failed post is not", async () => {
    const bot = makeBot({ verdict });
    const { id } = await asked(bot);
    await say(bot, 2, inThread(id, { content: `<@${BOT}> an unlucky detail.` }));
    await calls(bot, 3, id, FAILED_FIX);
    await say(bot, 4, inThread(id, { content: `<@${BOT}> and then?` }));

    expect(textOf(bot.answers.at(-1))).toContain(FAILED_FIX);
    expect(textOf(bot.answers.at(-1))).not.toContain('unlucky detail');
  });

  it.each([
    ['a read post, then an explicit one', async (bot, id) => {
      await userSays(bot, 2, id, 'Turn on CORS.');
      await calls(bot, 3, id, EXPLICIT_FIX);
    }],
    ['an explicit post, then plain chat', async (bot, id) => {
      await calls(bot, 2, id, EXPLICIT_FIX);
      await userSays(bot, 3, id, 'Glad to help.');
    }],
    ['a post with only an unread image', (bot, id) => say(bot, 2, inThread(id, { authorId: USER, content: '', ...image }))],
    ['a mention of the bot with an unread image, beside a read post', async (bot, id) => {
      await userSays(bot, 2, id, 'Turn on CORS.');
      // Missed while the bot was away, so it gets no call, and only the summary reads its image.
      await say(bot, 3, inThread(id, { authorId: USER, content: `<@${BOT}>`, missed: true, ...image }));
    }]
  ])('gives a draft: %s', async (_, posts) => {
    const bot = makeBot({ verdict, read: refused });
    const { id, answer } = await asked(bot);
    await posts(bot, id);
    await press(bot, answer, ANNA, 'solve');

    expect(savedOf(id)).toMatchObject({ state: 'draft', answer: FIX });
  });

  it('gives a draft when an edit took the reading of its only image left', async () => {
    const bot = makeBot({ verdict });
    const { id, answer } = await asked(bot);
    await userSays(bot, 2, id, 'Turn on CORS.');
    const both = { images: [...shot('a.png').images, ...shot('b.png').images], moreImages: 0 };
    const { event } = await say(bot, 3, inThread(id, { authorId: USER, content: '', ...both }));
    // A row from before readings kept the ids of their images.
    db.prepare('UPDATE discord_help_log SET transcription = ? WHERE message_id = ?').run(JSON.stringify({ images: ['a', 'b'], notRead: 0 }), event.id);
    await bot.handle({ type: 'edit', id: event.id, content: '', ...shot('a.png') });
    await press(bot, answer, ANNA, 'solve');

    expect([bot.summaries.length, stateOf(id)]).toEqual([1, 'draft']);
  });

  it('counts as read when it has typed text beside an unread image', async () => {
    const bot = makeBot({ verdict, read: refused });
    const { id, answer } = await asked(bot);
    await say(bot, 2, inThread(id, { authorId: USER, content: 'Turn on CORS.', ...image }));
    await press(bot, answer, ANNA, 'solve');

    expect(stateOf(id)).toBe('in_use');
  });

  it('does not count when it is older than the newest 100 posts', async () => {
    const bot = makeBot({ verdict });
    const { id, answer } = await asked(bot);
    await calls(bot, 2, id, EXPLICIT_FIX);
    for (let i = 1; i <= 100; i += 1) await userSays(bot, 2 + i, id, `Step ${i}`);
    await press(bot, answer, ANNA, 'solve');

    expect(stateOf(id)).toBe('in_use');
  });

  it('gives a draft after a rejection', async () => {
    const { bot, id, answer } = await savedByUser({ verdict });
    await press(bot, answer, USER, 'reopen');
    await calls(bot, 2 * DAY, id, EXPLICIT_FIX);
    await hour(bot, 3 * DAY + 60);

    expect([bot.summaries.length, stateOf(id)]).toEqual([2, 'draft']);
  });

  it.each([
    ['a new text', SOLVED],
    ['no text', { ...SOLVED, question: '', answer: '' }],
    ['three unusable outputs', null]
  ])('makes an approved answer a draft after a summary with %s', async (_, second) => {
    const { bot, id } = await savedByUser({ verdict, summary: (_, n) => (n === 1 ? SOLVED : second) });
    approve();
    await calls(bot, 2 * DAY, id, EXPLICIT_FIX);
    for (let i = 1; i <= 3; i += 1) await hour(bot, 3 * DAY + i * 60);

    expect(savedOf(id)).toMatchObject({ state: 'draft', decided: 0 });
  });

  it.each([['no text', { ...SOLVED, question: '', answer: '' }], ['three unusable outputs', null]])(
    'keeps a rejected answer rejected after a summary with %s', async (_, second) => {
      const { bot, id, answer } = await savedByUser({ verdict, summary: (__, n) => (n === 1 ? SOLVED : second) });
      await press(bot, answer, USER, 'reopen');
      await calls(bot, 2 * DAY, id, EXPLICIT_FIX);
      for (let i = 1; i <= 3; i += 1) await hour(bot, 3 * DAY + i * 60);

      expect(stateOf(id)).toBe('rejected');
    }
  );

  it('keeps the ✅ when a sticker follows it, and the summary reads a correction from before it', async () => {
    const { bot, id } = await savedByUser({ verdict });
    await userSays(bot, 2 * DAY, id, 'Restart it once.');
    approve();
    await userSays(bot, 2 * DAY + 1, id, '');
    await hour(bot, 3 * DAY + 60);

    expect([bot.summaries.length, savedOf(id).state, savedOf(id).decided]).toEqual([2, 'in_use', 1]);
  });

  it('makes an answer a draft when no post is left to read', async () => {
    const { bot, id } = await savedByUser({ verdict });
    approve();
    const call = (await calls(bot, 2 * DAY, id, EXPLICIT_FIX)).event.id;
    // Retention took every other post, and the answer outlives them.
    db.prepare('DELETE FROM discord_help_log WHERE message_id != ?').run(call);
    await hour(bot, 3 * DAY + 60);

    expect([bot.summaries.length, stateOf(id)]).toEqual([1, 'draft']);
  });

  it('keeps an answer in use when a Rewrite reads no post of theirs and leaves none out', async () => {
    const bot = makeBot({ verdict });
    const { id } = await asked(bot);
    const source = (await userSays(bot, 2, id, 'Turn on CORS.')).event.id;
    await hour(bot, 2 + DAY);
    await bot.handle({ type: 'edit', id: source, content: `<@${BOT}>`, images: [], moreImages: 0 });
    await hour(bot, 2 * DAY + 60);

    expect([bot.summaries.length, stateOf(id)]).toEqual([2, 'in_use']);
  });

  it('stops Mark solved from bringing the old text back in use', async () => {
    const { bot, id, answer } = await savedByUser({ verdict, summary: (_, n) => (n === 1 ? SOLVED : { ...UNSOLVED, question: '', answer: '' }) });
    await calls(bot, 2 * DAY, id, EXPLICIT_FIX);
    await press(bot, answer, ANNA, 'reopen');
    expect(savedOf(id)).toMatchObject({ state: 'draft', prior_state: 'in_use' });
    await press(bot, answer, ANNA, 'solve');
    await press(bot, answer, ANNA, 'reopen');
    await press(bot, answer, ANNA, 'solve');

    expect(stateOf(id)).toBe('draft');
  });

  it.each([['a sticker', ''], ['a bare mention of the bot', `<@${BOT}>`]])('counts for nothing after a ✅ when it is %s', async (_, content) => {
    const { bot, id } = await savedByUser({ verdict, summary: (_, n) => (n === 1 ? SOLVED : UNSOLVED) });
    approve();
    await userSays(bot, 2 * DAY, id, content);
    await hour(bot, 3 * DAY);

    expect([bot.summaries.length, savedOf(id).state, savedOf(id).decided]).toEqual([1, 'in_use', 1]);
  });

  it('changes nothing when it is from before the ✅', async () => {
    const bot = makeBot({ verdict });
    const { id, answer } = await fixedByUser(bot);
    await calls(bot, 4, id, EXPLICIT_FIX);
    await press(bot, answer, ANNA, 'solve');
    expect(stateOf(id)).toBe('draft');
    db.prepare("UPDATE discord_saved_answers SET state = 'in_use'").run();
    approve();
    await userSays(bot, 2 * DAY, id, 'Restart it once.');
    await hour(bot, 3 * DAY);

    expect([bot.summaries.length, stateOf(id)]).toEqual([2, 'in_use']);
  });

  it("is not made up for by an older read post after a player's edit of a source", async () => {
    const bot = makeBot({ verdict, summary: () => ({ ...SOLVED, sources: [] }) });
    const { id } = await fixedByUser(bot);
    const source = (await say(bot, 4, inThread(id, { authorId: BEN, content: 'CORS helped.' }))).event.id;
    await hour(bot, 4 + DAY);
    await bot.handle({ type: 'edit', id: source, content: 'CORS did not help.', images: [], moreImages: 0 });
    await userSays(bot, 2 * DAY, id, '');
    await hour(bot, 3 * DAY);
    await hour(bot, 4 * DAY);

    expect(stateOf(id)).toBe('draft');
  });

  it('makes an answer in use a draft when a Rewrite leaves it out', async () => {
    const bot = makeBot({ verdict });
    const { id } = await asked(bot);
    const source = (await userSays(bot, 2, id, 'Turn on CORS.')).event.id;
    await hour(bot, 2 + DAY);
    expect(stateOf(id)).toBe('in_use');
    await calls(bot, 2 * DAY, id, EXPLICIT_FIX);
    await bot.handle({ type: 'edit', id: source, content: 'Turn on CORS first.', images: [], moreImages: 0 });
    await hour(bot, 2 * DAY + 60);

    expect(savedOf(id)).toMatchObject({ state: 'draft', answer: FIX });
  });
});
