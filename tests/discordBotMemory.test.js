import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { servingEmbedder } from './discordEmbedder.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT } = require('../src/config/discordBot');
const { FORGET_COMMAND, createBotCore, perform } = require('../src/discordBot/core');
const { FIXED_REPLIES, NOTE_SYSTEM } = require('../src/discordBot/persona');
const { SEARCH_PAST_ANSWERS } = require('../src/discordBot/pastAnswers');
const { sweepDiscordBot } = require('../src/utils/sweepDiscordBot');

const HELP = '123456789012345678';
const USER = '223456789012345678';
const BOT = '323456789012345678';
const ANNA = '423456789012345678';
const BEN = '433456789012345678';
const CARL = '443456789012345678';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const MINUTE = 60_000;
const DAY_MINUTES = 24 * 60;
const MODEL = 'test-bag-of-words';
const DIMS = 64;

const PRICES = {
  [SONNET]: { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  [HAIKU]: { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }
};
const TABLES = [
  'discord_usage', 'discord_ceiling_pause', 'discord_replies', 'discord_limit_counts', 'discord_help_log',
  'discord_notes', 'discord_reactions', 'discord_answer_sources', 'discord_pairs', 'discord_last_forget', 'settings'
];

const GUIDE_SECTION = {
  id: 'Setup#connect-lm-studio',
  page: 'Setup',
  heading: 'Connect LM Studio',
  label: 'Connect LM Studio',
  trail: ['Setup'],
  text: 'To connect LM Studio, start its server on port 1234 and pick LM Studio in Settings.',
  wikiUrl: 'https://example.test/wiki/Setup#connect-lm-studio'
};
const PACK = { model: MODEL, dims: DIMS, systemPrompts: { answer: 'unused', lookup: 'You are Morphie.' }, sections: [GUIDE_SECTION], changelog: [] };
const ANSWERABLE = Object.freeze({ isSupportQuestion: true, answerable: true, needsHuman: false, explicit: false });
const USAGE = { input: 10, output: 10, cacheWrite: 0, cacheRead: 0 };

const FILLER = new Set(['how', 'do', 'i', 'the', 'to', 'a', 'it', 'my', 'is', 'in', 'on', 'what', 'and', 'you', 'can', 'for', 'still', 'with']);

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

const fakeEmbedder = (embed = async (text) => bagOfWords(text)) => servingEmbedder({ model: MODEL, embed });

/**
 * A model that lets every check through, answers `Answer <n>`, and writes `Note <n>`, remembering each request.
 *
 * @param {Object} [options]
 * @param {Function} [options.verdict] - The check's verdict for a request
 * @param {Function} [options.reply] - The answer's output for the nth answer
 * @param {Function} [options.onAnswer] - Runs during each answer call, with its request
 * @param {Function} [options.onNote] - Runs during each note call, with its request
 */
const fakeModel = ({ verdict = () => ANSWERABLE, reply = (n) => ({ reply: `Answer ${n}`, handoff: false, sectionId: null }), onAnswer, onNote } = {}) => {
  const checks = [];
  const answers = [];
  const notes = [];
  return {
    checks,
    answers,
    notes,
    complete: async (request) => {
      if (request.system === NOTE_SYSTEM) {
        notes.push(request);
        if (onNote) await onNote(request);
        return { usage: USAGE, output: { note: `Note ${notes.length}` } };
      }
      if (request.model === HAIKU) {
        checks.push(request);
        return { usage: USAGE, output: verdict(request) };
      }
      answers.push(request);
      if (onAnswer) await onAnswer(request);
      return { usage: USAGE, output: reply(answers.length) };
    }
  };
};

const CONNECTED_AT = Date.parse('2026-12-10T12:00:00.000Z');
let clock;
let nextId;
let timers;
let alerts;

/** Timers the cores set, run by `advance`. */
const schedule = (fn, ms) => {
  const timer = { fn, at: clock.getTime() + ms, done: false };
  timers.push(timer);
  return timer;
};
const cancel = (timer) => { timer.done = true; };

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** Move the clock to `minutes` after the gateway went live and run every timer due by then, in order. */
const advance = async (minutes) => {
  clock = new Date(CONNECTED_AT + minutes * MINUTE);
  for (;;) {
    const due = timers.filter((timer) => !timer.done && timer.at <= clock.getTime()).sort((a, b) => a.at - b.at)[0];
    if (!due) return;
    due.done = true;
    due.fn();
    await settle();
  }
};

const makeCore = (model = fakeModel(), embedder = fakeEmbedder()) => {
  const logs = [];
  const core = createBotCore({
    settings: () => Setting.get(DISCORD_BOT),
    writeSettings: (value) => Setting.set(DISCORD_BOT, value),
    helpPack: () => PACK,
    model,
    embedder,
    alert: async (alert) => { alerts.push(alert); },
    now: () => clock,
    log: (line) => logs.push(line),
    schedule,
    cancel
  });
  core.connected({ id: BOT, at: CONNECTED_AT });
  return { core, model, logs };
};

/** A server where the bot may not open threads, so its answers stay in the channel, under the channel's conversation rule. */
const noThreads = async () => { throw new Error('Missing Permissions'); };

const snowflake = () => `9${String(nextId++).padStart(17, '0')}`;

/**
 * Hand a message, `minutes` after the gateway went live, to the core and post what it returns 3 seconds later.
 *
 * @returns {Promise<{ event: Object, actions: Object[], posted: string[] }>}
 */
const say = async (core, minutes, extra = {}) => {
  const event = {
    type: 'message',
    id: snowflake(),
    channelId: HELP,
    parentId: null,
    authorId: ANNA,
    authorIsBot: false,
    content: 'How do I connect LM Studio to Formamorph?',
    replyTo: null,
    hasImage: false,
    createdAt: CONNECTED_AT + minutes * MINUTE,
    ...extra
  };
  clock = new Date(event.createdAt + 3000);
  const actions = await core.handle(event);
  const posted = [];
  const post = async () => {
    const id = snowflake();
    posted.push(id);
    return id;
  };
  await perform(actions, { openThread: noThreads, reply: post, send: post, react: async () => {} }, { botId: BOT, now: () => clock, log: () => {} });
  return { event, actions, posted };
};

const press = (core, messageId, userId, action = 'up') => core.handle({ type: 'press', messageId, userId, action });

const forgetMe = (core, userId) => core.handle({ type: 'command', name: FORGET_COMMAND, subcommand: null, userId, isAdmin: false });

const rows = (table, where = '1', ...params) => db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...params);
const pairs = () => rows('discord_pairs').map(({ kind, question_id: questionId, answer_id: answerId }) => ({ kind, questionId, answerId }));
const userTurn = (request) => request.messages[0].content;

const configure = (changes = {}) => Setting.set(DISCORD_BOT, {
  ...DISCORD_BOT_DEFAULT, enabled: true, channelId: HELP, userId: USER, prices: PRICES, dailyCeiling: 100,
  limits: { perHour: 50, perDay: 50 }, ...changes
});

beforeEach(() => {
  for (const table of TABLES) db.prepare(`DELETE FROM ${table}`).run();
  configure();
  nextId = 1;
  timers = [];
  alerts = [];
});

