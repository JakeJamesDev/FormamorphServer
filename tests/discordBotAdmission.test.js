import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import {
  ANNA, BEN, BOT, CALL, QUESTION, USER, botPost, inThread, iso, post, reset, snowflake, startThread
} from './discordBotAdmissionFixtures.js';

const require = createRequire(import.meta.url);
const { createBotAdmission } = require('../src/discordBot/admission');
const DiscordHelpLog = require('../src/models/DiscordHelpLog');
const DiscordIgnoredPlayer = require('../src/models/DiscordIgnoredPlayer');

const IMAGES = [{ id: '1', url: 'https://cdn.example.test/error.png', contentType: 'image/png' }];

const { ask } = createBotAdmission({
  settings: () => ({ userId: USER }),
  self: () => ({ id: BOT, mentions: [`<@${BOT}>`] }),
  waitingMessages: () => []
});

/** A channel message that joined a thread. */
const joined = (minutes, threadId, extra = {}) => {
  const event = post(minutes, extra);
  DiscordHelpLog.setThread(event.id, threadId);

  return event;
};

const ignore = (playerId = ANNA) => DiscordIgnoredPlayer.toggle(playerId, iso(0));

beforeEach(reset);

/** Each row: the rule, and a setup that returns the arguments of the first ask. */
const STAY_OUT = [
  ['deleted', 'a message whose row is gone', () => {
    const event = post(1);
    db.prepare('DELETE FROM discord_help_log').run();
    return [event, null];
  }],
  ['no_thread', 'a thread message whose thread has no row', () => [inThread(1, snowflake()), '1']],
  ['ignored', 'an ignored player who does not call', () => {
    ignore();
    return [post(1), null];
  }],
  ['too_short', 'an uncalled short message with no image', () => [post(1, { content: 'thanks' }), null]],
  ['too_short', 'a mention in the channel with no thread is not a call for the bar', () => [post(1, { content: `<@${BOT}>` }), null]],
  ['not_asker', 'an uncalled member in a thread', () => {
    const { threadId } = startThread();
    return [inThread(3, threadId, { authorId: BEN }), threadId];
  }],
  ['held', 'an uncalled message in a thread the user posted in', () => {
    const { threadId } = startThread();
    inThread(3, threadId, { authorId: USER });
    return [inThread(4, threadId), threadId];
  }],
  ['held', 'a channel message the user already replied to', () => {
    const event = post(1);
    post(2, { authorId: USER, replyTo: event.id });
    return [event, null];
  }],
  ['held', 'a channel run the user is in', () => {
    const first = post(1);
    post(2, { authorId: USER, replyTo: first.id });
    return [post(3), null];
  }],
  ['held', 'a channel reply to the user', () => {
    const users = post(1, { authorId: USER });
    return [post(2, { replyTo: users.id }), null];
  }],
  ['held', 'a reply to the user during a run they are not in', () => {
    const users = post(1, { authorId: USER });
    botPost(3, post(2));
    return [post(4, { replyTo: users.id }), null];
  }],
  ['held', 'a run the user joined by a reply to a post of the bot', () => {
    const reply = botPost(2, post(1));
    post(3, { authorId: USER, replyTo: reply });
    return [post(4), null];
  }],
  ['held', 'a run that holds a reply of the player to the user', () => {
    const users = post(1, { authorId: USER });
    post(2, { replyTo: users.id });
    return [post(3), null];
  }]
];

describe('the first ask stays out', () => {
  it.each(STAY_OUT)('with %s for %s', (reason, _rule, setup) => {
    expect(ask(...setup())).toEqual({ reason });
  });
});

