import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import {
  ANNA, BEN, BOT, CHECK, DAY, HELP, MINUTE, QUESTION, SOLVED, UNSOLVED, USER, VERDICT, approve, configure, isSolved, press, refusal, reset,
  savedOf, staffPosts, stateOf
} from './discordStaffFixture.js';
import {
  MISSING_ACCESS, chatter, connect, drop, edits, hold, hourly, loggedIn, online, opensThread, removes, says, textOf, time
} from './discordHistoryFixture.js';

const require = createRequire(import.meta.url);
const { FORGET_COMMAND } = require('../src/discordBot/core');
const { sweepDiscordBot } = require('../src/utils/sweepDiscordBot');

/** What the log holds after the bot was offline: Catch-up on a history like Discord's, with the real core. */

beforeEach(reset);

/** A bot that finds nothing to answer, so the log holds only what people post. */
const listening = () => online({ verdict: () => ({ ...VERDICT, isSupportQuestion: false }) });
const pause = async () => { for (let i = 0; i < 10; i += 1) await new Promise((resolve) => { setImmediate(resolve); }); };
const threadRow = (id) => db.prepare('SELECT title, archived, erased_id AS erasedId FROM discord_threads WHERE thread_id = ?').get(id);
const imagesIn = (id) => db.prepare('SELECT image_count AS count FROM discord_help_log WHERE message_id = ?').get(id).count;
const OUTAGE = refusal(0, '503 Service Unavailable');
const newestPost = (bot, channelId) => bot.discord.in(channelId).filter(({ author }) => author.id === BOT).at(-1).id;

/** Discord lets the bot open no thread, so it answers in #help. */
const refuseThreads = (bot) => { bot.discord.port.openThread = async () => { throw refusal(50013, 'Missing Permissions'); }; };

/** Connect, and hold the first page of #help once Discord has made it. The function it returns ends the read. */
const heldRead = async (bot, minutes, options) => {
  const page = hold();
  bot.discord.onResponse = async (id) => { if (id === HELP) await page.wait(); };
  const read = connect(bot, minutes, options);
  await page.reached;
  return async () => {
    page.release();
    await read;
  };
};

/** Anna asks, the user answers in the thread of the bot's answer, and a saved answer is in use a day later. */
const savedThread = async (options) => {
  const bot = await online(options);
  const id = await says(bot, 1, QUESTION);
  const fix = await says(bot, 2, 'Turn on CORS.', { authorId: USER, channelId: id });
  await hourly(bot, 3 + DAY);
  expect(stateOf(id)).toBe('in_use');
  expect(staffPosts(bot)).toHaveLength(1);
  return { bot, id, fix };
};

/** Anna's thread on her own question, with a post of hers and one of Ben's. */
const handThread = async () => {
  const bot = await listening();
  const id = await says(bot, 1, QUESTION);
  await opensThread(bot, id);
  const first = await says(bot, 2, 'It says connection refused.', { channelId: id });
  const newest = await says(bot, 3, 'Is the server on?', { channelId: id, authorId: BEN });
  return { bot, id, first, newest };
};

describe('a post deleted while the bot was offline', () => {
  it('leaves the log after one fresh connect when it was the newest in #help', async () => {
    const bot = await listening();
    const kept = await says(bot, 1, 'Hello there everyone.');
    const newest = await says(bot, 2, 'I take this one back.');
    drop(bot);
    await removes(bot, newest);
    await connect(bot, 3);

    expect(loggedIn(HELP)).toEqual([kept]);
  });

  it('leaves the log after one fresh connect when it was the newest in a thread', async () => {
    const { bot, id, first, newest } = await handThread();
    drop(bot);
    await removes(bot, newest);
    await connect(bot, 4);

    expect(loggedIn(id)).toEqual([first]);
  });

  it.each([['with', true], ['without', false]])('leaves the log when every post of its thread went, %s the system message that starts one', async (_, isLeft) => {
    const { bot, id, first, newest } = await handThread();
    drop(bot);
    const [starter] = bot.discord.in(id);
    expect(starter.system).toBe(true);
    await removes(bot, first, newest, ...(isLeft ? [] : [starter.id]));
    await connect(bot, 4);

    expect([loggedIn(id), loggedIn(HELP)]).toEqual([[], [id]]);
  });

  it('takes the saved answer that was written from it along, with its staff post', async () => {
    const { bot, id, fix } = await savedThread();
    drop(bot);
    await removes(bot, fix);
    await connect(bot, 4 + DAY);

    expect([savedOf(id), staffPosts(bot)]).toEqual([undefined, []]);
  });

  it('leaves the log when 5,000 posts came after it', async () => {
    const bot = await listening();
    const oldest = await says(bot, 1, 'Hello there everyone.');
    const old = await says(bot, 2, 'I take this one back.');
    chatter(bot, 3, 5000);
    const newest = await says(bot, 100, 'Good morning to all of you.');
    drop(bot);
    await removes(bot, old);
    await connect(bot, 101);

    expect(loggedIn(HELP)).toEqual([oldest, newest]);
  });

  it('goes with its thread, and so does the saved answer', async () => {
    const { bot, id } = await savedThread();
    drop(bot);
    bot.discord.threads.delete(id);
    await removes(bot, ...bot.discord.in(id).map((message) => message.id));
    await connect(bot, 4 + DAY);

    expect([loggedIn(id), savedOf(id), threadRow(id), staffPosts(bot)]).toEqual([[], undefined, undefined, []]);
    expect(loggedIn(HELP)).toEqual([id]);
  });

  it('takes the saved answer along when the log had let go of the post before', async () => {
    const { bot, id } = await savedThread();
    time(bot, 200 * DAY);
    sweepDiscordBot(new Date(bot.discord.ms).toISOString());
    expect([loggedIn(HELP), stateOf(id)]).toEqual([[], 'in_use']);
    drop(bot);
    await removes(bot, id);
    await connect(bot, 200 * DAY + 1);

    expect(savedOf(id)).toBeUndefined();
  });

  it('leaves the log when it was kept there past the retention period', async () => {
    const bot = await listening();
    const old = await says(bot, 1, 'I take this one back.', { authorId: USER });
    const kept = await says(bot, 2, 'Turn on CORS.', { authorId: USER });
    chatter(bot, 3, 150);
    time(bot, 200 * DAY);
    sweepDiscordBot(new Date(bot.discord.ms).toISOString());
    expect(loggedIn(HELP)).toEqual([old, kept]);
    drop(bot);
    await removes(bot, old);
    await connect(bot, 200 * DAY + 1);

    expect(loggedIn(HELP)).toEqual([kept]);
  });

  it("takes the bot's ✅ along, which goes nowhere else", async () => {
    const bot = await online();
    const id = await says(bot, 1, QUESTION);
    await press(bot, newestPost(bot, id), ANNA, 'solve');
    expect(bot.discord.messages.get(id).marks.has(BOT)).toBe(true);
    drop(bot);
    await removes(bot, id);
    await connect(bot, 2);

    expect([isSolved(id), bot.discord.in(id).filter(({ marks }) => marks.has(BOT))]).toEqual([true, []]);
  });

  it('stays out with its thread when the thread was deleted while its last page was on its way', async () => {
    const { bot, id } = await handThread();
    drop(bot);
    const page = hold();
    bot.discord.onResponse = async (channelId) => { if (channelId === id) await page.wait(); };
    const read = connect(bot, 4);
    await page.reached;
    await bot.handle({ type: 'threadDelete', id });
    page.release();
    await read;

    expect([loggedIn(id), threadRow(id)]).toEqual([[], undefined]);
  });

  it("makes no pair with the operator's missed reply to it, and reaches no model", async () => {
    const bot = await online();
    configure({ paused: true });
    const question = await says(bot, 1, QUESTION);
    configure();
    drop(bot);
    const reply = await says(bot, 2, 'Turn on CORS in LM Studio.', { authorId: USER, replyTo: question });
    await removes(bot, question);
    await connect(bot, 3);

    expect(loggedIn(HELP)).toEqual([reply]);
    expect([db.prepare('SELECT * FROM discord_pairs').all(), bot.requests]).toEqual([[], 0]);
  });

  it('leaves its thread marked as one whose saved answer was erased, also when the row of the thread had expired', async () => {
    const { bot, id, fix } = await savedThread();
    time(bot, 200 * DAY);
    sweepDiscordBot(new Date(bot.discord.ms).toISOString());
    expect([threadRow(id), stateOf(id), loggedIn(id)]).toEqual([undefined, 'in_use', [fix]]);
    drop(bot);
    await says(bot, 200 * DAY + 1, 'Does this still work?', { channelId: id, authorId: BEN });
    await removes(bot, fix);
    await connect(bot, 200 * DAY + 2);

    expect(savedOf(id)).toBeUndefined();
    expect(threadRow(id).erasedId).toBe(fix);
  });
});

