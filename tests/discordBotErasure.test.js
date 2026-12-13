import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { servingEmbedder } from './discordEmbedder.js';
import {
  ANNA, BEN, BOT, CONNECTED_AT, DAY, HELP, MINUTE, OTHER_STAFF, QUESTION, REJECTED, REWRITTEN, SOLVED, STAFF, UNDECIDED, UNSOLVED, USER, VERDICT, approve, at,
  buttonsOf, configure, draft, hour, isFound, linesOf, makeBot, press, refusal, reject, reset, savedOf, say, saysIn, staffPost, staffPosts, stateOf, isSolved
} from './discordStaffFixture.js';

const require = createRequire(import.meta.url);
const { FORGET_COMMAND, IGNORE_COMMAND } = require('../src/discordBot/core');
const { createPastAnswers } = require('../src/discordBot/pastAnswers');
const { STAFF_NOTES, STAFF_STATES } = require('../src/discordBot/persona');
const { sweepDiscordBot } = require('../src/utils/sweepDiscordBot');

/** What a delete, an edit, `/forget-me` and 180 days do to a saved answer (Q18, Q19), and what they leave. */

beforeEach(reset);

const FIX = 'Turn on CORS.';
const EDITED = 'How do I connect LM Studio on port 1234?';
const instant = (minutes) => CONNECTED_AT + minutes * MINUTE;
const command = (bot, name, userId) => bot.handle({ type: 'command', name, subcommand: null, userId, isAdmin: false });
const forgetMe = (bot, userId) => command(bot, FORGET_COMMAND, userId);
const remove = (bot, ...ids) => bot.handle({ type: 'delete', ids });
/** An edit at `minutes`, as Discord tells of it. */
const edit = (bot, minutes, id, content, editedAt = instant(minutes)) => {
  at(minutes);
  return bot.handle({ type: 'edit', id, content, images: [], moreImages: 0, editedAt });
};
const tables = () => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'discord_%'").all().map(({ name }) => name);
/** Each table with a row that holds the text anywhere. */
const tablesWith = (text) => tables()
  .filter((name) => db.prepare(`SELECT * FROM ${name}`).all().some((row) => Object.values(row).some((value) => String(value).includes(text))));
const sourcesOf = (id) => db.prepare('SELECT message_id FROM discord_saved_answer_posts WHERE thread_id = ?').all(id).map((row) => row.message_id);
const isLogged = (id) => db.prepare('SELECT 1 FROM discord_help_log WHERE message_id = ?').get(id) !== undefined;
const textsOf = (id) => db.prepare('SELECT question, answer, vector_model, question_vector, answer_vector FROM discord_saved_answers WHERE thread_id = ?').get(id);
const NO_TEXT = { question: '', answer: '', vector_model: null, question_vector: null, answer_vector: null };
/** The API's hourly sweep at `minutes`. */
const sweep = (minutes) => {
  at(minutes);
  sweepDiscordBot(new Date(instant(minutes)).toISOString());
};

/** Anna asks, Ben and the user post in the thread, and the answer from all of it is in use a day later. */
const thread = async (options) => {
  const bot = makeBot(options);
  const { id, answer } = await say(bot, 1);
  const { id: member } = await saysIn(bot, 2, id, BEN, 'Is the server on?');
  const { id: fix } = await saysIn(bot, 3, id, USER, FIX);
  await hour(bot, 5 + DAY);
  expect(stateOf(id)).toBe('in_use');
  expect(sourcesOf(id).sort()).toEqual([id, answer.id, member, fix].sort());
  expect(linesOf(bot)).toContain(SOLVED.answer);
  return { bot, id, answer, member, fix };
};
const rewrites = (n) => (n === 1 ? SOLVED : REWRITTEN);

/** Nothing of a thread's saved answer is left, here or in the staff channel. */
const expectGone = (bot, id) => {
  expect([savedOf(id), sourcesOf(id), staffPosts(bot)]).toEqual([undefined, [], []]);
  for (const name of ['discord_staff_posts', 'discord_saved_answers']) expect(db.prepare(`SELECT * FROM ${name}`).all()).toEqual([]);
};

