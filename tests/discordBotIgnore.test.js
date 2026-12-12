import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT } = require('../src/config/discordBot');
const { FORGET_COMMAND, IGNORE_COMMAND, createBotCore, perform } = require('../src/discordBot/core');
const { FIXED_REPLIES, IGNORE_REPLIES, NOTE_SYSTEM } = require('../src/discordBot/persona');
const { sweepDiscordBot } = require('../src/utils/sweepDiscordBot');

const HELP = '123456789012345678';
const USER = '223456789012345678';
const BOT = '323456789012345678';
const ANNA = '423456789012345678';
const BEN = '433456789012345678';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const MINUTE = 60_000;
const YEAR = 366 * 24 * 60;
const QUESTION = 'How do I connect LM Studio to Formamorph?';
const FOLLOW_UP = 'It says connection refused on port 1234.';
const CALL = `<@${BOT}> which port does LM Studio use?`;
const IMAGES = [{ id: '1', url: 'https://cdn.example.test/error.png', contentType: 'image/png' }];

const PRICES = {
  [SONNET]: { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  [HAIKU]: { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }
};
const TABLES = [
  'discord_usage', 'discord_ceiling_pause', 'discord_replies', 'discord_limit_counts', 'discord_help_log', 'discord_notes',
  'discord_reactions', 'discord_pairs', 'discord_threads', 'discord_last_forget', 'discord_ignored_players', 'settings'
];
const PACK = { systemPrompts: { answer: 'unused', lookup: 'You are Morphie.' }, sections: [], changelog: [] };
const VERDICT = Object.freeze({ isSupportQuestion: true, answerable: true, needsHuman: false, explicit: false, title: 'LM Studio connection' });

const CONNECTED_AT = Date.parse('2026-12-10T12:00:00.000Z');
let clock;
let nextId;
let timers;

const snowflake = () => `9${String(nextId++).padStart(17, '0')}`;

/** A model that answers `Answer <n>` and writes `Note <n>`, remembering every request. `on*` run during their call. */
const fakeModel = ({ verdict = () => ({}), onAnswer = async () => {}, onNote = async () => {} } = {}) => {
  const requests = [];
  const of = (kind) => requests.filter((request) => request.kind === kind);
  return {
    requests,
    of,
    complete: async (request) => {
      const kind = request.system === NOTE_SYSTEM ? 'note' : request.model === HAIKU ? 'check' : 'answer';
      requests.push({ kind, text: request.messages[0].content });
      if (kind === 'answer') await onAnswer();
      if (kind === 'note') await onNote();
      const output = {
        note: { note: `Note ${of('note').length}` },
        check: kind === 'check' ? { ...VERDICT, ...verdict(request.messages[0].content) } : null,
        answer: { reply: `Answer ${of('answer').length}`, handoff: false, sectionId: null }
      }[kind];
      return { usage: { input: 10, output: 10, cacheWrite: 0, cacheRead: 0 }, output };
    }
  };
};

const makeBot = (model = fakeModel(), { threads = true } = {}) => {
  const logs = [];
  const posts = [];
  const post = async (entry) => {
    posts.push({ ...entry, id: snowflake() });
    return posts[posts.length - 1].id;
  };
  const port = {
    openThread: async () => { if (!threads) throw new Error('Missing Permissions'); },
    reply: post,
    send: post,
    react: async () => {}
  };
  const core = createBotCore({
    settings: () => Setting.get(DISCORD_BOT),
    writeSettings: (value) => Setting.set(DISCORD_BOT, value),
    helpPack: () => PACK,
    model,
    alert: async () => {},
    now: () => clock,
    log: (line) => logs.push(line),
    schedule: (fn, ms) => {
      const timer = { fn, at: clock.getTime() + ms, done: false };
      timers.push(timer);
      return timer;
    },
    cancel: (timer) => { timer.done = true; }
  });
  core.connected({ id: BOT, at: CONNECTED_AT });
  const send = (event) => core.handle(event, (actions) => perform(actions, port, { botId: BOT, now: () => clock, log: () => {} }));
  return { core, model, posts, logs, send };
};

const makeBotWith = (model, options) => () => makeBot(fakeModel(model), options);

/** Send a message at `minutes` and wait for its posts. */
const say = async (bot, minutes, extra = {}) => {
  const event = {
    type: 'message', id: snowflake(), channelId: HELP, parentId: null, authorId: ANNA, authorIsBot: false, content: QUESTION,
    replyTo: null, createdAt: CONNECTED_AT + minutes * MINUTE, ...extra
  };
  clock = new Date(event.createdAt + 3000);
  const before = bot.posts.length;
  const actions = await bot.send(event);
  return { event, actions, posts: bot.posts.slice(before) };
};

const inThread = (threadId, extra = {}) => ({ channelId: threadId, parentId: HELP, ...extra });

/** Run a member's command and return its private reply. */
const command = async (bot, name, userId = ANNA) => {
  const actions = await bot.core.handle({ type: 'command', name, subcommand: null, userId, isAdmin: false });
  expect(actions).toEqual([{ type: 'commandReply', content: expect.any(String) }]);
  return actions[0].content;
};
const ignoreMe = (bot, userId) => command(bot, IGNORE_COMMAND, userId);
const forgetMe = (bot, userId) => command(bot, FORGET_COMMAND, userId);

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** Move the clock to `minutes` after the gateway went live and run every timer due by then. */
const advance = async (minutes) => {
  clock = new Date(CONNECTED_AT + minutes * MINUTE);
  for (;;) {
    const due = timers.find((timer) => !timer.done && timer.at <= clock.getTime());
    if (!due) return;
    due.done = true;
    due.fn();
    await settle();
  }
};

const rows = (table, where = '1', ...params) => db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...params);
const ignoredIds = () => rows('discord_ignored_players').map((row) => row.player_id);
const logged = (event) => rows('discord_help_log', 'message_id = ?', event.id);
const configure = (changes) => Setting.set(DISCORD_BOT, { ...Setting.get(DISCORD_BOT), ...changes });

