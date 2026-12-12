import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT } = require('../src/config/discordBot');
const { createBotCore, perform } = require('../src/discordBot/core');
const { STAFF_NOTES, STAFF_STATES, SUMMARY_SYSTEM } = require('../src/discordBot/persona');

/** The staff channel: what each saved answer's post shows, the user's ✅ and ❌, and how long a decision lasts. */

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

/** A Discord that holds messages and the bot's ✅, with the limits of the real one. `failing.<call>` is an error that call throws. */
const makeDiscord = () => {
  const discord = { messages: new Map(), marks: new Set(), failing: {}, edits: 0, private: [] };
  const guard = (name) => { if (discord.failing[name]) throw discord.failing[name]; };
  const open = (channelId, messageId) => {
    if (discord.messages.get(messageId)?.channelId !== channelId) throw refusal(10008, 'Unknown Message');
  };
  const post = async ({ messageId: replyTo, ...entry }) => {
    if (entry.channelId === STAFF || entry.channelId === OTHER_STAFF) guard('staffSend');
    if (entry.content.length > 2000) throw refusal(50035, 'Invalid Form Body');
    const id = snowflake();
    discord.messages.set(id, { ...entry, replyTo, id });
    return id;
  };
  discord.port = {
    openThread: async () => {},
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
    editButtons: async () => {}
  };
  return discord;
};

/** A bot whose model gives each summary `summary(n)`. A second bot on the same Discord is a restart. */
const makeBot = ({ discord = makeDiscord(), summary = () => SOLVED } = {}) => {
  const bot = { discord, summaries: 0, requests: 0, logs: [], answers: [] };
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
          return { usage: USAGE, stopReason: 'end_turn', output: await summary(bot.summaries) };
        }
        if (request.model === HAIKU) return { usage: USAGE, output: VERDICT };
        const text = request.messages[0].content;
        bot.answers.push(text);
        const pastAnswerIds = [...text.matchAll(/<past_answer id="([^"]+)"/g)].map(([, id]) => id);
        return { usage: USAGE, output: { reply: 'Start the server.', handoff: false, sectionId: null, pastAnswerIds } };
      }
    },
    embedder: { model: 'test', embed: async () => new Float32Array([1, 0]) },
    alert: async () => {},
    now: () => clock,
    log,
    schedule: () => ({}),
    cancel: () => {}
  });
  bot.handle = (event, extra = {}) => bot.core.handle(event, (actions) => (
    perform(actions, { ...discord.port, ...extra }, { botId: BOT, now: () => clock, log })
  ));
  bot.core.connected({ id: BOT, at: CONNECTED_AT, guildId: () => GUILD });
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

beforeEach(() => {
  for (const table of TABLES) db.prepare(`DELETE FROM ${table}`).run();
  configure();
  clock = new Date(CONNECTED_AT);
  nextId = 1;
});

