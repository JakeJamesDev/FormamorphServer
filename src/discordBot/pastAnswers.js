const DiscordHelpLog = require('../models/DiscordHelpLog');
const DiscordLimit = require('../models/DiscordLimit');
const DiscordPair = require('../models/DiscordPair');
const DiscordReaction = require('../models/DiscordReaction');
const DiscordReply = require('../models/DiscordReply');
const DiscordSavedAnswer = require('../models/DiscordSavedAnswer');
const DiscordThread = require('../models/DiscordThread');
const { RATINGS } = require('./buttons');
const { CONVERSATION_GAP_MS, runsOf } = require('./conversations');
const { VECTOR_FLOOR, dot } = require('./guideSearch');
const { isEmptyRow, withTranscription } = require('./images');
const { pastAnswerBlock } = require('./persona');

/**
 * Past answers (Q29, Q43): a player message and the user's reply to it, or the bot's answer to it with a 👍
 * from that player or the user. A thread makes no such pair: its saved answer joins the same search once it is in
 * use. Found by vector, below the guide.
 */

/** How many past answers a search returns: the answer request's and each tool search. */
const PAST_HITS = 3;
/** The most characters of past answers the tool returns over one answer. */
const PAST_TOOL_BUDGET = 12000;

const SEARCH_PAST_ANSWERS = 'search_past_answers';

const SEARCH_PAST_ANSWERS_TOOL = Object.freeze({
  name: SEARCH_PAST_ANSWERS,
  description: 'Searches past answers from #help: earlier questions and the answers they got. The guide wins when they disagree.',
  input_schema: {
    type: 'object',
    properties: { search: { type: 'string', description: 'The question, in a few words.' } },
    required: ['search'],
    additionalProperties: false
  }
});

const mentionedIds = (content) => [...new Set([...content.matchAll(/<@!?(\d{17,20})>/g)].map(([, id]) => id))];

/** The saved answers in use, in the shape of a pair from `DiscordPair.all`. */
const savedInUse = () => DiscordSavedAnswer.inUse().map((saved) => ({
  ...saved, id: `thread-${saved.id}`, kind: 'saved', questionTranscription: null, answerTranscription: null, screened: true
}));

/**
 * @param {Object} options
 * @param {{ model: string|null, embed: Function }} options.embedder - The query embedder
 * @returns {Object}
 */