describe('the player note', () => {
  it('is written by the check model once the conversation has been quiet for 10 minutes, from the conversation', async () => {
    const { core, model } = makeCore();
    await say(core, 1);
    await advance(10);
    expect(model.notes).toHaveLength(0);

    await advance(12);
    expect(model.notes).toHaveLength(1);
    expect(model.notes[0].model).toBe(HAIKU);
    expect(userTurn(model.notes[0])).toContain('Member: How do I connect LM Studio to Formamorph?');
    expect(userTurn(model.notes[0])).toContain('Morphie: Answer 1');
    expect(db.prepare('SELECT note FROM discord_notes WHERE player_id = ?').get(ANNA).note).toBe('Note 1');
  });

  it('waits while the player keeps talking, then reads the whole conversation once', async () => {
    const { core, model } = makeCore();
    await say(core, 1);
    await say(core, 9, { content: 'It still says connection refused.' });
    await advance(12);
    expect(model.notes).toHaveLength(0);

    await advance(20);
    expect(model.notes).toHaveLength(1);
    expect(userTurn(model.notes[0])).toContain('Member: It still says connection refused.');
    expect(userTurn(model.notes[0])).toContain('Morphie: Answer 2');
  });

  it('waits for a message the bot did not answer, too', async () => {
    const { core, model } = makeCore();
    await say(core, 1);
    await say(core, 8, { content: 'ok' });
    await advance(12);
    expect(model.notes).toHaveLength(0);

    await advance(19);
    expect(model.notes).toHaveLength(1);
  });

  it('waits for the user\'s messages in the conversation, and reads them', async () => {
    const { core, model } = makeCore();
    await say(core, 1);
    await say(core, 8, { authorId: USER, content: `<@${ANNA}> did restarting LM Studio help?` });
    await advance(12);
    expect(model.notes).toHaveLength(0);

    await advance(19);
    expect(model.notes).toHaveLength(1);
    expect(userTurn(model.notes[0])).toContain(`Operator: <@${ANNA}> did restarting LM Studio help?`);
  });

  it('is not written when every message of the conversation was deleted', async () => {
    const { core, model } = makeCore();
    const anna = await say(core, 1);
    await core.handle({ type: 'delete', ids: [anna.event.id, ...anna.posted] });
    await advance(12);

    expect(model.notes).toHaveLength(0);
  });

  it('reaches the next answer as quoted data, and never the system prompt', async () => {
    const { core, model } = makeCore();
    await say(core, 1);
    await advance(12);
    await say(core, 60, { content: 'New question: where do my saves go?' });

    expect(userTurn(model.answers[1])).toContain('<player_note>\nNote 1\n</player_note>');
    expect(model.answers[1].system).not.toContain('Note 1');
  });

  it('gives the note writer its note from before, and only what came after it', async () => {
    const { core, model } = makeCore();
    await say(core, 1);
    await advance(12);
    await say(core, 60, { content: 'New question: where do my saves go?' });
    await advance(72);

    expect(userTurn(model.notes[1])).toContain('<player_note>\nNote 1\n</player_note>');
    expect(userTurn(model.notes[1])).not.toContain('connect LM Studio');
    expect(db.prepare('SELECT note FROM discord_notes WHERE player_id = ?').get(ANNA).note).toBe('Note 2');
  });

  it('is written for a conversation that ended while the bot was stopped, from a timer rebuilt at start', async () => {
    const first = makeCore();
    await say(first.core, 1);
    // The process stops: its timers go with it.
    timers = [];

    const { core, model } = makeCore();
    await advance(30);
    expect(model.notes).toHaveLength(0);
    core.restoreNotes();
    await advance(30);
    expect(model.notes).toHaveLength(1);
  });

  it('is written when a conversation open at a restart goes quiet, and not before', async () => {
    const first = makeCore();
    await say(first.core, 1);
    timers = [];

    const { core, model } = makeCore();
    await advance(5);
    core.restoreNotes();
    await advance(11);
    expect(model.notes).toHaveLength(0);
    await advance(12);
    expect(model.notes).toHaveLength(1);
  });

  it('is not written for a player the bot never posted to', async () => {
    const silent = fakeModel({ verdict: () => ({ ...ANSWERABLE, isSupportQuestion: false }) });
    const { core } = makeCore(silent);
    await say(core, 1, { content: 'Loving the new world I found today.' });
    await say(core, 3, { content: 'Anyone else playing the dragon one?' });
    await advance(30);
    core.restoreNotes();
    await advance(60);

    expect(silent.checks).toHaveLength(2);
    expect(silent.notes).toHaveLength(0);
  });

  it('records its call as usage that counts toward the ceiling, and alerts when it reaches it', async () => {
    // A check (60) and an answer (180) stay under 250 micro-dollars; the note's 60 reaches it.
    configure({ dailyCeiling: 0.00025 });
    const { core, model } = makeCore();
    await say(core, 1);
    expect(alerts).toHaveLength(0);
    await advance(12);

    expect(model.notes).toHaveLength(1);
    expect(rows('discord_usage', "kind = 'note'")).toMatchObject([{ player_id: ANNA, model: HAIKU, cost_micros: 60 }]);
    expect(alerts).toHaveLength(1);
    const after = await say(core, 13, { content: 'One more question about LM Studio ports?' });
    expect(after.actions).toEqual([]);
  });

  it('never reads a message the bot declined as explicit', async () => {
    const model = fakeModel({ verdict: (request) => ({ ...ANSWERABLE, explicit: userTurn(request).includes('EXPLICIT') }) });
    const { core } = makeCore(model);
    await say(core, 1);
    await say(core, 2, { content: 'EXPLICIT pasted story text here' });
    await advance(15);

    expect(model.notes).toHaveLength(1);
    expect(userTurn(model.notes[0])).not.toContain('EXPLICIT');
    expect(userTurn(model.notes[0])).toContain('Member: How do I connect LM Studio');
  });
});

