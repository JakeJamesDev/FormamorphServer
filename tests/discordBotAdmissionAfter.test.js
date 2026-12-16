import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';

const require = createRequire(import.meta.url);
const { createBotAdmission } = require('../src/discordBot/admission');
const DiscordHelpLog = require('../src/models/DiscordHelpLog');
const DiscordIgnoredPlayer = require('../src/models/DiscordIgnoredPlayer');
const DiscordReply = require('../src/models/DiscordReply');
const DiscordThread = require('../src/models/DiscordThread');

const HELP = '123456789012345678';
const USER = '223456789012345678';
const BOT = '323456789012345678';
const ANNA = '423456789012345678';
const BEN = '433456789012345678';
const QUESTION = 'How do I connect LM Studio to Formamorph?';
const CALL = `<@${BOT}> which port does LM Studio use?`;
const START = Date.parse('2026-12-10T12:00:00.000Z');

let waiting;
let userId;
const { ask } = createBotAdmission({
  settings: () => ({ userId }),
  self: () => ({ id: BOT, mentions: [`<@${BOT}>`] }),
  waitingMessages: () => waiting
});

let nextId;
const snowflake = () => `9${String(nextId++).padStart(17, '0')}`;
const iso = (minutes) => new Date(START + minutes * 60_000).toISOString();

/** A logged message `minutes` in, as the event the bot would ask about. */
const post = (minutes, extra = {}) => {
  const event = {
    id: snowflake(), channelId: HELP, parentId: null, authorId: ANNA, content: QUESTION, replyTo: null,
    replyToAuthorId: null, createdAt: START + minutes * 60_000, ...extra
  };
  DiscordHelpLog.record({
    messageId: event.id, channelId: event.channelId, authorId: event.authorId, content: event.content, replyTo: event.replyTo,
    createdAt: iso(minutes), imageCount: 0
  });

  return event;
};

/** A thread started on a channel message of Anna's, with one bot post in it. */
const startThread = () => {
  const question = post(0);
  DiscordThread.save({ threadId: question.id, askerId: ANNA, title: 'LM Studio', archived: false, createdAt: iso(0) });
  const { id: botPostId } = post(2, { authorId: BOT, channelId: question.id, content: 'Turn on CORS.' });
  DiscordReply.record({
    messageId: botPostId, channelId: question.id, playerMessageId: question.id, playerId: ANNA, part: 1, createdAt: iso(2)
  });

  return { threadId: question.id, botPostId };
};

const inThread = (minutes, threadId, extra = {}) => post(minutes, { channelId: threadId, parentId: HELP, ...extra });

/** The first ask, which must admit. */
const admit = (event, threadId) => {
  const admitted = ask(event, threadId);
  expect(admitted.reason).toBeUndefined();

  return admitted;
};

beforeEach(() => {
  for (const table of ['discord_replies', 'discord_help_log', 'discord_threads', 'discord_ignored_players']) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  nextId = 1;
  waiting = [];
  userId = USER;
});

/** Each row: the rule, and a setup that makes the first ask, changes rows, and returns `[admitted, kind, joinIds]`. */
const STAY_OUT = [
  ['deleted', 'a message deleted while the models ran', () => {
    const event = post(1);
    const admitted = admit(event, null);
    db.prepare('DELETE FROM discord_help_log WHERE message_id = ?').run(event.id);
    return [admitted, 'answer', []];
  }],
  ['held', 'an uncalled thread message after the user stepped in', () => {
    const { threadId } = startThread();
    const admitted = admit(inThread(3, threadId), threadId);
    inThread(4, threadId, { authorId: USER });
    return [admitted, 'answer', []];
  }],
  ['held', 'an uncalled channel message the user replied to', () => {
    const event = post(1);
    const admitted = admit(event, null);
    post(2, { authorId: USER, replyTo: event.id });
    return [admitted, 'answer', []];
  }],
  ['held', 'a channel message whose joined message the user replied to', () => {
    const before = post(1, { content: 'It says connection refused.' });
    const admitted = admit(post(2), null);
    post(3, { authorId: USER, replyTo: before.id });
    return [admitted, 'answer', [before.id]];
  }],
  ['held', 'a channel message whose waiting next message the user replied to', () => {
    const admitted = admit(post(1), null);
    const next = post(2, { content: 'It says connection refused.' });
    waiting = [next];
    post(3, { authorId: USER, replyTo: next.id });
    return [admitted, 'answer', []];
  }],
  ['handed_off', 'an uncalled hand-off in a thread marked while the models ran', () => {
    const { threadId } = startThread();
    const admitted = admit(inThread(3, threadId), threadId);
    DiscordThread.markHandedOff(threadId);
    return [admitted, 'handoff', []];
  }],
  ['handed_off', 'an uncalled decline in a marked thread', () => {
    const { threadId } = startThread();
    const admitted = admit(inThread(3, threadId), threadId);
    DiscordThread.markHandedOff(threadId);
    return [admitted, 'decline', []];
  }],
  ['ignored', 'an uncalled player who ran /ignore-me while the models ran', () => {
    const admitted = admit(post(1), null);
    DiscordIgnoredPlayer.toggle(ANNA, iso(2));
    return [admitted, 'answer', []];
  }],
  ['ignored', 'an ignored player whose call was a reply to an erased bot post, since the ignore rule re-reads the call', () => {
    const { threadId, botPostId } = startThread();
    const admitted = admit(inThread(3, threadId, { content: 'ok', replyTo: botPostId }), threadId);
    db.prepare('DELETE FROM discord_replies WHERE message_id = ?').run(botPostId);
    DiscordIgnoredPlayer.toggle(ANNA, iso(4));
    return [admitted, 'answer', []];
  }]
];