const createPastAnswers = ({ embedder }) => {
  /** A message's text for embedding: typed text with its image readings; empty when it holds nothing. */
  const textOf = (row) => (row && !isEmptyRow(row) ? withTranscription(row.content, row.transcription) : '');

  const vectors = async (question, answer) => {
    const [questionVector, answerVector] = [question ? await embedder.embed(question) : null, answer ? await embedder.embed(answer) : null];

    return { vectorModel: answerVector ? embedder.model : null, questionVector, answerVector };
  };

  /** A player message may be a question: not the user's, not the bot's, and not found explicit (Q16). */
  const isQuestion = (row, userId, selfId) => Boolean(row) && row.authorId !== userId && row.authorId !== selfId
    && !DiscordReply.get(row.messageId) && row.screen !== 'explicit';

  /** The newest player message of a conversation that no user message answers yet. */
  const openQuestion = (message, playerId, userId, anchorId) => {
    const rows = DiscordHelpLog.playerSide({ channelId: message.channelId, playerId, userId, before: message.createdAt });
    const runs = runsOf(rows);
    const latest = runs[runs.length - 1];
    const run = anchorId
      ? runs.find((each) => each.some((row) => row.messageId === anchorId))
      : latest && Date.parse(message.createdAt) - Date.parse(latest[latest.length - 1].createdAt) <= CONVERSATION_GAP_MS ? latest : null;
    if (!run) return null;
    const at = run.findLastIndex((row) => row.role === 'player');
    if (at < 0 || run.slice(at + 1).some((row) => row.role === 'user')) return null;

    return run[at];
  };

  // A user message answers one question; the table refuses a second pair on it.
  // Each side's images are read first (Q10, Q11), so the vectors embed the readings.
  const addUserPair = async (question, answer, beforePair) => {
    await beforePair(question.messageId, answer.messageId);
    const [asked, answered] = [DiscordHelpLog.get(question.messageId), DiscordHelpLog.get(answer.messageId)];
    const embedded = await vectors(textOf(asked), textOf(answered));
    if (!DiscordHelpLog.get(answer.messageId)) return;
    // A question deleted meanwhile leaves the answer alone (HB-Q38).
    const isAsked = DiscordHelpLog.get(question.messageId) !== undefined;
    DiscordPair.add({
      kind: 'user', questionId: isAsked ? question.messageId : null, answerId: answer.messageId, createdAt: answer.createdAt,
      ...embedded, questionVector: isAsked ? embedded.questionVector : null
    });
  };

  return {
    /**
     * @param {string} question
     * @param {string} answer
     * @returns {Promise<{ vectorModel: string|null, questionVector: Float32Array|null, answerVector: Float32Array|null }>}
     */
    vectors,

    /**
     * Pair the user's message with the player message it answers: the one it replies to, or the newest open
     * question of the conversation it replies into or mentions.
     *
     * @param {string} messageId - The user's logged message
     * @param {Object} options
     * @param {string} options.userId
     * @param {string|null} options.selfId
     * @param {Function} [options.beforePair] - `(questionId, answerId)` reads each side's images before the pair is stored
     */
    pairUser: async (messageId, { userId, selfId, beforePair = async () => {} }) => {
      const answer = DiscordHelpLog.get(messageId);
      if (!answer || answer.authorId !== userId) return;
      const target = answer.replyTo ? DiscordHelpLog.get(answer.replyTo) : undefined;
      if (target?.channelId === answer.channelId && isQuestion(target, userId, selfId)) {
        await addUserPair(target, answer, beforePair);
        return;
      }

      const replied = answer.replyTo ? DiscordReply.get(answer.replyTo) : undefined;
      const anchors = new Map(replied?.channelId === answer.channelId ? [[replied.playerId, replied.messageId]] : []);
      for (const playerId of mentionedIds(answer.content)) if (!anchors.has(playerId)) anchors.set(playerId, null);
      for (const [playerId, anchorId] of anchors) {
        if (playerId === userId || playerId === selfId) continue;
        const question = openQuestion(answer, playerId, userId, anchorId);
        if (question && isQuestion(DiscordHelpLog.get(question.messageId), userId, selfId)) {
          await addUserPair(DiscordHelpLog.get(question.messageId), answer, beforePair);
        }
      }
    },

    /**
     * Make a bot answer a pair while a 👍 from its player or the user stands on one of its posts, and undo it
     * when none does. Only an answer qualifies, not a fixed reply or a handoff, and none whose question has a thread.
     *
     * @param {string} postId - A bot post whose rating changed
     * @param {string} userId
     */
    refreshBotPair: async (postId, userId) => {
      const post = DiscordReply.get(postId);
      if (!post) return;
      const parts = DiscordReply.partsOf(post.playerMessageId);
      const liked = parts.some(({ messageId }) => DiscordReaction.on(messageId)
        .some((reaction) => reaction.emoji === RATINGS.up && (reaction.userId === post.playerId || reaction.userId === userId)));
      const question = DiscordHelpLog.get(post.playerMessageId);
      if (!liked || !question || DiscordLimit.replyKind(post.playerMessageId) !== 'answer') {
        DiscordPair.removeBot(post.playerMessageId);
        return;
      }
      if (DiscordPair.hasBot(post.playerMessageId)) return;
      if (DiscordThread.get(post.channelId) || DiscordThread.ofMessage(post.playerMessageId) !== null) return;
      const answer = parts.map(({ messageId }) => DiscordHelpLog.get(messageId)?.content ?? '').filter(Boolean).join('\n\n');
      if (!answer) return;
      const embedded = await vectors(textOf(question), answer);
      // Deleted during the embed.
      if ([question, ...parts].some(({ messageId }) => !DiscordHelpLog.get(messageId))) return;
      DiscordPair.add({
        kind: 'bot', questionId: question.messageId, answerId: parts[0].messageId, createdAt: parts[0].createdAt, ...embedded
      });
    },

    /**
     * Embed a user pair again after an edit to one of its messages, or a later read of its images.
     *
     * @param {string} messageId
     */
    reembed: async (messageId) => {
      for (const pair of DiscordPair.holding(messageId).filter(({ kind }) => kind === 'user')) {
        const answer = textOf(DiscordHelpLog.get(pair.answerId));
        if (!answer) continue;
        const question = pair.questionId ? textOf(DiscordHelpLog.get(pair.questionId)) : '';
        DiscordPair.setVectors(pair.id, await vectors(question, answer));
      }
    },

    /**
     * Embed every pair and saved answer stored while the query model was down, or under another model.
     *
     * @returns {Promise<number>} How many it embedded
     */
    reembedStale: async () => {
      let done = 0;
      for (const pair of DiscordPair.all().filter(({ vectorModel }) => vectorModel !== embedder.model)) {
        const fresh = await vectors(
          pair.question === null ? '' : withTranscription(pair.question, pair.questionTranscription),
          withTranscription(pair.answer, pair.answerTranscription)
        );
        if (!fresh.vectorModel) continue;
        DiscordPair.setVectors(pair.id, fresh);
        done += 1;
      }
      for (const saved of DiscordSavedAnswer.notEmbedded(embedder.model)) {
        const fresh = await vectors(saved.question, saved.answer);
        if (!fresh.vectorModel) continue;
        DiscordSavedAnswer.setVectors(saved, fresh);
        done += 1;
      }

      return done;
    },

    /**
     * The pairs and the saved answers in use nearest a query vector, best first. Each matches by its question or its
     * answer. A pair whose question waits for its check is left out.
     *
     * @param {Float32Array|null} vector
     * @param {Object} [options]
     * @param {number} [options.limit]
     * @param {Set<number|string>|Map<number|string, Object>} [options.skip] - Ids to leave out
     * @returns {Object[]} In the shape of `DiscordPair.all`; a saved one has `kind` `saved` and its `threadId`
     */
    search: (vector, { limit = PAST_HITS, skip = new Set() } = {}) => {
      if (!vector) return [];
      const score = (other) => (other?.length === vector.length ? dot(vector, other) : -1);

      return [...DiscordPair.all(), ...savedInUse()]
        .filter((pair) => pair.screened && pair.vectorModel === embedder.model && !skip.has(pair.id))
        .map((pair) => ({ pair, score: Math.max(score(pair.questionVector), score(pair.answerVector)) }))
        .filter(({ score: each }) => each >= VECTOR_FLOOR)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map(({ pair }) => pair);
    }
  };
};

