const DiscordHelpLog = require('../models/DiscordHelpLog');
const DiscordReply = require('../models/DiscordReply');
const { MINUTE_MS } = require('../config/time');
const { isEmptyRow, shownTranscription } = require('./images');
const { shorten } = require('./text');

/**
 * Conversations (Q13, Q26, Q42), derived from stored rows only, so a restart rebuilds them as they were.
 *
 * In the channel, a conversation is one player's side: their messages, the bot's posts to them, and
 * the user's messages that reply to either or mention them. It runs while each message comes within
 * `CONVERSATION_GAP_MS` of the one before. A Discord reply to a bot post to the player joins that post's
 * conversation at any age. Once the user is in a conversation, it is the user's, and the bot stays out.
 *
 * A thread is one conversation of everyone in it, with no time limit: the message it was started on, every post
 * in it, and the channel messages that belong to it. From the user's first message there the thread is held.
 *
 * The models get each earlier message with who wrote it: `asker`, `member`, `user` or `bot`. In the channel the
 * player is the asker.
 *
 * The check alone also reads the channel's discussion around a channel message: every member's messages and the
 * user's in the same run, whoever they talk to, so it can tell chat about a topic from a new question.
 */

const CONVERSATION_GAP_MS = 10 * MINUTE_MS;

/** The instant Discord's ids count from, in epoch milliseconds. */
const DISCORD_EPOCH_MS = 1420070400000;

/** How many earlier messages go to the models with a message. */
const CONTEXT_MESSAGES = 10;

/** How much of each discussion message the check reads. */
const DISCUSSION_CHARS = 300;

/** How many of a thread's posts go to the models, beside the question. */
const THREAD_CONTEXT_MESSAGES = 20;

/** Whether one message came after another; Discord's ids carry its clock. Null is before every message. */
const isAfter = (id, otherId) => BigInt(id) > BigInt(otherId ?? 0);

/** The newest of some messages' ids, or '0' for none. */
const newestOf = (messages) => messages.reduce((newest, { messageId }) => (isAfter(messageId, newest) ? messageId : newest), '0');

/** When a message or a thread was made, as an ISO instant, from its id. */
const madeAt = (id) => new Date(Number(BigInt(id) >> 22n) + DISCORD_EPOCH_MS).toISOString();

/** A message the check found explicit, or could not read: no other model sees it (Q16, Q45). */
const isWithheld = ({ screen }) => screen === 'explicit' || screen === 'failed';

/** Whether an earlier message is a player's, so a check must read it before another model does. */
const isPlayers = ({ role }) => role === 'asker' || role === 'member';

/** What the answer model and a summary may read: the bot's and the user's posts, and player text a check found clean. */
const isScreenedClean = (row) => !isPlayers(row) || row.screen === 'clean' || (row.screen === null && isEmptyRow(row));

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

/** The run a message sent at `at` (epoch milliseconds) continues, or no rows when the last one is too old. */
const currentRun = (runs, at) => {
  const latest = runs[runs.length - 1];

  return latest && at - Date.parse(latest[latest.length - 1].createdAt) <= CONVERSATION_GAP_MS ? latest : [];
};

/** A player's row in the channel, where the player is the asker. */
const asAsker = (row) => (row.role === 'player' ? { ...row, role: 'asker' } : row);

/** A test of whether the user is in a conversation at a row: their message, a reply to them, or one they replied to. */
const userInOf = (rows) => {
  const userReplied = new Set(rows.filter((row) => row.role === 'user').map((row) => row.replyTo));

  return (row) => row.role === 'user' || row.toUser === 1 || userReplied.has(row.messageId);
};

/** A row as the models get it, or null for an empty or withheld one. Images no read stored count as not read. */
const asShown = ({ messageId, role, content, screen, transcription, imageCount }) => {
  const shown = { messageId, role, content, screen, transcription: shownTranscription({ transcription, imageCount }) };

  return isWithheld(shown) || (isEmptyRow(shown) && !(shown.transcription?.notRead > 0)) ? null : shown;
};

/** Rows as the models get them. */
const readable = (rows) => rows.map(asShown).filter(Boolean);

/** The message a thread is about: the one it was started on, or the player's message when that is one of the bot's inline answers. */
const questionOf = (threadId) => DiscordReply.get(threadId)?.playerMessageId ?? threadId;

/** Who wrote a thread's post: `asker`, `member`, `user` or `bot`. */
const roleIn = ({ authorId, isBot }, askerId, userId) => {
  if (isBot) return 'bot';
  if (authorId === userId) return 'user';
  return authorId === askerId ? 'asker' : 'member';
};

/**
 * Whether the user is in a thread: they posted in it, or replied in the channel to a message that belongs to it.
 *
 * @param {string} threadId - A thread, or a channel message that may get one
 * @param {string|null} userId - The user's account id from the setting
 * @returns {boolean}
 */
const isThreadHeld = (threadId, userId) => DiscordHelpLog.threadSide(threadId, userId).some(({ authorId }) => authorId === userId);

/**
 * The conversation of a thread, as a message in it sees it: the question, then the newest posts before the
 * message. The bot post it replies to comes along when it is older than those.
 *
 * @param {Object} message
 * @param {string} message.id
 * @param {string|null} message.replyTo - The message it is a Discord reply to
 * @param {number} message.createdAt - Epoch milliseconds
 * @param {{ threadId: string, askerId: string|null }} thread
 * @param {string|null} userId - The user's account id from the setting
 * @returns {{ messageId: string, role: 'asker'|'member'|'user'|'bot', content: string, screen: string|null,
 *   transcription: { images: string[], notRead: number }|null }[]} What the check sees, oldest first, without
 *   withheld messages
 */
