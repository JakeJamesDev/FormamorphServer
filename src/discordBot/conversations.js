const DiscordHelpLog = require('../models/DiscordHelpLog');
const DiscordReply = require('../models/DiscordReply');
const { MINUTE_MS } = require('../config/time');
const { isEmptyRow } = require('./images');

/**
 * Conversations (Q13, Q26, Q42), derived from stored rows only, so a restart rebuilds them as they were.
 *
 * A conversation is one player's side of one channel or thread: their messages, the bot's posts to them, and
 * the user's messages that reply to either or mention them. It runs while each message comes within
 * `CONVERSATION_GAP_MS` of the one before. A Discord reply to a bot post to the player joins that post's
 * conversation at any age. Once the user is in a conversation, it is the user's, and the bot stays out.
 *
 * A thread is one conversation for its asker, with no time limit: the message it was started on, the asker's
 * messages, and the bot's posts to them. A channel message that belongs to a thread is in that one alone.
 */

const CONVERSATION_GAP_MS = 10 * MINUTE_MS;

/** How many earlier messages go to the models with a message. */
const CONTEXT_MESSAGES = 10;

/** How many of a thread's posts go to the models, beside the question. */
const THREAD_CONTEXT_MESSAGES = 20;

/** A message the check found explicit, or could not read: no model sees it again (Q16, Q45). */
const isWithheld = ({ screen }) => screen === 'explicit' || screen === 'failed';

/** Rows split where the gap between two of them is over the limit, oldest run first. */
const runsOf = (rows) => {
  const runs = [];
  let last = null;
  for (const row of rows) {
    const at = Date.parse(row.createdAt);
    if (last === null || at - last > CONVERSATION_GAP_MS) runs.push([]);
    runs[runs.length - 1].push(row);
    last = at;
  }

  return runs;
};

/** A test of whether the user is in a conversation at a row: their message, a reply to them, or one they replied to. */
const userInOf = (rows) => {
  const userReplied = new Set(rows.filter((row) => row.role === 'user').map((row) => row.replyTo));

  return (row) => row.role === 'user' || row.toUser === 1 || userReplied.has(row.messageId);
};

/** Rows as the models get them, without the empty and withheld ones. */
const readable = (rows) => rows.filter((row) => !isEmptyRow(row) && !isWithheld(row))
  .map(({ role, content, screen, transcription }) => ({ role, content, screen, transcription }));

/**
 * The conversation a player's message belongs to.
 *
 * @param {Object} message
 * @param {string} message.channelId - The channel, or the thread
 * @param {string} message.authorId - The player
 * @param {string|null} message.replyTo - The message it is a Discord reply to
 * @param {number} message.createdAt - Epoch milliseconds
 * @param {string|null} userId - The user's account id from the setting
 * @param {string|null} [threadId] - The thread whose asker sent it, there or in the channel
 * @returns {{ held: boolean, earlier: { role: 'player'|'bot', content: string, screen: string|null,
 *   transcription: { images: string[], notRead: number }|null }[] }|null}
 *   Null when the message starts fresh; `held` when the user is in it; `earlier` is what the check sees, oldest
 *   first, without withheld messages
 */
const conversationOf = ({ channelId, authorId, replyTo, createdAt }, userId, threadId = null) => {
  const botPost = replyTo ? DiscordReply.get(replyTo) : undefined;
  const replied = botPost?.channelId === channelId ? botPost : undefined;
  if (replyTo && !replied) {
    const target = DiscordHelpLog.get(replyTo);
    // A reply to the user is talking to the user.
    if (target && target.channelId === channelId && target.authorId === userId) return { held: true, earlier: [] };
  }

  const ownReply = replied?.playerId === authorId;
  // A reply to the bot's answer to another player brings that answer along.
  const quotedText = replied && !ownReply ? DiscordHelpLog.get(replied.messageId)?.content : null;
  const quoted = quotedText ? [{ role: 'bot', content: quotedText, screen: null, transcription: null }] : [];
  const sentAt = new Date(createdAt).toISOString();
  if (threadId !== null) {
    // The bot may have posted, or the user stepped in, while this message waited its turn.
    const rows = DiscordHelpLog.playerSide({ channelId: threadId, playerId: authorId, userId, before: null })
      .filter((row) => row.role !== 'player' || row.createdAt < sentAt);
    // On one of the bot's inline answers, the question is the message it answered.
    const askedIn = DiscordReply.get(threadId)?.playerMessageId ?? threadId;
    const question = rows.filter((row) => row.messageId === askedIn);
    const posts = rows.filter((row) => row.messageId !== askedIn);

    return {
      held: rows.some(userInOf(rows)),
      earlier: [...readable(question), ...quoted, ...readable(posts).slice(quoted.length - THREAD_CONTEXT_MESSAGES)]
    };
  }

  const rows = DiscordHelpLog.playerSide({ channelId, playerId: authorId, userId, before: sentAt });
  const runs = runsOf(rows);
  const latest = runs[runs.length - 1];
  const recent = latest && createdAt - Date.parse(latest[latest.length - 1].createdAt) <= CONVERSATION_GAP_MS ? latest : [];
  const run = ownReply ? runs.find((each) => each.some((row) => row.messageId === replied.messageId)) ?? [] : recent;
  // The user's later reply to a message of a run holds that run too, whatever its time.
  const userIn = userInOf(rows);

  if (!replied && !run.some((row) => row.role === 'bot' || userIn(row))) return null;

  return {
    held: run.some(userIn),
    earlier: [...quoted, ...readable(run).slice(quoted.length - CONTEXT_MESSAGES)]
  };
};

module.exports = { CONVERSATION_GAP_MS, conversationOf, runsOf };
