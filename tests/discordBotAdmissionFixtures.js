/** The ids, rows and message events that the Bot admission tests share. */
import { createRequire } from 'module';
import { db } from './context.js';

const require = createRequire(import.meta.url);
const DiscordHelpLog = require('../src/models/DiscordHelpLog');
const DiscordReply = require('../src/models/DiscordReply');
const DiscordThread = require('../src/models/DiscordThread');

export const HELP = '123456789012345678';
export const USER = '223456789012345678';
export const BOT = '323456789012345678';
export const ANNA = '423456789012345678';
export const BEN = '433456789012345678';
export const QUESTION = 'How do I connect LM Studio to Formamorph?';
export const CALL = `<@${BOT}> which port does LM Studio use?`;
export const START = Date.parse('2026-12-10T12:00:00.000Z');

let nextId = 1;
export const snowflake = () => `9${String(nextId++).padStart(17, '0')}`;
export const iso = (minutes) => new Date(START + minutes * 60_000).toISOString();

/** Empty the tables the Bot admission tests write, and start the ids again. */
export const reset = () => {
  for (const table of ['discord_replies', 'discord_help_log', 'discord_threads', 'discord_ignored_players', 'discord_reactions']) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  nextId = 1;
};

/** A logged message `minutes` in, as the event the bot would ask about. */
export const post = (minutes, extra = {}) => {
  const event = {
    id: snowflake(), channelId: HELP, parentId: null, authorId: ANNA, content: QUESTION, replyTo: null,
    replyToAuthorId: null, createdAt: START + minutes * 60_000, ...extra
  };
  DiscordHelpLog.record({
    messageId: event.id, channelId: event.channelId, authorId: event.authorId, content: event.content, replyTo: event.replyTo,
    createdAt: iso(minutes), imageCount: event.images?.length ?? 0
  });
  if (event.screen) DiscordHelpLog.setScreen(event.id, event.content, event.screen);

  return event;
};

/** The bot's post for a message. */
export const botPost = (minutes, to, { channelId = HELP, content = 'Turn on CORS.' } = {}) => {
  const { id } = post(minutes, { authorId: BOT, channelId, content });
  DiscordReply.record({
    messageId: id, channelId, playerMessageId: to.id, playerId: to.authorId, part: 1, createdAt: iso(minutes)
  });

  return id;
};

/**
 * A thread started on a channel message of Anna's, with its first bot post. `beforeFirstPost` posts in between:
 * ids carry the order messages came in.
 */
export const startThread = (beforeFirstPost = () => {}) => {
  const question = post(0);
  DiscordThread.save({ threadId: question.id, askerId: ANNA, title: 'LM Studio', archived: false, createdAt: iso(0) });
  beforeFirstPost(question.id);
  const first = botPost(2, question, { channelId: question.id });

  return { threadId: question.id, question, first };
};

export const inThread = (minutes, threadId, extra = {}) => post(minutes, { channelId: threadId, parentId: HELP, ...extra });
