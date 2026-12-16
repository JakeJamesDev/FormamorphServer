import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import './context.js';
import { ANNA, BEN, USER, inThread, iso, reset } from './discordBotAdmissionFixtures.js';

const require = createRequire(import.meta.url);
const { createBotAdmission } = require('../src/discordBot/admission');
const DiscordReaction = require('../src/models/DiscordReaction');
const DiscordThread = require('../src/models/DiscordThread');
const { RATINGS } = require('../src/discordBot/buttons');

// Outside the fixtures' message ids, which start with 9.
const THREAD = '800000000000000001';
const ANSWER = '800000000000000002';

const { askThumbsDown } = createBotAdmission({
  settings: () => ({ userId: USER }),
  self: () => ({ id: null, mentions: [] }),
  waitingMessages: () => []
});

const openThread = () => DiscordThread.save({ threadId: THREAD, askerId: ANNA, title: 'LM Studio', archived: false, createdAt: iso(0) });

const thumbsDown = (userId = ANNA) => {
  DiscordReaction.toggle({ messageId: ANSWER, userId, emoji: RATINGS.down, createdAt: iso(0) });

  return { messageId: ANSWER, userId };
};

const userPosts = () => inThread(0, THREAD, { authorId: USER, content: 'I can help.' });

beforeEach(reset);

/** Each row: the reason, the rule, and a setup that returns the arguments of the 👎 ask. */
const STAY_OUT = [
  ['no_thread', 'a thread with no row', () => [thumbsDown(), THREAD]],
  ['not_asker', 'a member who is not the asker', () => {
    openThread();
    return [thumbsDown(BEN), THREAD];
  }],
  ['handed_off', 'a thread with its Hand-off mark', () => {
    openThread();
    DiscordThread.markHandedOff(THREAD);
    return [thumbsDown(), THREAD];
  }],
  ['held', 'a thread the user posted in', () => {
    openThread();
    userPosts();
    return [thumbsDown(), THREAD];
  }],
  ['rating_gone', 'a 👎 that was taken back', () => {
    openThread();
    const rating = thumbsDown();
    thumbsDown();
    return [rating, THREAD];
  }]
];

describe('the 👎 ask stays out', () => {
  it.each(STAY_OUT)('with %s for %s', (reason, _rule, setup) => {
    expect(askThumbsDown(...setup())).toEqual({ reason });
  });
});

describe('the 👎 ask lets the call go', () => {
  it("for the asker's 👎 in a thread with no mark and no post of the user", () => {
    openThread();

    expect(askThumbsDown(thumbsDown(), THREAD)).toBeNull();
  });
});