beforeEach(() => {
  for (const table of TABLES) db.prepare(`DELETE FROM ${table}`).run();
  Setting.set(DISCORD_BOT, {
    ...DISCORD_BOT_DEFAULT, enabled: true, channelId: HELP, userId: USER, prices: PRICES, dailyCeiling: 100, limits: { perHour: 50, perDay: 50 }
  });
  clock = new Date(CONNECTED_AT);
  nextId = 1;
  timers = [];
});

describe('/ignore-me', () => {
  it('turns on and then off, and each reply names the new state', async () => {
    const bot = makeBot();

    expect([await ignoreMe(bot), ignoredIds()]).toEqual([IGNORE_REPLIES.on, [ANNA]]);
    expect((await say(bot, 1)).posts).toEqual([]);
    expect([await ignoreMe(bot), ignoredIds()]).toEqual([IGNORE_REPLIES.off, []]);
    expect((await say(bot, 2)).posts).toHaveLength(1);
  });

  it('works while the bot is paused', async () => {
    configure({ paused: true });

    expect(await ignoreMe(makeBot())).toBe(IGNORE_REPLIES.on);
    expect(ignoredIds()).toEqual([ANNA]);
  });

  it('stores nothing for the user, and says so', async () => {
    expect(await ignoreMe(makeBot(), USER)).toBe(IGNORE_REPLIES.operator);
    expect(ignoredIds()).toEqual([]);
  });

  it('says that nothing changed when the database fails', async () => {
    const bot = makeBot();
    db.exec("CREATE TEMP TRIGGER fail_ignore BEFORE INSERT ON discord_ignored_players BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    try {
      expect(await ignoreMe(bot)).toBe(IGNORE_REPLIES.failed);
    } finally {
      db.exec('DROP TRIGGER fail_ignore');
    }
    expect(bot.logs).toEqual([expect.stringContaining('disk full')]);
  });
});