describe('past answers', () => {
  /** Anna asks, and the user replies to her question; returns the ids. */
  const userAnswers = async (core) => {
    const anna = await say(core, 1);
    const user = await say(core, 2, { authorId: USER, content: 'Turn on CORS in LM Studio, then restart its server.', replyTo: anna.event.id });
    return { question: anna.event.id, answer: user.event.id };
  };

  it('pair a player message with the user\'s Discord reply to it', async () => {
    const { core } = makeCore();
    const { question, answer } = await userAnswers(core);

    expect(pairs()).toEqual([{ kind: 'user', questionId: question, answerId: answer }]);
  });

  it('pair the user\'s next message in the conversation with the player\'s newest question, once', async () => {
    const { core } = makeCore();
    await say(core, 1, { content: 'My LM Studio will not connect.' });
    const second = await say(core, 3, { content: 'It says connection refused on port 1234.' });
    const viaBot = await say(core, 4, { authorId: USER, content: 'Turn on CORS in LM Studio.', replyTo: second.posted[0] });
    await say(core, 5, { authorId: USER, content: `<@${ANNA}> and restart the server after.` });

    expect(pairs()).toEqual([{ kind: 'user', questionId: second.event.id, answerId: viaBot.event.id }]);
  });

  it('pair a mention of the player with their open question', async () => {
    const { core } = makeCore();
    const anna = await say(core, 1);
    const mention = await say(core, 3, { authorId: USER, content: `<@${ANNA}> turn on CORS in LM Studio.` });

    expect(pairs()).toEqual([{ kind: 'user', questionId: anna.event.id, answerId: mention.event.id }]);
  });

  it('leave a mention after the conversation went quiet out', async () => {
    const { core } = makeCore();
    await say(core, 1);
    await say(core, 30, { authorId: USER, content: `<@${ANNA}> turn on CORS in LM Studio.` });

    expect(pairs()).toEqual([]);
  });

  it('leave a user message that neither replies to nor mentions a player out', async () => {
    const { core } = makeCore();
    await say(core, 1);
    await say(core, 2, { authorId: USER, content: 'Turn on CORS in LM Studio.' });

    expect(pairs()).toEqual([]);
  });

  it('never pair a question the bot declined as explicit', async () => {
    const model = fakeModel({ verdict: (request) => ({ ...ANSWERABLE, explicit: userTurn(request).includes('EXPLICIT') }) });
    const { core } = makeCore(model);
    const paste = await say(core, 1, { content: 'EXPLICIT pasted story text here' });
    await say(core, 2, { authorId: USER, content: 'Please do not paste that here.', replyTo: paste.event.id });

    expect(pairs()).toEqual([]);
  });

  it('reach the check and the answer by vector, below the guide sections, with the guide named the winner', async () => {
    const { core, model } = makeCore();
    await userAnswers(core);
    await say(core, 30, { authorId: BEN, content: 'LM Studio connection refused, how do I connect it?' });

    const [check, answer] = [userTurn(model.checks[1]), userTurn(model.answers[1])];
    for (const content of [check, answer]) {
      expect(content).toContain('<past_answer id="1" from="operator">\n<question>\nHow do I connect LM Studio to Formamorph?\n</question>\n<answer>\nTurn on CORS in LM Studio, then restart its server.\n</answer>');
    }
    expect(answer.indexOf(`<section id="${GUIDE_SECTION.id}">`)).toBeGreaterThan(-1);
    expect(answer.indexOf(`<section id="${GUIDE_SECTION.id}">`)).toBeLessThan(answer.indexOf('<past_answer'));
    expect(model.answers[1].system).toContain('When a past answer disagrees with a guide section, follow the guide.');
  });

  it('do not reach an unrelated question', async () => {
    const { core, model } = makeCore();
    await userAnswers(core);
    await say(core, 30, { authorId: BEN, content: 'Where can I change the font size of stories?' });

    expect(userTurn(model.answers[1])).not.toContain('<past_answer');
  });

  it('are searched by their own tool, which returns each pair once', async () => {
    const results = [];
    const model = fakeModel({
      onAnswer: async (request) => {
        if (!userTurn(request).includes('font size')) return;
        results.push(await request.runTool(SEARCH_PAST_ANSWERS, { search: 'enable CORS for LM Studio server' }));
        results.push(await request.runTool(SEARCH_PAST_ANSWERS, { search: 'enable CORS for LM Studio server' }));
      }
    });
    const { core } = makeCore(model);
    await userAnswers(core);
    await say(core, 30, { authorId: BEN, content: 'Where can I change the font size of stories?' });

    expect(results[0]).toEqual({ isError: false, content: expect.stringContaining('Turn on CORS in LM Studio, then restart its server.') });
    expect(results[1].content).not.toContain('<past_answer');
  });

  it('stored while the query model was down are embedded at start, and found after', async () => {
    const first = makeCore(fakeModel(), fakeEmbedder(async () => null));
    await userAnswers(first.core);
    expect(rows('discord_pairs')[0].vector_model).toBeNull();

    const { core, model } = makeCore();
    await core.followModel(MODEL);
    expect(rows('discord_pairs')[0].vector_model).toBe(MODEL);
    await say(core, 30, { authorId: BEN, content: 'LM Studio connection refused, how do I connect it?' });

    expect(userTurn(model.answers[0])).toContain('<past_answer id="1" from="operator">');
  });

  it('follow an edit to the user\'s answer', async () => {
    const { core, model } = makeCore();
    const { answer } = await userAnswers(core);
    await core.handle({ type: 'edit', id: answer, content: 'Pick the Vulkan runtime in the GPU menu.' });
    await say(core, 30, { authorId: BEN, content: 'Which GPU runtime, Vulkan or CUDA?' });

    expect(userTurn(model.answers[1])).toContain('<answer>\nPick the Vulkan runtime in the GPU menu.\n</answer>');
  });
});

describe('a bot answer as a past answer', () => {
  it('joins with a 👍 from the player it answered, and leaves when a second press takes it off', async () => {
    const { core } = makeCore();
    const anna = await say(core, 1);
    await press(core, anna.posted[0], ANNA);
    expect(pairs()).toEqual([{ kind: 'bot', questionId: anna.event.id, answerId: anna.posted[0] }]);

    await press(core, anna.posted[0], ANNA);
    expect(pairs()).toEqual([]);
  });

  it('joins with a 👍 from the user, and not from anyone else or with a 👎', async () => {
    const { core } = makeCore();
    const anna = await say(core, 1);
    await press(core, anna.posted[0], BEN);
    await press(core, anna.posted[0], ANNA, 'down');
    expect(pairs()).toEqual([]);

    await press(core, anna.posted[0], USER);
    expect(pairs()).toEqual([{ kind: 'bot', questionId: anna.event.id, answerId: anna.posted[0] }]);
  });

  it('reaches a later answer with every part, as Morphie\'s', async () => {
    const long = `${'First part. '.repeat(170)}\n\n${'Second part about CORS. '.repeat(80)}`;
    const model = fakeModel({ reply: (n) => ({ reply: n === 1 ? long : 'Answer', handoff: false, sectionId: null }) });
    const { core } = makeCore(model);
    const anna = await say(core, 1);
    expect(anna.posted).toHaveLength(2);
    await press(core, anna.posted[1], ANNA);
    await say(core, 30, { authorId: BEN, content: 'How do I connect LM Studio to Formamorph?' });

    const content = userTurn(model.answers[1]);
    expect(content).toContain('<past_answer id="1" from="morphie">');
    expect(content).toContain('Second part about CORS.');
  });

  it('never joins as a handoff', async () => {
    const model = fakeModel({ reply: () => ({ reply: 'Not sure, calling a human.', handoff: true, sectionId: null }) });
    const { core } = makeCore(model);
    const anna = await say(core, 1);
    await press(core, anna.posted[0], ANNA);

    expect(pairs()).toEqual([]);
  });
});

