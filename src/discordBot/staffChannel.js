const { createHash } = require('crypto');
const DiscordHelpLog = require('../models/DiscordHelpLog');
const DiscordReaction = require('../models/DiscordReaction');
const DiscordSavedAnswer = require('../models/DiscordSavedAnswer');
const DiscordStaffPost = require('../models/DiscordStaffPost');
const { RATINGS, STAFF_DECISIONS, staffButtons } = require('./buttons');
const { isAfter, storedLeftOutPosts } = require('./conversations');
const { isUnknownChannel, isUnknownMessage } = require('./events');
const { STAFF_NOTES, STAFF_STATES } = require('./persona');
const { DISCORD_MESSAGE_LIMIT, shorten } = require('./text');

/**
 * The staff channel (Q12, Q15, Q20, Q23): one post per saved answer, where the user approves or rejects it.
 *
 * The stored answer leads, and its post follows. A post is sent, edited or deleted whenever what it shows differs from
 * what is stored, so one that failed is tried again by the next hourly run.
 *
 * An answer whose text an edit took back loses it here too (Q18), also while no channel is set or the bot is disabled.
 * Then the post stays without a text until a channel is set.
 */

/** How far a long question is cut to make room for the answer. */
const SHORT_QUESTION_CHARS = 200;

/** The user's decision on a saved answer as a button action, or null. */
const decisionOn = ({ state, decided }) => {
  if (!decided) return null;
  return state === 'rejected' ? 'reject' : 'approve';
};

/** The channel of the staff posts, or null. A stored setting can lack the field. */
const channelOf = ({ staffChannelId }) => staffChannelId ?? null;

/** Whether a player posted in the thread since the user's decision. */
const hasPlayerPostSince = ({ threadId, decided, decidedPostId }, userId) => decided
  && DiscordHelpLog.threadSide(threadId, userId)
    .some(({ messageId, authorId, isBot }) => !isBot && authorId !== userId && isAfter(messageId, decidedPostId));

/** The lines that say why a draft's thread holds posts of the user that no summary reads. */
const leftOutLines = (saved, { userId, named }) => {
  if (saved.rewriting || saved.state !== 'draft') return [];
  const reasons = new Set(storedLeftOutPosts(saved.threadId, { userId, named, saved }).map(({ reason }) => reason));

  return [
    ...(reasons.has('explicit') ? [STAFF_NOTES.leftOutExplicit] : []),
    ...(reasons.has('images') ? [STAFF_NOTES.leftOutImages] : [])
  ];
};

/** A saved answer's post, within Discord's limit for one message. */
const contentOf = (saved, { guildId, userId, named }) => {
  const countOf = (emoji) => DiscordReaction.countOnAnswersUsing({ threadId: saved.threadId, emoji });
  const [up, down] = [countOf(RATINGS.up), countOf(RATINGS.down)];
  const state = decisionOn(saved) === 'approve' ? STAFF_STATES.approved : STAFF_STATES[saved.state];
  const head = [
    saved.rewriting ? STAFF_STATES.rewriting : state,
    ...leftOutLines(saved, { userId, named }),
    ...(hasPlayerPostSince(saved, userId) ? [STAFF_NOTES.newPosts] : []),
    ...(guildId ? [`🧵 https://discord.com/channels/${guildId}/${saved.threadId}`] : [])
  ].join('\n');
  const ratings = up + down > 0 ? `\n\nAnswers that used it: ${RATINGS.up} ${up} · ${RATINGS.down} ${down}` : '';
  if (saved.rewriting) return `${head}${ratings}`;
  const bodyOf = (question, answer) => `${head}\n\n**Question**\n${question}\n\n**Answer**\n${answer}${ratings}`;

  const room = DISCORD_MESSAGE_LIMIT - bodyOf('', '').length;
  const question = shorten(saved.question, Math.max(SHORT_QUESTION_CHARS, room - saved.answer.length));

  return bodyOf(question, shorten(saved.answer, room - question.length));
};

/**
 * @param {Object} deps
 * @param {Function} deps.settings - Returns the current `discord_bot` value
 * @param {Function} deps.inTurn - `(key, run)` runs one key's work one at a time
 * @param {Function} deps.named - `(text)` → the text with the bot's mention as its name
 * @param {Function} deps.guildId - Returns the Discord server's id, or null while it is not known
 * @param {{ takeStaffDecision: Function }} deps.solvedThreads - Takes a decision to the saved answer and its thread
 */
