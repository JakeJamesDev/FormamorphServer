const DiscordHelpLog = require('../models/DiscordHelpLog');
const DiscordReaction = require('../models/DiscordReaction');
const DiscordReply = require('../models/DiscordReply');
const DiscordSavedAnswer = require('../models/DiscordSavedAnswer');
const DiscordThread = require('../models/DiscordThread');
const { RATINGS, SOLVED_AFTER, SOLVED_EMOJI, postButtons } = require('./buttons');
const { questionOf } = require('./conversations');
const { isUnknownMessage } = require('./events');
const { NOT_YOURS_TO_SOLVE } = require('./persona');

/**
 * Solved threads (Q14, Q16, Q28 to Q30): the Mark solved button, the user's ✅, and the bot's own ✅, which it calls
 * its mark. The stored state leads, and Discord follows it.
 */

/** The buttons one of the bot's posts has now, from the stored rows. */
const buttonsOf = (messageId) => {
  const given = DiscordReply.get(messageId)?.rated ? DiscordReaction.on(messageId) : null;
  const countOf = (emoji) => given.filter((rating) => rating.emoji === emoji).length;

  return postButtons({
    ratings: given && { up: countOf(RATINGS.up), down: countOf(RATINGS.down) },
    solved: DiscordThread.withButtonOn(messageId)?.solved ?? null
  });
};

/**
 * @param {Object} deps
 * @param {Function} deps.settings - Returns the current `discord_bot` value
 * @param {Function} deps.inHelp - `(event, channelId)` → whether an event is in #help or a thread of it
 * @param {Function} deps.inTurn - `(key, run)` runs one key's work one at a time
 * @param {Function} deps.threadOf - `(event)` → the stored thread an event is in
 * @param {Function} deps.selfId - Returns the bot account's id
 * @param {{ onSolved: Function, onReopened: Function, onRejected: Function, onApproved: Function, writeOwed: Function }} deps.saved -
 *   What a solve, a reopening and a decision in the staff channel do to the saved answer
 * @param {Function} deps.log - Receives error lines
 */