describe('a staff post', () => {
  it.each([
    ['an answer in use', inUse, STAFF_STATES.in_use],
    ['a draft', draft, STAFF_STATES.draft]
  ])('of %s names its state, links its thread, holds the text, and pings nobody', async (_, make, state) => {
    const { bot, id } = await make();

    expect(linesOf(bot)).toEqual([
      state, `🧵 https://discord.com/channels/${GUILD}/${id}`, '', '**Question**', SOLVED.question, '', '**Answer**', SOLVED.answer
    ]);
    expect(buttonsOf(bot)).toEqual(UNDECIDED);
    expect(staffPost(bot).allowedMentions).toEqual({ parse: [], users: [], repliedUser: false });
  });

  it('is sent once, and edited only when it changes', async () => {
    const { bot } = await inUse();
    for (const days of [2, 3]) await hour(bot, 3 + days * DAY);

    expect([staffPosts(bot).length, bot.discord.edits]).toEqual([1, 0]);
  });

  it('follows its answer: written again, reopened by the asker, and reopened by the user', async () => {
    const { bot, id, answer } = await inUse({ summary: (n) => (n === 1 ? SOLVED : REWRITTEN) });
    await saysIn(bot, 2 * DAY, id, ANNA, 'Updating LM Studio helped too.');
    await hour(bot, 3 * DAY);
    expect(linesOf(bot).at(-1)).toBe(REWRITTEN.answer);

    await press(bot, answer.id, ANNA, 'reopen');
    expect([linesOf(bot)[0], buttonsOf(bot)]).toEqual([STAFF_STATES.draft, UNDECIDED]);

    await press(bot, answer.id, ANNA, 'solve');
    await press(bot, answer.id, USER, 'reopen');
    expect([linesOf(bot)[0], buttonsOf(bot)]).toEqual([STAFF_STATES.rejected, REJECTED]);
  });

  it('counts everyone\'s 👍 and 👎 on the answers that used it, and a 👎 leaves it in use', async () => {
    const { bot, id, answer: own } = await inUse();
    const { answer } = await say(bot, 2 * DAY, { authorId: BEN });
    await press(bot, answer.id, BEN, 'up');
    await press(bot, answer.id, ANNA, 'down');
    await press(bot, own.id, ANNA, 'up');
    expect(linesOf(bot).at(-1)).toBe('Answers that used it: 👍 1 · 👎 1');

    await press(bot, answer.id, BEN, 'down');
    expect(linesOf(bot).at(-1)).toBe('Answers that used it: 👍 0 · 👎 2');
    expect(stateOf(id)).toBe('in_use');

    for (const who of [ANNA, BEN]) await press(bot, answer.id, who, 'down');
    expect(linesOf(bot).at(-1)).toBe(SOLVED.answer);
  });

  it.each([
    ['cuts the question first', 500, 1500, { question: false, answer: true }],
    ['cuts the question to 200 characters, then the answer', 500, 2000, { question: false, answer: false }],
    ['cuts only the answer beside a short question', 100, 2000, { question: true, answer: false }],
    ['keeps both when they fit', 100, 1500, { question: true, answer: true }]
  ])('over the length limit %s', async (_, questionLength, answerLength, whole) => {
    const question = 'q '.repeat(questionLength / 2).trim();
    const answer = 'a '.repeat(answerLength / 2).trim();
    const { bot } = await inUse({ summary: () => ({ ...SOLVED, question, answer }) });
    const lines = linesOf(bot);
    const [shownQuestion, shownAnswer] = ['**Question**', '**Answer**'].map((title) => lines[lines.indexOf(title) + 1]);

    expect(staffPost(bot).content.length).toBeLessThanOrEqual(2000);
    expect(shownQuestion === question).toBe(whole.question);
    expect(shownAnswer === answer).toBe(whole.answer);
    for (const [text, isWhole] of [[shownQuestion, whole.question], [shownAnswer, whole.answer]]) expect(text.endsWith('…')).toBe(!isWhole);
    expect(shownQuestion.length).toBeGreaterThan(whole.question ? 0 : 190);
  });
});

describe("the user's ✅", () => {
  it('puts a draft in use, so that the next player gets it', async () => {
    const { bot, id } = await draft();
    expect(await isFound(bot, 30)).toBe(false);
    expect(await approve(bot)).toBeNull();

    expect([stateOf(id), linesOf(bot)[0], buttonsOf(bot)]).toEqual(['in_use, decided', STAFF_STATES.approved, APPROVED]);
    expect(await isFound(bot, 60)).toBe(true);
  });

  it('marks an answer in use as reviewed', async () => {
    const { bot, id } = await inUse();
    await approve(bot);

    expect([stateOf(id), linesOf(bot)[0], buttonsOf(bot)]).toEqual(['in_use, decided', STAFF_STATES.approved, APPROVED]);
  });

  it('leaves the thread open when the asker had reopened it', async () => {
    const { bot, id, answer } = await draft();
    await press(bot, answer.id, ANNA, 'reopen');
    await approve(bot);

    expect([stateOf(id), isSolved(id), bot.discord.marks.has(id)]).toEqual(['in_use, decided', false, false]);
  });

  it('counts at once on an answer written again with the same text', async () => {
    const { bot, id } = await inUse();
    await saysIn(bot, 2 * DAY, id, ANNA, 'It works.');
    await hour(bot, 3 * DAY + 5);
    expect(bot.summaries).toBe(2);

    expect(await approve(bot)).toBeNull();
    expect(stateOf(id)).toBe('in_use, decided');
  });

  it('approves nothing on a post with an older text: the post gets the new one, and the next press counts', async () => {
    const { bot, id } = await inUse({ summary: (n) => (n === 1 ? SOLVED : REWRITTEN) });
    bot.discord.failing.edit = new Error('503');
    await saysIn(bot, 2 * DAY, id, ANNA, 'Updating LM Studio helped too.');
    await hour(bot, 3 * DAY);
    expect(linesOf(bot).at(-1)).toBe(SOLVED.answer);

    bot.discord.failing = {};
    expect(await approve(bot)).toBe(STAFF_NOTES.changed);
    expect([stateOf(id), linesOf(bot).at(-1), buttonsOf(bot)]).toEqual(['in_use', REWRITTEN.answer, UNDECIDED]);

    expect(await approve(bot)).toBeNull();
    expect(stateOf(id)).toBe('in_use, decided');
  });
});

