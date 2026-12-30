import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import {
  HELP, USER, BOT, ANNA, DAY, VERDICT, SOLVED, REWRITTEN, makeBot, say, saysIn, hour, press, staffPost, linesOf, approve, reject,
  stateOf, inUse, draft, reset
} from './discordStaffFixture.js';

const require = createRequire(import.meta.url);
const { STAFF_NOTES, STAFF_STATES } = require('../src/discordBot/persona');

/** A post of the user that no summary reads: the lines on a draft's staff post, and the Rewrite after an edit of one. */

beforeEach(reset);

/** A check that finds text with "EXPLICIT" in it explicit, and an image read that refuses every image as explicit. */
const verdict = (content) => (Array.isArray(content)
  ? { images: ['x'], explicit: true }
  : { ...VERDICT, explicit: content.split(/<player_message[^>]*>/).pop().includes('EXPLICIT') });
const IMAGE = Object.freeze({ images: [{ id: 'u', url: 'u.png', contentType: 'image/png' }], moreImages: 0 });
const inThread = (threadId, extra) => ({ channelId: threadId, parentId: HELP, authorId: USER, ...extra });

const explicitPost = async (bot, minutes, threadId) => (await saysIn(bot, minutes, threadId, USER, `<@${BOT}> EXPLICIT fix`)).id;
/** A post of one image, which Discord still has when the summary reads it. */
const imagePost = async (bot, minutes, threadId) => {
  bot.discord.attached = IMAGE;
  return (await say(bot, minutes, inThread(threadId, { content: '', ...IMAGE }))).id;
};

const edit = (bot, id, content, attached = { images: [], moreImages: 0 }) => bot.handle({ type: 'edit', id, content, editedAt: null, ...attached });
const lines = (bot) => linesOf(bot).filter((line) => line === STAFF_NOTES.leftOutExplicit || line === STAFF_NOTES.leftOutImages);

/** A draft whose thread holds the posts that `posts(bot, threadId)` adds before Anna marks it solved. */
const draftWith = async (posts, options) => {
  const bot = makeBot({ verdict, ...options });
  const { id, answer } = await say(bot, 1);
  const added = await posts(bot, id);
  await press(bot, answer.id, ANNA, 'solve');
  expect(stateOf(id)).toBe('draft');
  return { bot, id, answer, added };
};

describe("a draft's staff post", () => {
  it.each([
    ['an explicit post of the user', explicitPost, [STAFF_NOTES.leftOutExplicit]],
    ['a post of only images that were not read', imagePost, [STAFF_NOTES.leftOutImages]],
    ['both', async (bot, minutes, id) => { await imagePost(bot, minutes, id); await explicitPost(bot, minutes + 1, id); },
      [STAFF_NOTES.leftOutExplicit, STAFF_NOTES.leftOutImages]]
  ])('says that it left out %s', async (_, post, expected) => {
    const { bot } = await draftWith((each, id) => post(each, 2, id));

    expect(linesOf(bot)[0]).toBe(STAFF_STATES.draft);
    expect(lines(bot)).toEqual(expected);
  });

  it.each([['✅', approve], ['❌', reject]])('loses the line when the user presses %s', async (_, decide) => {
    const { bot } = await draftWith((each, id) => explicitPost(each, 2, id));
    expect(lines(bot)).toHaveLength(1);
    await decide(bot);

    expect(lines(bot)).toEqual([]);
  });

  it('loses the line at once when the post is deleted', async () => {
    const { bot, added } = await draftWith((each, id) => explicitPost(each, 2, id));
    expect(lines(bot)).toHaveLength(1);
    await bot.handle({ type: 'delete', ids: [added] });

    expect(lines(bot)).toEqual([]);
  });

  it('keeps both lines and a long answer within one message', async () => {
    const long = { ...SOLVED, question: 'q'.repeat(500), answer: 'a'.repeat(2000) };
    const { bot } = await draftWith(async (each, id) => {
      await imagePost(each, 2, id);
      await explicitPost(each, 3, id);
    }, { summary: () => long });

    expect(lines(bot)).toHaveLength(2);
    expect(staffPost(bot).content.length).toBeLessThanOrEqual(2000);
  });

  it('shows no line on an answer still in use, whatever came since', async () => {
    const { bot, id } = await inUse({ verdict });
    await explicitPost(bot, 2 * DAY, id);
    await hour(bot, 2 * DAY + 1);

    expect(stateOf(id)).toBe('in_use');
    expect(lines(bot)).toEqual([]);
  });
});