describe('a post that is still in Discord', () => {
  /** Posts of Anna's in #help with 150 of another bot between the second and the third, and then the bot is offline. */
  const withGap = async () => {
    const bot = await listening();
    const first = await says(bot, 1, 'I take this one back.');
    const second = await says(bot, 2, 'Hello there everyone.');
    chatter(bot, 3, 150);
    const newest = await says(bot, 10, 'Good morning to all of you.');
    drop(bot);
    const missed = await says(bot, 11, 'Is anyone here today?', { authorId: BEN });
    return { bot, first, second, newest, missed };
  };

  it.each([
    ['from the first page', { isReadableAt: () => false }],
    ['from page 2 on', { isReadableAt: (page) => page < 2 }],
    ['on page 2, and is back before the check of one post', { isReadableAt: (page) => page < 2, isBackAfter: true }]
  ])('stays when Discord withholds the history with no error %s, and the hourly run then finds the real deletion', async (_, { isReadableAt, isBackAfter }) => {
    const { bot, first, second, newest, missed } = await withGap();
    bot.discord.onRequest = async (channelId, page) => { bot.discord.isReadable = isReadableAt(page); };
    if (isBackAfter) bot.discord.onResponse = async () => { bot.discord.isReadable = true; };
    await connect(bot, 12);
    expect(loggedIn(HELP)).toEqual([first, second, newest]);
    expect(bot.logs.filter((line) => line.includes(HELP))).toHaveLength(1);

    await removes(bot, first);
    Object.assign(bot.discord, { isReadable: true, onRequest: async () => {}, onResponse: async () => {} });
    await hourly(bot, 60);
    expect(loggedIn(HELP)).toEqual([second, newest, missed]);
  });

  it('stays when Discord withholds page 2 and other posts really went: the newest one offline, and the oldest one during the read', async () => {
    const { bot, first, second, newest, missed } = await withGap();
    await removes(bot, newest);
    bot.discord.onResponse = async (channelId, page) => {
      bot.discord.isReadable = page > 1;
      if (page === 2) await removes(bot, first);
    };
    await connect(bot, 12);
    expect(loggedIn(HELP)).toEqual([second, newest]);

    Object.assign(bot.discord, { isReadable: true, onResponse: async () => {} });
    await hourly(bot, 60);
    expect(loggedIn(HELP)).toEqual([second, missed]);
  });

  it('stays with its pair and its saved answer when Discord withholds page 2, and an older post really went', async () => {
    const bot = await online();
    const deleted = await says(bot, 0.5, 'Thanks everyone!', { authorId: BEN });
    const id = await says(bot, 1, QUESTION);
    await says(bot, 2, 'Turn on CORS.', { authorId: USER, channelId: id });
    configure({ paused: true });
    const question = await says(bot, 3, 'How do I import a world file into the app?', { authorId: BEN });
    const reply = await says(bot, 4, 'Use the Import button on the Worlds page.', { authorId: USER, replyTo: question });
    configure();
    await hourly(bot, 5 + DAY);
    const held = () => [stateOf(id), staffPosts(bot).length, db.prepare('SELECT question_id AS questionId, answer_id AS answerId FROM discord_pairs').all()];
    const kept = held();
    expect(kept).toEqual(['in_use', 1, [{ questionId: question, answerId: reply }]]);
    chatter(bot, 6 + DAY, 150);
    drop(bot);
    await removes(bot, deleted);
    const missed = await says(bot, 10 + DAY, 'Is anyone here today?');
    bot.discord.onRequest = async (_, page) => { bot.discord.isReadable = page < 2; };
    bot.discord.onResponse = async () => { bot.discord.isReadable = true; };
    await connect(bot, 11 + DAY);
    expect([loggedIn(HELP), held()]).toEqual([[deleted, id, question, reply], kept]);

    Object.assign(bot.discord, { onRequest: async () => {}, onResponse: async () => {} });
    await hourly(bot, 60 + DAY);
    expect([loggedIn(HELP), held()]).toEqual([[id, question, reply, missed], kept]);
  });

  it('stays when it was sent, or posted by the bot as an answer, while a page was on its way', async () => {
    const bot = await online();
    const deleted = await says(bot, 0.5, 'Thanks everyone!', { authorId: BEN });
    const first = await says(bot, 1, QUESTION);
    drop(bot);
    await removes(bot, deleted);
    const page = hold();
    bot.discord.onResponse = page.wait;
    const read = connect(bot, 2);
    await page.reached;
    const during = await says(bot, 3, 'How do I import a world file into the app?', { authorId: BEN });
    const followUp = await says(bot, 4, 'It still says connection refused though.', { channelId: first });
    const answers = [first, during].map((id) => newestPost(bot, id));
    page.release();
    await read;

    expect(loggedIn(HELP)).toEqual([first, during]);
    expect(loggedIn(during)).toEqual([answers[1]]);
    expect(loggedIn(first).slice(-2)).toEqual([followUp, answers[0]]);
  });

  it('stays when a page fails partway, which also logs nothing, and the retry does both once', async () => {
    const { bot, first, second, newest, missed } = await withGap();
    await removes(bot, first);
    bot.discord.onRequest = async (_, page) => { if (page === 2) throw OUTAGE; };
    await connect(bot, 12);
    expect(loggedIn(HELP)).toEqual([first, second, newest]);

    bot.discord.onRequest = async () => {};
    await hourly(bot, 60);
    expect(loggedIn(HELP)).toEqual([second, newest, missed]);
  });

  it('stays when Discord refuses its thread, and the other channels are read', async () => {
    const { bot, id, first, newest } = await handThread();
    const last = await says(bot, 4, 'I take this one back.');
    drop(bot);
    await removes(bot, newest, last);
    bot.discord.failing[id] = MISSING_ACCESS;
    await connect(bot, 5);
    expect([loggedIn(id), loggedIn(HELP)]).toEqual([[first, newest], [id]]);

    delete bot.discord.failing[id];
    await hourly(bot, 60);
    expect(loggedIn(id)).toEqual([first]);
  });

  it('stays, and the deleted one goes, when only the state of the thread cannot be read', async () => {
    const { bot, id, first, newest } = await handThread();
    drop(bot);
    await removes(bot, newest);
    const missed = await says(bot, 4, 'It works now.', { channelId: id });
    bot.discord.failing.state = OUTAGE;
    await connect(bot, 5);

    expect(loggedIn(id)).toEqual([first, missed]);
    expect(bot.logs).toContain(`Discord bot: could not read thread ${id} after reconnecting (503 Service Unavailable).`);
  });

  it('stays when Discord does not list the threads, and the hourly run reads everything', async () => {
    const { bot, id, first, newest } = await handThread();
    drop(bot);
    await removes(bot, newest);
    bot.discord.failing.threads = OUTAGE;
    await connect(bot, 5);
    expect(loggedIn(id)).toEqual([first, newest]);

    delete bot.discord.failing.threads;
    await hourly(bot, 60);
    expect(loggedIn(id)).toEqual([first]);
  });

  it("is logged when a player sent it just after a bot post that our clock dated later", async () => {
    const bot = await online();
    const id = await says(bot, 1, QUESTION, { ahead: 5000 });
    const answer = newestPost(bot, id);
    drop(bot);
    const missed = await says(bot, 1 + 2000 / MINUTE, 'It says connection refused.', { channelId: id });
    await connect(bot, 2);

    expect(loggedIn(id)).toEqual([answer, missed]);
  });

  it('stays when our clock dated it later than the end of a page that comes before it', async () => {
    const bot = await online();
    const id = await says(bot, 1, QUESTION, { ahead: 5000 });
    const answer = newestPost(bot, id);
    // The first page ends just after the answer, on a post that is older than the answer by our clock.
    chatter(bot, 1 + 1000 / MINUTE, 99, { channelId: id, gap: 20 });
    chatter(bot, 1.5, 1, { channelId: id });
    drop(bot);
    await connect(bot, 2);

    expect(loggedIn(id)).toEqual([answer]);
  });
});

