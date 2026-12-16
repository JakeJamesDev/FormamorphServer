const DiscordHelpLog = require('../models/DiscordHelpLog');
const DiscordIgnoredPlayer = require('../models/DiscordIgnoredPlayer');
const DiscordReaction = require('../models/DiscordReaction');
const DiscordReply = require('../models/DiscordReply');
const DiscordThread = require('../models/DiscordThread');
const { RATINGS } = require('./buttons');
const { channelDiscussion, conversationOf, messagesBefore, threadConversation } = require('./conversations');
const { isTooShort } = require('./text');

const stayOut = (reason) => ({ reason });

/** The Held thread test: the user posted in the thread, or replied in the channel to a message that belongs to it. */
const isThreadHeld = (threadId, userId) => DiscordHelpLog.threadSide(threadId, userId).some(({ authorId }) => authorId === userId);

/**
 * Bot admission: may the bot answer this message, and on what terms? It makes no model call and writes nothing.
 *
 * @param {Object} deps
 * @param {Function} deps.settings - Returns the current `discord_bot` value
 * @param {Function} deps.self - Returns `{ id, mentions }`: the bot's account id, and the strings that mention it
 * @param {Function} deps.waitingMessages - Returns the message events that still wait for their turn
 */
const createBotAdmission = ({ settings, self, waitingMessages }) => {
  /** Whether a message calls the bot: a mention of it, or a reply to one of its posts (Q2, Q3). */
  // /forget-me and retention delete the rows of posts that still stand in Discord.
  const isCall = ({ content, replyTo, replyToAuthorId }) => {
    const { id, mentions } = self();

    return mentions.some((mention) => content.includes(mention))
      || (Boolean(replyToAuthorId) && replyToAuthorId === id) || Boolean(replyTo && DiscordReply.get(replyTo));
  };

  /** The short-message bar (Q2): a call passes it, and an uncalled short text does not. */
  const passesBar = (text, called) => called || !isTooShort(text);

  /** Whether a message gets no reply because its author is ignored. A call still gets one (Q33). */
  const isIgnored = (event) => DiscordIgnoredPlayer.has(event.authorId) && !isCall(event);

  /** Whether a channel message got to its thread by a reply to an older message, which Discord tells nobody there of (Q5). */
  const repliesIntoOlder = (event, threadId) => event.parentId === null && threadId !== null
    && DiscordThread.openAt(event.authorId, event.id) !== threadId;

  /** The player's waiting channel messages that would join the thread this one opens. */
  const joiningNext = ({ authorId }) => waitingMessages()
    .filter((each) => each.authorId === authorId && each.parentId === null && !DiscordThread.ofMessage(each.replyTo))
    .map(({ id }) => id);

  /** The second ask, after the models: does the routed reply still go? An erased bot post does not undo `called`. */
  const askAfter = (event, threadId, called, userId) => (kind, joinIds) => {
    if (!DiscordHelpLog.get(event.id)) return stayOut('deleted');
    if (!called) {
      const held = threadId === null ? [event.id, ...joinIds, ...joiningNext(event)] : [threadId];
      if (held.some((id) => isThreadHeld(id, userId))) return stayOut('held');
      // The thread had its one hand-off (Q21).
      if (kind !== 'answer' && threadId !== null && DiscordThread.get(threadId)?.handedOff === true) return stayOut('handed_off');
    }
    if (isIgnored(event)) return stayOut('ignored');

    return null;
  };

  /**
   * The first ask, before the models.
   *
   * @param {Object} event - A message event
   * @param {string|null} threadId - The thread it is in or belongs to
   * @returns {{ reason: string }|{ role: 'asker'|'member'|'user', called: boolean, earlier: Object[],
   *   discussion: Object[], pingPlayer: boolean, toScreen: Object[], after: Function }} A stay-out reason, or the terms
   *   to answer on. `called` is a call by a message with a thread; `toScreen` is what an ignored player posted before
   *   the call; `after(kind, joinIds)` is the second ask, which returns a stay-out reason or null to go
   */
  const ask = (event, threadId) => {
    const { userId } = settings();
    if (!DiscordHelpLog.get(event.id)) return stayOut('deleted');
    const thread = threadId === null ? undefined : DiscordThread.get(threadId);
    if (event.parentId !== null && !thread) return stayOut('no_thread');
    if (isIgnored(event)) return stayOut('ignored');
    const called = Boolean(thread) && isCall(event);
    // A readable image passes the bar too (Q2).
    if (!passesBar(event.content, called) && !(event.images?.length > 0)) return stayOut('too_short');
    if (thread && !called && event.authorId !== thread.askerId) return stayOut('not_asker');
    // The user's channel reply to the message counts before a thread exists.
    if (!called && isThreadHeld(thread?.threadId ?? event.id, userId)) return stayOut('held');
    const conversation = thread ? null : conversationOf(event, userId);
    // A reply to the user is talking to the user, and a run the user is in is the user's.
    if (conversation?.repliesToUser || conversation?.userInRun) return stayOut('held');

    const earlier = thread ? threadConversation(event, thread, userId) : conversation?.earlier ?? [];
    const toScreen = threadId === null && earlier.length === 0 && DiscordIgnoredPlayer.has(event.authorId)
      ? messagesBefore(event, userId)
      : [];
    const discussion = thread || isCall(event)
      ? []
      : channelDiscussion(event, userId, new Set(earlier.map(({ messageId }) => messageId)));
    const threadRole = thread && event.authorId !== thread.askerId ? 'member' : 'asker';
    const role = event.authorId === userId ? 'user' : threadRole;
    // The user needs no ping.
    const pingPlayer = role !== 'user' && repliesIntoOlder(event, threadId);

    return { role, called, earlier, discussion, pingPlayer, toScreen, after: askAfter(event, threadId, called, userId) };
  };

  /**
   * The 👎 ask: may a rating call the user?
   *
   * @param {{ messageId: string, userId: string }} rating - The 👎 on a post of the bot's
   * @param {string} threadId - The thread of the answer
   * @returns {{ reason: string }|null} A stay-out reason, or null to go
   */
  const askThumbsDown = ({ messageId, userId }, threadId) => {
    const thread = DiscordThread.get(threadId);
    if (!thread) return stayOut('no_thread');
    if (thread.askerId !== userId) return stayOut('not_asker');
    if (thread.handedOff) return stayOut('handed_off');
    if (isThreadHeld(threadId, settings().userId)) return stayOut('held');
    // Taken back while it waited.
    if (!DiscordReaction.has({ messageId, userId, emoji: RATINGS.down })) return stayOut('rating_gone');

    return null;
  };

  return { ask, askThumbsDown, isCall, passesBar };
};

module.exports = { createBotAdmission };