const ADMITTED = [
  ['a fresh channel message', { role: 'asker', called: false, earlier: [], discussion: [], pingPlayer: false, toScreen: [] },
    () => [post(1), null]],
  ['the asker in a thread', { role: 'asker', called: false }, () => {
    const { threadId } = startThread();
    return [inThread(3, threadId), threadId];
  }],
  ['a member who calls in a thread', { role: 'member', called: true }, () => {
    const { threadId } = startThread();
    return [inThread(3, threadId, { authorId: BEN, content: CALL }), threadId];
  }],
  ['the user who calls in a thread', { role: 'user', called: true, pingPlayer: false }, () => {
    const { threadId } = startThread();
    return [joined(3, threadId, { authorId: USER, content: CALL }), threadId];
  }],
  ['a call in a Held thread', { role: 'asker', called: true }, () => {
    const { threadId } = startThread();
    inThread(3, threadId, { authorId: USER });
    return [inThread(4, threadId, { content: CALL }), threadId];
  }],
  ['a reply to a post of the bot as a call', { called: true }, () => {
    const { threadId, first } = startThread();
    return [inThread(3, threadId, { content: 'ok', replyTo: first }), threadId];
  }],
  ['a reply to a post of the bot whose row is erased', { called: true }, () => {
    const { threadId } = startThread();
    return [inThread(3, threadId, { content: 'ok', replyTo: '1', replyToAuthorId: BOT }), threadId];
  }],
  ['a joined channel message that mentions the bot',{ called: true }, () => {
    const { threadId } = startThread();
    return [joined(1, threadId, { content: CALL }), threadId];
  }],
  ['a short message with an image', { called: false }, () => [post(1, { content: 'look', images: IMAGES }), null]],
  ['a short call in a thread', { called: true }, () => {
    const { threadId } = startThread();
    return [inThread(3, threadId, { content: `<@${BOT}>` }), threadId];
  }],
  ['a reply into an older message', { pingPlayer: true }, () => {
    const { threadId } = startThread();
    return [joined(3, threadId), threadId];
  }],
  ['a channel message that joined before the first bot post', { pingPlayer: false }, () => {
    let early;
    const { threadId } = startThread((id) => { early = joined(1, id); });
    return [early, threadId];
  }],
  ['an ignored player who calls in a thread', { called: true, toScreen: [] }, () => {
    const { threadId } = startThread();
    ignore();
    return [inThread(3, threadId, { content: CALL }), threadId];
  }],
  ['a run the user is not in, beside a post of theirs', {
    role: 'asker', earlier: [expect.objectContaining({ content: QUESTION }), expect.objectContaining({ role: 'bot' })]
  }, () => {
    botPost(2, post(1));
    post(3, { authorId: USER });
    return [post(4), null];
  }]
];

describe('the first ask admits', () => {
  it.each(ADMITTED)('%s', (_rule, terms, setup) => {
    expect(ask(...setup())).toMatchObject(terms);
  });
});

const texts = (rows) => rows.map(({ content }) => content);

describe('the terms of the first ask', () => {
  it('gives the thread conversation as earlier, and no discussion', () => {
    const { threadId } = startThread();
    post(2, { authorId: BEN, content: 'Same problem for me here.', screen: 'clean' });

    const admission = ask(inThread(3, threadId), threadId);

    expect(texts(admission.earlier)).toEqual([QUESTION, 'Turn on CORS.']);
    expect(admission.discussion).toEqual([]);
  });

  it('gives the channel run as earlier, and the channel discussion without those messages', () => {
    const first = post(1, { screen: 'clean' });
    botPost(2, first);
    post(3, { authorId: BEN, content: 'Same problem for me here.', screen: 'clean' });

    const admission = ask(post(4), null);

    expect(texts(admission.earlier)).toEqual([QUESTION, 'Turn on CORS.']);
    expect(texts(admission.discussion)).toEqual(['Same problem for me here.']);
  });

  it.each([
    ['mentions the bot', () => ({ content: CALL })],
    ['replies to a post of the bot', () => ({ replyTo: botPost(2, post(1, { authorId: BEN })) })]
  ])('gives no discussion, and no call, to a channel message with no thread that %s', (_rule, extra) => {
    post(1, { authorId: BEN, content: 'Same problem for me here.', screen: 'clean' });

    expect(ask(post(3, extra()), null)).toMatchObject({ called: false, discussion: [] });
  });

  it('gives an ignored player\'s run before the call to screen, with the messages a check already read', () => {
    post(1, { screen: 'clean' });
    post(2, { content: 'It says connection refused.' });
    ignore();

    const admission = ask(post(3, { content: CALL }), null);

    expect(texts(admission.toScreen)).toEqual([QUESTION, 'It says connection refused.']);
    expect(admission).toMatchObject({ earlier: [], discussion: [] });
  });

  it('gives nothing to screen when earlier is not empty', () => {
    const first = post(1);
    botPost(2, first);
    ignore();

    const admission = ask(post(3, { content: CALL }), null);

    expect(admission.earlier).not.toEqual([]);
    expect(admission.toScreen).toEqual([]);
  });

  it('gives nothing to screen for a player who is not ignored', () => {
    post(1);

    expect(ask(post(2, { content: CALL }), null).toScreen).toEqual([]);
  });
});