describe('what else changed while the bot was offline', () => {
  it('is taken: an edit', async () => {
    const bot = await listening();
    const id = await says(bot, 1, 'My key is hunter2.');
    drop(bot);
    await edits(bot, 2, id, 'My key is a secret.');
    await connect(bot, 3);

    expect(textOf(id)).toBe('My key is a secret.');
  });

  it("is taken: the bot's ✅ that someone removed, which reopens the thread", async () => {
    const bot = await online();
    const id = await says(bot, 1, QUESTION);
    await press(bot, newestPost(bot, id), ANNA, 'solve');
    expect([isSolved(id), bot.discord.messages.get(id).marks.has(BOT)]).toEqual([true, true]);
    drop(bot);
    await connect(bot, 2);
    expect(isSolved(id)).toBe(true);

    drop(bot);
    bot.discord.messages.get(id).marks.delete(BOT);
    await connect(bot, 3);
    expect(isSolved(id)).toBe(false);
  });

  it("is taken: the bot's ✅ that someone removed after the last post, so that post brings no new judgment", async () => {
    const bot = await online();
    const id = await says(bot, 1, QUESTION);
    const first = newestPost(bot, id);
    await says(bot, 2, 'Turn on CORS.', { authorId: USER, channelId: id });
    // The ✅ goes on the first post of the thread when its question is gone.
    await removes(bot, id);
    await press(bot, first, ANNA, 'solve');
    expect([isSolved(id), bot.discord.messages.get(first).marks.has(BOT)]).toEqual([true, true]);
    const { summaries } = bot;
    drop(bot);
    await says(bot, 3, 'That was not it.', { authorId: USER, channelId: id });
    bot.discord.messages.get(first).marks.delete(BOT);
    await connect(bot, 4);
    await hourly(bot, 5 + DAY);

    expect([isSolved(id), bot.summaries]).toEqual([false, summaries]);
  });

  it('is taken: a new name, and an archived thread', async () => {
    const { bot, id } = await handThread();
    drop(bot);
    Object.assign(bot.discord.threads.get(id), { name: 'Solved: LM Studio', archived: true });
    await connect(bot, 4);

    expect(threadRow(id)).toMatchObject({ title: 'Solved: LM Studio', archived: 1 });
  });

  it('is taken: an archived thread with nothing logged', async () => {
    const bot = await listening();
    const id = await says(bot, 1, QUESTION);
    await opensThread(bot, id);
    drop(bot);
    bot.discord.threads.get(id).archived = true;
    await connect(bot, 2);

    expect([loggedIn(id), threadRow(id).archived]).toEqual([[], 1]);
  });

  it('is not taken for an archived thread whose row had expired', async () => {
    const { bot, id, fix } = await savedThread();
    time(bot, 200 * DAY);
    sweepDiscordBot(new Date(bot.discord.ms).toISOString());
    drop(bot);
    bot.discord.threads.get(id).archived = true;
    await connect(bot, 200 * DAY + 1);

    expect([threadRow(id), loggedIn(id)]).toEqual([undefined, [fix]]);
  });

  it('is taken as it is after the last page, when it changed again meanwhile', async () => {
    const { bot, id, first } = await handThread();
    chatter(bot, 4, 100, { channelId: id });
    drop(bot);
    const missed = await says(bot, 7, 'My key is hunter2.', { channelId: id });
    await edits(bot, 8, first, 'My key is hunter2 too.');
    const page = hold();
    bot.discord.onResponse = async (channelId, number) => { if (channelId === id && number === 2) await page.wait(); };
    const read = connect(bot, 9);
    await page.reached;
    await edits(bot, 10, missed, 'My key is a secret.');
    await edits(bot, 10, first, 'It says connection refused.');
    bot.discord.threads.get(id).name = 'My port';
    await bot.handle(await bot.discord.reads.fetchThread(id));
    page.release();
    await read;

    expect([textOf(missed), textOf(first), threadRow(id).title]).toEqual(['My key is a secret.', 'It says connection refused.', 'My port']);
  });
});