describe("the user's ❌", () => {
  it('takes an answer out of use and her ✅ off the question, and the ✅ button undoes both', async () => {
    const { bot, id } = await inUse();
    expect(bot.discord.marks.has(id)).toBe(true);
    await reject(bot);
    expect([stateOf(id), linesOf(bot)[0], buttonsOf(bot)]).toEqual(['rejected, decided', STAFF_STATES.rejected, REJECTED]);
    expect([isSolved(id), bot.discord.marks.has(id)]).toEqual([false, false]);
    expect(await isFound(bot, 2 * DAY)).toBe(false);

    await approve(bot);
    expect([stateOf(id), buttonsOf(bot)]).toEqual(['in_use, decided', APPROVED]);
    expect([isSolved(id), bot.discord.marks.has(id)]).toEqual([true, true]);
    expect(await isFound(bot, 3 * DAY)).toBe(true);
  });

  it('pressed twice is still undone with her ✅ back', async () => {
    const { bot, id } = await inUse();
    await reject(bot);
    await reject(bot);
    await approve(bot);

    expect([stateOf(id), bot.discord.marks.has(id)]).toEqual(['in_use, decided', true]);
  });

  it('on a thread that was not solved is undone with no ✅ on the question, and puts the draft in use', async () => {
    const { bot, id, answer } = await draft();
    await press(bot, answer.id, ANNA, 'reopen');
    await reject(bot);
    await approve(bot);

    expect([stateOf(id), isSolved(id), bot.discord.marks.has(id)]).toEqual(['in_use, decided', false, false]);
  });

  it('is undone with no ✅ on the question when the asker solved and reopened the thread since', async () => {
    const { bot, id, answer } = await inUse();
    await reject(bot);
    await press(bot, answer.id, ANNA, 'solve');
    expect([stateOf(id), bot.discord.marks.has(id)]).toEqual(['rejected, decided', true]);
    await press(bot, answer.id, ANNA, 'reopen');
    await approve(bot);

    expect([stateOf(id), bot.discord.marks.has(id)]).toEqual(['in_use, decided', false]);
  });

  it('is undone by Mark solved in the thread too, which brings the old state back', async () => {
    const { bot, id, answer } = await inUse();
    await saysIn(bot, 2 * DAY, id, ANNA, 'It works.');
    await approve(bot);
    await reject(bot);
    await press(bot, answer.id, USER, 'solve');

    expect([stateOf(id), buttonsOf(bot), bot.summaries]).toEqual(['in_use, decided', APPROVED, 1]);
  });

  it('of an approved answer is undone by Mark solved with no call, though a player posted since the approval', async () => {
    const { bot, id, answer } = await draft();
    await approve(bot);
    await saysIn(bot, 2 * DAY, id, ANNA, 'Thank you!');
    await reject(bot);
    await press(bot, answer.id, USER, 'solve');

    expect([stateOf(id), buttonsOf(bot), bot.summaries]).toEqual(['in_use, decided', APPROVED, 1]);
  });

  it('works on an answer whose thread has no row any more', async () => {
    const { bot, id } = await inUse();
    db.prepare('DELETE FROM discord_threads').run();
    await reject(bot);
    expect([stateOf(id), bot.discord.marks.has(id)]).toEqual(['rejected, decided', false]);

    await approve(bot);
    expect([stateOf(id), bot.discord.marks.has(id)]).toEqual(['in_use, decided', true]);
  });
});

