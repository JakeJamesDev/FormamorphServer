import { beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { ANNA, BEN, BOT, HELP, QUESTION, USER, VERDICT, makeBot, reset, say, saysIn } from './discordStaffFixture.js';

const require = createRequire(import.meta.url);
const DiscordHelpLog = require('../src/models/DiscordHelpLog');
const DiscordIgnoredPlayer = require('../src/models/DiscordIgnoredPlayer');
const { FIXED_REPLIES } = require('../src/discordBot/persona');

/** What the check, the guide search and the answer read of the posts before a message. */

const CALL = `<@${BOT}> which port does LM Studio use?`;
const SCENE = 'A pasted scene that stops here';
const FOLLOW_UP = 'Port 1234 is refused, what now?';
const image = (id) => ({ id, url: `https://cdn.discordapp.com/attachments/1/2/${id}.png`, contentType: 'image/png' });
const SHOT = image('700000000000000001');

beforeEach(reset);

/** The text a check or an answer is about, and what it reads before that. */
const newest = (text) => text.split('<player_message>').pop();
const before = (text) => text.split('<player_message>')[0];
const earlierIn = (text) => [...before(text).matchAll(/<earlier from="[^"]+">\n([\s\S]*?)\n<\/earlier>/g)].map(([, content]) => content);
const checksOf = (bot, content) => bot.checks.filter((text) => newest(text).includes(content));
const screenOf = (id) => {
  const { screen, screenFailures } = DiscordHelpLog.get(id);

  return [screen, screenFailures];
};

/** A bot whose check of SCENE alone gives each of `results` in turn, and then the last one. An Error is an error of the API. */
const makeScreening = (results, options = {}) => makeBot({
  verdict: (text) => {
    if (!newest(text).includes(SCENE)) return VERDICT;
    const result = results.length > 1 ? results.shift() : results[0];
    if (result instanceof Error) throw result;

    return result;
  },
  ...options
});

/** Anna's question gets a thread, and Ben posts SCENE there. */
const withScene = async (bot) => {
  const { id: threadId } = await say(bot, 1);
  const { id } = await saysIn(bot, 2, threadId, BEN, SCENE);

  return { threadId, id };
};

describe('a player\'s post whose check failed', () => {
  it('is checked again by the next answer, which reads it when it is clean', async () => {
    const bot = makeScreening([null, VERDICT]);
    const { threadId, id } = await withScene(bot);
    await saysIn(bot, 3, threadId, ANNA, FOLLOW_UP);
    expect(screenOf(id)).toEqual(['failed', 1]);
    expect(before(bot.answers[1])).not.toContain(SCENE);

    await saysIn(bot, 4, threadId, ANNA, 'Port 4321 is refused too.');
    expect(screenOf(id)).toEqual(['clean', 1]);
    expect(before(bot.answers[2])).toContain(SCENE);
    // The live check and the guide search ran before that second check.
    expect(before(checksOf(bot, 'Port 4321')[0])).not.toContain(SCENE);
    expect(bot.searches.at(-1)).toContain('Port 4321');
    expect(bot.searches.at(-1)).not.toContain(SCENE);

    await saysIn(bot, 5, threadId, ANNA, 'And port 5678?');
    expect(before(checksOf(bot, 'port 5678')[0])).toContain(SCENE);
    expect(bot.searches.at(-1)).toContain(SCENE);
    expect(checksOf(bot, SCENE)).toHaveLength(2);
  });

  it('is given up at the third failure, and no later answer checks it', async () => {
    const bot = makeScreening([null]);
    const { threadId, id } = await withScene(bot);
    for (const minutes of [3, 4, 5, 6, 7]) await saysIn(bot, minutes, threadId, ANNA, FOLLOW_UP);

    expect(bot.answers).toHaveLength(6);
    expect(bot.answers.filter((text) => text.includes(SCENE))).toEqual([]);
    expect(checksOf(bot, SCENE)).toHaveLength(3);
    expect(screenOf(id)).toEqual(['failed', 3]);
  });

  it('counts no API error, and stores no verdict for one', async () => {
    const bot = makeScreening([new Error('overloaded')]);
    const { threadId, id } = await withScene(bot);
    for (const minutes of [3, 4, 5, 6]) await saysIn(bot, minutes, threadId, ANNA, FOLLOW_UP);

    expect(checksOf(bot, SCENE)).toHaveLength(4);
    expect(screenOf(id)).toEqual([null, 0]);
    expect(bot.answers.filter((text) => text.includes(SCENE))).toEqual([]);
    // No check read it, so the context of a check still holds it.
    expect(before(bot.checks.at(-2))).toContain(SCENE);
  });

  it('from before the count is checked again', async () => {
    const bot = makeScreening([VERDICT]);
    const { threadId, id } = await withScene(bot);
    db.prepare("UPDATE discord_help_log SET screen = 'failed' WHERE message_id = ?").run(id);
    await saysIn(bot, 3, threadId, ANNA, FOLLOW_UP);

    expect(before(bot.answers[1])).toContain(SCENE);
  });

  it('of the live check counts too', async () => {
    const bot = makeScreening([null, VERDICT]);
    const { id: threadId } = await say(bot, 1);
    const { id } = await saysIn(bot, 2, threadId, ANNA, SCENE);
    expect([screenOf(id), bot.answers.length]).toEqual([['failed', 1], 1]);
    await saysIn(bot, 3, threadId, ANNA, FOLLOW_UP);

    expect(before(bot.answers[1])).toContain(SCENE);
  });
});

describe('the newest posts', () => {
  /** Ben posts SCENE after the oldest of `limit` posts; the setup marks it, and Anna asks. Resolves to what her answer reads. */
  const oldestRead = async (limit, screen, failures) => {
    const bot = makeScreening([null]);
    const { id: threadId } = await say(bot, 1);
    // Her question and the bot's answer to it: the question has its own place, and the answer takes one of the newest.
    const posts = [];
    for (let at = 0; at < limit; at += 1) {
      posts.push(await saysIn(bot, 2 + at / 100, threadId, BEN, at === 1 ? SCENE : `Post ${at} of a member`));
    }
    db.prepare('UPDATE discord_help_log SET screen = ?, screen_failures = ? WHERE message_id = ?').run(screen, failures, posts[1].id);
    await saysIn(bot, 5, threadId, ANNA, FOLLOW_UP);

    return earlierIn(bot.answers.at(-1)).filter((content) => content !== QUESTION);
  };

  it.each([
    ['open', null, 0, false],
    ['open after a failure', 'failed', 1, false],
    ['given up', 'failed', 3, true],
    ['explicit', 'explicit', 0, true]
  ])('of a thread keep the place of a post that is %s, or give it on', async (name, screen, failures, hasMore) => {
    const read = await oldestRead(20, screen, failures);

    // 20 member posts and the bot's own: the oldest one goes when each takes a place.
    expect(read.some((content) => content === 'Start the server.')).toBe(hasMore);
    expect(read).toHaveLength(hasMore ? 20 : 19);
    expect(read).toContain('Post 0 of a member');
  });

  it.each([
    ['open', null, 0, 9],
    ['open after a failure', 'failed', 1, 9],
    ['given up', 'failed', 3, 10],
    ['explicit', 'explicit', 0, 10]
  ])('of the channel do the same: %s', async (name, screen, failures, count) => {
    const bot = makeScreening([null]);
    DiscordIgnoredPlayer.toggle(ANNA, new Date().toISOString());
    const posts = [];
    for (let at = 0; at < 11; at += 1) posts.push(await say(bot, 1 + at / 100, { content: at === 5 ? SCENE : `Post ${at} of hers` }));
    db.prepare('UPDATE discord_help_log SET screen = ?, screen_failures = ? WHERE message_id = ?').run(screen, failures, posts[5].id);
    await say(bot, 2, { content: CALL });

    const read = earlierIn(bot.answers[0]);
    expect(read).toHaveLength(count);
    expect(read.includes('Post 0 of hers')).toBe(count === 10);
  });
});

describe('an ignored player\'s posts before their call', () => {
  it.each([
    ['clean', () => VERDICT, true],
    ['explicit', () => ({ ...VERDICT, explicit: true }), false],
    ['unusable', () => null, false],
    ['an API error', () => { throw new Error('overloaded'); }, false]
  ])('join the thread only when clean: %s', async (name, result, joins) => {
    const bot = makeBot({ verdict: (text) => (newest(text).includes(SCENE) ? result() : VERDICT) });
    DiscordIgnoredPlayer.toggle(ANNA, new Date().toISOString());
    const asked = await say(bot, 1, { content: SCENE });
    const call = await say(bot, 2, { content: CALL });

    const threadId = db.prepare('SELECT thread_id FROM discord_help_log WHERE message_id = ?').get(asked.id).thread_id;
    expect([threadId === call.id, before(bot.answers[0]).includes(SCENE)]).toEqual([joins, joins]);
  });
});

describe('a Call to the bot with an explicit image', () => {
  const verdict = (content) => (Array.isArray(content) ? { images: ['…'], explicit: true } : VERDICT);
  const typed = `<@${BOT}> the port in this screenshot is wrong`;

  it('of the user gets the decline and no mark, and a later answer reads its text', async () => {
    const bot = makeBot({ verdict });
    const { id: threadId } = await say(bot, 1);
    const call = await say(bot, 2, { channelId: threadId, parentId: HELP, authorId: USER, content: typed, images: [SHOT] });
    expect(call.answer.content).toContain(FIXED_REPLIES.decline);
    expect(screenOf(call.id)).toEqual([null, 0]);

    await saysIn(bot, 3, threadId, ANNA, `<@${BOT}> ${FOLLOW_UP}`);
    expect(before(bot.answers.at(-1))).toContain('the port in this screenshot is wrong');
  });

  it('of a player gets the decline and the mark, and no later request holds it', async () => {
    const bot = makeBot({ verdict });
    const { id: threadId } = await say(bot, 1);
    const call = await say(bot, 2, { channelId: threadId, parentId: HELP, content: typed, images: [SHOT] });
    expect(call.answer.content).toContain(FIXED_REPLIES.decline);
    expect(screenOf(call.id)).toEqual(['explicit', 0]);

    await saysIn(bot, 3, threadId, ANNA, FOLLOW_UP);
    expect(bot.answers).toHaveLength(2);
    expect([...bot.checks, ...bot.answers, ...bot.searches].filter((text) => text.includes('in this screenshot'))).toEqual([]);
  });
});

describe('an explicit mark', () => {
  it('on a post of the user keeps it from the check, the search and the answer', async () => {
    const bot = makeBot({ verdict: (text) => ({ ...VERDICT, explicit: newest(text).includes(SCENE) }) });
    const { id: threadId } = await say(bot, 1);
    const call = await saysIn(bot, 2, threadId, USER, `<@${BOT}> ${SCENE}`);
    expect(screenOf(call.id)).toEqual(['explicit', 0]);
    await saysIn(bot, 3, threadId, ANNA, `<@${BOT}> ${FOLLOW_UP}`);

    expect(bot.answers).toHaveLength(2);
    expect([bot.checks.at(-1), bot.answers.at(-1), bot.searches.at(-1)].filter((text) => text.includes(SCENE))).toEqual([]);
  });

  /** A bot whose check of a post with `checked` runs while another image read marks the message `live.id` explicit. */
  const markedDuring = (checked, live, result = VERDICT) => makeBot({
    verdict: (text) => {
      if (newest(text).includes(SCENE) && !live.id) return null;
      if (live.id && newest(text).includes(checked)) db.prepare("UPDATE discord_help_log SET screen = 'explicit' WHERE message_id = ?").run(live.id);

      return live.id && !newest(text).includes(SCENE) ? result : VERDICT;
    }
  });

  it.each([
    ['its own check', QUESTION, VERDICT],
    ['its own check, which asks for the user', QUESTION, { ...VERDICT, needsHuman: true }],
    ['its own check, which gives no verdict', QUESTION, null],
    ['the check of an earlier post', SCENE, VERDICT]
  ])('that lands on the live message during %s gets the decline', async (name, checked, result) => {
    const live = {};
    const bot = markedDuring(checked, live, result);
    const { threadId } = await withScene(bot);
    const answers = bot.answers.length;
    live.id = '800000000000000001';
    const { answer } = await say(bot, 3, { id: live.id, channelId: threadId, parentId: HELP, content: QUESTION });

    expect(answer.content).toContain(FIXED_REPLIES.decline);
    expect(bot.answers).toHaveLength(answers);
    expect(screenOf(live.id)).toEqual(['explicit', result === null ? 1 : 0]);
  });

  it('that lands on a channel message during the check of an earlier post gives its thread no title from it', async () => {
    const live = {};
    const bot = markedDuring(SCENE, live);
    // Discord refuses the first thread, so that answer stays in the channel and its conversation goes on there.
    bot.discord.during.openThread = () => { throw new Error('Missing Permissions'); };
    await say(bot, 1);
    delete bot.discord.during.openThread;
    await say(bot, 2, { content: SCENE });
    live.id = '800000000000000001';
    const { answer } = await say(bot, 3, { id: live.id });

    expect(answer).toMatchObject({ channelId: live.id, content: expect.stringContaining(FIXED_REPLIES.decline) });
    expect(db.prepare('SELECT title FROM discord_threads WHERE thread_id = ?').get(live.id).title).not.toBe(VERDICT.title);
  });
});