describe("the bot's ✅ that the operator took off a question while the bot was offline", () => {
  const isMarked = (bot, id) => bot.discord.messages.get(id).marks.has(BOT);
  const stateIn = (bot, id) => [isSolved(id), stateOf(id), isMarked(bot, id)];
  const REOPENED = [false, 'rejected, decided', false];
  const KEPT = [true, 'in_use', false];

  /** A saved answer in use. Offline, the operator says in its thread that it was wrong, and takes the ✅ off. */
  const takenOff = async ({ beforeDrop = async () => {}, ...options } = {}) => {
    const { bot, id } = await savedThread(options);
    expect(stateIn(bot, id)).toEqual([true, 'in_use', true]);
    await beforeDrop(bot);
    drop(bot);
    await says(bot, 4 + DAY, 'That was not it.', { authorId: USER, channelId: id });
    bot.discord.messages.get(id).marks.delete(BOT);
    return { bot, id };
  };

  it('reopens the thread for good: the post from before it brings no new judgment', async () => {
    const { bot, id } = await takenOff();
    await connect(bot, 5 + DAY);
    expect(stateIn(bot, id)).toEqual(REOPENED);
    await hourly(bot, 6 + 2 * DAY);

    expect(stateIn(bot, id)).toEqual(REOPENED);
  });

  it('does so after the hourly run that can read the thread', async () => {
    const { bot, id } = await takenOff();
    bot.discord.failing[id] = OUTAGE;
    await connect(bot, 5 + DAY);
    await hourly(bot, 60 + DAY);
    expect(stateIn(bot, id)).toEqual(KEPT);
    delete bot.discord.failing[id];
    await hourly(bot, 120 + DAY);
    expect(stateIn(bot, id)).toEqual(REOPENED);
    await hourly(bot, 121 + 2 * DAY);

    expect(stateIn(bot, id)).toEqual(REOPENED);
  });

  it('does so when a second drop hid the post until the next read', async () => {
    const { bot, id } = await savedThread();
    drop(bot);
    bot.discord.messages.get(id).marks.delete(BOT);
    const page = hold();
    bot.discord.onResponse = async (channelId) => { if (channelId === id) await page.wait(); };
    const read = connect(bot, 4 + DAY);
    await page.reached;
    drop(bot);
    await says(bot, 5 + DAY, 'That was not it.', { authorId: USER, channelId: id });
    const again = connect(bot, 6 + DAY);
    page.release();
    await Promise.all([read, again]);
    await hourly(bot, 7 + 2 * DAY);

    expect(stateIn(bot, id)).toEqual(REOPENED);
  });

  it('reopens the threads that could be read, and leaves the one that could not', async () => {
    let other;
    const { bot, id } = await takenOff({
      beforeDrop: async (live) => {
        other = await says(live, 3.5 + DAY, 'How do I import a world file into the app?', { authorId: BEN });
        await press(live, newestPost(live, other), BEN, 'solve');
        expect([isSolved(other), isMarked(live, other)]).toEqual([true, true]);
      }
    });
    bot.discord.messages.get(other).marks.delete(BOT);
    bot.discord.failing[id] = OUTAGE;
    await connect(bot, 6 + DAY);

    expect([isSolved(id), isSolved(other)]).toEqual([true, false]);
  });

  it('reopens one of the two threads that share it, when only that one could be read', async () => {
    const bot = await online();
    refuseThreads(bot);
    const question = await says(bot, 1, QUESTION);
    const inline = newestPost(bot, HELP);
    for (const id of [question, inline]) {
      await opensThread(bot, id);
      await says(bot, 2, 'It says connection refused.', { channelId: id });
      await press(bot, newestPost(bot, id), USER, 'solve');
    }
    expect([isSolved(question), isSolved(inline), isMarked(bot, question)]).toEqual([true, true, true]);
    drop(bot);
    bot.discord.messages.get(question).marks.delete(BOT);
    bot.discord.failing[question] = OUTAGE;
    await connect(bot, 3);
    expect([isSolved(question), isSolved(inline)]).toEqual([true, false]);
    delete bot.discord.failing[question];
    await hourly(bot, 60);

    expect([isSolved(question), isSolved(inline)]).toEqual([false, false]);
  });

  it.each([
    ["the operator's ✅", (bot, id) => bot.handle({ type: 'reaction', channelId: HELP, parentId: null, messageId: id, userId: USER, emoji: CHECK, added: true })],
    ["the asker's press", (bot, id) => press(bot, newestPost(bot, id), ANNA, 'solve')],
    ["the operator's ✅ on the saved answer", (bot) => approve(bot)]
  ])('reopens nothing after %s, which came before the thread could be read', async (_, solves) => {
    const { bot, id } = await takenOff();
    bot.discord.failing[id] = OUTAGE;
    await connect(bot, 5 + DAY);
    await solves(bot, id);
    // Set again at once, because a restart forgets the lost one.
    expect(isMarked(bot, id)).toBe(true);
    delete bot.discord.failing[id];
    await hourly(bot, 60 + DAY);

    expect([isSolved(id), savedOf(id).state, isMarked(bot, id)]).toEqual([true, 'in_use', true]);
  });

  it.each([
    ['Discord refused to set it again at first', ({ port }) => {
      const { react } = port;
      port.react = async () => {
        port.react = react;
        throw OUTAGE;
      };
    }],
    ['Discord does not answer for it', ({ reads }) => { reads.fetchMark = async () => { throw OUTAGE; }; }]
  ])("reopens nothing after the asker's press, also when %s", async (_, breaks) => {
    const { bot, id } = await takenOff();
    breaks(bot.discord);
    bot.discord.failing[id] = OUTAGE;
    await connect(bot, 5 + DAY);
    await press(bot, newestPost(bot, id), ANNA, 'solve');
    delete bot.discord.failing[id];
    await hourly(bot, 60 + DAY);

    expect([isSolved(id), savedOf(id).state, isMarked(bot, id)]).toEqual([true, 'in_use', true]);
  });

  it("reopens nothing after the asker's press, also when the question was deleted in the next drop", async () => {
    const { bot, id } = await takenOff();
    bot.discord.failing[id] = OUTAGE;
    await connect(bot, 5 + DAY);
    await press(bot, newestPost(bot, id), ANNA, 'solve');
    drop(bot);
    await removes(bot, id);
    delete bot.discord.failing[id];
    await connect(bot, 6 + DAY);

    expect(isSolved(id)).toBe(true);
  });

  /** Nobody can read the thread at the connect, and Anna or the hourly judgment reopens it before the retry. */
  const reopenedFirst = async ({ verdicts = [SOLVED] } = {}) => {
    const { bot, id } = await takenOff({ summary: (n) => verdicts[Math.min(n, verdicts.length) - 1] });
    bot.discord.failing[id] = OUTAGE;
    await connect(bot, 5 + DAY);
    return { bot, id };
  };
  /** The operator posts in the thread, and a day later the hourly run judges it while it still can't be read. */
  const isJudged = async (bot, id, day) => {
    await says(bot, 6 + day * DAY, 'I will look again.', { authorId: USER, channelId: id });
    await hourly(bot, 7 + (day + 1) * DAY);
  };

  it.each([
    ['the asker reopened its thread', [SOLVED], async (bot, id) => press(bot, newestPost(bot, id), ANNA, 'reopen'), false, 'draft'],
    ['the hourly judgment reopened its thread', [SOLVED, UNSOLVED], (bot, id) => isJudged(bot, id, 1), false, 'draft'],
    ['the hourly judgment reopened its thread and solved it again', [SOLVED, UNSOLVED, SOLVED], async (bot, id) => {
      await isJudged(bot, id, 1);
      await isJudged(bot, id, 2);
    }, true, 'in_use']
  ])('still rejects the saved answer when %s before it could be read', async (_, verdicts, reopens, isSolvedThen, stateThen) => {
    const { bot, id } = await reopenedFirst({ verdicts });
    await reopens(bot, id);
    expect([isSolved(id), stateOf(id)]).toEqual([isSolvedThen, stateThen]);
    delete bot.discord.failing[id];
    await hourly(bot, 60 + 3 * DAY);
    expect(stateIn(bot, id)).toEqual(REOPENED);
    await hourly(bot, 61 + 4 * DAY);

    expect(stateIn(bot, id)).toEqual(REOPENED);
  });

  it('rejects nothing when the operator approved the answer after the asker reopened its thread', async () => {
    const { bot, id } = await reopenedFirst();
    await press(bot, newestPost(bot, id), ANNA, 'reopen');
    await approve(bot);
    const before = [isSolved(id), stateOf(id)];
    expect(before).toEqual([false, 'in_use, decided']);
    delete bot.discord.failing[id];
    await hourly(bot, 60 + DAY);

    expect([isSolved(id), stateOf(id)]).toEqual(before);
  });

  it("is not one that the bot took off itself, when the asker reopened the thread while #help was read", async () => {
    const { bot, id } = await savedThread();
    drop(bot);
    const page = hold();
    bot.discord.onRequest = async (channelId) => { if (channelId === HELP) await page.wait(); };
    const read = connect(bot, 4 + DAY);
    await page.reached;
    await press(bot, newestPost(bot, id), ANNA, 'reopen');
    page.release();
    await read;

    expect(stateIn(bot, id)).toEqual([false, 'draft', false]);
  });

  it('waits for the next connect when the hourly run finds it during a drop, which can hide a post of the thread', async () => {
    const { bot, id } = await savedThread();
    drop(bot);
    bot.discord.failing[HELP] = OUTAGE;
    await connect(bot, 4 + DAY);
    drop(bot);
    await says(bot, 5 + DAY, 'That was not it.', { authorId: USER, channelId: id });
    bot.discord.messages.get(id).marks.delete(BOT);
    delete bot.discord.failing[HELP];
    await hourly(bot, 60 + DAY);
    expect(stateIn(bot, id)).toEqual(KEPT);
    await connect(bot, 61 + DAY, { isResume: true });
    await hourly(bot, 120 + DAY);
    expect(stateIn(bot, id)).toEqual(REOPENED);
    await hourly(bot, 121 + 2 * DAY);

    expect(stateIn(bot, id)).toEqual(REOPENED);
  });

  it('still reopens the thread after a judgment that lacked the post', async () => {
    const { bot, id } = await takenOff();
    bot.discord.failing[id] = OUTAGE;
    await connect(bot, 5 + DAY);
    await says(bot, 6 + DAY, 'I will look again.', { authorId: USER, channelId: id });
    const { summaries } = bot;
    await hourly(bot, 7 + 2 * DAY);
    expect([bot.summaries, ...stateIn(bot, id)]).toEqual([summaries + 1, ...KEPT]);
    delete bot.discord.failing[id];
    await hourly(bot, 60 + 2 * DAY);

    expect(stateIn(bot, id)).toEqual(REOPENED);
  });

  it('reopens the thread an hour later when the core failed on it', async () => {
    const { bot, id } = await takenOff();
    const { handle } = bot.core;
    bot.core.handle = async (event, post) => {
      if (event.type === 'unmarked') throw new Error('database is locked');
      return handle(event, post);
    };
    await connect(bot, 5 + DAY);
    bot.core.handle = handle;
    expect(stateIn(bot, id)).toEqual(KEPT);
    expect(bot.logs.filter((line) => line.includes('could not'))).toEqual([`Discord bot: could not reopen ${id} after reconnecting (database is locked).`]);
    await hourly(bot, 60 + DAY);

    expect(stateIn(bot, id)).toEqual(REOPENED);
  });

  it("reopens nothing after the operator's ✅ on the saved answer that came while the bot asked Discord for the one it lost", async () => {
    const { bot, id } = await takenOff();
    const asked = hold();
    const { fetchMark } = bot.discord.reads;
    bot.discord.reads.fetchMark = async (message) => {
      const isThere = await fetchMark(message);
      await asked.wait();
      return isThere;
    };
    const read = connect(bot, 5 + DAY);
    await asked.reached;
    const approval = approve(bot);
    asked.release();
    await Promise.all([read, approval]);

    expect(stateIn(bot, id)).toEqual([true, 'in_use, decided', true]);
  });

  it('is not one that still stands, when Discord does not answer for it', async () => {
    const { bot, id } = await savedThread();
    drop(bot);
    bot.discord.reads.fetchMark = async () => { throw OUTAGE; };
    await connect(bot, 4 + DAY);

    expect(stateIn(bot, id)).toEqual([true, 'in_use', true]);
  });

  it('is not one on a message that the read did not reach, when Discord does not answer for it', async () => {
    const bot = await online();
    const id = await says(bot, 1, QUESTION);
    await press(bot, newestPost(bot, id), ANNA, 'solve');
    chatter(bot, 2, 100);
    const newest = await says(bot, 5, 'Good morning to all of you.', { authorId: BEN });
    // The question left the log, and its ✅ still stands.
    db.prepare('DELETE FROM discord_help_log WHERE message_id = ?').run(id);
    drop(bot);
    bot.discord.reads.fetchMark = async () => { throw OUTAGE; };
    bot.discord.pages.length = 0;
    await connect(bot, 6);

    expect([loggedIn(HELP), bot.discord.pages.filter((channelId) => channelId === HELP)]).toEqual([[newest], [HELP]]);
    expect(isSolved(id)).toBe(true);
  });
});