const createSolvedThreads = ({ settings, inHelp, inTurn, threadOf, selfId, saved, log }) => {
  let fetchMark = null;

  /** How often a person marked each thread solved or the user decided on it, so a removal knows of a ruling after it. */
  const rulings = new Map();
  const rulingsOf = (threadId) => rulings.get(threadId) ?? 0;
  const countRuling = (threadId) => rulings.set(threadId, rulingsOf(threadId) + 1);

  /** A person marked a thread solved or reopened it, which the saved answer follows. */
  const decide = (threadId, solved, { byUser }) => {
    if (solved || byUser) countRuling(threadId);
    DiscordThread.setSolved(threadId, solved);
    if (solved) saved.onSolved(threadId, { byUser });
    else saved.onReopened(threadId, { byUser });
  };

  /**
   * Show a thread's state in Discord: Mark solved on its newest post from the bot, and the ✅. One at a time per
   * thread, and from the state as it is then, so quick presses end as the last one left it.
   *
   * @param {string} threadId
   * @param {Function} post - Performs the actions
   * @param {Object} [options]
   * @param {string|null} [options.shownOn] - The post whose buttons show the state already
   * @param {boolean} [options.byPerson] - Whether a person just said so. The ✅ of a solved thread is then set again where it
   *   stands: it can be gone with no news of it yet, and that news must not undo what they said
   */
  const show = (threadId, post, { shownOn = null, byPerson = false } = {}) => inTurn(`solved:${threadId}`, async () => {
    const thread = DiscordThread.get(threadId);
    if (!thread) return [];
    const { solved, archived, markId, markChannelId, buttonPostId } = thread;
    const isMarkFixed = archived && markChannelId === threadId;
    const actions = [];
    // Discord takes no edit and no reaction in an archived thread.
    if (buttonPostId !== null && buttonPostId !== shownOn && !archived) {
      actions.push({ type: 'editButtons', channelId: threadId, messageId: buttonPostId, components: buttonsOf(buttonPostId) });
    }
    if (solved && markId === null) {
      actions.push({
        type: 'mark', threadId, channelId: settings().channelId, messageId: questionOf(threadId),
        firstPostId: archived ? null : DiscordHelpLog.oldestIn(threadId)
      });
    }
    if (solved && markId !== null && byPerson && !isMarkFixed) {
      actions.push({ type: 'mark', threadId, channelId: markChannelId, messageId: markId, firstPostId: null });
    }
    if (!solved && markId !== null && !isMarkFixed) {
      actions.push({ type: 'unmark', threadId, channelId: markChannelId, messageId: markId });
    }
    await post(actions);

    return actions;
  });

  /** A press on Mark solved (Q16, Q29): the thread's state follows the button's words, for the asker and the user only. */
  const onPress = async ({ messageId, userId, action }, post) => {
    const config = settings();
    const thread = DiscordThread.withButtonOn(messageId) ?? DiscordThread.get(DiscordReply.get(messageId)?.channelId);
    const isAllowed = userId === thread?.askerId || userId === config.userId;
    let first = { type: 'updateButtons', components: null };
    if (thread && config.enabled && !isAllowed) first = { type: 'commandReply', content: NOT_YOURS_TO_SOLVE };
    if (!thread || !config.enabled || !isAllowed) {
      await post([first]);
      return [first];
    }
    decide(thread.threadId, SOLVED_AFTER[action], { byUser: userId === config.userId });
    first = { type: 'updateButtons', components: buttonsOf(messageId) };
    await post([first]);
    const actions = [first, ...(await show(thread.threadId, post, { shownOn: messageId, byPerson: true }))];
    await saved.writeOwed(thread.threadId, post);

    return actions;
  };

  /** The user's ✅ on a thread's question, or on any message that belongs to the thread, marks it solved (Q16). */
  const onUserCheck = async (event, post) => {
    const config = settings();
    if (!config.enabled || event.userId !== config.userId || !inHelp(event, config.channelId)) return [];
    const thread = event.parentId === null ? DiscordThread.get(DiscordThread.ofMessage(event.messageId)) : await threadOf(event);
    if (!thread) return [];
    decide(thread.threadId, true, { byUser: true });
    const actions = await show(thread.threadId, post, { byPerson: true });
    await saved.writeOwed(thread.threadId, post);

    return actions;
  };

  /** Whether the bot's ✅ is on a message now. When Discord does not say, the event that told of its removal counts. */
  const isMarked = async (message) => {
    if (!fetchMark) return false;
    try {
      return await fetchMark(message);
    } catch (error) {
      log(`Discord bot: could not read a message's reactions (${error.message}).`);
      return false;
    }
  };

  /**
   * The bot's ✅ left a message. Unless the bot took it off, someone said the thread is not solved (Q9). Discord does
   * not say who did, and can tell of the bot's own removal late. By then the thread has no mark, or a new one that stands.
   */
  const onMarkGone = async ({ channelId, messageId }, post) => {
    const actions = [];
    for (const { threadId } of DiscordThread.markedOn(messageId)) {
      const rulingsBefore = rulingsOf(threadId);
      const isGone = await inTurn(`solved:${threadId}`, async () => {
        const stands = () => DiscordThread.get(threadId)?.markId === messageId;
        if (!stands() || await isMarked({ channelId, messageId }) || !stands()) return false;
        DiscordThread.setMark(threadId, null);
        // A later press or ✅ from the user is the last word. Only the user may take her ✅ off.
        if (rulingsOf(threadId) === rulingsBefore) decide(threadId, false, { byUser: true });
        return true;
      });
      if (isGone) actions.push(...await show(threadId, post));
    }

    return actions;
  };

  /**
   * Take the user's ✅ or ❌ on a saved answer (Q20). A ❌ reopens its thread, and only the ✅ that undoes it marks the
   * thread solved again. The answer can outlive its thread's row, and then nothing says where the bot's ✅ stands.
   *
   * @param {string} threadId
   * @param {boolean} isApproval
   * @returns {Function} `(post)` shows the thread's new state in Discord, and resolves to the actions
   */
  const takeStaffDecision = (threadId, isApproval) => {
    const thread = DiscordThread.get(threadId);
    const before = DiscordSavedAnswer.get(threadId);
    const wasReopened = before.state === 'rejected' && before.reopenedThread;
    // A row younger than the answer was made again.
    const isMarkUnknown = !thread || (thread.markId === null && thread.createdAt > before.createdAt);
    countRuling(threadId);
    if (isApproval) {
      saved.onApproved(threadId);
      if (wasReopened) DiscordThread.setSolved(threadId, true);
    } else {
      DiscordThread.setSolved(threadId, false);
      saved.onRejected(threadId, { reopensThread: wasReopened || thread?.solved === true || (isMarkUnknown && before.state === 'in_use') });
    }

    return async (post) => {
      const shown = thread ? await show(threadId, post, { byPerson: true }) : [];
      const place = { threadId, channelId: settings().channelId, messageId: questionOf(threadId) };
      const actions = [
        ...(!isApproval && isMarkUnknown ? [{ type: 'unmark', ...place }] : []),
        ...(isApproval && wasReopened && !thread ? [{ type: 'mark', ...place, firstPostId: null }] : [])
      ];
      if (actions.length > 0) await post(actions);

      return [...shown, ...actions];
    };
  };

  return {
    takeStaffDecision,

    rulingsOf,

    /** `readMark` is `({ channelId, messageId })` → whether the bot's ✅ is on the message now. */
    connected: (readMark) => {
      fetchMark = readMark;
    },

    onPress,

    /** Show what a judgment said: the thread's state, its button and the ✅. */
    judged: async (threadId, solved, post) => {
      DiscordThread.setSolved(threadId, solved);
      await show(threadId, post);
    },

    onReaction: (event, post) => {
      const isClear = event.type === 'reactionClear';
      if (event.emoji !== SOLVED_EMOJI && !(isClear && event.emoji === null)) return [];
      if (isClear || (!event.added && event.userId === selfId())) return onMarkGone(event, post);

      return event.added ? onUserCheck(event, post) : [];
    },

    /**
     * Catch-up read the message of a solved thread's ✅ without it, so the user took it off. Only a ruling after that
     * read, which counted `rulings`, stands against it: the asker or a judgment can have reopened the thread since.
     */
    onUnmarked: async ({ threadId, channelId, messageId, rulings: rulingsBefore }, post) => {
      await inTurn(`solved:${threadId}`, async () => {
        const isThere = await isMarked({ channelId, messageId });
        const thread = DiscordThread.get(threadId);
        if (!thread) return;
        if (!isThere && thread.markId === messageId) DiscordThread.setMark(threadId, null);
        if (rulingsOf(threadId) === rulingsBefore) decide(threadId, false, { byUser: true });
      });

      return show(threadId, post);
    },

    /** Deleted messages took their ✅ along, so a solved thread gets one in the next place. */
    onDelete: async (messageIds, post) => {
      const actions = [];
      for (const { threadId } of messageIds.flatMap((id) => DiscordThread.markedOn(id))) {
        DiscordThread.setMark(threadId, null);
        actions.push(...await show(threadId, post));
      }

      return actions;
    }
  };
};