const createStaffChannel = ({ settings, inTurn, guildId, named, solvedThreads }) => {
  const touched = new Set();

  /** Bring the post of one thread's saved answer in line with what is stored now. */
  const sync = (threadId, post) => inTurn(`staff:${threadId}`, async () => {
    const config = settings();
    const { enabled, userId } = config;
    const channelId = channelOf(config);
    const saved = DiscordSavedAnswer.get(threadId);
    const posts = DiscordStaffPost.ofThread(threadId);
    const mayPost = enabled && channelId !== null;
    const actions = [];
    const server = guildId();
    const current = posts.find((each) => each.channelId === channelId);
    const isPosting = mayPost && server !== null;
    const places = isPosting ? [current ?? { channelId, messageId: null, shown: null, mustClear: 0 }] : posts.filter(({ mustClear }) => mustClear);
    for (const place of saved ? places : []) {
      const content = contentOf(isPosting ? saved : { ...saved, rewriting: true }, { guildId: server, userId, named });
      const components = staffButtons(decisionOn(saved));
      const shown = createHash('sha256').update(JSON.stringify([content, components, saved.updatedAt])).digest('hex');
      if (place.shown !== shown || place.mustClear) {
        actions.push({
          type: 'staffPost', threadId, channelId: place.channelId, messageId: place.messageId, content, components, shown,
          writtenAt: saved.updatedAt, isCleared: place.mustClear === 1, isEditOnly: !isPosting
        });
      }
    }
    for (const each of posts) {
      if (!saved || (mayPost && each.channelId !== channelId)) {
        actions.push({ type: 'deleteStaffPost', channelId: each.channelId, messageId: each.messageId });
      }
    }
    if (actions.length > 0) await post(actions);
  });

  return {
    /** A saved answer, or what its post shows of it, may have changed: the next `flush` looks. */
    touch: (threadId) => touched.add(threadId),

    /** Bring the posts of the touched answers in line. */
    flush: async (post) => {
      const threadIds = [...touched];
      touched.clear();
      for (const threadId of threadIds) await sync(threadId, post);
    },

    /** The hourly run: every answer, and the posts whose answer is gone. */
    syncAll: async (post) => {
      touched.clear();
      for (const threadId of DiscordStaffPost.threadIds()) await sync(threadId, post);
    },

    /** A press on ✅ or ❌ (Q20). Only the user's counts. */
    onPress: async ({ messageId, userId, action }, post) => {
      const config = settings();
      const staffPost = DiscordStaffPost.get(messageId);
      const saved = staffPost && DiscordSavedAnswer.get(staffPost.threadId);
      const answerWith = async (first) => {
        await post([first]);
        return [first];
      };
      if (!saved || !config.enabled || channelOf(config) === null) return answerWith({ type: 'updateButtons', components: null });
      if (userId !== config.userId) return answerWith({ type: 'commandReply', content: STAFF_NOTES.notYours });

      const { threadId } = saved;
      DiscordStaffPost.setOutdated(messageId);
      touched.add(threadId);
      const isApproval = STAFF_DECISIONS[action];
      if (isApproval && saved.rewriting) return answerWith({ type: 'commandReply', content: STAFF_NOTES.rewriting });
      // The user read another text than the one this would approve.
      if (isApproval && staffPost.writtenAt !== saved.updatedAt) return answerWith({ type: 'commandReply', content: STAFF_NOTES.changed });
      const show = solvedThreads.takeStaffDecision(threadId, isApproval);
      const actions = await answerWith({ type: 'updateButtons', components: staffButtons(action) });

      return [...actions, ...(await show(post))];
    }
  };
};

/** Send or edit a saved answer's post. One that fails keeps the row it had, so the next sync tries again. */
const placeStaffPost = async ({ threadId, channelId, messageId, content, components, shown, writtenAt, isCleared, isEditOnly }, port, log) => {
  const body = { channelId, content, components, allowedMentions: { parse: [], users: [], repliedUser: false } };
  const save = (id) => DiscordStaffPost.save({ messageId: id, threadId, channelId, shown, writtenAt, isCleared });
  try {
    if (messageId !== null) {
      try {
        await port.edit({ ...body, messageId });
        save(messageId);
        return;
      } catch (error) {
        if (!isUnknownMessage(error)) throw error;
        // Deleted by hand.
        DiscordStaffPost.remove(messageId);
        if (isEditOnly) return;
      }
    }
    save(await port.send(body));
  } catch (error) {
    log(`Discord bot: could not update a staff post (${error.message}).`);
  }
};

/** Delete a staff post. One that fails keeps its row, so the next sync tries again. */
const deleteStaffPost = async ({ channelId, messageId }, port, log) => {
  try {
    await port.remove({ channelId, messageId });
  } catch (error) {
    if (!isUnknownMessage(error) && !isUnknownChannel(error)) {
      log(`Discord bot: could not delete a staff post (${error.message}).`);
      return;
    }
  }
  DiscordStaffPost.remove(messageId);
};

module.exports = { createStaffChannel, deleteStaffPost, placeStaffPost };