describe('/forget-me', () => {
  /** Anna and Ben each talk with the bot; the user answers Anna; Anna 👍s her answer and 👎s Ben's. */
  const history = async (core) => {
    const anna = await say(core, 1);
    const user = await say(core, 2, { authorId: USER, content: 'Turn on CORS in LM Studio, then restart its server.', replyTo: anna.event.id });
    const ben = await say(core, 3, { authorId: BEN, content: 'How do I import a world file?' });
    await press(core, anna.posted[0], ANNA);
    await press(core, anna.posted[0], BEN, 'down');
    await press(core, ben.posted[0], ANNA, 'down');
    await press(core, ben.posted[0], BEN);
    await advance(20);
    return { anna, user, ben };
  };

  it('deletes every row about the player and keeps the user\'s reply without the question', async () => {
    const { core, model } = makeCore();
    const { anna, user, ben } = await history(core);
    expect(rows('discord_notes', 'player_id = ?', ANNA)).toHaveLength(1);
    const cost = db.prepare('SELECT SUM(cost_micros) AS total FROM discord_usage').get().total;

    const actions = await forgetMe(core, ANNA);

    expect(actions).toEqual([{ type: 'commandReply', content: expect.stringContaining('Done.') }]);
    // What the policy's /forget-me paragraph promises beyond the deletes.
    expect(actions[0].content).toMatch(/cost stay, with nothing that links them to you/);
    expect(actions[0].content).toMatch(/your messages from past answers\. The operator's replies stay, without your messages/);
    expect(rows('discord_notes', 'player_id = ?', ANNA)).toEqual([]);
    expect(rows('discord_help_log', 'author_id = ? OR message_id = ?', ANNA, anna.posted[0])).toEqual([]);
    expect(rows('discord_replies', 'player_id = ?', ANNA)).toEqual([]);
    expect(rows('discord_reactions', 'user_id = ? OR message_id = ?', ANNA, anna.posted[0])).toEqual([]);
    expect(rows('discord_limit_counts', 'player_id = ?', ANNA)).toEqual([]);
    expect(rows('discord_usage', 'player_id = ?', ANNA)).toEqual([]);
    expect(rows('discord_usage', 'message_id = ?', anna.event.id)).toEqual([]);
    expect(db.prepare('SELECT SUM(cost_micros) AS total FROM discord_usage').get().total).toBe(cost);
    expect(pairs()).toEqual([
      { kind: 'user', questionId: null, answerId: user.event.id },
      { kind: 'bot', questionId: ben.event.id, answerId: ben.posted[0] }
    ]);
    expect(rows('discord_help_log', 'message_id = ?', user.event.id)).toHaveLength(1);

    // Ben's rows stay.
    expect(rows('discord_notes', 'player_id = ?', BEN)).toHaveLength(1);
    expect(rows('discord_help_log', 'message_id IN (?, ?)', ben.event.id, ben.posted[0])).toHaveLength(2);
    expect(rows('discord_reactions', 'user_id = ?', BEN)).toHaveLength(1);
    expect(rows('discord_usage', 'player_id = ?', BEN).length).toBeGreaterThan(0);

    // The user's reply still teaches, without Anna's question.
    await say(core, 60, { authorId: CARL, content: 'LM Studio CORS setting, where do I turn it on?' });
    const content = userTurn(model.answers[model.answers.length - 1]);
    expect(content).toContain('<past_answer id="1" from="operator">\n<answer>\nTurn on CORS in LM Studio, then restart its server.\n</answer>');
    expect(content).not.toContain('How do I connect LM Studio to Formamorph?');
  });

  it('removes a bot answer the player 👍\'d from the past answers', async () => {
    const { core } = makeCore();
    const ben = await say(core, 1, { authorId: BEN, content: 'How do I import a world file?' });
    await press(core, ben.posted[0], BEN);
    await forgetMe(core, BEN);

    expect(pairs()).toEqual([]);
  });

  it('stops a note that was waiting', async () => {
    const { core, model } = makeCore();
    await say(core, 1);
    await forgetMe(core, ANNA);
    await advance(30);

    expect(model.notes).toHaveLength(0);
    expect(rows('discord_notes')).toEqual([]);
  });

  it('wins over a note the model is writing at that moment', async () => {
    let core;
    const model = fakeModel({ onNote: () => forgetMe(core, ANNA) });
    ({ core } = makeCore(model));
    await say(core, 1);
    await advance(12);

    expect(model.notes).toHaveLength(1);
    expect(rows('discord_notes')).toEqual([]);
    expect(rows('discord_usage', "kind = 'note'")).toMatchObject([{ player_id: null }]);
  });

  it('wins over that note also when the player posts again before it comes', async () => {
    let core;
    const model = fakeModel({
      onNote: async () => {
        if (model.notes.length > 1) return;
        await forgetMe(core, ANNA);
        await say(core, 13, { content: 'Where do I change the font size?' });
      }
    });
    ({ core } = makeCore(model));
    await say(core, 1);
    await advance(12);

    expect(model.notes).toHaveLength(1);
    expect(rows('discord_help_log', 'author_id = ?', ANNA)).toHaveLength(1);
    expect(rows('discord_notes')).toEqual([]);
    expect(rows('discord_usage', "kind = 'note'")).toMatchObject([{ player_id: null }]);
  });

  it('takes the player\'s mentions and reply links out of the user\'s replies, and leaves everyone else\'s (Q44)', async () => {
    const { core } = makeCore();
    const anna = await say(core, 1);
    const ben = await say(core, 2, { authorId: BEN, content: 'How do I import a world file?' });
    const toAnna = await say(core, 3, {
      authorId: USER, content: `<@!${ANNA}> turn on CORS. <@${BEN}> same fix as <@${ANNA}>.`, replyTo: anna.event.id
    });
    const toPost = await say(core, 4, { authorId: USER, content: `<@${ANNA}> then restart it.`, replyTo: anna.posted[0] });
    const toBen = await say(core, 5, { authorId: USER, content: 'Use the Import button.', replyTo: ben.event.id });
    await forgetMe(core, ANNA);

    const row = (event) => db.prepare('SELECT content, reply_to AS replyTo FROM discord_help_log WHERE message_id = ?').get(event.event.id);
    expect(row(toAnna)).toEqual({ content: `@player turn on CORS. <@${BEN}> same fix as @player.`, replyTo: null });
    expect(row(toPost)).toEqual({ content: '@player then restart it.', replyTo: null });
    expect(row(toBen)).toEqual({ content: 'Use the Import button.', replyTo: ben.event.id });
    expect(db.prepare('SELECT COUNT(*) AS n FROM discord_help_log WHERE instr(content, ?) > 0').get(ANNA).n).toBe(0);
  });

  it('deletes nothing when the user runs it', async () => {
    const { core } = makeCore();
    const anna = await say(core, 1);
    await say(core, 2, { authorId: USER, content: 'Turn on CORS in LM Studio.', replyTo: anna.event.id });
    const before = rows('discord_help_log').length;
    await forgetMe(core, USER);

    expect(rows('discord_help_log')).toHaveLength(before);
    expect(pairs()).toHaveLength(1);
  });
});

describe('a deleted player message (Q38)', () => {
  it('while its pair is embedded leaves the user\'s reply alone, with nothing of the question', async () => {
    let core;
    let asked = null;
    const embed = async (text) => {
      const id = asked;
      asked = null;
      if (id) await core.handle({ type: 'delete', ids: [id] });
      return bagOfWords(text);
    };
    ({ core } = makeCore(fakeModel(), fakeEmbedder(embed)));
    const anna = await say(core, 1);
    asked = anna.event.id;
    const user = await say(core, 2, { authorId: USER, content: 'Turn on CORS in LM Studio.', replyTo: anna.event.id });

    expect(asked).toBeNull();
    expect(pairs()).toEqual([{ kind: 'user', questionId: null, answerId: user.event.id }]);
    expect(db.prepare('SELECT question_vector FROM discord_pairs').get().question_vector).toBeNull();
  });

  it('leaves the user\'s pair without the question, and keeps the bot\'s reply', async () => {
    const { core } = makeCore();
    const anna = await say(core, 1);
    const user = await say(core, 2, { authorId: USER, content: 'Turn on CORS in LM Studio.', replyTo: anna.event.id });
    await core.handle({ type: 'delete', ids: [anna.event.id] });

    expect(pairs()).toEqual([{ kind: 'user', questionId: null, answerId: user.event.id }]);
    expect(rows('discord_pairs')[0].question_vector).toBeNull();
    expect(rows('discord_help_log', 'message_id = ?', anna.posted[0])).toHaveLength(1);
  });

  it('removes the bot answer built on it from the past answers', async () => {
    const { core } = makeCore();
    const anna = await say(core, 1);
    await press(core, anna.posted[0], ANNA);
    await core.handle({ type: 'delete', ids: [anna.event.id] });

    expect(pairs()).toEqual([]);
    expect(rows('discord_reactions')).toHaveLength(1);
  });

  it('when it is the user\'s answer, removes the pair', async () => {
    const { core } = makeCore();
    const anna = await say(core, 1);
    const user = await say(core, 2, { authorId: USER, content: 'Turn on CORS in LM Studio.', replyTo: anna.event.id });
    await core.handle({ type: 'delete', ids: [user.event.id] });

    expect(pairs()).toEqual([]);
  });
});

describe('the retention sweep', () => {
  const at = (days) => new Date(CONNECTED_AT + days * DAY_MINUTES * MINUTE).toISOString();

  /** An old conversation with every kind of row, then a recent one. */
  const twoConversations = async (core) => {
    const anna = await say(core, 1);
    const user = await say(core, 2, { authorId: USER, content: 'Turn on CORS in LM Studio, then restart its server.', replyTo: anna.event.id });
    const ben = await say(core, 3, { authorId: BEN, content: 'How do I import a world file?' });
    const notice = await say(core, 4, { authorId: USER, content: 'Heads up: 3.12 is out with a new import button.' });
    await press(core, ben.posted[0], BEN);
    await advance(20);
    await core.handle({ type: 'command', name: 'morphie', subcommand: 'pause', userId: USER, isAdmin: true });
    await core.handle({ type: 'command', name: 'morphie', subcommand: 'resume', userId: USER, isAdmin: true });
    // A late 👍, 100 days after the post: it goes with the post.
    clock = new Date(at(100));
    await press(core, ben.posted[0], USER);
    const recent = await say(core, 150 * DAY_MINUTES, { authorId: CARL, content: 'How do I import a world file from a friend?' });
    return { anna, user, ben, notice, recent };
  };

  it('removes rows older than 180 days and keeps the user\'s own rows, their pairs, and newer rows', async () => {
    const { core } = makeCore();
    const { anna, user, notice, recent } = await twoConversations(core);
    db.prepare('INSERT INTO discord_ceiling_pause (day, paused_at) VALUES (?, ?)').run(at(0).slice(0, 10), at(0));

    const deleted = sweepDiscordBot(at(181));

    expect(deleted).toBeGreaterThan(0);
    expect(rows('discord_help_log').map((row) => row.message_id).sort()).toEqual(
      [anna.event.id, user.event.id, notice.event.id, recent.event.id, ...recent.posted].sort()
    );
    expect(pairs()).toEqual([{ kind: 'user', questionId: anna.event.id, answerId: user.event.id }]);
    expect(rows('discord_replies').map((row) => row.message_id)).toEqual(recent.posted);
    for (const table of ['discord_notes', 'discord_reactions', 'discord_ceiling_pause']) expect(rows(table)).toEqual([]);
    expect(rows('discord_usage').every((row) => row.player_id === CARL)).toBe(true);
    expect(rows('discord_limit_counts').every((row) => row.player_id === CARL)).toBe(true);
    expect(rows('discord_usage', 'player_id = ?', CARL).length).toBeGreaterThan(0);
  });

  it('keeps everything younger than retention', async () => {
    const { core } = makeCore();
    await twoConversations(core);
    const before = Object.fromEntries(TABLES.map((table) => [table, rows(table).length]));

    expect(sweepDiscordBot(at(179))).toBe(0);
    expect(Object.fromEntries(TABLES.map((table) => [table, rows(table).length]))).toEqual(before);
  });

  it('removes a 👍\'d bot answer from the past answers with the log', async () => {
    const { core } = makeCore();
    const anna = await say(core, 1);
    await press(core, anna.posted[0], ANNA);
    sweepDiscordBot(at(181));

    expect(pairs()).toEqual([]);
  });

  it('reads the retention from the setting', async () => {
    const { core } = makeCore();
    const anna = await say(core, 1);
    configure({ retentionDays: 30 });
    sweepDiscordBot(at(29));
    expect(rows('discord_help_log', 'message_id = ?', anna.event.id)).toHaveLength(1);

    sweepDiscordBot(at(31));
    expect(rows('discord_help_log')).toEqual([]);
  });
});

describe('withheld text (Q45)', () => {
  const at = (days) => new Date(CONNECTED_AT + days * DAY_MINUTES * MINUTE).toISOString();
  /** The message the check sorts, without the earlier ones. */
  const newest = (request) => userTurn(request).split('<player_message>').pop();
  /** Explicit for EXPLICIT and no verdict for BROKEN, judged on the newest message only. */
  const judging = (request) => {
    const text = newest(request);
    if (text.includes('BROKEN')) return null;
    return { ...ANSWERABLE, explicit: text.includes('EXPLICIT') };
  };
  const command = (core, subcommand) => core.handle({ type: 'command', name: 'morphie', subcommand, userId: USER, isAdmin: true });
  const screenOf = (id) => rows('discord_help_log', 'message_id = ?', id)[0]?.screen;

  describe('in a conversation', () => {
    it('keeps a declined message out of the follow-up, for the check and the answer', async () => {
      const model = fakeModel({ verdict: judging });
      const { core } = makeCore(model);
      const paste = await say(core, 1, { content: 'EXPLICIT pasted story text here' });
      await say(core, 3, { content: 'How do I connect LM Studio to Formamorph?', replyTo: paste.posted[0] });

      expect(model.answers).toHaveLength(1);
      expect(userTurn(model.answers[0])).toContain('<earlier from="morphie">');
      expect(userTurn(model.answers[0])).not.toContain('EXPLICIT');
      expect(userTurn(model.checks[1])).not.toContain('EXPLICIT');
    });

    it('keeps a message whose check failed out of the follow-up', async () => {
      const model = fakeModel({ verdict: judging });
      const { core } = makeCore(model);
      await say(core, 1);
      const broken = await say(core, 2, { content: 'BROKEN text the check could not sort' });
      await say(core, 3, { content: 'Port 1234 is still refused.' });

      expect(broken.actions).toEqual([]);
      expect(screenOf(broken.event.id)).toBe('failed');
      expect(userTurn(model.answers[1])).toContain('How do I connect LM Studio');
      expect(userTurn(model.answers[1])).not.toContain('BROKEN');
    });

    it.each([
      ['clean', 'UNCHECKED text sent while paused', true],
      ['explicit', 'UNCHECKED and EXPLICIT text sent while paused', false],
      ['failed', 'UNCHECKED and BROKEN text sent while paused', false]
    ])('checks a message no check sorted before the answer, which reads it only when it is clean (%s)', async (screen, content, read) => {
      const model = fakeModel({ verdict: judging });
      const { core } = makeCore(model);
      await say(core, 1);
      await command(core, 'pause');
      const paused = await say(core, 2, { content });
      expect(screenOf(paused.event.id)).toBeNull();
      await command(core, 'resume');
      await say(core, 3, { content: 'Port 1234 is still refused.' });

      expect(newest(model.checks[2])).toContain(content);
      expect(screenOf(paused.event.id)).toBe(screen);
      expect(userTurn(model.answers[1])).toContain('How do I connect LM Studio');
      expect(userTurn(model.answers[1]).includes('UNCHECKED')).toBe(read);
    });

    /** A model whose check sees each text in `edits` edited, in turn, into the next one while it runs. */
    const editingDuringChecks = (edits) => {
      const box = {};
      box.model = fakeModel({
        verdict: (request) => {
          const at = edits.findIndex((text) => newest(request).includes(text));
          if (at >= 0 && at + 1 < edits.length) {
            void box.core.handle({ type: 'edit', id: rows('discord_help_log')[0].message_id, content: edits[at + 1] });
          }
          return judging(request);
        }
      });
      box.core = makeCore(box.model).core;
      return box;
    };

    it('checks an edit made during the check, and declines it when it is explicit', async () => {
      const { core, model } = editingDuringChecks(['Port 4321 is refused, what now?', 'EXPLICIT edited in']);
      const asked = await say(core, 1, { content: 'Port 4321 is refused, what now?' });

      expect(model.checks).toHaveLength(2);
      expect(model.answers).toEqual([]);
      expect(asked.actions.find(({ type }) => type === 'reply').parts[0]).toContain(FIXED_REPLIES.decline);
      expect(screenOf(asked.event.id)).toBe('explicit');
    });

    it('checks only once more, and answers the last text a check read', async () => {
      const { core, model } = editingDuringChecks(['Port 4321 is refused', 'Port 5555 is refused', 'EXPLICIT edited in']);
      const asked = await say(core, 1, { content: 'Port 4321 is refused' });

      expect(model.checks).toHaveLength(2);
      expect(userTurn(model.answers[0])).toContain('<player_message>\nPort 5555 is refused\n</player_message>');
      expect(userTurn(model.answers[0])).not.toContain('EXPLICIT');
      expect(screenOf(asked.event.id)).toBeNull();
    });

    it('drops the clean mark of a message edited after its check, so the follow-up keeps it from the answer', async () => {
      const model = fakeModel({ verdict: (request) => ({ ...judging(request), isSupportQuestion: !newest(request).includes('thanks') }) });
      const { core } = makeCore(model);
      await say(core, 1);
      const thanks = await say(core, 2, { content: 'Great, thanks for the help!' });
      expect(screenOf(thanks.event.id)).toBe('clean');
      await core.handle({ type: 'edit', id: thanks.event.id, content: 'EXPLICIT edited in' });
      expect(screenOf(thanks.event.id)).toBeNull();
      await say(core, 3, { content: 'Port 1234 is still refused.' });

      expect(screenOf(thanks.event.id)).toBe('explicit');
      expect(userTurn(model.answers.at(-1))).not.toContain('EXPLICIT');
    });

    it('keeps a message whose check failed out of the note', async () => {
      const model = fakeModel({ verdict: judging });
      const { core } = makeCore(model);
      await say(core, 1);
      await say(core, 2, { content: 'BROKEN text the check could not sort' });
      await advance(15);

      expect(userTurn(model.notes[0])).toContain('Member: How do I connect LM Studio');
      expect(userTurn(model.notes[0])).not.toContain('BROKEN');
    });
  });

  describe('in the note and the channel discussion', () => {
    const mark = (id, screen, failures = 0) => (
      db.prepare('UPDATE discord_help_log SET screen = ?, screen_failures = ? WHERE message_id = ?').run(screen, failures, id)
    );

    it('keeps an explicit post of the user out of both, and reads one whose check failed', async () => {
      const model = fakeModel({ verdict: judging });
      const { core } = makeCore(model);
      await say(core, 1);
      const hidden = await say(core, 2, { authorId: USER, content: `<@${ANNA}> HIDDEN words of mine` });
      const failed = await say(core, 3, { authorId: USER, content: `<@${ANNA}> restart the server` });
      mark(hidden.event.id, 'explicit');
      mark(failed.event.id, 'failed', 3);
      await say(core, 4, { authorId: BEN, content: 'Which port does the server use?' });
      await advance(20);

      for (const text of [userTurn(model.checks.at(-1)), userTurn(model.notes[0])]) {
        expect(text).toContain('restart the server');
        expect(text).not.toContain('HIDDEN');
      }
    });

    it('keeps a post that is found explicit, edited or deleted during the guide search out of the discussion', async () => {
      const model = fakeModel({ verdict: judging });
      let whileSearching = () => {};
      const { core } = makeCore(model, fakeEmbedder(async (text) => {
        whileSearching();
        return bagOfWords(text);
      }));
      const fromUser = (minutes, content) => say(core, minutes, { authorId: USER, content });
      const hidden = await fromUser(1, 'HIDDEN words about the port');
      const deleted = await fromUser(2, 'DELETED words about the port');
      const edited = await say(core, 3, { authorId: BEN, content: 'OLD words about my port?' });
      await fromUser(4, 'KEPT words about the port');
      whileSearching = () => {
        mark(hidden.event.id, 'explicit');
        db.prepare('DELETE FROM discord_help_log WHERE message_id = ?').run(deleted.event.id);
        mark(edited.event.id, null);
      };
      await say(core, 5, { content: 'How do I connect LM Studio?' });

      const seen = userTurn(model.checks.at(-1));
      expect(seen).toContain('KEPT');
      expect(seen).not.toMatch(/HIDDEN|DELETED|OLD/);
    });

    it('runs no check for the discussion, which leaves out a post no check read', async () => {
      const model = fakeModel({ verdict: judging });
      const { core } = makeCore(model);
      const unread = await say(core, 1, { authorId: BEN, content: 'UNREAD words about my port' });
      mark(unread.event.id, null);
      const checks = model.checks.length;
      await say(core, 2, { content: 'How do I connect LM Studio?' });

      expect(model.checks).toHaveLength(checks + 1);
      expect(userTurn(model.checks.at(-1))).not.toContain('UNREAD');
      expect(screenOf(unread.event.id)).toBeNull();
    });

    it('keeps a given-up post of the player out of the note, with no further check', async () => {
      const model = fakeModel({ verdict: judging });
      const { core } = makeCore(model);
      await say(core, 1);
      const given = await say(core, 2, { content: 'GIVEN up words' });
      mark(given.event.id, 'failed', 3);
      const checks = model.checks.length;
      await advance(20);

      expect(model.checks).toHaveLength(checks);
      expect(userTurn(model.notes[0])).not.toContain('GIVEN');
    });

    it('keeps the user\'s reply to an explicit post of the player in the note', async () => {
      const model = fakeModel({ verdict: judging });
      const { core } = makeCore(model);
      await say(core, 1);
      const paste = await say(core, 2, { content: 'EXPLICIT pasted story text here' });
      await say(core, 3, { authorId: USER, content: 'Please do not paste that here.', replyTo: paste.event.id });
      await advance(20);

      expect(userTurn(model.notes[0])).toContain('Please do not paste that here.');
      expect(userTurn(model.notes[0])).not.toContain('EXPLICIT');
    });

    /** Give a logged post an image that no read stored. */
    const attachUnread = (id, content) => (
      db.prepare('UPDATE discord_help_log SET content = ?, image_count = 1, transcription = NULL WHERE message_id = ?').run(content, id)
    );

    it('tells the note that an image of a text post was not read', async () => {
      const model = fakeModel({ verdict: judging });
      const { core } = makeCore(model);
      await say(core, 1);
      const shot = await say(core, 2, { authorId: USER, content: `<@${ANNA}> compare with this` });
      attachUnread(shot.event.id, `<@${ANNA}> compare with this`);
      await advance(20);

      expect(userTurn(model.notes[0])).toContain('compare with this\n<image_reading not_read="1">');
    });

    it('leaves an unread post of only images out of the note, where it takes no place', async () => {
      const model = fakeModel({
        verdict: (request) => ({ ...ANSWERABLE, isSupportQuestion: newest(request).includes('How do I connect') })
      });
      const { core } = makeCore(model);
      await say(core, 1);
      // With her question and the answer, one post more than a note reads.
      const posts = [];
      for (let at = 0; at < 39; at += 1) posts.push(await say(core, 2 + at / 100, { content: `post ${at} text` }));
      attachUnread(posts[20].event.id, '');
      await advance(20);

      expect(userTurn(model.notes[0])).toContain('How do I connect LM Studio');
      expect(userTurn(model.notes[0])).not.toContain('not_read');
    });

    it.each([
      ['an open post of the player', ANNA, 'failed', 1, false],
      ['a given-up post of the player', ANNA, 'failed', 3, true],
      ['an explicit post of the player', ANNA, 'explicit', 0, true],
      ['an explicit post of the user', USER, 'explicit', 0, true]
    ])('counts or skips %s among the newest 40 posts of a note', async (name, authorId, screen, failures, hasOldest) => {
      // Only her question gets an answer. A BROKEN post gets no verdict, also from the note.
      const model = fakeModel({
        verdict: (request) => (newest(request).includes('BROKEN')
          ? null
          : { ...ANSWERABLE, isSupportQuestion: newest(request).includes('How do I connect') })
      });
      const { core } = makeCore(model);
      await say(core, 1);
      // With her question and the answer, one post more than a note reads.
      const posts = [];
      for (let at = 0; at < 39; at += 1) {
        const isMarked = at === 20;
        const content = `<@${ANNA}> ${isMarked ? 'BROKEN' : `post ${at}`} text`;
        posts.push(await say(core, 2 + at / 100, { authorId: isMarked ? authorId : ANNA, content }));
      }
      mark(posts[20].event.id, screen, failures);
      await advance(20);

      expect(userTurn(model.notes[0]).includes('How do I connect LM Studio')).toBe(hasOldest);
      expect(userTurn(model.notes[0])).not.toContain('BROKEN');
    });
  });

  describe('in a past answer', () => {
    /** Anna asks and the bot answers; the user steps in, then Anna asks again in the user's conversation. */
    const heldQuestion = async (core, content) => {
      const anna = await say(core, 1);
      await say(core, 2, { authorId: USER, content: 'Try port 1234.', replyTo: anna.event.id });
      const held = await say(core, 3, { content });
      const answer = await say(core, 4, { authorId: USER, content: 'Turn on CORS in LM Studio, then restart its server.', replyTo: held.event.id });
      return { held: held.event.id, answer: answer.event.id };
    };
    const asksAboutCors = (core, minutes) => say(core, minutes, { authorId: BEN, content: 'Do I need CORS on for the LM Studio server?' });

    it('is checked before its pair is searchable, and an explicit one leaves the pair while the reply stays', async () => {
      const model = fakeModel({ verdict: judging });
      const { core } = makeCore(model);
      const { held, answer } = await heldQuestion(core, 'EXPLICIT pasted story, why does LM Studio cut it off?');

      expect(newest(model.checks.at(-1))).toContain('EXPLICIT pasted story');
      expect(screenOf(held)).toBe('explicit');
      expect(pairs()).toContainEqual({ kind: 'user', questionId: null, answerId: answer });

      await asksAboutCors(core, 30);
      expect(userTurn(model.answers.at(-1))).toContain('<answer>\nTurn on CORS in LM Studio, then restart its server.\n</answer>');
      expect(userTurn(model.answers.at(-1))).not.toContain('EXPLICIT');
      expect(userTurn(model.checks.at(-1))).not.toContain('EXPLICIT');
    });

    it('is checked again after an edit, and leaves the pair when the new text is explicit', async () => {
      const model = fakeModel({ verdict: judging });
      const { core } = makeCore(model);
      const { held, answer } = await heldQuestion(core, 'Port 4321 is refused too, what now?');
      expect(screenOf(held)).toBe('clean');
      await core.handle({ type: 'edit', id: held, content: 'EXPLICIT pasted story, why does LM Studio cut it off?' });

      expect(screenOf(held)).toBe('explicit');
      expect(pairs()).toContainEqual({ kind: 'user', questionId: null, answerId: answer });
    });

    it('stays out of searches while its check fails, and joins once a later run finds it clean', async () => {
      let down = true;
      const model = fakeModel({
        verdict: (request) => {
          if (down && newest(request).includes('Port 4321')) throw new Error('check down');
          return judging(request);
        }
      });
      const { core } = makeCore(model);
      await heldQuestion(core, 'Port 4321 is refused too, what now?');
      await asksAboutCors(core, 30);
      expect(userTurn(model.answers.at(-1))).not.toContain('Port 4321');

      down = false;
      await core.screenPastAnswers();
      await asksAboutCors(core, 60);
      expect(userTurn(model.answers.at(-1))).toContain('<question>\nPort 4321 is refused too, what now?\n</question>');
    });

    it('is not checked while the bot is paused, and is checked at the next run', async () => {
      const model = fakeModel({ verdict: judging });
      const { core } = makeCore(model);
      const anna = await say(core, 1);
      await say(core, 2, { authorId: USER, content: 'Try port 1234.', replyTo: anna.event.id });
      const held = await say(core, 3, { content: 'Port 4321 is refused too, what now?' });
      await command(core, 'pause');
      const checks = model.checks.length;
      await say(core, 4, { authorId: USER, content: 'Turn on CORS in LM Studio.', replyTo: held.event.id });
      expect(model.checks).toHaveLength(checks);
      expect(screenOf(held.event.id)).toBeNull();

      await command(core, 'resume');
      await Promise.all([core.screenPastAnswers(), core.screenPastAnswers()]);
      expect(screenOf(held.event.id)).toBe('clean');
      // Two runs at once check the question once.
      expect(model.checks).toHaveLength(checks + 1);
      // The check reads the question as the asker's.
      expect(userTurn(model.checks.at(-1))).toContain('<player_message>\nPort 4321 is refused too, what now?\n</player_message>');
    });

    it('leaves its pair at the third failed check, by the hourly runs alone, and the reply stays searchable', async () => {
      const model = fakeModel({ verdict: judging });
      const { core } = makeCore(model);
      const { held, answer } = await heldQuestion(core, 'BROKEN question, why does LM Studio refuse the connection?');
      const checksOfIt = () => model.checks.filter((request) => newest(request).includes('BROKEN')).length;
      expect(checksOfIt()).toBe(1);

      // Neither a message of the user nor an edit checks a failed question again.
      await say(core, 5, { authorId: USER, content: 'One more note about ports.' });
      await core.handle({ type: 'edit', id: answer, content: 'Turn on CORS in LM Studio, then start its server again.' });
      expect(checksOfIt()).toBe(1);

      await core.screenPastAnswers();
      expect(pairs()).toContainEqual({ kind: 'user', questionId: held, answerId: answer });
      await core.screenPastAnswers();
      expect(checksOfIt()).toBe(3);
      expect(pairs()).toContainEqual({ kind: 'user', questionId: null, answerId: answer });

      await asksAboutCors(core, 30);
      expect(userTurn(model.answers.at(-1))).toContain('<answer>\nTurn on CORS in LM Studio, then start its server again.\n</answer>');
      await core.handle({ type: 'edit', id: held, content: 'Port 4321 is refused too, what now?' });
      await core.screenPastAnswers();
      expect(pairs()).toContainEqual({ kind: 'user', questionId: null, answerId: answer });
    });

    it('stays dropped when an edit arrives while the next question is checked', async () => {
      const box = {};
      const model = fakeModel({
        verdict: (request) => {
          if (newest(request).includes('Port 5555')) {
            void box.core.handle({ type: 'edit', id: box.held, content: 'Port 4321 is refused, what now?' });
          }
          return judging(request);
        }
      });
      box.core = makeCore(model).core;
      const { core } = box;
      await command(core, 'pause');
      const first = await say(core, 1, { content: 'EXPLICIT pasted story, why does it stop?' });
      const second = await say(core, 2, { authorId: BEN, content: 'Port 5555 is refused, what now?' });
      const answer = await say(core, 3, { authorId: USER, content: 'Try port 1234.', replyTo: first.event.id });
      await say(core, 4, { authorId: USER, content: 'Turn on CORS.', replyTo: second.event.id });
      box.held = first.event.id;
      await command(core, 'resume');
      await core.screenPastAnswers();

      expect(pairs()).toContainEqual({ kind: 'user', questionId: null, answerId: answer.event.id });
    });

    it('is not dropped by an outage, however long', async () => {
      const model = fakeModel({
        verdict: (request) => {
          if (newest(request).includes('Port 4321')) throw new Error('check down');
          return judging(request);
        }
      });
      const { core } = makeCore(model);
      const { held, answer } = await heldQuestion(core, 'Port 4321 is refused too, what now?');
      for (let hour = 0; hour < 8; hour += 1) await core.screenPastAnswers();

      expect(rows('discord_help_log', 'message_id = ?', held)[0]).toMatchObject({ screen: null, screen_failures: 0 });
      expect(pairs()).toContainEqual({ kind: 'user', questionId: held, answerId: answer });
    });

    it('makes a pair when it is already given up, and leaves it with no check', async () => {
      const model = fakeModel({ verdict: judging });
      const { core } = makeCore(model);
      const anna = await say(core, 1);
      await say(core, 2, { authorId: USER, content: 'Try port 1234.', replyTo: anna.event.id });
      const held = await say(core, 3, { content: 'Port 4321 is refused too, what now?' });
      db.prepare("UPDATE discord_help_log SET screen = 'failed', screen_failures = 3 WHERE message_id = ?").run(held.event.id);
      const checks = model.checks.length;
      const answer = await say(core, 4, { authorId: USER, content: 'Turn on CORS in LM Studio.', replyTo: held.event.id });

      expect(model.checks).toHaveLength(checks);
      expect(pairs()).toContainEqual({ kind: 'user', questionId: null, answerId: answer.event.id });
    });

    it('is out of searches, with its reply, while the reply is marked explicit', async () => {
      const model = fakeModel({ verdict: judging });
      const { core } = makeCore(model);
      const { answer } = await heldQuestion(core, 'Port 4321 is refused too, what now?');
      db.prepare("UPDATE discord_help_log SET screen = 'explicit' WHERE message_id = ?").run(answer);
      await asksAboutCors(core, 30);

      expect(userTurn(model.answers.at(-1))).not.toContain('Turn on CORS');
      expect(userTurn(model.checks.at(-1))).not.toContain('Turn on CORS');
    });

    it('keeps its clean mark past the 180-day sweep of reply counts, so it is not checked again', async () => {
      const model = fakeModel({ verdict: judging });
      const { core } = makeCore(model);
      const { held } = await heldQuestion(core, 'Port 4321 is refused too, what now?');
      sweepDiscordBot(at(181));
      expect(rows('discord_limit_counts')).toEqual([]);
      const checks = model.checks.length;

      await core.screenPastAnswers();
      expect(model.checks).toHaveLength(checks);
      expect(screenOf(held)).toBe('clean');
    });
  });

  describe('after a fresh connect', () => {
    it('drops the messages deleted while the bot was away, and their pair questions', async () => {
      const { core } = makeCore();
      const anna = await say(core, 1);
      const user = await say(core, 2, { authorId: USER, content: 'Turn on CORS in LM Studio.', replyTo: anna.event.id });
      const ben = await say(core, 20, { authorId: BEN, content: 'How do I import a world file?' });
      const kept = [user.event.id, ...anna.posted, ...ben.posted];
      await core.handle({ type: 'missing', ids: rows('discord_help_log').map((row) => row.message_id).filter((id) => !kept.includes(id)) });

      expect(rows('discord_help_log').map((row) => row.message_id).sort()).toEqual([...kept].sort());
      expect(pairs()).toEqual([{ kind: 'user', questionId: null, answerId: user.event.id }]);
    });

    it('leaves the messages it was not told of', async () => {
      const { core } = makeCore();
      const before = await say(core, 1);
      const inside = await say(core, 20, { authorId: BEN, content: 'How do I import a world file?' });
      const after = await say(core, 40, { authorId: CARL, content: 'How do I export a world file?' });
      await core.handle({ type: 'missing', ids: [inside.event.id] });

      const left = rows('discord_help_log').map((row) => row.message_id);
      expect(left).toContain(before.event.id);
      expect(left).toContain(after.event.id);
      expect(left).not.toContain(inside.event.id);
    });

    it('drops every message of a thread, and no other', async () => {
      const THREAD = '553456789012345678';
      const { core } = makeCore();
      const main = await say(core, 1);
      await say(core, 2, { channelId: THREAD, parentId: HELP, authorId: BEN, content: 'How do I import a world file?' });
      await core.handle({ type: 'missing', ids: rows('discord_help_log', 'channel_id = ?', THREAD).map((row) => row.message_id) });

      expect(rows('discord_help_log', 'channel_id = ?', THREAD)).toEqual([]);
      expect(rows('discord_help_log', 'message_id = ?', main.event.id)).toHaveLength(1);
    });
  });
});