/** Set a post's buttons. The state is stored, so a failed edit is only logged. */
const editButtons = async ({ channelId, messageId, components }, port, log) => {
  try {
    await port.editButtons({ channelId, messageId, components });
  } catch (error) {
    log(`Discord bot: could not edit a post's buttons (${error.message}).`);
  }
};

/**
 * Give Mark solved to the bot's newest post in a thread, and take it from the one before (Q28).
 *
 * @param {Object} posted
 * @param {string} posted.threadId
 * @param {string} posted.messageId - The new post
 * @param {boolean} posted.solved - The state its button shows
 */
const moveSolvedButton = async ({ threadId, messageId, solved }, port, log) => {
  const thread = DiscordThread.get(threadId);
  if (!thread) return;
  DiscordThread.setButtonPost(threadId, messageId);
  if (thread.buttonPostId !== null) {
    await editButtons({ channelId: threadId, messageId: thread.buttonPostId, components: buttonsOf(thread.buttonPostId) }, port, log);
  }
  // A press while the post was on its way changed the old one only.
  if (thread.solved !== solved) await editButtons({ channelId: threadId, messageId, components: buttonsOf(messageId) }, port, log);
};

/** Put the bot's ✅ on a solved thread's question, or on the thread's first post when #help has no such message (Q14). */
const placeMark = async ({ threadId, channelId, messageId, firstPostId }, port, log) => {
  const places = [{ channelId, messageId }, ...(firstPostId ? [{ channelId: threadId, messageId: firstPostId }] : [])];
  for (const place of places) {
    try {
      await port.react({ ...place, emoji: SOLVED_EMOJI });
      DiscordThread.setMark(threadId, place);
      return;
    } catch (error) {
      if (isUnknownMessage(error)) continue;
      log(`Discord bot: could not mark a question solved (${error.message}).`);
      return;
    }
  }
};

/** Remove a thread's ✅. After a failed removal it stays until the thread is solved and reopened again. */
const removeMark = async ({ threadId, channelId, messageId }, port, log) => {
  // A thread on the question and one on the inline answer to it share the ✅.
  const isShared = DiscordThread.markedOn(messageId).some((thread) => thread.threadId !== threadId && thread.solved);
  try {
    if (!isShared) await port.unreact({ channelId, messageId, emoji: SOLVED_EMOJI });
  } catch (error) {
    // One on a deleted message is gone.
    if (!isUnknownMessage(error)) log(`Discord bot: could not remove the ✅ from a question (${error.message}).`);
  }
  DiscordThread.setMark(threadId, null);
};

module.exports = { buttonsOf, createSolvedThreads, editButtons, moveSolvedButton, placeMark, removeMark };
