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
 */

const CONVERSATION_GAP_MS = 10 * MINUTE_MS;

/** How many earlier messages go to the models with a message. */
const CONTEXT_MESSAGES = 10;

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

/**
 * The conversation a player's message belongs to.
 *
 * @param {Object} message
 * @param {string} message.channelId - The channel, or the thread
 * @param {string} message.authorId - The player
 * @param {string|null} message.replyTo - The message it is a Discord reply to
 * @param {number} message.createdAt - Epoch milliseconds
 * @param {string|null} userId - The user's account id from the setting
 * @returns {{ held: boolean, earlier: { role: 'player'|'bot', content: string, screen: string|null,
 *   transcription: { images: string[], notRead: number }|null }[] }|null}
 *   Null when the message starts fresh; `held` when the user is in it; `earlier` is what the check sees, oldest
 *   first, without withheld messages
 */
const conversationOf = ({ channelId, authorId, replyTo, createdAt }, userId) => {
  const botPost = replyTo ? DiscordReply.get(replyTo) : undefined;
  const replied = botPost?.channelId === channelId ? botPost : undefined;
  if (replyTo && !replied) {
    const target = DiscordHelpLog.get(replyTo);
    // A reply to the user is talking to the user.
    if (target && target.channelId === channelId && target.authorId === userId) return { held: true, earlier: [] };
  }

  const rows = DiscordHelpLog.playerSide({ channelId, playerId: authorId, userId, before: new Date(createdAt).toISOString() });
  const runs = runsOf(rows);
  const latest = runs[runs.length - 1];
  const recent = latest && createdAt - Date.parse(latest[latest.length - 1].createdAt) <= CONVERSATION_GAP_MS ? latest : [];
  const ownReply = replied?.playerId === authorId;
  const run = ownReply ? runs.find((each) => each.some((row) => row.messageId === replied.messageId)) ?? [] : recent;
  // A reply to the bot's answer to another player brings that answer along.
  const quotedText = replied && !ownReply ? DiscordHelpLog.get(replied.messageId)?.content : null;
  const quoted = quotedText ? [{ role: 'bot', content: quotedText, screen: null, transcription: null }] : [];
  // The user's later reply to a message of a run holds that run too, whatever its time.
  const userReplied = new Set(rows.filter((row) => row.role === 'user').map((row) => row.replyTo));
  const userIn = (row) => row.role === 'user' || row.toUser === 1 || userReplied.has(row.messageId);

  if (!replied && !run.some((row) => row.role === 'bot' || userIn(row))) return null;

  return {
    held: run.some(userIn),
    earlier: [
      ...quoted,
      ...run.filter((row) => !isEmptyRow(row) && !isWithheld(row))
        .slice(quoted.length - CONTEXT_MESSAGES)
        .map(({ role, content, screen, transcription }) => ({ role, content, screen, transcription }))
    ]
  };
};

module.exports = { CONVERSATION_GAP_MS, conversationOf, runsOf };