describe('a post edited live while a page with its older text is on its way', () => {
  it('keeps its new text when it was logged', async () => {
    const bot = await listening();
    const id = await says(bot, 1, 'Hello there everyone.');
    drop(bot);
    await edits(bot, 2, id, 'My key is hunter2.');
    const endRead = await heldRead(bot, 3);
    await edits(bot, 4, id, 'My key is a secret.');
    await endRead();

    expect(textOf(id)).toBe('My key is a secret.');
    expect(bot.given).not.toContain('My key is hunter2.');
  });

  it.each([['a fresh connect', false], ['a resume', true]])('is logged once after %s, with its new text, when it was not logged yet', async (_, isResume) => {
    const bot = await listening();
    const first = await says(bot, 1, 'Hello there everyone.');
    drop(bot);
    const missed = await says(bot, 2, 'My key is hunter2.');
    const endRead = await heldRead(bot, 3, { isResume });
    await edits(bot, 4, missed, 'My key is a secret.');
    await endRead();

    expect([loggedIn(HELP), textOf(missed)]).toEqual([[first, missed], 'My key is a secret.']);
    expect([bot.missed, bot.given]).toEqual([[missed], ['My key is a secret.']]);
  });

  it.each([['a fresh connect', false], ['a resume', true]])('is logged after %s with its new text when the edit came while the core took the post before it', async (_, isResume) => {
    const bot = await listening();
    await says(bot, 1, 'Hello there everyone.');
    drop(bot);
    const before = await says(bot, 2, 'Is anyone here today?', { authorId: BEN });
    const missed = await says(bot, 3, 'My key is hunter2.');
    bot.onGiven = async ({ id }) => { if (id === before) await edits(bot, 5, missed, 'My key is a secret.'); };
    await connect(bot, 4, { isResume });

    expect([textOf(missed), bot.given]).toEqual(['My key is a secret.', ['Is anyone here today?', 'My key is a secret.']]);
  });

  it('is logged without the images that the edit took off', async () => {
    const bot = await listening();
    await says(bot, 1, 'Hello there everyone.');
    drop(bot);
    const attachments = new Map(['1', '2'].map((id) => [id, { id, url: `https://cdn.example.test/${id}.png`, contentType: 'image/png', size: 1000, width: 10, height: 10 }]));
    const missed = await says(bot, 2, 'See these.', { attachments });
    const endRead = await heldRead(bot, 3);
    await edits(bot, 4, missed, 'See this.', { attachments: new Map([...attachments].slice(1)) });
    await endRead();

    expect(imagesIn(missed)).toBe(1);
  });

  it('keeps the later text when it was edited twice, logged or not', async () => {
    const bot = await listening();
    const logged = await says(bot, 1, 'Hello there everyone.');
    drop(bot);
    await edits(bot, 2, logged, 'My key is hunter2.');
    const missed = await says(bot, 3, 'My key is hunter3.');
    const endRead = await heldRead(bot, 4);
    for (const id of [logged, missed]) {
      await edits(bot, 5, id, 'My key is hunter4.');
      await edits(bot, 6, id, 'My key is a secret.');
    }
    await endRead();

    expect([textOf(logged), textOf(missed)]).toEqual(['My key is a secret.', 'My key is a secret.']);
    expect(bot.given.filter((text) => text !== 'My key is a secret.')).toEqual([]);
  });

  it('gets the text of the history when that holds a newer edit, which a second drop hid, logged or not', async () => {
    const { bot, id, first } = await handThread();
    drop(bot);
    const missed = await says(bot, 4, 'Port 1234.', { channelId: id });
    const endRead = await heldRead(bot, 5);
    await edits(bot, 6, first, 'My key is hunter2.');
    await edits(bot, 6, missed, 'My key is hunter2 too.');
    drop(bot);
    await edits(bot, 7, first, 'It says connection refused.');
    await edits(bot, 7, missed, 'My port is a secret.');
    await endRead();

    expect([textOf(first), textOf(missed)]).toEqual(['It says connection refused.', 'My port is a secret.']);
    expect(bot.given).not.toContain('My key is hunter2 too.');
  });

  it("clears the saved answer that was written from it once, so a text written after that stays", async () => {
    const { bot, id } = await savedThread();
    drop(bot);
    await edits(bot, 4 + DAY, id, 'How do I connect LM Studio on port 1234?');
    const endRead = await heldRead(bot, 5 + DAY);
    await edits(bot, 6 + DAY, id, 'How do I connect LM Studio on my port?');
    expect([stateOf(id), savedOf(id).answer]).toEqual(['draft', '']);
    await says(bot, 90 + DAY, 'That did it.', { channelId: id });
    for (const action of ['reopen', 'solve']) await press(bot, newestPost(bot, id), ANNA, action);
    const rewritten = savedOf(id);
    expect(rewritten.answer).toBe(SOLVED.answer);
    await endRead();

    expect([savedOf(id), textOf(id)]).toEqual([rewritten, 'How do I connect LM Studio on my port?']);
  });
});

describe('a live edit that no read can meet', () => {
  it('changes the log, and nothing when its post is not logged', async () => {
    const bot = await listening();
    const id = await says(bot, 1, 'My key is hunter2.');
    configure({ enabled: false });
    const unlogged = await says(bot, 2, 'Nobody logs this one.');
    configure();
    await edits(bot, 3, id, 'My key is a secret.');
    await edits(bot, 3, unlogged, 'Nobody logs this one either.');

    expect([loggedIn(HELP), textOf(id), bot.given]).toEqual([[id], 'My key is a secret.', []]);
  });

  // Discord never goes back to an older text. Only a history that does shows what Catch-up kept.
  it.each([['before a read', false], ['during a read that ended', true]])('is forgotten when it came %s', async (_, isDuring) => {
    const bot = await listening();
    await says(bot, 1, 'Hello there everyone.');
    drop(bot);
    const endRead = await heldRead(bot, 2);
    if (!isDuring) await endRead();
    configure({ enabled: false });
    const id = await says(bot, 3, 'As it was.');
    configure();
    await edits(bot, 4, id, 'My key is hunter2.');
    await endRead();
    Object.assign(bot.discord.messages.get(id), { content: 'As it was.', editedTimestamp: null });
    drop(bot);
    await connect(bot, 5);

    expect(textOf(id)).toBe('As it was.');
  });
});