describe('an ignored player\'s post', () => {
  it('in the channel is logged, with no model call, no limit slot and no reply', async () => {
    const bot = makeBot();
    await ignoreMe(bot);
    const { event, actions } = await say(bot, 1, { images: IMAGES });

    expect([actions, bot.model.requests, rows('discord_limit_counts')]).toEqual([[], [], []]);
    expect(logged(event)).toMatchObject([{ content: QUESTION, screen: null }]);
  });

  it('in a thread she is already in gets the same silence', async () => {
    const bot = makeBot();
    const { event } = await say(bot, 1);
    await ignoreMe(bot);
    const before = bot.model.requests.length;
    const next = await say(bot, 2, inThread(event.id, { content: FOLLOW_UP, images: IMAGES }));

    expect([next.actions, bot.model.requests.length]).toEqual([[], before]);
    expect(logged(next.event)).toHaveLength(1);
  });

  it('gets no ⏳ over a limit', async () => {
    configure({ limits: { perHour: 1, perDay: 1 } });
    const bot = makeBot();
    await say(bot, 1);
    await ignoreMe(bot);

    expect((await say(bot, 2)).actions).toEqual([]);
  });

  it('changes nothing for another player', async () => {
    const bot = makeBot();
    await ignoreMe(bot);

    expect((await say(bot, 1, { authorId: BEN })).posts).toHaveLength(1);
  });

  it('loses the answer she is writing, and its limit slot, when the player turns it on meanwhile', async () => {
    let bot;
    bot = makeBot(fakeModel({ onAnswer: () => ignoreMe(bot) }));

    expect((await say(bot, 1)).posts).toEqual([]);
    expect(bot.model.of('answer')).toHaveLength(1);
    expect(rows('discord_limit_counts')).toEqual([]);
  });

  it('still makes a pair when the user answers it', async () => {
    const bot = makeBot();
    await ignoreMe(bot);
    const { event } = await say(bot, 1);
    const reply = await say(bot, 2, { authorId: USER, content: 'Turn on CORS in LM Studio.', replyTo: event.id });

    expect(rows('discord_pairs')).toMatchObject([{ kind: 'user', question_id: event.id, answer_id: reply.event.id }]);
    expect(logged(event)[0].screen).toBe('clean');
  });
});

