import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';

const require = createRequire(import.meta.url);
const { createBotAdmission } = require('../src/discordBot/admission');
const DiscordHelpLog = require('../src/models/DiscordHelpLog');
const DiscordReaction = require('../src/models/DiscordReaction');
const DiscordThread = require('../src/models/DiscordThread');
const { RATINGS } = require('../src/discordBot/buttons');

const USER = '223456789012345678';
const ANNA = '423456789012345678';
const BEN = '433456789012345678';
const THREAD = '900000000000000001';
const ANSWER = '900000000000000002';
const AT = '2026-12-10T12:00:00.000Z';

const { askThumbsDown } = createBotAdmission({
  settings: () => ({ userId: USER }),
  self: () => ({ id: null, mentions: [] }),
  waitingMessages: () => []
});

const openThread = () => DiscordThread.save({ threadId: THREAD, askerId: ANNA, title: 'LM Studio', archived: false, createdAt: AT });

const thumbsDown = (userId = ANNA) => {
  DiscordReaction.toggle({ messageId: ANSWER, userId, emoji: RATINGS.down, createdAt: AT });

  return { messageId: ANSWER, userId };
};

const userPosts = () => {
  const messageId = '900000000000000003';
  DiscordHelpLog.record({
    messageId, channelId: THREAD, authorId: USER, content: 'I can help.', replyTo: null, createdAt: AT, imageCount: 0
  });
};

beforeEach(() => {
  for (const table of ['discord_reactions', 'discord_help_log', 'discord_threads']) db.prepare(`DELETE FROM ${table}`).run();
});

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