/**
 * The past-answer tool for one answer. It never returns a past answer twice.
 *
 * @param {Object} options
 * @param {ReturnType<typeof createPastAnswers>} options.past
 * @param {Function} options.embed - Returns a query vector, or null
 * @param {Object[]} [options.held] - Past answers the request already holds
 * @returns {{ run: Function, used: Function }}
 */
const createPastTool = ({ past, embed, held = [] }) => {
  const sent = new Map(held.map((pair) => [pair.id, pair]));
  let size = 0;

  return {
    /**
     * The past answers the model says it used, without an id it was not given.
     *
     * @param {*} ids - From its output
     * @returns {{ answerIds: string[], threadIds: string[] }} The answer message of each pair, and the thread of each saved answer
     */
    used: (ids) => {
      const named = new Set((Array.isArray(ids) ? ids : []).map(String));

      const used = [...sent.values()].filter((pair) => named.has(String(pair.id)));

      return {
        answerIds: used.filter(({ kind }) => kind !== 'saved').map(({ answerId }) => answerId),
        threadIds: used.filter(({ kind }) => kind === 'saved').map(({ threadId }) => threadId)
      };
    },

    run: async (name, input) => {
      if (name !== SEARCH_PAST_ANSWERS) return { content: `No tool is named ${JSON.stringify(String(name))}.`, isError: true };
      const words = typeof input?.search === 'string' ? input.search.trim() : '';
      if (!words) return { content: 'Pass `search` with words.', isError: true };
      const blocks = [];
      for (const pair of past.search(await embed(words), { skip: sent })) {
        const block = pastAnswerBlock(pair);
        if (size + block.length > PAST_TOOL_BUDGET) break;
        sent.set(pair.id, pair);
        size += block.length;
        blocks.push(block);
      }

      return { content: blocks.length > 0 ? blocks.join('\n\n') : `No new past answer matches ${JSON.stringify(words)}.`, isError: false };
    }
  };
};

module.exports = {
  PAST_HITS, SEARCH_PAST_ANSWERS, SEARCH_PAST_ANSWERS_TOOL, createPastAnswers, createPastTool
};