describe('a call by an ignored player', () => {
  it('in the channel gets one answer in a thread, and the next plain post gets none', async () => {
    const bot = makeBot();
    await ignoreMe(bot);
    const call = await say(bot, 1, { content: CALL });
    const plain = await say(bot, 2, inThread(call.event.id, { content: FOLLOW_UP }));
    const inChannel = await say(bot, 3);

    expect(call.posts).toMatchObject([{ channelId: call.event.id, content: 'Answer 1' }]);
    expect([plain.posts, inChannel.posts, ignoredIds()]).toEqual([[], [], [ANNA]]);
    expect(rows('discord_limit_counts', "kind = 'answer'")).toMatchObject([{ player_id: ANNA }]);
  });

  it('in a thread works by a mention and by a Reply to her post, also after a restart', async () => {
    const first = makeBot();
    const { event, posts } = await say(first, 1);
    await ignoreMe(first);
    const bot = makeBot();
    const mention = await say(bot, 2, inThread(event.id, { content: CALL }));
    const reply = await say(bot, 3, inThread(event.id, { content: FOLLOW_UP, replyTo: posts[0].id }));
    const plain = await say(bot, 4, inThread(event.id, { content: FOLLOW_UP }));

    expect([mention, reply, plain].map((each) => each.posts.length)).toEqual([1, 1, 0]);
  });

  it('can hand off', async () => {
    const bot = makeBot(fakeModel({ verdict: () => ({ needsHuman: true }) }));
    await ignoreMe(bot);

    expect((await say(bot, 1, { content: CALL })).posts).toMatchObject([{ content: `${FIXED_REPLIES.handoff} <@${USER}>` }]);
  });

  it('keeps the short-message bar in the channel', async () => {
    const bot = makeBot();
    await ignoreMe(bot);

    expect((await say(bot, 1, { content: 'ok' })).actions).toEqual([]);
    expect((await say(bot, 2, { content: `<@${BOT}>` })).actions).toEqual([]);
    expect(bot.model.requests).toEqual([]);
  });

  describe('right after their own question in the channel', () => {
    const SHORT_CALL = `<@${BOT}> can you help with this?`;
    const EXPLICIT = 'A pasted scene that no model may see again.';
    const threadIdOf = ({ event }) => logged(event)[0].thread_id;
    const byText = { verdict: (request) => ({ explicit: request.includes(EXPLICIT) }) };

    it('reads the question, checks it first, and takes it into the thread', async () => {
      const bot = makeBot();
      await ignoreMe(bot);
      const old = await say(bot, 1, { content: 'Where is the wiki page for worlds?' });
      const asked = await say(bot, 20, { images: IMAGES });
      const call = await say(bot, 21, { content: SHORT_CALL });

      expect(bot.model.requests.map(({ kind }) => kind)).toEqual(['check', 'check', 'answer']);
      expect(bot.model.of('answer')[0].text).toContain(QUESTION);
      expect(bot.model.of('answer')[0].text).not.toContain('wiki page for worlds');
      expect(call.posts).toMatchObject([{ channelId: call.event.id }]);
      expect([old, asked].map(threadIdOf)).toEqual([null, call.event.id]);
      expect(logged(asked.event)[0].screen).toBe('clean');

      await say(bot, 60, inThread(call.event.id, { content: CALL }));
      expect(bot.model.of('answer')[1].text).toContain(QUESTION);
      // The user's Reply to the question counts in the thread.
      const reply = await say(bot, 61, { authorId: USER, content: 'Turn on CORS in LM Studio.', replyTo: asked.event.id });
      expect(threadIdOf(reply)).toBe(call.event.id);
    });

    it('keeps an explicit message out of every later request and out of the thread', async () => {
      const bot = makeBot(fakeModel(byText));
      await ignoreMe(bot);
      const explicit = await say(bot, 1, { content: EXPLICIT });
      const asked = await say(bot, 2);
      const call = await say(bot, 3, { content: SHORT_CALL });

      expect(call.posts).toMatchObject([{ content: 'Answer 1' }]);
      expect(bot.model.requests.filter(({ text }) => text.includes(EXPLICIT))).toHaveLength(1);
      expect([explicit, asked].map(threadIdOf)).toEqual([null, call.event.id]);
    });

    it.each([
      ['she stays silent', makeBotWith({ verdict: (text) => (text.includes('can you help') ? { isSupportQuestion: false } : {}) }), 0],
      ['the thread cannot open', makeBotWith({}, { threads: false }), 1]
    ])('takes nothing into a thread when %s', async (_, make, posts) => {
      const bot = make();
      await ignoreMe(bot);
      const asked = await say(bot, 1);
      const call = await say(bot, 2, { content: SHORT_CALL });

      expect([call.posts.length, threadIdOf(asked)]).toEqual([posts, null]);
    });

    it('stays quiet when the user answers the question while she writes', async () => {
      let bot;
      let asked;
      const onAnswer = () => bot.send({
        type: 'message', id: snowflake(), channelId: HELP, parentId: null, authorId: USER, authorIsBot: false,
        content: 'Turn on CORS in LM Studio.', replyTo: asked.event.id, createdAt: clock.getTime()
      });
      bot = makeBot(fakeModel({ onAnswer }));
      await ignoreMe(bot);
      asked = await say(bot, 1);

      expect((await say(bot, 2, { content: SHORT_CALL })).posts).toEqual([]);
    });

    it('stops at the daily ceiling that the first check reaches', async () => {
      // Each check costs 60 micros at Haiku's prices.
      configure({ dailyCeiling: 0.00005 });
      const bot = makeBot();
      await ignoreMe(bot);
      await say(bot, 1);

      expect((await say(bot, 2, { content: SHORT_CALL, images: IMAGES })).posts).toEqual([]);
      expect(bot.model.requests).toHaveLength(1);
      expect(rows('discord_limit_counts')).toEqual([]);
    });
  });

  it('gets its answer when the player turned it on while she wrote', async () => {
    let bot;
    bot = makeBot(fakeModel({ onAnswer: () => ignoreMe(bot) }));

    expect((await say(bot, 1, { content: CALL })).posts).toHaveLength(1);
    expect(ignoredIds()).toEqual([ANNA]);
  });
});