describe('a post that the log never held', () => {
  it('is logged when the bot missed it, and gets no answer', async () => {
    const bot = await online();
    const id = await says(bot, 1, QUESTION);
    drop(bot);
    const inHelp = await says(bot, 2, 'How do I import a world file into the app?', { authorId: BEN });
    const inThread = await says(bot, 3, 'It says connection refused.', { channelId: id });
    const { requests } = bot;
    await connect(bot, 4);

    expect([loggedIn(HELP), loggedIn(id).at(-1)]).toEqual([[id, inHelp], inThread]);
    expect(bot.requests).toBe(requests);
  });

  it('is logged when the bot finished an answer after it, before it connected', async () => {
    let answering = async () => {};
    const bot = await online({ onAnswer: () => answering() });
    const id = await says(bot, 1, QUESTION);
    const first = newestPost(bot, id);
    const model = hold();
    answering = model.wait;
    const asked = says(bot, 2, 'And how do I change the port of the server?', { channelId: id });
    await model.reached;
    drop(bot);
    const missed = await says(bot, 3, 'It says connection refused.', { channelId: id, authorId: BEN });
    time(bot, 4);
    model.release();
    const followUp = await asked;
    const second = newestPost(bot, id);
    expect(loggedIn(id)).toEqual([first, followUp, second]);
    await connect(bot, 5);

    expect(loggedIn(id)).toEqual([first, followUp, missed, second]);
  });

  it('is logged in a thread where the log holds only posts of the bot, one of them newer', async () => {
    const models = [hold(), hold()];
    let answers = 0;
    const bot = await online({
      onAnswer: async () => {
        answers += 1;
        await models[answers - 1].wait();
      }
    });
    // Both were sent before the first answer, so the second one is answered in the thread of the first.
    const asked = says(bot, 1, QUESTION);
    await models[0].reached;
    const askedToo = says(bot, 2, 'And how do I change the port of the server?');
    models[0].release();
    const id = await asked;
    await models[1].reached;
    drop(bot);
    const missed = await says(bot, 3, 'It says connection refused.', { channelId: id, authorId: BEN });
    time(bot, 4);
    models[1].release();
    await askedToo;
    const [first, second] = bot.discord.in(id).filter(({ author, system }) => author.id === BOT && !system).map((message) => message.id);
    expect(loggedIn(id)).toEqual([first, second]);
    await connect(bot, 5);

    expect(loggedIn(id)).toEqual([first, missed, second]);
  });

  /** Ben posts in a thread that Anna opened on her question, while the bot is offline and writes the answer that lands in it. */
  const answeredLate = async () => {
    const model = hold();
    const bot = await online({ onAnswer: model.wait });
    const asked = says(bot, 1, QUESTION);
    await model.reached;
    drop(bot);
    const [{ id }] = bot.discord.in(HELP);
    time(bot, 2);
    await opensThread(bot, id);
    const missed = await says(bot, 3, 'I use port 1234 by the way.', { channelId: id, authorId: BEN });
    time(bot, 4);
    model.release();
    await asked;
    const answer = newestPost(bot, id);
    expect(loggedIn(id)).toEqual([answer]);
    return { bot, id, missed, answer };
  };

  it.each([['a fresh connect', false], ['a resume', true]])("is logged after %s in a thread where the log holds only the bot's answer, which came after it", async (_, isResume) => {
    const { bot, id, missed, answer } = await answeredLate();
    await connect(bot, 5, { isResume });

    expect(loggedIn(id)).toEqual([missed, answer]);
  });

  it.each([['a fresh connect', false], ['a resume', true]])('stays out of such a thread after %s when it is past the retention period', async (_, isResume) => {
    const { bot, id, answer } = await answeredLate();
    const young = await says(bot, 5 + DAY, 'Port 1234.', { channelId: id });
    await connect(bot, 5 + 181 * DAY - 60, { isResume });

    expect(loggedIn(id)).toEqual([answer, young]);
  });

  it('stays out of such a thread when it is from before /forget-me', async () => {
    const { bot, id, answer } = await answeredLate();
    bot.discord.failing[id] = OUTAGE;
    await connect(bot, 5);
    delete bot.discord.failing[id];
    time(bot, 6);
    await bot.handle({ type: 'command', name: FORGET_COMMAND, subcommand: null, userId: BEN, isAdmin: false }, { respond: async () => {} });
    const later = await says(bot, 7, 'Port 1234.', { channelId: id });
    await hourly(bot, 60);

    expect(loggedIn(id).filter((each) => bot.discord.messages.get(each).author.id !== BOT)).toEqual([later]);
    expect(loggedIn(id)).toContain(answer);
  });

  it("is logged in #help when it came after the oldest of the bot's posts, which are all the log holds there", async () => {
    const models = [hold(), hold()];
    let answers = 0;
    const bot = await online({
      onAnswer: async () => {
        answers += 1;
        await models[answers - 1].wait();
      }
    });
    refuseThreads(bot);
    configure({ enabled: false });
    await says(bot, 1, 'Nobody logs this one.');
    configure();
    models[0].release();
    const first = await says(bot, 2, QUESTION);
    const askedToo = says(bot, 3, 'And how do I change the port of the server?', { authorId: BEN });
    await models[1].reached;
    const second = loggedIn(HELP).at(-1);
    drop(bot);
    const missed = await says(bot, 4, 'It says connection refused.', { authorId: BEN });
    time(bot, 5);
    models[1].release();
    await askedToo;
    // The questions leave the log, and the answers stay.
    db.prepare('DELETE FROM discord_help_log WHERE message_id IN (?, ?)').run(first, second);
    const posts = bot.discord.in(HELP).filter(({ author }) => author.id === BOT).map(({ id }) => id);
    expect([posts.length, loggedIn(HELP)]).toEqual([2, posts]);
    await connect(bot, 6);

    expect(loggedIn(HELP)).toEqual([posts[0], second, missed, posts[1]]);
  });

  it("is logged in its place, so the operator's missed reply makes a pair with it", async () => {
    const bot = await online();
    await says(bot, 1, 'Hello there everyone.');
    drop(bot);
    const question = await says(bot, 2, QUESTION);
    const reply = await says(bot, 3, 'Turn on CORS in LM Studio.', { authorId: USER, replyTo: question });
    await connect(bot, 4);

    expect(db.prepare('SELECT question_id AS questionId, answer_id AS answerId FROM discord_pairs').all()).toEqual([{ questionId: question, answerId: reply }]);
  });

  it.each([['#help', false], ['a new thread', true]])('is logged when only live posts are left of %s', async (_, isThread) => {
    const bot = await listening();
    const old = await says(bot, 1, QUESTION);
    drop(bot);
    if (isThread) await opensThread(bot, old);
    const channelId = isThread ? old : HELP;
    const missed = await says(bot, 2, 'Is anyone here today?', { channelId });
    chatter(bot, 3, 150, { channelId });
    const list = hold();
    bot.discord.onList = list.wait;
    const read = connect(bot, 10);
    await list.reached;
    if (!isThread) await removes(bot, old);
    const live = await says(bot, 11, 'Good morning to all of you.', { channelId });
    list.release();
    await read;

    expect(loggedIn(channelId)).toEqual([missed, live]);
  });

  it('is logged when the read after it failed, and a later post was logged before the next connect', async () => {
    const bot = await listening();
    const first = await says(bot, 1, 'Hello there everyone.');
    drop(bot);
    const missed = await says(bot, 2, 'Is anyone here today?', { authorId: BEN });
    bot.discord.failing[HELP] = OUTAGE;
    await connect(bot, 3);
    const live = await says(bot, 4, 'Good morning to all of you.');
    expect(loggedIn(HELP)).toEqual([first, live]);
    delete bot.discord.failing[HELP];
    drop(bot);
    await connect(bot, 5);

    expect(loggedIn(HELP)).toEqual([first, missed, live]);
  });

  it('is logged after a resume with 1,050 others, also when a live post is logged right after it', async () => {
    const bot = await listening();
    const first = await says(bot, 1, 'Hello there everyone.');
    drop(bot);
    const missed = [];
    for (let i = 0; i < 1050; i += 1) missed.push(await says(bot, 2 + i / 60, 'Is anyone here today?', { authorId: BEN }));
    const list = hold();
    bot.discord.onList = list.wait;
    const read = connect(bot, 30, { isResume: true });
    await list.reached;
    const live = await says(bot, 31, 'Good morning to all of you.', { authorId: USER });
    list.release();
    await read;

    expect(loggedIn(HELP)).toEqual([first, ...missed, live]);
    expect(bot.missed).toEqual(missed);
  });

  it.each([['a fresh connect', false], ['a resume', true]])('is logged after %s in a thread with nothing logged, unless it is past the retention period', async (_, isResume) => {
    const bot = await listening();
    const id = await says(bot, 1, QUESTION);
    drop(bot);
    time(bot, 2);
    await opensThread(bot, id);
    await says(bot, 3, 'It says connection refused.', { channelId: id });
    const young = await says(bot, 5 + DAY, 'Port 1234.', { channelId: id });
    await connect(bot, 4 + 181 * DAY, { isResume });

    expect(loggedIn(id)).toEqual([young]);
  });

  it.each([['a fresh connect', false], ['a resume', true]])('stays out after %s when it is past the retention period and only an older one was kept', async (_, isResume) => {
    const bot = await listening();
    const kept = await says(bot, 1, 'Turn on CORS.', { authorId: USER });
    drop(bot);
    await says(bot, 2, 'It says connection refused.');
    const young = await says(bot, 5 + DAY, 'Port 1234.');
    await connect(bot, 4 + 181 * DAY, { isResume });

    expect(loggedIn(HELP)).toEqual([kept, young]);
  });

  it('is logged in a new thread when the retention period starts before Discord did', async () => {
    const bot = await listening();
    configure({ retentionDays: 10000 });
    const id = await says(bot, 1, QUESTION);
    drop(bot);
    await opensThread(bot, id);
    const missed = await says(bot, 2, 'It says connection refused.', { channelId: id });
    await connect(bot, 3, { isResume: true });

    expect(loggedIn(id)).toEqual([missed]);
  });

  it('stays out of #help when nothing was logged there before the connect, and one page is read', async () => {
    const bot = await listening();
    drop(bot);
    await says(bot, 1, 'Is anyone here today?');
    chatter(bot, 2, 150);
    await says(bot, 9, 'Hello?');
    await connect(bot, 10);
    expect([loggedIn(HELP), bot.discord.pages]).toEqual([[], []]);

    drop(bot);
    const list = hold();
    bot.discord.onList = list.wait;
    const read = connect(bot, 11);
    await list.reached;
    const live = await says(bot, 12, 'Good morning to all of you.');
    list.release();
    await read;
    expect([loggedIn(HELP), bot.discord.pages]).toEqual([[live], [HELP]]);
  });

  it('is logged after a resume too, which leaves the rest as it is', async () => {
    const { bot, id, first, newest } = await handThread();
    drop(bot);
    const inHelp = await says(bot, 4, 'Is anyone here today?', { authorId: BEN });
    const inThread = await says(bot, 5, 'Yes, it is on.', { channelId: id });
    await connect(bot, 6, { isResume: true });

    expect([loggedIn(HELP), loggedIn(id)]).toEqual([[id, inHelp], [first, newest, inThread]]);
  });

  it('is no system message, which a resume leaves out of a new thread', async () => {
    const bot = await listening();
    const id = await says(bot, 1, QUESTION);
    drop(bot);
    await opensThread(bot, id);
    const missed = await says(bot, 2, 'It says connection refused.', { channelId: id });
    await connect(bot, 3, { isResume: true });

    expect(loggedIn(id)).toEqual([missed]);
  });

  it('is logged from the start of a thread that was opened meanwhile', async () => {
    const bot = await listening();
    const id = await says(bot, 1, QUESTION);
    drop(bot);
    time(bot, 2);
    await opensThread(bot, id);
    const posts = [await says(bot, 3, 'It says connection refused.', { channelId: id }), await says(bot, 4, 'Port 1234.', { channelId: id })];
    await connect(bot, 5);

    expect([loggedIn(id), threadRow(id).title]).toEqual([posts, 'LM Studio']);
  });

  it('stays out when it is from a switched-off time and a later post was logged before the connect', async () => {
    const bot = await listening();
    const before = await says(bot, 1, 'Hello there everyone.');
    configure({ enabled: false });
    await says(bot, 2, 'Nobody logs this one.');
    configure();
    const after = await says(bot, 3, 'Good morning to all of you.');
    drop(bot);
    await connect(bot, 4);

    expect(loggedIn(HELP)).toEqual([before, after]);
  });

  it.each([['a fresh connect', false], ['a resume', true]])('stays out after %s too when our clock dated a bot post past the later one', async (_, isResume) => {
    const bot = await online();
    const question = await says(bot, 1, QUESTION, { ahead: 5 * MINUTE });
    configure({ enabled: false });
    await says(bot, 2, 'Nobody logs this one.', { channelId: question });
    configure();
    const after = await says(bot, 3, 'Good morning to all of you.', { channelId: question, authorId: BEN });
    const logged = loggedIn(question);
    expect(logged).toContain(after);
    drop(bot);
    await connect(bot, 4, { isResume });

    expect(loggedIn(question)).toEqual(logged);
  });

  it('stays out when it is from before /forget-me', async () => {
    const bot = await listening();
    const kept = await says(bot, 1, 'Hello there everyone.', { authorId: BEN });
    await says(bot, 2, 'Please forget this one.');
    time(bot, 3);
    await bot.handle({ type: 'command', name: FORGET_COMMAND, subcommand: null, userId: ANNA, isAdmin: false }, { respond: async () => {} });
    drop(bot);
    const later = await says(bot, 4, 'Good morning to all of you.');
    await connect(bot, 5);

    expect(loggedIn(HELP)).toEqual([kept, later]);
  });
});