describe('a deleted source', () => {
  it.each([
    ["the asker's question", 'id'], ["another member's post", 'member'], ["the user's post", 'fix'], ["the bot's answer", 'answer']
  ])('takes the saved answer and its staff post along at once: %s', async (_, which) => {
    const { bot, ...posts } = await thread();
    expect(await isFound(bot, 2 * DAY)).toBe(true);
    const target = posts[which];
    await remove(bot, target.id ?? target);

    expectGone(bot, posts.id);
    expect(db.prepare("SELECT * FROM discord_answer_sources WHERE kind = 'saved'").all()).toEqual([]);
    expect(await isFound(bot, 2 * DAY + 60)).toBe(false);
  });

  it.each([['paused', { paused: true }], ['over the ceiling', { dailyCeiling: 0 }], ['disabled', { enabled: false }]])('does so while the bot is %s, with no model call', async (_, setting) => {
    const { bot, id, member } = await thread();
    configure(setting);
    const before = bot.requests;
    await remove(bot, member);

    expectGone(bot, id);
    expect(bot.requests).toBe(before);
  });

  it('leaves an answer that did not use it', async () => {
    const bot = makeBot({ summary: () => ({ ...SOLVED, sources: [4] }) });
    const { id } = await say(bot, 1);
    const { id: member } = await saysIn(bot, 2, id, BEN, 'Is the server on?');
    const { id: fix } = await saysIn(bot, 3, id, USER, FIX);
    await hour(bot, 5 + DAY);
    expect(sourcesOf(id).sort()).toEqual([id, fix].sort());
    await remove(bot, member);

    expect([stateOf(id), staffPosts(bot).length]).toEqual(['in_use', 1]);
  });

  it('counts when a thread is deleted with every post in it', async () => {
    const { bot, id } = await thread();
    await bot.handle({ type: 'threadDelete', id });

    expectGone(bot, id);
  });

  it('counts when a history read does not find it', async () => {
    const { bot, id, answer, fix } = await thread();
    await bot.handle({
      type: 'reconcile', channelId: id, seenIds: [answer.id, fix], markedIds: [], from: null, until: new Date(instant(3 * DAY)).toISOString()
    });

    expectGone(bot, id);
  });

  it('is not saved again by quiet days, a 👍 or posts from players, and is by a new post of the user', async () => {
    const { bot, id, answer, member } = await thread({ summary: rewrites });
    await remove(bot, member);
    await press(bot, answer.id, ANNA, 'up');
    await saysIn(bot, 2 * DAY, id, ANNA, 'Thanks!');
    await hour(bot, 4 * DAY);
    expect([savedOf(id), bot.summaries]).toEqual([undefined, 1]);

    await saysIn(bot, 5 * DAY, id, USER, 'You also need the newest LM Studio.');
    await hour(bot, 5 * DAY + 60);
    expect(savedOf(id)).toBeUndefined();
    await hour(bot, 6 * DAY + 5);
    expect([stateOf(id), savedOf(id).answer]).toEqual(['in_use', REWRITTEN.answer]);
  });

  it('is saved again by a forced solve with no new post, and later posts are judged again', async () => {
    const { bot, id, answer, member } = await thread({ summary: rewrites });
    await remove(bot, member);
    at(2 * DAY);
    await press(bot, answer.id, ANNA, 'reopen');
    await press(bot, answer.id, ANNA, 'solve');
    expect([stateOf(id), savedOf(id).answer, bot.summaries]).toEqual(['in_use', REWRITTEN.answer, 2]);

    await saysIn(bot, 3 * DAY, id, ANNA, 'One more thing.');
    await hour(bot, 4 * DAY + 5);
    expect(bot.summaries).toBe(3);
  });

  it("after a rejection leaves nothing for the asker's Mark solved to save, and the user's still saves", async () => {
    const { bot, id, answer, member } = await thread({ summary: rewrites });
    await reject(bot);
    await remove(bot, member);
    expectGone(bot, id);
    await press(bot, answer.id, ANNA, 'solve');
    await hour(bot, 4 * DAY);
    expect([savedOf(id), bot.summaries]).toEqual([undefined, 1]);

    await press(bot, answer.id, USER, 'reopen');
    await press(bot, answer.id, USER, 'solve');
    expect([savedOf(id).answer, bot.summaries]).toEqual([REWRITTEN.answer, 2]);
  });

  it.each([['a rejection', true], ['a judgment', false]])("after %s keeps the user's newer post, which then gives the new answer", async (_, isRejected) => {
    const { bot, id, answer, member } = await thread({ summary: rewrites });
    if (isRejected) await reject(bot);
    await saysIn(bot, 2 * DAY, id, USER, 'Correction: update LM Studio.');
    await remove(bot, member);
    expectGone(bot, id);
    await hour(bot, 3 * DAY + 5);

    expect([stateOf(id), savedOf(id).answer, isSolved(id)]).toEqual(['in_use', REWRITTEN.answer, true]);
    expect(bot.summaryTexts.at(-1)).toContain('Correction: update LM Studio.');
    await press(bot, answer.id, ANNA, 'solve');
    expect(bot.summaries).toBe(2);
  });

  it("after a rejection saves nothing from a post of the user that the ❌ came after", async () => {
    const { bot, id, answer, member } = await thread({ summary: rewrites });
    await saysIn(bot, 2 * DAY, id, USER, 'Also restart it.');
    await reject(bot);
    await remove(bot, member);
    await hour(bot, 3 * DAY + 5);
    await press(bot, answer.id, ANNA, 'solve');

    expect([savedOf(id), bot.summaries]).toEqual([undefined, 1]);
  });

  it("after a rejection stands when the user's newer post is the one deleted", async () => {
    const { bot, id, answer, member } = await thread({ summary: rewrites });
    await reject(bot);
    const { id: correction } = await saysIn(bot, 2 * DAY, id, USER, 'Correction: update LM Studio.');
    await remove(bot, member, correction);
    await hour(bot, 3 * DAY + 5);
    await press(bot, answer.id, ANNA, 'solve');

    expect([savedOf(id), bot.summaries]).toEqual([undefined, 1]);
  });

  it('that is the question leaves its thread open: she answers there, and the fix of the user is saved', async () => {
    const bot = makeBot();
    const { id } = await say(bot, 1);
    await remove(bot, id);
    await saysIn(bot, 2, id, ANNA, 'It still refuses the connection, what now?');
    expect(bot.answers).toHaveLength(2);
    await saysIn(bot, 3, id, USER, FIX);
    await hour(bot, 60);
    await saysIn(bot, 61, id, ANNA, 'It refuses after a restart too, what now?');
    expect(bot.answers).toHaveLength(2);

    await hour(bot, 62 + DAY);
    expect(stateOf(id)).toBe('in_use');
    expect(bot.summaryTexts[0]).toContain(FIX);
  });

  it('takes a summary along that waited for its hour', async () => {
    const { bot, id, answer, member } = await thread({ summary: rewrites });
    await saysIn(bot, DAY + 10, id, ANNA, 'It works now.');
    await press(bot, answer.id, ANNA, 'reopen');
    await press(bot, answer.id, ANNA, 'solve');
    await remove(bot, member);
    await hour(bot, DAY + 120);

    expect([savedOf(id), bot.summaries]).toEqual([undefined, 1]);
  });

  it('while a summary that no longer reads it runs leaves nothing for that one to store', async () => {
    const { bot, id, member } = await thread({
      summary: async (n) => {
        if (n === 2) await remove(bot, member);
        return rewrites(n);
      }
    });
    for (let n = 0; n < 101; n += 1) await saysIn(bot, 2 * DAY + n, id, USER, `Step ${n}.`);
    await hour(bot, 3 * DAY + 120);

    expect(bot.summaries).toBe(2);
    expect(bot.summaryTexts[1]).not.toContain('Is the server on?');
    expectGone(bot, id);
  });
});