it('answers another member who calls her in a thread an ignored player started, with the player\'s posts as context', async () => {
  const bot = makeBot();
  const { event } = await say(bot, 1);
  await ignoreMe(bot);
  await say(bot, 2, inThread(event.id, { content: FOLLOW_UP }));
  const ben = await say(bot, 3, inThread(event.id, { authorId: BEN, content: CALL }));

  expect(ben.posts).toHaveLength(1);
  expect(bot.model.of('answer')[1].text).toContain(FOLLOW_UP);
});

describe('the note of an ignored player', () => {
  it('is deleted by turning it on', async () => {
    const bot = makeBot();
    await say(bot, 1);
    await say(bot, 1, { authorId: BEN });
    await advance(12);
    expect(rows('discord_notes')).toHaveLength(2);
    await ignoreMe(bot);

    expect(rows('discord_notes').map((row) => row.player_id)).toEqual([BEN]);
  });

  it('is not written when the conversation before it ends, nor after a call, nor after a restart', async () => {
    const bot = makeBot();
    await say(bot, 1);
    await ignoreMe(bot);
    await advance(12);
    await say(bot, 13, { content: CALL });
    await advance(30);
    makeBot(bot.model).core.restoreNotes();
    await advance(60);

    expect(bot.model.of('answer')).toHaveLength(2);
    expect([bot.model.of('note'), rows('discord_notes')]).toEqual([[], []]);
  });

  it('is not kept when the player turns it on while the model writes it', async () => {
    let bot;
    bot = makeBot(fakeModel({ onNote: () => ignoreMe(bot) }));
    await say(bot, 1);
    await advance(12);

    expect(bot.model.of('note')).toHaveLength(1);
    expect(rows('discord_notes')).toEqual([]);
  });

  it('does not come back when the player turns it on and off while the model rewrites it', async () => {
    let bot;
    const toggles = [async () => {}, async () => { await ignoreMe(bot); await ignoreMe(bot); }];
    bot = makeBot(fakeModel({ onNote: () => toggles.shift()() }));
    await say(bot, 1);
    await advance(12);
    expect(rows('discord_notes')).toMatchObject([{ note: 'Note 1' }]);
    await say(bot, 13);
    await advance(24);

    expect(bot.model.of('note')[1].text).toContain('Note 1');
    expect([ignoredIds(), rows('discord_notes')]).toEqual([[], []]);
  });

  it('is written again after the player turns replies back on', async () => {
    const bot = makeBot();
    await ignoreMe(bot);
    await ignoreMe(bot);
    await say(bot, 1);
    await advance(12);

    expect(rows('discord_notes')).toMatchObject([{ player_id: ANNA }]);
  });
});

describe('the setting', () => {
  it('stays after /forget-me, whose reply says so only to an ignored player', async () => {
    const bot = makeBot();
    const plain = await forgetMe(bot, BEN);
    await ignoreMe(bot);
    await say(bot, 1);

    expect(plain).not.toContain(IGNORE_REPLIES.kept);
    expect(await forgetMe(bot)).toBe(`${plain} ${IGNORE_REPLIES.kept}`);
    expect([ignoredIds(), rows('discord_help_log')]).toEqual([[ANNA], []]);
    expect((await say(bot, 2)).posts).toEqual([]);
  });

  it('stays after a restart and the retention sweep', async () => {
    const bot = makeBot();
    await ignoreMe(bot);
    await say(bot, 1);
    sweepDiscordBot(new Date(CONNECTED_AT + YEAR * MINUTE).toISOString());

    expect(rows('discord_help_log')).toEqual([]);
    expect((await say(makeBot(), YEAR)).posts).toEqual([]);
  });
});