describe('a press on a staff button that does not count', () => {
  it.each(['approve', 'reject'])("is another member's %s: they get a private note, and nothing changes", async (action) => {
    const { bot, id } = await draft();
    const before = staffPost(bot);
    for (const who of [ANNA, BEN]) {
      expect(await press(bot, before.id, who, action)).toBe(STAFF_NOTES.notYours);
    }

    expect([stateOf(id), isSolved(id), bot.discord.marks.has(id)]).toEqual(['draft', true, true]);
    expect([staffPost(bot), bot.discord.edits]).toEqual([before, 0]);
  });

  it.each([
    ['while the bot is disabled', () => configure({ enabled: false })],
    ['after the staff channel was taken out of the setting', () => configure({ staffChannelId: null })],
    ['when the saved answer is gone', () => db.prepare('DELETE FROM discord_saved_answers').run()]
  ])('is one %s: it is only acknowledged', async (_, change) => {
    const { bot, id } = await inUse();
    const { id: postId, components } = staffPost(bot);
    change();
    for (const who of [USER, ANNA]) expect(await press(bot, postId, who, 'reject')).toBeNull();

    expect(savedOf(id)?.state ?? null).not.toBe('rejected');
    expect(bot.discord.messages.get(postId)?.components ?? components).toEqual(components);
  });

  it('is not one while the bot is paused', async () => {
    const { bot, id } = await draft();
    configure({ paused: true });
    await approve(bot);

    expect([stateOf(id), buttonsOf(bot)]).toEqual(['in_use, decided', APPROVED]);
  });
});

describe('a decision', () => {
  it.each([
    ['rejection', reject, 'Thank you, that fixed it!', 'rejected, decided', REJECTED],
    ['approval', approve, 'That does not work for me.', 'in_use, decided', APPROVED]
  ])('of %s outlasts a post from the player and quiet days, with a note and no model call for the answer', async (_, decide, content, state, buttons) => {
    const { bot, id } = await inUse({ summary: (n) => (n === 1 ? SOLVED : UNSOLVED) });
    await decide(bot);
    expect(linesOf(bot)).not.toContain(STAFF_NOTES.newPosts);
    const before = bot.requests;
    await saysIn(bot, 2 * DAY, id, ANNA, content);
    expect(linesOf(bot)[1]).toBe(STAFF_NOTES.newPosts);
    for (const days of [3, 4]) await hour(bot, days * DAY + 5);

    expect([stateOf(id), buttonsOf(bot), bot.requests - before]).toEqual([state, buttons, 0]);
    expect(linesOf(bot)).toContain(STAFF_NOTES.newPosts);

    await decide(bot);
    expect(stateOf(id)).toBe(state);
    expect(linesOf(bot)).not.toContain(STAFF_NOTES.newPosts);
  });

  it('shows no new posts before there is one, or for a post of the user', async () => {
    const { bot, id } = await inUse();
    await saysIn(bot, 2 * DAY, id, ANNA, 'It works.');
    expect(linesOf(bot)).not.toContain(STAFF_NOTES.newPosts);
    await approve(bot);
    await saysIn(bot, 2 * DAY + 5, id, USER, 'Good to hear.');
    await hour(bot, 2 * DAY + 60);

    expect(linesOf(bot)).not.toContain(STAFF_NOTES.newPosts);
  });

  it('of rejection ends with a new post of the user, whose answer is in use in the same staff post', async () => {
    const { bot, id } = await inUse({ summary: (n) => (n === 1 ? SOLVED : REWRITTEN) });
    const { id: postId } = staffPost(bot);
    await reject(bot);
    await saysIn(bot, 2 * DAY, id, USER, 'Sorry, you need to update LM Studio.');
    await hour(bot, 3 * DAY);

    expect([stateOf(id), savedOf(id).answer]).toEqual(['in_use', REWRITTEN.answer]);
    expect([staffPost(bot).id, linesOf(bot).at(-1), buttonsOf(bot)]).toEqual([postId, REWRITTEN.answer, UNDECIDED]);
  });

});

