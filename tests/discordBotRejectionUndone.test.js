import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import {
  HELP, USER, ANNA, DAY, explicitPost, imagePost, VERDICT, SOLVED, REWRITTEN, UNSOLVED, CHECK, saysIn, hour, press, linesOf, approve, reject,
  stateOf, inUse, reset
} from './discordStaffFixture.js';

const require = createRequire(import.meta.url);
const { STAFF_NOTES } = require('../src/discordBot/persona');

/** Taking back a rejection with a post of the user left out: the old answer does not come back into use. */

beforeEach(reset);

const NO_TEXT = Object.freeze({ ...SOLVED, question: '', answer: '' });
const FIX = 'Update LM Studio first.';

/**
 * An answer in use, approved unless `approved` is false. `outputs` are the summaries after the first, then `REWRITTEN`,
 * and `seen` holds the answer's state as each of them was asked.
 */
const answered = async ({ approved = true, outputs = [], readsImages = false } = {}) => {
  const seen = [];
  let threadId = null;
  const thread = await inUse({
    verdict: (content) => (Array.isArray(content)
      ? { images: ['x'], explicit: !readsImages }
      : { ...VERDICT, explicit: content.split(/<player_message[^>]*>/).pop().includes('EXPLICIT') }),
    summary: (n) => {
      if (n === 1) return SOLVED;
      seen.push(stateOf(threadId));
      return outputs[n - 2] ?? REWRITTEN;
    }
  });
  threadId = thread.id;
  if (approved) await approve(thread.bot);
  return { ...thread, seen };
};

const reopen = ({ bot, answer }) => press(bot, answer.id, USER, 'reopen');
const rejectOnStaffPost = ({ bot }) => reject(bot);
const solve = ({ bot, answer }) => press(bot, answer.id, USER, 'solve');
const react = ({ bot, id }) => bot.handle({
  type: 'reaction', channelId: HELP, parentId: null, messageId: id, userId: USER, emoji: CHECK, added: true
});
const explicit = ({ bot, id }, minutes) => explicitPost(bot, minutes, id);
const readablePost = ({ bot, id }, minutes) => saysIn(bot, minutes, id, USER, FIX);
const image = ({ bot, id }, minutes) => imagePost(bot, minutes, id);

/** The answer is a draft, with the line that says why on its staff post. */
const expectDraft = ({ bot, id }, line = STAFF_NOTES.leftOutExplicit) => {
  expect(stateOf(id)).toBe('draft');
  expect(linesOf(bot)).toContain(line);
};

describe('taking back a rejection after a correction that was left out', () => {
  it.each([
    ['the reopening, with the button', reopen, solve],
    ['❌ on the staff post, with the button', rejectOnStaffPost, solve],
    ['the reopening, with ✅ in the thread', reopen, react]
  ])('gives a draft after %s', async (_, rejection, takeBack) => {
    const thread = await answered();
    await rejection(thread);
    await explicit(thread, 2 * DAY);
    await takeBack(thread);

    expect(thread.seen).toEqual(['draft']);
    expectDraft(thread);
  });

  it('gives a draft when the correction is an image that no read could read', async () => {
    const thread = await answered();
    await reopen(thread);
    await image(thread, 2 * DAY);
    await solve(thread);

    expect(thread.seen).toEqual(['draft']);
    expectDraft(thread, STAFF_NOTES.leftOutImages);
  });

  it('puts the new text in use without the ✅ when the summary reads the image', async () => {
    const thread = await answered({ readsImages: true });
    await reopen(thread);
    await image(thread, 2 * DAY);
    await solve(thread);

    expect(thread.seen).toEqual(['draft']);
    expect(stateOf(thread.id)).toBe('in_use');
    expect(linesOf(thread.bot).at(-1)).toBe(REWRITTEN.answer);
  });

  it.each([
    ['no new text', NO_TEXT, true],
    ['no new text, without the ✅', NO_TEXT, false],
    ['an unsolved verdict', UNSOLVED, true],
    ['an unsolved verdict, without the ✅', UNSOLVED, false]
  ])('gives a draft after an hourly run with %s', async (_, output, approved) => {
    const thread = await answered({ approved, outputs: [output] });
    await reopen(thread);
    await explicit(thread, 2 * DAY);
    await hour(thread.bot, 3 * DAY + 5);
    expect(thread.seen).toHaveLength(1);
    expect(stateOf(thread.id)).toMatch(/^rejected/);
    await solve(thread);

    expectDraft(thread);
  });

  it('gives a draft for a post from before the rejection that no judgment covered', async () => {
    const thread = await answered();
    await explicit(thread, 2 * DAY);
    await reopen(thread);
    await solve(thread);

    expect(thread.seen).toEqual(['draft']);
    expectDraft(thread);
  });

  it('still counts that post after a second rejection', async () => {
    const thread = await answered({ outputs: [NO_TEXT] });
    await reopen(thread);
    await explicit(thread, 2 * DAY);
    await rejectOnStaffPost(thread);
    await solve(thread);

    expect(thread.seen).toEqual(['draft']);
    expectDraft(thread);
  });

  it('gives a draft that holds the readable correction beside the explicit one', async () => {
    const thread = await answered();
    await reopen(thread);
    await explicit(thread, 2 * DAY);
    await readablePost(thread, 2 * DAY + 1);
    await solve(thread);

    expect(thread.bot.summaryTexts.at(-1)).toContain(FIX);
    expect(linesOf(thread.bot).at(-1)).toBe(REWRITTEN.answer);
    expectDraft(thread);
  });

  it('puts the draft in use on ✅ on the staff post', async () => {
    const thread = await answered();
    await reopen(thread);
    await explicit(thread, 2 * DAY);
    await solve(thread);
    await approve(thread.bot);

    expect(stateOf(thread.id)).toBe('in_use, decided');
  });
});

describe('taking back a rejection with nothing left out', () => {
  it('puts the new text of a readable correction in use, approved', async () => {
    const thread = await answered();
    await reopen(thread);
    await readablePost(thread, 2 * DAY);
    await solve(thread);

    expect(stateOf(thread.id)).toBe('in_use, decided');
    expect(linesOf(thread.bot).at(-1)).toBe(REWRITTEN.answer);
  });

  it('brings the approved answer back with no model call when the ✅ covered a left-out post', async () => {
    const thread = await answered({ approved: false });
    await explicit(thread, 2 * DAY);
    await approve(thread.bot);
    await reopen(thread);
    const before = thread.bot.requests;
    await solve(thread);

    expect(stateOf(thread.id)).toBe('in_use, decided');
    expect(thread.bot.requests).toBe(before);
  });

  it('keeps a player\'s solve from taking a rejection back', async () => {
    const thread = await answered();
    await reopen(thread);
    await press(thread.bot, thread.answer.id, ANNA, 'solve');

    expect(stateOf(thread.id)).toBe('rejected, decided');
  });
});