describe('the second ask stays out', () => {
  it.each(STAY_OUT)('with %s for %s', (reason, _rule, setup) => {
    const [admitted, kind, joinIds] = setup();

    expect(admitted.after(kind, joinIds)).toEqual({ reason });
  });
});

const GO = [
  ['an untouched message', () => [admit(post(1), null), 'answer', []]],
  ['a reply by a new user id set while the models ran, as the held rule keeps the first ask\'s user', () => {
    const event = post(1);
    const admitted = admit(event, null);
    userId = BEN;
    post(2, { authorId: BEN, replyTo: event.id });
    return [admitted, 'answer', []];
  }],
  ['an answer in a marked thread', () => {
    const { threadId } = startThread();
    const admitted = admit(inThread(3, threadId), threadId);
    DiscordThread.markHandedOff(threadId);
    return [admitted, 'answer', []];
  }],
  ['a call after the user stepped in', () => {
    const { threadId } = startThread();
    const admitted = admit(inThread(3, threadId, { content: CALL }), threadId);
    inThread(4, threadId, { authorId: USER });
    return [admitted, 'answer', []];
  }],
  ['a called hand-off in a marked thread', () => {
    const { threadId } = startThread();
    const admitted = admit(inThread(3, threadId, { content: CALL }), threadId);
    DiscordThread.markHandedOff(threadId);
    return [admitted, 'handoff', []];
  }],
  ['a channel message whose waiting neighbor of another player the user replied to', () => {
    const admitted = admit(post(1), null);
    const other = post(2, { authorId: BEN });
    waiting = [other];
    post(3, { authorId: USER, replyTo: other.id });
    return [admitted, 'answer', []];
  }],
  ['a channel message whose waiting next message replies into a thread', () => {
    const { threadId } = startThread();
    const admitted = admit(post(3), null);
    const next = post(4, { content: 'It says connection refused.', replyTo: threadId });
    waiting = [next];
    post(5, { authorId: USER, replyTo: next.id });
    return [admitted, 'answer', []];
  }],
  ['an ignored player who calls', () => {
    DiscordIgnoredPlayer.toggle(ANNA, iso(0));
    const { threadId } = startThread();
    return [admit(inThread(3, threadId, { content: CALL }), threadId), 'answer', []];
  }],
  ['a call whose bot post was erased while the models ran, after the user stepped in', () => {
    const { threadId, botPostId } = startThread();
    const admitted = admit(inThread(3, threadId, { content: 'ok', replyTo: botPostId }), threadId);
    expect(admitted.called).toBe(true);
    db.prepare('DELETE FROM discord_replies WHERE message_id = ?').run(botPostId);
    db.prepare('DELETE FROM discord_help_log WHERE message_id = ?').run(botPostId);
    inThread(4, threadId, { authorId: USER });
    return [admitted, 'answer', []];
  }]
];

describe('the second ask lets the reply go', () => {
  it.each(GO)('for %s', (_rule, setup) => {
    const [admitted, kind, joinIds] = setup();

    expect(admitted.after(kind, joinIds)).toBeNull();
  });
});