describe('an answer that outlived the row of its thread', () => {
  /** The row and the players' posts expire, and Discord tells of the thread again. */
  const knownAgain = async (bot, id) => {
    db.prepare('DELETE FROM discord_threads').run();
    db.prepare('DELETE FROM discord_help_log WHERE author_id != ?').run(USER);
    db.prepare('DELETE FROM discord_replies').run();
    at(200 * DAY);
    await bot.handle({ type: 'thread', id, parentId: HELP, creatorId: BOT, starter: { authorId: ANNA, isBot: false }, name: 'Setup', archived: false });
  };

  it.each([['approval', approve, 'in_use, decided'], ['rejection', reject, 'rejected, decided']])('keeps the %s when the player posts again and marks it solved', async (_, decide, state) => {
    const { bot, id } = await inUse({ summary: (n) => (n === 1 ? SOLVED : REWRITTEN) });
    await decide(bot);
    await knownAgain(bot, id);
    const { answer: newest } = await saysIn(bot, 200 * DAY, id, ANNA, `<@${BOT}> does this still work?`);
    await press(bot, newest.id, ANNA, 'solve');
    await hour(bot, 202 * DAY);

    expect([stateOf(id), bot.summaries]).toEqual([state, 1]);
  });

  it('can be approved for good, though the player posted again', async () => {
    const { bot, id } = await inUse({ summary: (n) => (n === 1 ? SOLVED : REWRITTEN) });
    await knownAgain(bot, id);
    await saysIn(bot, 200 * DAY, id, ANNA, 'It still works.');
    await approve(bot);
    await hour(bot, 202 * DAY);

    expect([stateOf(id), savedOf(id).answer, bot.summaries]).toEqual(['in_use, decided', SOLVED.answer, 1]);
  });

  it('loses her ✅ from before with a ❌, and has it back with a ✅', async () => {
    const { bot, id } = await inUse();
    await knownAgain(bot, id);
    await reject(bot);
    expect(bot.discord.marks.has(id)).toBe(false);
    await approve(bot);

    expect([bot.discord.marks.has(id), isSolved(id)]).toEqual([true, true]);
  });
});

describe('a ✅ with a post of the user that no judgment read yet', () => {
  /** The user corrects the answer, then presses ✅ on the old text. */
  const corrected = async (second) => {
    const thread = await inUse({ summary: (n) => (n === 1 ? SOLVED : second) });
    await saysIn(thread.bot, 2 * DAY, thread.id, USER, 'Correction: you need to update LM Studio.');
    await approve(thread.bot);
    expect([stateOf(thread.id), savedOf(thread.id).answer]).toEqual(['in_use, decided', SOLVED.answer]);
    await hour(thread.bot, 3 * DAY + 5);
    expect(thread.bot.summaries).toBe(2);
    return thread;
  };

  it('keeps the correction: the rewrite is in use, and still approved', async () => {
    const { bot, id } = await corrected(REWRITTEN);

    expect([stateOf(id), savedOf(id).answer]).toEqual(['in_use, decided', REWRITTEN.answer]);
    expect([linesOf(bot).at(-1), buttonsOf(bot)]).toEqual([REWRITTEN.answer, APPROVED]);
    await hour(bot, 5 * DAY);
    expect(bot.summaries).toBe(2);
  });

  it('keeps the approved text when the judgment says unsolved', async () => {
    const { bot, id } = await corrected(UNSOLVED);

    expect([stateOf(id), savedOf(id).answer, buttonsOf(bot)]).toEqual(['in_use, decided', SOLVED.answer, APPROVED]);
  });

  it('keeps the approved text when the user deletes that post, also with a solve that waits', async () => {
    const { bot, id, answer } = await draft({ summary: (n) => (n === 1 ? SOLVED : REWRITTEN) });
    const { id: postId } = await saysIn(bot, 20, id, USER, 'Wait, I will check.');
    await press(bot, answer.id, ANNA, 'reopen');
    await press(bot, answer.id, ANNA, 'solve');
    await approve(bot);
    await bot.handle({ type: 'delete', ids: [postId] });
    await hour(bot, 2 * DAY);

    expect([stateOf(id), savedOf(id).answer, bot.summaries]).toEqual(['in_use, decided', SOLVED.answer, 1]);
  });

  it('still rewrites the answer when a ❌ came between', async () => {
    const { bot, id } = await inUse({ summary: (n) => (n === 1 ? SOLVED : REWRITTEN) });
    await saysIn(bot, 2 * DAY, id, USER, 'Correction: you need to update LM Studio.');
    await reject(bot);
    await approve(bot);
    await hour(bot, 3 * DAY + 5);

    expect([stateOf(id), savedOf(id).answer]).toEqual(['in_use, decided', REWRITTEN.answer]);
  });
});