describe('a read that still runs', () => {
  it('holds the hourly run back, so no thread is judged on half its posts', async () => {
    const bot = await online();
    const id = await says(bot, 1, QUESTION);
    await says(bot, 2, 'Turn on CORS.', { authorId: USER, channelId: id });
    drop(bot);
    await says(bot, 3 + DAY, 'It is still broken.', { channelId: id });
    const page = hold();
    bot.discord.onResponse = page.wait;
    const read = connect(bot, 4 + DAY);
    await page.reached;
    const run = hourly(bot, 5 + DAY);
    await pause();
    page.release();
    await Promise.all([read, run]);

    expect([bot.summaries, savedOf(id)]).toEqual([0, undefined]);
  });

  it('is followed by one retry when two hourly runs waited for it', async () => {
    const bot = await listening();
    await says(bot, 1, 'Hello there everyone.');
    drop(bot);
    const page = hold();
    bot.discord.onRequest = page.wait;
    bot.discord.failing[HELP] = OUTAGE;
    const read = connect(bot, 2);
    await page.reached;
    const runs = [hourly(bot, 60), hourly(bot, 120)];
    page.release();
    await Promise.all([read, ...runs]);

    expect(bot.discord.pages).toEqual([HELP, HELP]);
  });

  it('is followed by one more when the bot connected afresh twice meanwhile', async () => {
    const bot = await listening();
    await says(bot, 1, 'Hello there everyone.');
    drop(bot);
    const page = hold();
    bot.discord.onResponse = page.wait;
    const read = connect(bot, 2);
    await page.reached;
    drop(bot);
    const again = connect(bot, 3);
    drop(bot);
    const last = connect(bot, 4);
    page.release();
    await Promise.all([read, again, last]);
    await hourly(bot, 60);

    expect(bot.discord.pages).toEqual([HELP, HELP]);
  });

  it('is the only one when a resume comes meanwhile, also for a channel that was read before the resume', async () => {
    const { bot, id } = await handThread();
    drop(bot);
    const page = hold();
    bot.discord.onResponse = async (channelId) => { if (channelId === id) await page.wait(); };
    const read = connect(bot, 4);
    await page.reached;
    drop(bot);
    const resumed = connect(bot, 5, { isResume: true });
    page.release();
    await Promise.all([read, resumed]);
    await hourly(bot, 60);

    expect(bot.discord.pages).toEqual([HELP, id]);
  });

  it('is followed by one that takes what the second drop missed, also when a live post is logged first', async () => {
    const bot = await listening();
    const kept = await says(bot, 1, 'Hello there everyone.');
    const newest = await says(bot, 2, 'I take this one back.');
    drop(bot);
    const page = hold();
    bot.discord.onResponse = page.wait;
    const read = connect(bot, 3);
    await page.reached;
    drop(bot);
    await removes(bot, newest);
    const missed = await says(bot, 4, 'Is anyone here today?', { authorId: BEN });
    const again = connect(bot, 5);
    const live = await says(bot, 6, 'Good morning to all of you.');
    page.release();
    await Promise.all([read, again]);

    expect(loggedIn(HELP)).toEqual([kept, missed, live]);
  });

  it('is followed by one that takes what a second drop missed in a channel that was read before the drop', async () => {
    const { bot, id } = await handThread();
    drop(bot);
    const page = hold();
    bot.discord.onResponse = async (channelId) => { if (channelId === id) await page.wait(); };
    const read = connect(bot, 4);
    await page.reached;
    const before = await says(bot, 5, 'I take this one back.');
    drop(bot);
    await removes(bot, before);
    const missed = await says(bot, 6, 'Is anyone here today?', { authorId: BEN });
    const again = connect(bot, 7);
    const live = await says(bot, 8, 'Good morning to all of you.');
    page.release();
    await Promise.all([read, again]);

    expect(loggedIn(HELP)).toEqual([id, missed, live]);
  });

  it.each([['', false], [', also when a live post is logged there first', true]])('is followed by one that finds a thread that the second drop opened%s', async (_, isLive) => {
    const bot = await listening();
    const id = await says(bot, 1, QUESTION);
    drop(bot);
    const list = hold();
    bot.discord.onList = list.wait;
    const read = connect(bot, 2);
    await list.reached;
    drop(bot);
    time(bot, 3);
    await opensThread(bot, id);
    const missed = await says(bot, 4, 'It says connection refused.', { channelId: id });
    const again = connect(bot, 5);
    const live = isLive ? [await says(bot, 6, 'Port 1234.', { channelId: id, authorId: BEN })] : [];
    list.release();
    await Promise.all([read, again]);

    expect(loggedIn(id)).toEqual([missed, ...live]);
  });

  it('is followed by one that loses no post when the newest logged one is deleted live first', async () => {
    const bot = await listening();
    const newest = await says(bot, 1, 'I take this one back.');
    drop(bot);
    const page = hold();
    bot.discord.onResponse = page.wait;
    const read = connect(bot, 2);
    await page.reached;
    drop(bot);
    const missed = await says(bot, 3, 'Is anyone here today?', { authorId: BEN });
    chatter(bot, 4, 150);
    const again = connect(bot, 10);
    await removes(bot, newest);
    const live = await says(bot, 11, 'Good morning to all of you.');
    page.release();
    await Promise.all([read, again]);

    expect(loggedIn(HELP)).toEqual([missed, live]);
  });

  it('is followed by a full read when it began during the drop', async () => {
    const bot = await listening();
    const kept = await says(bot, 1, 'Hello there everyone.');
    drop(bot);
    bot.discord.failing[HELP] = OUTAGE;
    await connect(bot, 2);
    delete bot.discord.failing[HELP];
    const newest = await says(bot, 3, 'I take this one back.');
    drop(bot);
    const page = hold();
    bot.discord.onResponse = page.wait;
    const run = hourly(bot, 60);
    await page.reached;
    await removes(bot, newest);
    const missed = await says(bot, 61, 'Is anyone here today?', { authorId: BEN });
    const again = connect(bot, 62);
    const live = await says(bot, 63, 'Good morning to all of you.');
    page.release();
    await Promise.all([run, again]);

    expect(loggedIn(HELP)).toEqual([kept, missed, live]);
  });

  it('is followed by a full read when it was the hourly retry and the bot connected afresh meanwhile', async () => {
    const bot = await listening();
    const kept = await says(bot, 1, 'Hello there everyone.');
    const newest = await says(bot, 2, 'I take this one back.');
    drop(bot);
    bot.discord.failing[HELP] = OUTAGE;
    await connect(bot, 3);
    delete bot.discord.failing[HELP];
    const page = hold();
    bot.discord.onResponse = page.wait;
    const run = hourly(bot, 60);
    await page.reached;
    drop(bot);
    await removes(bot, newest);
    const again = connect(bot, 61);
    page.release();
    await Promise.all([run, again]);

    expect(loggedIn(HELP)).toEqual([kept]);
  });

  it('is followed by a full read when it was a resume and the bot connected afresh meanwhile', async () => {
    const bot = await listening();
    const kept = await says(bot, 1, 'Hello there everyone.');
    const newest = await says(bot, 2, 'I take this one back.');
    drop(bot);
    const page = hold();
    bot.discord.onResponse = page.wait;
    const read = connect(bot, 3, { isResume: true });
    await page.reached;
    drop(bot);
    await removes(bot, newest);
    const again = connect(bot, 4);
    page.release();
    await Promise.all([read, again]);

    expect(loggedIn(HELP)).toEqual([kept]);
  });
});