describe('a post deleted after the missed history was read', () => {
  const missed = (id, extra = {}) => ({
    type: 'message', id, channelId: HELP, parentId: null, authorId: ANNA, authorIsBot: false, content: QUESTION, replyTo: null,
    createdAt: instant(1), missed: true, ...extra
  });
  const THREAD = '800000000000000001';

  it('is not logged', async () => {
    const bot = makeBot();
    at(2);
    await remove(bot, '700000000000000001');
    await bot.handle(missed('700000000000000001'));
    await bot.handle(missed('700000000000000002'));

    expect([isLogged('700000000000000001'), isLogged('700000000000000002')]).toEqual([false, true]);
  });

  it('with its thread is not logged', async () => {
    const bot = makeBot();
    at(2);
    await bot.handle({ type: 'threadDelete', id: THREAD });
    await bot.handle(missed('700000000000000001', { channelId: THREAD, parentId: HELP }));

    expect(tablesWith(ANNA)).toEqual([]);
  });
});

describe('/forget-me', () => {
  it.each([['the asker', ANNA], ['another member whose post was used', BEN]])('by %s takes the saved answer and its staff post, and leaves no row with their id', async (_, player) => {
    const { bot, id, answer } = await thread();
    await press(bot, answer.id, player, 'up');
    await say(bot, 2 * DAY, { authorId: player, content: 'How do I import a world file?' });
    const other = player === ANNA ? BEN : ANNA;
    await say(bot, 2 * DAY + 5, { authorId: other, content: `<@${player}> did you fix it? How do I import a world?` });
    await saysIn(bot, 2 * DAY + 6, id, USER, `<@!${player}> this is the fix.`);
    expect(tablesWith(player).length).toBeGreaterThan(5);
    await forgetMe(bot, player);

    expectGone(bot, id);
    expect(tablesWith(player)).toEqual([]);
    expect(bot.discord.private.at(-1)).toMatch(/^Done\..*The answers I saved from your threads or your messages are gone too\./);
  });

  it("by the asker takes it also when none of their posts is a source", async () => {
    const bot = makeBot({ summary: (n, text) => ({ ...SOLVED, sources: [text.split('<thread_post').findIndex((post) => post.includes(FIX))] }) });
    const id = '800000000000000001';
    at(1);
    await bot.handle({ type: 'thread', id, parentId: HELP, creatorId: ANNA, starter: null, name: 'Setup', archived: false });
    await saysIn(bot, 1, id, ANNA, QUESTION);
    const { id: fix } = await saysIn(bot, 2, id, USER, FIX);
    await hour(bot, 5 + DAY);
    expect(sourcesOf(id)).toEqual([fix]);
    await forgetMe(bot, ANNA);

    expectGone(bot, id);
    expect(tablesWith(ANNA)).toEqual([]);
  });

  it("by the asker takes it also when the thread's row and the posts expired", async () => {
    const bot = makeBot({ summary: (n, text) => ({ ...SOLVED, sources: [text.split('<thread_post').findIndex((post) => post.includes(FIX))] }) });
    const id = '800000000000000001';
    at(1);
    await bot.handle({ type: 'thread', id, parentId: HELP, creatorId: ANNA, starter: null, name: 'Setup', archived: false });
    await saysIn(bot, 1, id, ANNA, QUESTION);
    await saysIn(bot, 2, id, USER, FIX);
    await hour(bot, 5 + DAY);
    sweep(200 * DAY);
    expect([db.prepare('SELECT * FROM discord_threads').all(), stateOf(id)]).toEqual([[], 'in_use']);
    await forgetMe(bot, ANNA);

    expectGone(bot, id);
    expect(tablesWith(ANNA)).toEqual([]);
  });

  it('keeps the mention out of a post of someone else that is edited, or read again after a fresh connect', async () => {
    const bot = makeBot({ summary: rewrites });
    const { id } = await say(bot, 1, { authorId: BEN });
    const text = `<@${ANNA}> had this too, <@${BEN}>. Turn on CORS.`;
    const { id: fix } = await saysIn(bot, 2, id, USER, text);
    await hour(bot, 5 + DAY);
    await approve(bot);
    await forgetMe(bot, ANNA);
    await edit(bot, 2 * DAY, fix, text);

    expect(tablesWith(ANNA)).toEqual([]);
    expect([stateOf(id), savedOf(id).answer]).toEqual(['in_use, decided', SOLVED.answer]);

    await edit(bot, 2 * DAY + 1, fix, `${text} Then restart.`);

    expect(tablesWith(ANNA)).toEqual([]);
    expect(db.prepare('SELECT content FROM discord_help_log WHERE message_id = ?').get(fix).content)
      .toBe(`@player had this too, <@${BEN}>. Turn on CORS. Then restart.`);
    expect(textsOf(id)).toEqual(NO_TEXT);
  });

  it('keeps only an ignore setting', async () => {
    const { bot } = await thread();
    await command(bot, IGNORE_COMMAND, ANNA);
    await forgetMe(bot, ANNA);

    expect(tablesWith(ANNA)).toEqual(['discord_ignored_players']);
  });

  it('works after the log rows expired', async () => {
    const { bot, id } = await thread();
    sweep(200 * DAY);
    expect([isLogged(id), stateOf(id)]).toEqual([false, 'in_use']);
    await forgetMe(bot, ANNA);

    expectGone(bot, id);
    expect(tablesWith(ANNA)).toEqual([]);
  });

  /** Anna asks for the first time, and runs the command at one moment of the bot's post to her. */
  const duringPost = async (moment, { late = false } = {}) => {
    let bot = null;
    let calls = 0;
    const forget = async () => {
      calls += 1;
      if (calls > 1) return;
      await forgetMe(bot, ANNA);
      // Discord tells of the new thread on its own, maybe after the command.
      if (late) await bot.handle({ type: 'thread', id: '900000000000000001', parentId: HELP, creatorId: BOT, starter: { authorId: ANNA, isBot: false }, name: 'LM Studio', archived: false });
    };
    bot = makeBot(moment === 'answer' ? { onAnswer: forget } : {});
    if (moment !== 'answer') bot.discord.during[moment] = forget;
    const { id, answer } = await say(bot, 1);
    expect(calls).toBeGreaterThan(0);
    return { bot, id, answer };
  };

  it.each([
    ['while the model writes the answer', 'answer', {}],
    ['while the thread opens', 'openThread', {}],
    ['while the thread opens, before Discord tells of it', 'openThread', { late: true }],
    ['while the reply is on its way', 'post', {}]
  ])('%s leaves no row with the id of who ran it', async (_, moment, options) => {
    const { bot } = await duringPost(moment, options);

    expect(tablesWith(ANNA)).toEqual([]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM discord_usage WHERE kind = 'answer'").get().n).toBe(1);
    // The user can still mark the thread solved.
    if (moment === 'answer') return;
    expect(db.prepare('SELECT asker_id, title FROM discord_threads').get()).toEqual({ asker_id: null, title: null });
    const post = [...bot.discord.messages.values()].at(-1);
    await press(bot, post.id, USER, 'solve');
    expect(db.prepare('SELECT solved FROM discord_threads').get().solved).toBe(1);
  });

  it("by someone else during a post leaves that post's rows alone", async () => {
    const bot = makeBot();
    await say(bot, 1, { authorId: BEN });
    bot.discord.during.openThread = () => forgetMe(bot, BEN);
    const { id } = await say(bot, 5);

    expect(db.prepare('SELECT asker_id FROM discord_threads WHERE thread_id = ?').get(id).asker_id).toBe(ANNA);
    expect(db.prepare('SELECT COUNT(*) AS n FROM discord_replies WHERE player_id = ?').get(ANNA).n).toBe(1);
  });

  it('still counts when Discord tells of the thread again after its row expired', async () => {
    const { bot, id } = await thread();
    const { id: other } = await say(bot, 30, { authorId: BEN });
    await forgetMe(bot, ANNA);
    db.prepare('DELETE FROM discord_threads').run();
    for (const [threadId, authorId] of [[id, ANNA], [other, BEN]]) {
      await bot.handle({ type: 'thread', id: threadId, parentId: HELP, creatorId: BOT, starter: { authorId, isBot: false }, name: 'Setup', archived: false });
    }

    expect(tablesWith(ANNA)).toEqual([]);
    expect(db.prepare('SELECT asker_id, title FROM discord_threads WHERE thread_id = ?').get(other)).toEqual({ asker_id: BEN, title: 'Setup' });
  });
});

describe('an edited source', () => {
  it('of a player loses the old text at once, and comes back as a draft without it', async () => {
    const { bot, id } = await thread({ summary: rewrites });
    const before = staffPost(bot).id;
    await edit(bot, 2 * DAY, id, EDITED);

    expect(textsOf(id)).toEqual(NO_TEXT);
    expect(staffPost(bot).id).toBe(before);
    expect(linesOf(bot)).toEqual([STAFF_STATES.rewriting, expect.stringContaining(id)]);
    expect(await isFound(bot, 2 * DAY + 5)).toBe(false);
    expect(bot.summaries).toBe(1);

    await hour(bot, 2 * DAY + 60);
    expect([stateOf(id), savedOf(id).answer, linesOf(bot)[0]]).toEqual(['draft', REWRITTEN.answer, STAFF_STATES.draft]);
    expect(bot.summaryTexts[1]).toContain(EDITED);
    expect(bot.summaryTexts[1]).not.toContain(QUESTION);
    expect(textsOf(id).answer_vector).not.toBeNull();
  });

  it.each([
    ['in use', async () => {}, 'in_use'],
    ['approved', approve, 'in_use, decided'],
    ['rejected', reject, 'rejected, decided']
  ])('of the user comes back %s, also when the thread reads as unsolved', async (_, decide, state) => {
    const { bot, id, fix } = await thread({ summary: (n) => (n === 1 ? SOLVED : UNSOLVED) });
    await decide(bot);
    const solved = db.prepare('SELECT solved FROM discord_threads').get();
    await edit(bot, 2 * DAY, fix, 'Turn on CORS, then restart.');
    expect([textsOf(id), linesOf(bot)[0], stateOf(id)]).toEqual([NO_TEXT, STAFF_STATES.rewriting, state]);
    await hour(bot, 2 * DAY + 60);

    expect([stateOf(id), savedOf(id).answer]).toEqual([state, UNSOLVED.answer]);
    expect(db.prepare('SELECT solved FROM discord_threads').get()).toEqual(solved);
    expect(bot.summaryTexts[1]).toContain('Turn on CORS, then restart.');
  });

  it('of a player takes an approval away, and leaves a rejection', async () => {
    const approved = await thread({ summary: rewrites });
    await approve(approved.bot);
    await edit(approved.bot, 2 * DAY, approved.id, EDITED);
    await hour(approved.bot, 2 * DAY + 60);
    expect([stateOf(approved.id), buttonsOf(approved.bot)]).toEqual(['draft', UNDECIDED]);

    reset();
    const rejected = await thread({ summary: rewrites });
    await reject(rejected.bot);
    await edit(rejected.bot, 2 * DAY, rejected.id, EDITED);
    await hour(rejected.bot, 2 * DAY + 60);
    expect([stateOf(rejected.id), buttonsOf(rejected.bot), savedOf(rejected.id).answer]).toEqual(['rejected, decided', REJECTED, REWRITTEN.answer]);
  });

  it('that the user rejected stays out of use when they take the rejection back in the thread', async () => {
    const { bot, id, answer } = await thread({ summary: rewrites });
    await press(bot, answer.id, USER, 'reopen');
    expect(stateOf(id)).toBe('rejected, decided');
    await edit(bot, 2 * DAY, id, EDITED);
    await hour(bot, 2 * DAY + 60);
    await press(bot, answer.id, USER, 'solve');

    expect(stateOf(id)).toBe('draft');
  });

  it('keeps the draft through later posts and presses of players, until the user posts', async () => {
    const { bot, id, answer } = await thread({ summary: rewrites });
    await edit(bot, 2 * DAY, id, EDITED);
    await hour(bot, 2 * DAY + 60);
    await saysIn(bot, 3 * DAY, id, ANNA, 'Thanks!');
    await hour(bot, 4 * DAY + 5);
    expect([bot.summaries, stateOf(id)]).toEqual([3, 'draft']);
    await press(bot, answer.id, ANNA, 'reopen');
    await press(bot, answer.id, ANNA, 'solve');
    expect(stateOf(id)).toBe('draft');

    await saysIn(bot, 5 * DAY, id, USER, 'Yes, that is the port.');
    await hour(bot, 6 * DAY + 5);
    expect(stateOf(id)).toBe('in_use');
  });

  it('keeps the draft until the user approves it', async () => {
    const { bot, id } = await thread({ summary: rewrites });
    await edit(bot, 2 * DAY, id, EDITED);
    await hour(bot, 2 * DAY + 60);
    expect(await approve(bot)).toBeNull();

    expect(stateOf(id)).toBe('in_use, decided');
    expect(await isFound(bot, 2 * DAY + 90)).toBe(true);
  });

  it('keeps the draft also when a delete takes the answer and the asker marks the thread solved, until the user posts', async () => {
    const { bot, id, answer, member } = await thread();
    await edit(bot, 2 * DAY, id, EDITED);
    await hour(bot, 2 * DAY + 60);
    await remove(bot, member);
    expect(savedOf(id)).toBeUndefined();
    at(2 * DAY + 130);
    // It is solved already: the first press reopens it.
    await press(bot, answer.id, ANNA, 'solve');
    await press(bot, answer.id, ANNA, 'solve');
    expect(stateOf(id)).toBe('draft');
    await saysIn(bot, 3 * DAY, id, BEN, 'Thanks, same here.');
    await hour(bot, 4 * DAY + 10);
    expect(stateOf(id)).toBe('draft');
    await saysIn(bot, 5 * DAY, id, USER, 'Yes, port 1234.');
    await hour(bot, 6 * DAY + 10);

    expect(stateOf(id)).toBe('in_use');
  });

  it('cannot be approved before its new text is there, and can be rejected', async () => {
    const { bot, id } = await thread({ summary: rewrites });
    await edit(bot, 2 * DAY, id, EDITED);
    expect(await approve(bot)).toBe(STAFF_NOTES.rewriting);
    expect(stateOf(id)).toBe('draft');
    expect(await reject(bot)).toBeNull();
    expect([stateOf(id), linesOf(bot)[0], buttonsOf(bot)]).toEqual(['rejected, decided', STAFF_STATES.rewriting, REJECTED]);
    await hour(bot, 2 * DAY + 60);

    expect([stateOf(id), savedOf(id).answer]).toEqual(['rejected, decided', REWRITTEN.answer]);
  });

  it('changes nothing when only a pin, a preview or a button changed', async () => {
    const { bot, id, answer, fix } = await thread();
    await edit(bot, 2 * DAY, id, QUESTION, null);
    await edit(bot, 2 * DAY, fix, FIX, null);
    await edit(bot, 2 * DAY, answer.id, `${answer.content} `, instant(2 * DAY));
    sweep(200 * DAY);
    await edit(bot, 200 * DAY, id, QUESTION, null);
    await edit(bot, 200 * DAY, id, QUESTION, instant(0));
    await edit(bot, 200 * DAY, answer.id, answer.content);

    expect([stateOf(id), savedOf(id).answer]).toEqual(['in_use', SOLVED.answer]);
  });

  it('loses an image: the text it was read into goes too', async () => {
    const { bot, id } = await thread();
    db.prepare('UPDATE discord_help_log SET image_count = 1 WHERE message_id = ?').run(id);
    await edit(bot, 2 * DAY, id, QUESTION);

    expect(textsOf(id)).toEqual(NO_TEXT);
  });

  it('she already answered is taken: the one her thread is on, and a channel reply that belongs to it', async () => {
    const { bot, id } = await thread({ summary: rewrites });
    const { id: reply } = await say(bot, DAY + 10, { content: `<@${BOT}> is port 99 my secret port?`, replyTo: id });
    expect(db.prepare('SELECT COUNT(*) AS n FROM discord_replies WHERE player_message_id IN (?, ?)').get(id, reply).n).toBe(2);
    await edit(bot, DAY + 20, reply, 'Which port do I need?');
    await edit(bot, DAY + 21, id, EDITED);
    await hour(bot, DAY + 120);

    for (const text of [EDITED, 'Which port do I need?']) expect(bot.summaryTexts[1]).toContain(text);
    for (const text of [QUESTION, 'secret port']) expect(bot.summaryTexts[1]).not.toContain(text);
  });

  it('while a summary runs is not overwritten by what that one read before', async () => {
    let target = null;
    const { bot, id, member } = await thread({
      summary: async (n) => {
        if (n === 2) await edit(bot, 3 * DAY + 120, target, 'Never mind.');
        return rewrites(n);
      }
    });
    target = member;
    // Enough posts that the edited one is not among those it reads.
    for (let n = 0; n < 101; n += 1) await saysIn(bot, 2 * DAY + n, id, USER, `Step ${n}.`);
    await hour(bot, 3 * DAY + 120);
    expect([bot.summaries, textsOf(id)]).toEqual([2, NO_TEXT]);

    await hour(bot, 3 * DAY + 181);
    expect([stateOf(id), savedOf(id).answer]).toEqual(['draft', REWRITTEN.answer]);
  });

  it('is deleted like any source while its answer waits for new text', async () => {
    const { bot, id, member } = await thread();
    await edit(bot, 2 * DAY, id, EDITED);
    await remove(bot, member);
    expectGone(bot, id);
    await hour(bot, 2 * DAY + 60);

    expect([savedOf(id), bot.summaries]).toEqual([undefined, 1]);
  });

  it.each([
    ['no staff channel is set', { staffChannelId: null }],
    ['the bot is disabled', { enabled: false }]
  ])('takes its old text out of the staff post while %s', async (_, setting) => {
    const { bot, id } = await thread();
    configure(setting);
    await edit(bot, 2 * DAY, id, EDITED);

    expect(staffPost(bot).content).toContain(STAFF_STATES.rewriting);
    expect(staffPost(bot).content).not.toContain(SOLVED.answer);
  });

  it('gets no new staff post with no channel set when the old one was deleted by hand, and one once a channel is set', async () => {
    const { bot, id } = await thread({ summary: rewrites });
    bot.discord.messages.delete(staffPost(bot).id);
    configure({ staffChannelId: null });
    await edit(bot, 2 * DAY, id, EDITED);
    await hour(bot, 2 * DAY + 60);
    expect(staffPosts(bot)).toEqual([]);

    configure();
    await hour(bot, 2 * DAY + 120);
    expect(linesOf(bot)).toContain(REWRITTEN.answer);
  });

  it('takes its old text out of a staff post that a failed edit left, an hour later', async () => {
    const { bot, id } = await thread({ summary: () => SOLVED });
    configure({ paused: true });
    bot.discord.failing.edit = new Error('503');
    await edit(bot, 2 * DAY, id, EDITED);
    expect(staffPost(bot).content).toContain(SOLVED.answer);
    bot.discord.failing = {};
    await hour(bot, 2 * DAY + 60);

    expect(linesOf(bot)[0]).toBe(STAFF_STATES.rewriting);
  });

  it('takes its old text out of a staff post with no channel set, also when the new text came before a failed edit was tried again', async () => {
    const { bot, id } = await thread({ summary: rewrites });
    configure({ staffChannelId: null });
    bot.discord.failing.edit = new Error('503');
    await edit(bot, 2 * DAY, id, EDITED);
    bot.discord.failing = {};
    await hour(bot, 2 * DAY + 60);
    expect(savedOf(id).answer).toBe(REWRITTEN.answer);

    expect(linesOf(bot)[0]).toBe(STAFF_STATES.rewriting);
    expect(staffPost(bot).content).not.toMatch(/CORS|LM Studio/);
    const { edits } = bot.discord;
    await hour(bot, 2 * DAY + 120);
    expect(bot.discord.edits).toBe(edits);

    configure();
    await hour(bot, 2 * DAY + 180);
    expect(linesOf(bot)).toContain(REWRITTEN.answer);
  });

  it('while its answer is embedded again gets no vectors of the old text', async () => {
    const { bot, id } = await thread();
    let embeds = 0;
    const embedder = servingEmbedder({
      model: 'newer',
      embed: async () => {
        embeds += 1;
        if (embeds === 1) await edit(bot, 2 * DAY, id, EDITED);
        return new Float32Array([1, 0]);
      }
    });
    await createPastAnswers({ embedder }).changeTo(embedder.current());

    expect(embeds).toBeGreaterThan(0);
    expect(textsOf(id)).toEqual(NO_TEXT);
  });

  it('moves with its answer to a new staff channel', async () => {
    const { bot, id } = await thread();
    configure({ staffChannelId: OTHER_STAFF, paused: true });
    await edit(bot, 2 * DAY, id, EDITED);

    expect([staffPosts(bot, STAFF).length, staffPosts(bot, OTHER_STAFF).length]).toEqual([0, 1]);
    expect(staffPosts(bot, OTHER_STAFF)[0].content).toContain(STAFF_STATES.rewriting);
  });

  it('drops a pair of her inline answer, which fits the old question only, and is in the thread', async () => {
    const bot = makeBot();
    const { id, answer } = await say(bot, 1);
    db.prepare("INSERT INTO discord_pairs (kind, question_id, answer_id, created_at) VALUES ('bot', ?, ?, '2026-12-10')").run(id, answer.id);
    await edit(bot, 5, id, EDITED);

    expect(db.prepare('SELECT * FROM discord_pairs').all()).toEqual([]);
    expect(db.prepare('SELECT content FROM discord_help_log WHERE message_id = ?').get(id).content).toBe(EDITED);
  });
});

describe('a rewrite', () => {
  const edited = async (summary, options = {}) => {
    const made = await thread({ summary: (n) => (n === 1 ? SOLVED : summary(n)), ...options });
    await edit(made.bot, 2 * DAY, made.id, EDITED);
    return made;
  };

  it.each([
    ['a network error', () => { throw new Error('503'); }, {}],
    ['a pause', () => SOLVED, { paused: true }],
    ['the ceiling', () => SOLVED, { dailyCeiling: 0 }]
  ])('waits out %s, however long, and then comes', async (_, summary, setting) => {
    let isDown = true;
    const { bot, id } = await edited((n) => (isDown ? summary(n) : REWRITTEN));
    configure(setting);
    for (const hours of [1, 2, 3, 4, 5, 6]) await hour(bot, 2 * DAY + hours * 61);
    expect([stateOf(id), linesOf(bot)[0]]).toEqual(['draft', STAFF_STATES.rewriting]);

    isDown = false;
    configure();
    await hour(bot, 4 * DAY);
    expect(savedOf(id).answer).toBe(REWRITTEN.answer);
  });

  it('waits out an outage that stops the checks of its only posts', async () => {
    let isDown = false;
    const bot = makeBot({
      summary: rewrites,
      verdict: () => {
        if (isDown) throw new Error('503');
        return VERDICT;
      }
    });
    const id = '800000000000000001';
    at(1);
    await bot.handle({ type: 'thread', id, parentId: HELP, creatorId: ANNA, starter: null, name: 'Setup', archived: false });
    const { id: question, answer } = await saysIn(bot, 1, id, ANNA, QUESTION);
    await press(bot, answer.id, ANNA, 'solve');
    expect(stateOf(id)).toBe('draft');
    isDown = true;
    // Only the edited post is left to read.
    db.prepare('DELETE FROM discord_help_log WHERE message_id = ?').run(answer.id);
    await edit(bot, 100, question, EDITED);
    for (const hours of [2, 3, 4, 5, 6, 7]) await hour(bot, 100 + hours * 61);
    expect([stateOf(id), bot.summaries]).toEqual(['draft', 1]);

    isDown = false;
    await hour(bot, DAY);
    expect(savedOf(id).answer).toBe(REWRITTEN.answer);
  });

  it('with three unusable outputs deletes the answer', async () => {
    const { bot, id } = await edited(() => ({ solved: 'maybe' }));
    for (const hours of [1, 2]) await hour(bot, 2 * DAY + hours * 61);
    expect(stateOf(id)).toBe('draft');
    await hour(bot, 2 * DAY + 3 * 61);

    expectGone(bot, id);
  });

  it('has three tries again after another edit', async () => {
    const { bot, id } = await edited(() => ({ solved: 'maybe' }));
    for (const hours of [1, 2]) await hour(bot, 2 * DAY + hours * 61);
    await edit(bot, 2 * DAY + 150, id, 'Another wording.');
    for (const hours of [3, 4]) await hour(bot, 2 * DAY + hours * 61);

    expect(stateOf(id)).toBe('draft');
  });

  it('with no text does not delete the answer when another edit came meanwhile', async () => {
    let made = null;
    made = await edited(async (n) => {
      if (n > 2) return REWRITTEN;
      await edit(made.bot, 2 * DAY + 60, made.id, 'Another wording.');
      return { ...SOLVED, question: '', answer: '' };
    });
    await hour(made.bot, 2 * DAY + 60);
    expect([stateOf(made.id), textsOf(made.id)]).toEqual(['draft', NO_TEXT]);
    await hour(made.bot, 2 * DAY + 121);

    expect(savedOf(made.id).answer).toBe(REWRITTEN.answer);
  });

  it('with no text deletes the answer', async () => {
    const { bot, id } = await edited(() => ({ ...SOLVED, question: '', answer: '' }));
    await hour(bot, 2 * DAY + 60);

    expectGone(bot, id);
  });

  it('with no readable post left deletes the answer', async () => {
    const bot = makeBot({ verdict: (text) => ({ ...VERDICT, explicit: text.includes('secret') }) });
    const id = '800000000000000001';
    at(1);
    await bot.handle({ type: 'thread', id, parentId: HELP, creatorId: ANNA, starter: null, name: 'Setup', archived: false });
    const { id: question, answer } = await saysIn(bot, 1, id, ANNA, QUESTION);
    await press(bot, answer.id, ANNA, 'solve');
    db.prepare('DELETE FROM discord_help_log WHERE message_id = ?').run(answer.id);
    await edit(bot, 100, question, 'A secret story.');
    await hour(bot, 200);

    expect(bot.summaries).toBe(1);
    expectGone(bot, id);
  });

  it('is at most one call an hour', async () => {
    const { bot, id } = await edited(rewrites);
    await hour(bot, 2 * DAY + 10);
    await edit(bot, 2 * DAY + 20, id, 'Another wording.');
    await hour(bot, 2 * DAY + 60);
    expect(bot.summaries).toBe(2);
    await hour(bot, 2 * DAY + 71);

    expect(bot.summaries).toBe(3);
  });
});

describe('a source whose log row expired', () => {
  /** 200 days later, the API's sweep has run: the thread's row and the players' posts are gone. */
  const expired = async (options) => {
    const made = await thread(options);
    sweep(200 * DAY);
    expect([isLogged(made.id), isLogged(made.member), isLogged(made.fix)]).toEqual([false, false, true]);
    expect(db.prepare('SELECT * FROM discord_threads').all()).toEqual([]);
    await hour(made.bot, 200 * DAY + 5);
    expect(stateOf(made.id)).toBe('in_use');
    return made;
  };
  const connect = (bot) => bot.handle({ type: 'sources' });

  it('still takes the answer along when it is deleted', async () => {
    const { bot, id, member } = await expired();
    await remove(bot, member);

    expectGone(bot, id);
  });

  it('still takes the answer along when its thread is deleted', async () => {
    const { bot, id } = await expired();
    await bot.handle({ type: 'threadDelete', id });

    expectGone(bot, id);
  });

  it('still takes a draft along when its thread is deleted, with no post of it left in the log', async () => {
    const bot = makeBot();
    const { id, answer } = await say(bot, 1);
    at(100 * DAY);
    await press(bot, answer.id, ANNA, 'solve');
    sweep(200 * DAY);
    expect([isLogged(id), isLogged(answer.id), stateOf(id)]).toEqual([false, false, 'draft']);
    await bot.handle({ type: 'threadDelete', id });

    expectGone(bot, id);
  });

  it('still clears the text when a player edits it, and the rewrite reads what is still logged', async () => {
    const { bot, id, fix } = await expired({ summary: rewrites });
    await edit(bot, 201 * DAY, id, EDITED);
    expect([textsOf(id), linesOf(bot)[0]]).toEqual([NO_TEXT, STAFF_STATES.rewriting]);
    await hour(bot, 201 * DAY + 60);

    expect([stateOf(id), savedOf(id).answer, sourcesOf(id)]).toEqual(['draft', REWRITTEN.answer, [fix]]);
    expect(bot.summaryTexts[1]).toContain(FIX);
    for (const gone of [QUESTION, EDITED]) expect(bot.summaryTexts[1]).not.toContain(gone);
  });

  it('is looked for after a fresh connect: one that is gone takes the answer along', async () => {
    const { bot, id, member } = await expired();
    bot.discord.lookup = ({ messageId }) => (messageId === member ? null : { type: 'edit', id: messageId, content: '', images: [], moreImages: 0, editedAt: null });
    await connect(bot);

    expectGone(bot, id);
  });

  it('is looked for after a fresh connect: one edited meanwhile clears the text', async () => {
    const { bot, id, member } = await expired();
    bot.discord.lookup = ({ messageId }) => ({
      type: 'edit', id: messageId, content: 'New.', images: [], moreImages: 0, editedAt: messageId === member ? instant(190 * DAY) : instant(2)
    });
    await connect(bot);

    expect([textsOf(id), stateOf(id)]).toEqual([NO_TEXT, 'draft']);
  });

  it('stays through an error, which is no deletion, and is looked for again by the hourly run', async () => {
    const { bot, id, member } = await expired();
    const found = bot.discord.lookup;
    bot.discord.lookup = () => { throw refusal(50001, 'Missing Access'); };
    await connect(bot);
    expect([stateOf(id), staffPosts(bot).length]).toEqual(['in_use', 1]);

    bot.discord.lookup = (source) => (source.messageId === member ? null : found(source));
    await hour(bot, 201 * DAY);
    expectGone(bot, id);
  });

  it('is the only one looked for', async () => {
    const { bot, id, answer, member, fix } = await expired();
    await connect(bot);
    expect(bot.discord.lookups.sort()).toEqual([id, answer.id, member].sort());
    expect(bot.discord.lookups).not.toContain(fix);
    await hour(bot, 201 * DAY);

    expect([bot.discord.lookups.length, stateOf(id)]).toEqual([3, 'in_use']);
  });

  it('once deleted, is not made up for by the old posts of the user when a player posts again', async () => {
    const { bot, id, member } = await expired();
    await remove(bot, member);
    await saysIn(bot, 201 * DAY, id, ANNA, 'Is this still right?');
    await hour(bot, 203 * DAY);

    expect([savedOf(id), bot.summaries]).toEqual([undefined, 1]);
  });
});

describe('180 days', () => {
  const unused = async () => {
    const { bot, id } = await draft();
    return { bot, id };
  };
  const approvedDraft = async () => {
    const { bot, id } = await draft();
    await approve(bot);
    return { bot, id };
  };
  const rejected = async () => {
    const { bot, id } = await draft();
    await reject(bot);
    return { bot, id };
  };

  it.each([
    ['a draft', unused], ['a rejected one', rejected], ['one in use without a post of the user', approvedDraft]
  ])('after its text was written, %s is gone with its staff post', async (_, make) => {
    const { bot, id } = await make();
    await hour(bot, 180 * DAY - 5);
    expect([savedOf(id) !== undefined, staffPosts(bot).length]).toEqual([true, 1]);
    await hour(bot, 180 * DAY + 5);

    expectGone(bot, id);
  });

  it('leaves one in use that a post of the user helped to write', async () => {
    const { bot, id } = await thread();
    await hour(bot, 2000 * DAY);

    expect([stateOf(id), staffPosts(bot).length]).toEqual(['in_use', 1]);
  });

  it('count for an old answer from when it left use, so that a wrong press can be undone', async () => {
    const { bot, id } = await thread();
    at(300 * DAY);
    await reject(bot);
    await hour(bot, 479 * DAY);
    expect(stateOf(id)).toBe('rejected, decided');
    await approve(bot);
    await hour(bot, 600 * DAY);
    expect(stateOf(id)).toBe('in_use, decided');

    await reject(bot);
    await hour(bot, 779 * DAY);
    await reject(bot);
    expect(stateOf(id)).toBe('rejected, decided');
    await hour(bot, 780 * DAY + 5);
    expectGone(bot, id);
  });

  it("are not the API's to count: its sweep removes no saved answer, source or staff post", async () => {
    const { bot, id } = await draft();
    const sources = sourcesOf(id);
    expect(sources.length).toBeGreaterThan(0);
    sweep(1000 * DAY);

    expect([stateOf(id), sourcesOf(id), db.prepare('SELECT * FROM discord_staff_posts').all().length, staffPosts(bot).length]).toEqual(['draft', sources, 1, 1]);
  });
});

describe('a staff post that could not be deleted', () => {
  it('is tried again every hour until it is gone, also after a restart and while disabled', async () => {
    const { bot, id, member } = await thread();
    bot.discord.failing.remove = new Error('503');
    await remove(bot, member);
    expect([savedOf(id), staffPosts(bot).length]).toEqual([undefined, 1]);
    const restarted = makeBot({ discord: bot.discord });
    configure({ enabled: false });
    for (const hours of [1, 2]) await hour(restarted, 2 * DAY + hours * 60);
    expect(staffPosts(bot)).toHaveLength(1);
    bot.discord.failing = {};
    await hour(restarted, 2 * DAY + 180);

    expectGone(bot, id);
  });
});