describe('a decision while a rewrite runs', () => {
  /** A new post from `author` causes a rewrite, and `decide` comes just before its result. */
  const interrupted = async (author, decide) => {
    let thread;
    thread = await inUse({
      summary: async (n) => {
        if (n === 2) await decide(thread.bot);
        return n === 1 ? SOLVED : REWRITTEN;
      }
    });
    await saysIn(thread.bot, 2 * DAY, thread.id, author, 'You need to update LM Studio.');
    await hour(thread.bot, 3 * DAY + 5);
    expect(thread.bot.summaries).toBe(2);
    return thread;
  };
  const hoursLater = async (bot) => { for (const n of [1, 2, 3]) await hour(bot, 3 * DAY + 5 + n * 60); };

  it('of approval drops a rewrite for a player\'s post for good', async () => {
    const { bot, id } = await interrupted(ANNA, approve);
    await hoursLater(bot);

    expect([stateOf(id), savedOf(id).answer, bot.summaries]).toEqual(['in_use, decided', SOLVED.answer, 2]);
    expect(buttonsOf(bot)).toEqual(APPROVED);
  });

  it('of approval has a rewrite for a post of the user run again', async () => {
    const { bot, id } = await interrupted(USER, approve);
    expect([stateOf(id), savedOf(id).answer]).toEqual(['in_use, decided', SOLVED.answer]);
    await hoursLater(bot);

    expect([stateOf(id), savedOf(id).answer, bot.summaries]).toEqual(['in_use, decided', REWRITTEN.answer, 3]);
  });

  it.each([['a player', ANNA], ['the user', USER]])('of rejection drops a rewrite for a post of %s for good', async (_, author) => {
    const { bot, id } = await interrupted(author, reject);
    await hoursLater(bot);

    expect([stateOf(id), savedOf(id).answer, bot.summaries]).toEqual(['rejected, decided', SOLVED.answer, 2]);
    expect([buttonsOf(bot), bot.discord.marks.has(id)]).toEqual([REJECTED, false]);
  });

  it('of rejection and then approval drops it too', async () => {
    const { bot, id } = await interrupted(ANNA, async (running) => {
      await reject(running);
      await approve(running);
    });
    await hoursLater(bot);

    expect([stateOf(id), savedOf(id).answer, bot.summaries]).toEqual(['in_use, decided', SOLVED.answer, 2]);
  });

  it('of approval drops a forced one, which is not owed any more', async () => {
    let thread;
    thread = await inUse({
      summary: async (n) => {
        if (n === 2) await approve(thread.bot);
        return n === 1 ? SOLVED : REWRITTEN;
      }
    });
    const { bot, id } = thread;
    const { answer } = await saysIn(bot, 2 * DAY, id, ANNA, '<@323456789012345678> updating LM Studio helped.');
    await press(bot, answer.id, ANNA, 'reopen');
    await press(bot, answer.id, ANNA, 'solve');
    expect(bot.summaries).toBe(2);
    await hour(bot, 4 * DAY);
    expect([stateOf(id), savedOf(id).answer, bot.summaries]).toEqual(['in_use, decided', SOLVED.answer, 2]);

    // A later post of the user waits for its quiet day.
    await saysIn(bot, 4 * DAY + 5, id, USER, 'You also need to update LM Studio.');
    await hour(bot, 4 * DAY + 60);
    expect(bot.summaries).toBe(2);
  });
});

describe('the staff channel setting', () => {
  it.each([['null', { staffChannelId: null }], ['missing, as before the field', { staffChannelId: undefined }]])('%s posts nothing, and saved answers still work', async (_, change) => {
    configure(change);
    const { bot } = await inUse();

    expect([...bot.discord.messages.values()].every(({ channelId }) => channelId !== STAFF)).toBe(true);
    expect(await isFound(bot, 2 * DAY)).toBe(true);
    expect(bot.logs).toEqual([]);
  });

  it('set later has every saved answer posted at the next hourly run', async () => {
    configure({ staffChannelId: null });
    const { bot } = await inUse();
    configure();
    await hour(bot, 2 * DAY);

    expect(linesOf(bot).at(-1)).toBe(SOLVED.answer);
  });

  it('changed moves every post to the new channel, where the buttons work', async () => {
    const { bot, id } = await inUse();
    await approve(bot);
    configure({ staffChannelId: OTHER_STAFF });
    await hour(bot, 2 * DAY);
    expect(staffPosts(bot)).toEqual([]);

    const [moved] = staffPosts(bot, OTHER_STAFF);
    expect(moved.content).toContain(STAFF_STATES.approved);
    await press(bot, moved.id, USER, 'reject');
    expect(stateOf(id)).toBe('rejected, decided');
  });

  it('taken out leaves the posts as they are, and put back brings them up to date', async () => {
    const { bot, answer } = await inUse();
    configure({ staffChannelId: null });
    await press(bot, answer.id, USER, 'reopen');
    await hour(bot, 2 * DAY);
    expect(linesOf(bot)[0]).toBe(STAFF_STATES.in_use);

    configure();
    await hour(bot, 2 * DAY + 60);
    expect(linesOf(bot)[0]).toBe(STAFF_STATES.rejected);
  });
});