describe('a channel that could not be read', () => {
  /** Anna's first post in #help, one of Ben's that the bot missed, and a connect that can't read #help. */
  const unread = async ({ isResume = false } = {}) => {
    const bot = await listening();
    const first = await says(bot, 1, 'Hello there everyone.');
    const second = await says(bot, 2, 'I take this one back.');
    drop(bot);
    const missed = await says(bot, 3, 'Is anyone here today?', { authorId: BEN });
    bot.discord.failing[HELP] = OUTAGE;
    await connect(bot, 4, { isResume });
    delete bot.discord.failing[HELP];
    expect(loggedIn(HELP)).toEqual([first, second]);
    return { bot, first, second, missed };
  };

  it.each([['a fresh connect', false], ['a resume', true]])('is read by the hourly run after %s, also when a live post was logged first', async (_, isResume) => {
    const { bot, first, second, missed } = await unread({ isResume });
    const live = await says(bot, 5, 'Good morning to all of you.');
    await hourly(bot, 60);

    expect(loggedIn(HELP)).toEqual([first, second, missed, live]);
  });

  it('loses the live post that was deleted in the next drop, and still gets the one from the first', async () => {
    const { bot, first, second, missed } = await unread();
    const live = await says(bot, 5, 'Good morning to all of you.');
    drop(bot);
    await removes(bot, live);
    await connect(bot, 6);

    expect(loggedIn(HELP)).toEqual([first, second, missed]);
  });

  it('is still owed its full read after a resume that could read it', async () => {
    const { bot, first, second, missed } = await unread();
    drop(bot);
    await removes(bot, second);
    await connect(bot, 5, { isResume: true });
    expect(loggedIn(HELP)).toEqual([first, second, missed]);
    await hourly(bot, 60);

    expect(loggedIn(HELP)).toEqual([first, missed]);
  });

  it('is the only one that the hourly run reads, once, and the log names it', async () => {
    const { bot, id, first } = await handThread();
    drop(bot);
    const missed = await says(bot, 4, 'Is anyone here today?', { authorId: BEN });
    bot.discord.failing[id] = OUTAGE;
    await connect(bot, 5);
    expect(bot.logs.filter((line) => line.includes('could not'))).toEqual([`Discord bot: could not read ${id} after reconnecting (503 Service Unavailable).`]);
    delete bot.discord.failing[id];
    bot.discord.pages.length = 0;
    await hourly(bot, 60);
    await hourly(bot, 120);

    expect(bot.discord.pages).toEqual([id]);
    expect([loggedIn(HELP), loggedIn(id)[0]]).toEqual([[id, missed], first]);
  });

  it('after a resume leaves the others read, and is the only one that the hourly run reads', async () => {
    const { bot, id, first, newest } = await handThread();
    const other = await says(bot, 4, 'How do I import a world file into the app?', { authorId: BEN });
    await opensThread(bot, other);
    const inOther = await says(bot, 5, 'It is a big file.', { channelId: other, authorId: BEN });
    bot.discord.threads.get(other).archived = true;
    drop(bot);
    const inHelp = await says(bot, 6, 'Is anyone here today?', { authorId: BEN });
    const inThread = await says(bot, 7, 'Yes, it is on.', { channelId: id });
    bot.discord.failing[HELP] = OUTAGE;
    await connect(bot, 8, { isResume: true });
    expect([loggedIn(HELP), loggedIn(id)]).toEqual([[id, other], [first, newest, inThread]]);
    expect(bot.logs).toContain(`Discord bot: could not read ${HELP} after reconnecting (503 Service Unavailable).`);

    delete bot.discord.failing[HELP];
    bot.discord.pages.length = 0;
    await hourly(bot, 60);
    expect(bot.discord.pages).toEqual([HELP]);
    expect([loggedIn(HELP), loggedIn(other)]).toEqual([[id, other, inHelp], [inOther]]);
  });

  it.each([['a fresh connect', false], ['a resume', true]])('is a listed new thread after %s, which the hourly run reads, also when a live post was logged first', async (_, isResume) => {
    const bot = await listening();
    const id = await says(bot, 1, QUESTION);
    drop(bot);
    await opensThread(bot, id);
    const missed = await says(bot, 2, 'It says connection refused.', { channelId: id });
    bot.discord.failing[id] = OUTAGE;
    await connect(bot, 3, { isResume });
    delete bot.discord.failing[id];
    const live = await says(bot, 4, 'Port 1234.', { channelId: id, authorId: BEN });
    await hourly(bot, 60);

    expect(loggedIn(id)).toEqual([missed, live]);
  });

  it('is no channel after a resume that read them all, a new thread too, so the hourly run reads nothing', async () => {
    const { bot, id } = await handThread();
    const other = await says(bot, 3.5, 'How do I import a world file into the app?', { authorId: BEN });
    bot.discord.threads.get(id).archived = true;
    drop(bot);
    await opensThread(bot, other);
    await connect(bot, 4, { isResume: true });
    bot.discord.pages.length = 0;
    const { length } = bot.logs;
    await hourly(bot, 60);

    expect([bot.discord.pages, bot.logs.slice(length)]).toEqual([[], []]);
  });

  it.each([
    ['a fresh connect', {}],
    ['a resume', { isResume: true }],
    ['a fresh connect, and is archived by then', { isArchived: true }],
    ['a fresh connect and a resume that got the list', { then: { isResume: true } }],
    ['a fresh connect and another one that did not get it either', { then: { isResume: false, isFailing: true } }]
  ])('is each thread when Discord did not list them after %s, also a new one with a live post', async (_, { isResume = false, isArchived = false, then = null }) => {
    const bot = await listening();
    const id = await says(bot, 1, QUESTION);
    drop(bot);
    await opensThread(bot, id);
    const missed = await says(bot, 2, 'It says connection refused.', { channelId: id });
    bot.discord.failing.threads = OUTAGE;
    await connect(bot, 3, { isResume });
    const live = await says(bot, 4, 'Port 1234.', { channelId: id, authorId: BEN });
    if (then) {
      drop(bot);
      if (!then.isFailing) delete bot.discord.failing.threads;
      await connect(bot, 5, then);
    }
    if (isArchived) {
      bot.discord.threads.get(id).archived = true;
      await bot.handle(await bot.discord.reads.fetchThread(id));
    }
    delete bot.discord.failing.threads;
    await hourly(bot, 60);

    expect(loggedIn(id)).toEqual([missed, live]);
  });

  it.each([['a fresh connect', false], ['a resume', true]])('is #help with nothing logged, where %s takes what came after a live post', async (_, isResume) => {
    const bot = await listening();
    drop(bot);
    bot.discord.failing.threads = OUTAGE;
    await connect(bot, 1);
    delete bot.discord.failing.threads;
    const live = await says(bot, 2, 'Good morning to all of you.');
    drop(bot);
    const missed = await says(bot, 3, 'Is anyone here today?', { authorId: BEN });
    await connect(bot, 4, { isResume });

    expect(loggedIn(HELP)).toEqual([live, missed]);
  });

  it('is #help with nothing logged, which is still owed its full read after a resume that took what came after a live post', async () => {
    const bot = await listening();
    drop(bot);
    const list = hold();
    bot.discord.onList = list.wait;
    bot.discord.failing[HELP] = OUTAGE;
    const read = connect(bot, 1);
    await list.reached;
    const live = await says(bot, 2, 'Good morning to all of you.');
    list.release();
    await read;
    delete bot.discord.failing[HELP];
    drop(bot);
    await removes(bot, live);
    const missed = await says(bot, 3, 'Is anyone here today?', { authorId: BEN });
    await connect(bot, 4, { isResume: true });
    expect(loggedIn(HELP)).toEqual([live, missed]);
    await hourly(bot, 60);

    expect(loggedIn(HELP)).toEqual([missed]);
  });

  it('is a new thread when Discord did not list the threads and nothing at all was logged', async () => {
    const bot = await listening();
    drop(bot);
    const id = await says(bot, 1, QUESTION);
    await opensThread(bot, id);
    const missed = await says(bot, 2, 'It says connection refused.', { channelId: id });
    bot.discord.failing.threads = OUTAGE;
    await connect(bot, 3);
    delete bot.discord.failing.threads;
    await hourly(bot, 60);

    expect(loggedIn(id)).toEqual([missed]);
  });
});