describe('an edit of a post the summary left out', () => {
  it.each([
    ['an explicit post', explicitPost],
    ['a post of only unread images', imagePost]
  ])('writes a draft again with the new text of %s', async (_, post) => {
    const { bot, id, added } = await draftWith((each, threadId) => post(each, 2, threadId), {
      summary: (n) => (n === 1 ? SOLVED : REWRITTEN)
    });
    await edit(bot, added, 'Use port 4321.');
    expect([linesOf(bot)[0], lines(bot)]).toEqual([STAFF_STATES.rewriting, []]);

    await hour(bot, 3 * DAY);
    expect([bot.summaries, stateOf(id)]).toEqual([2, 'draft']);
    expect(bot.summaryTexts[1]).toContain('Use port 4321.');
    expect(linesOf(bot).at(-1)).toBe(REWRITTEN.answer);
    expect(lines(bot)).toEqual([]);
  });

  it('writes a rejected answer again and leaves it rejected', async () => {
    const { bot, id, added } = await draftWith((each, threadId) => explicitPost(each, 2, threadId));
    await reject(bot);
    await edit(bot, added, 'Use port 4321.');
    await hour(bot, 3 * DAY);

    expect([bot.summaries, stateOf(id)]).toEqual([2, 'rejected, decided']);
  });

  it('writes again when the row of the thread is gone', async () => {
    const { bot, added } = await draftWith((each, threadId) => imagePost(each, 2, threadId));
    db.prepare('DELETE FROM discord_threads').run();
    await edit(bot, added, 'Use port 4321.', IMAGE);

    expect(linesOf(bot)[0]).toBe(STAFF_STATES.rewriting);
  });

  it('writes nothing again when the thread has no saved answer', async () => {
    const bot = makeBot({ verdict });
    const { id } = await say(bot, 1);
    const added = await explicitPost(bot, 2, id);
    await edit(bot, added, 'Use port 4321.');
    await hour(bot, 5);

    expect(bot.summaries).toBe(0);
  });

  it('writes nothing again when the edit changes no text and no images', async () => {
    const { bot, added } = await draftWith((each, threadId) => explicitPost(each, 2, threadId));
    await edit(bot, added, `<@${BOT}> EXPLICIT fix`);
    await hour(bot, 3 * DAY);

    expect([bot.summaries, linesOf(bot)[0]]).toEqual([1, STAFF_STATES.draft]);
  });

  it('writes nothing again after an edit of a post that was read and is no source', async () => {
    const { bot, added } = await draftWith(async (each, threadId) => {
      await explicitPost(each, 2, threadId);
      return (await saysIn(each, 3, threadId, USER, 'Turn on CORS.')).id;
    }, { summary: () => ({ ...SOLVED, sources: [1] }) });
    expect(bot.summaryTexts[0]).toContain('Turn on CORS.');
    expect(db.prepare('SELECT 1 FROM discord_saved_answer_posts WHERE message_id = ?').get(added)).toBeUndefined();
    await edit(bot, added, 'Turn on CORS first.');
    await hour(bot, 3 * DAY);

    expect(bot.summaries).toBe(1);
  });

  it('keeps the text of an approved answer when no summary covered the edited post yet', async () => {
    const { bot, id } = await draft({ verdict });
    await approve(bot);
    const added = await imagePost(bot, 2 * DAY, id);
    await edit(bot, added, 'Use port 4321.');

    expect(linesOf(bot).at(-1)).toBe(SOLVED.answer);
    expect(stateOf(id)).toBe('in_use, decided');
  });

  it.each([
    ['text', [SOLVED]],
    ['a third unusable output', [null, null, null]]
  ])('reads the new text when the edit comes while a summary writes %s', async (_, outputs) => {
    let added;
    const bot = makeBot({
      verdict,
      summary: async (n) => {
        if (n === outputs.length) await edit(bot, added, 'Use port 4321.');
        return n <= outputs.length ? outputs[n - 1] : SOLVED;
      }
    });
    const { id, answer } = await say(bot, 1);
    added = await explicitPost(bot, 2, id);
    await press(bot, answer.id, ANNA, 'solve');
    for (let i = 0; i <= outputs.length; i += 1) await hour(bot, 3 * DAY + i * 60);

    expect(bot.summaries).toBe(outputs.length + 1);
    expect(bot.summaryTexts.at(-1)).toContain('Use port 4321.');
  });
});