describe('a Discord call that fails', () => {
  it('for a new post is made again by the next hourly run, also after a restart', async () => {
    const discord = makeDiscord();
    discord.failing.staffSend = new Error('503');
    const { bot } = await inUse({ discord });
    expect([staffPosts(bot), bot.logs.length]).toEqual([[], 1]);
    discord.failing = {};
    await hour(makeBot({ discord }), 2 * DAY);

    expect(linesOf(bot).at(-1)).toBe(SOLVED.answer);
  });

  it('for an edit is made again by the next hourly run, and the decision counts meanwhile', async () => {
    const { bot, id } = await inUse();
    bot.discord.failing.edit = new Error('503');
    await reject(bot);
    expect([stateOf(id), linesOf(bot)[0], buttonsOf(bot)]).toEqual(['rejected, decided', STAFF_STATES.in_use, REJECTED]);
    await hour(bot, 2 * DAY);
    expect(linesOf(bot)[0]).toBe(STAFF_STATES.in_use);

    bot.discord.failing = {};
    await hour(bot, 2 * DAY + 60);
    expect(linesOf(bot)[0]).toBe(STAFF_STATES.rejected);
  });

  it('for the edit after a ✅ leaves no green button on an answer that became the same draft again', async () => {
    const { bot, id } = await draft({ summary: (n) => (n === 1 ? SOLVED : UNSOLVED) });
    bot.discord.failing.edit = new Error('503');
    await approve(bot);
    await saysIn(bot, 2 * DAY, id, USER, 'This broke in the last release.');
    await hour(bot, 2 * DAY + 60);
    expect(buttonsOf(bot)).toEqual(APPROVED);

    bot.discord.failing = {};
    await hour(bot, 3 * DAY + 5);
    expect([stateOf(id), linesOf(bot)[0], buttonsOf(bot)]).toEqual(['draft', STAFF_STATES.draft, UNDECIDED]);
  });

  it('for the delete of a gone answer is made again until it works, with no staff channel set or the bot disabled', async () => {
    const { bot } = await inUse();
    db.prepare('DELETE FROM discord_saved_answers').run();
    configure({ enabled: false, staffChannelId: null });
    bot.discord.failing.remove = new Error('503');
    await hour(bot, 2 * DAY);
    expect(staffPosts(bot)).toHaveLength(1);

    bot.discord.failing = {};
    await hour(bot, 2 * DAY + 60);
    expect(staffPosts(bot)).toEqual([]);
    expect(db.prepare('SELECT * FROM discord_staff_posts').all()).toEqual([]);
  });

  it.each([[10008, 'Unknown Message'], [10003, 'Unknown Channel']])('for a delete with %i means that the post is gone', async (code, text) => {
    const { bot } = await inUse();
    db.prepare('DELETE FROM discord_saved_answers').run();
    bot.discord.failing.remove = refusal(code, text);
    await hour(bot, 2 * DAY);

    expect(db.prepare('SELECT * FROM discord_staff_posts').all()).toEqual([]);
  });

  it('because the user deleted the post decides nothing, and a new post comes when the answer changes', async () => {
    const { bot, id, answer } = await inUse();
    bot.discord.messages.delete(staffPost(bot).id);
    await hour(bot, 2 * DAY);
    expect([staffPosts(bot), stateOf(id)]).toEqual([[], 'in_use']);

    await press(bot, answer.id, ANNA, 'reopen');
    expect(linesOf(bot)[0]).toBe(STAFF_STATES.draft);
  });
});

describe('an event with nothing to post with', () => {
  it('leaves a staff post that waits to the event it belongs to', async () => {
    const { bot, id } = await inUse();
    const { id: postId } = staffPost(bot);
    const thread = { type: 'thread', id, parentId: HELP, creatorId: BOT, starter: null, name: 'Setup', archived: false };
    await bot.handle({ type: 'press', messageId: postId, userId: USER, action: 'reject' }, {
      // Discord tells of a thread change while the press waits for its answer.
      update: async () => { await bot.core.handle(thread); }
    });

    expect(linesOf(bot)[0]).toBe(STAFF_STATES.rejected);
  });
});