const threadConversation = ({ id, replyTo, createdAt }, { threadId, askerId }, userId) => {
  const sentAt = new Date(createdAt).toISOString();
  const rows = DiscordHelpLog.threadSide(threadId, userId)
    .map((row) => ({ ...row, role: roleIn(row, askerId, userId) }))
    // The bot or the user may have posted while this message waited its turn.
    .filter((row) => row.messageId !== id && (row.role === 'bot' || row.role === 'user' || row.createdAt < sentAt));
  const askedIn = questionOf(threadId);
  const posts = readable(rows.filter((row) => row.messageId !== askedIn));
  const newest = posts.slice(-THREAD_CONTEXT_MESSAGES);
  const quoted = posts.slice(0, -THREAD_CONTEXT_MESSAGES).filter((row) => row.role === 'bot' && row.messageId === replyTo);

  return [...readable(rows.filter((row) => row.messageId === askedIn)), ...quoted, ...newest.slice(quoted.length)];
};

/**
 * The conversation a player's channel message belongs to, when it belongs to no thread.
 *
 * @param {Object} message
 * @param {string} message.channelId
 * @param {string} message.authorId - The player
 * @param {string|null} message.replyTo - The message it is a Discord reply to
 * @param {number} message.createdAt - Epoch milliseconds
 * @param {string|null} userId - The user's account id from the setting
 * @returns {{ held: boolean, earlier: { messageId: string, role: 'asker'|'user'|'bot', content: string,
 *   screen: string|null, transcription: { images: string[], notRead: number }|null }[] }|null}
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

  const ownReply = replied?.playerId === authorId;
  // A reply to the bot's answer to another player brings that answer along.
  const quotedText = replied && !ownReply ? DiscordHelpLog.get(replied.messageId)?.content : null;
  const quoted = quotedText ? [{ messageId: replied.messageId, role: 'bot', content: quotedText, screen: null, transcription: null }] : [];
  const sentAt = new Date(createdAt).toISOString();
  const rows = DiscordHelpLog.playerSide({ channelId, playerId: authorId, userId, before: sentAt });
  const runs = runsOf(rows);
  const recent = currentRun(runs, createdAt);
  const run = ownReply ? runs.find((each) => each.some((row) => row.messageId === replied.messageId)) ?? [] : recent;
  // The user's later reply to a message of a run holds that run too, whatever its time.
  const userIn = userInOf(rows);

  if (!replied && !run.some((row) => row.role === 'bot' || userIn(row))) return null;

  return {
    held: run.some(userIn),
    earlier: [...quoted, ...readable(run.map(asAsker)).slice(quoted.length - CONTEXT_MESSAGES)]
  };
};

/**
 * The player's own channel messages right before a message that starts fresh: what an ignored player posted before
 * they called the bot (Q33).
 *
 * @param {Object} message - As `conversationOf` takes it
 * @param {string|null} userId - The user's account id from the setting
 * @returns {Object[]} Oldest first, in the shape of `earlier`, without withheld messages
 */
const messagesBefore = ({ channelId, authorId, createdAt }, userId) => {
  const rows = DiscordHelpLog.playerSide({ channelId, playerId: authorId, userId, before: new Date(createdAt).toISOString() });

  return readable(currentRun(runsOf(rows), createdAt).map(asAsker)).slice(-CONTEXT_MESSAGES);
};

/**
 * The channel's discussion before a channel message, for the check: the run of messages it continues, from every
 * member and the user, oldest first and cut short. Only text a check found clean, and the user's, is shown; nothing
 * is checked for it. The newest `CONTEXT_MESSAGES` are kept, and the run's first message the bot replied to keeps
 * its place.
 *
 * @param {Object} message
 * @param {string} message.id
 * @param {string} message.channelId
 * @param {string} message.authorId
 * @param {number} message.createdAt - Epoch milliseconds
 * @param {string|null} userId - The user's account id from the setting
 * @param {Set<string>} shown - Messages the check reads already, left out here
 * @returns {{ messageId: string, role: 'asker'|'member'|'user', content: string, replied: boolean, title: string|null }[]}
 */
const channelDiscussion = ({ id, channelId, authorId, createdAt }, userId, shown) => {
  const rows = DiscordHelpLog.channelBefore(channelId, new Date(createdAt).toISOString());
  const visible = currentRun(runsOf(rows), createdAt)
    .filter((row) => row.messageId !== id && !shown.has(row.messageId) && row.content.trim() !== ''
      && (row.authorId === userId || row.screen === 'clean'))
    .map(({ messageId, authorId: author, content, replied, title }) => ({
      messageId,
      role: author === userId ? 'user' : author === authorId ? 'asker' : 'member',
      content: shorten(content, DISCUSSION_CHARS),
      replied: replied === 1,
      title
    }));
  const newest = visible.slice(-CONTEXT_MESSAGES);
  const opening = visible.find((row) => row.replied);

  return opening && !newest.includes(opening) ? [opening, ...newest.slice(1)] : newest;
};

module.exports = {
  CONVERSATION_GAP_MS, asShown, channelDiscussion, conversationOf, isAfter, isPlayers, isScreenedClean, isThreadHeld, madeAt, messagesBefore, newestOf,
  questionOf, roleIn, runsOf, threadConversation
};
