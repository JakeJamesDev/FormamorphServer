const DiscordBotData = require('../models/DiscordBotData');
const DiscordHelpLog = require('../models/DiscordHelpLog');
const DiscordLimit = require('../models/DiscordLimit');
const DiscordPair = require('../models/DiscordPair');
const DiscordReaction = require('../models/DiscordReaction');
const DiscordReply = require('../models/DiscordReply');
const DiscordSavedAnswer = require('../models/DiscordSavedAnswer');
const DiscordThread = require('../models/DiscordThread');
const { RATINGS } = require('./buttons');
const { CONVERSATION_GAP_MS, runsOf } = require('./conversations');
const { dot } = require('./guideSearch');
const { isEmptyRow, withTranscription } = require('./images');
const { pastAnswerBlock } = require('./persona');
const { isMarkedExplicit, mayRead } = require('./postScreening');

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
  ...saved, id: `thread-${saved.id}`, kind: 'saved', questionTranscription: null, answerTranscription: null
}));

/** Whether a search may give a past answer: Post screening must let a pair's question and the user's answer through. */
const isSearchable = ({ kind, question, questionTranscription, questionScreen, questionFailures, answerScreen }) => (
  kind === 'saved' || (
    (question === null || mayRead({
      role: 'player', content: question, transcription: questionTranscription, screen: questionScreen, screenFailures: questionFailures
    }))
    // The bot's own answer is always read.
    && mayRead({ role: kind, screen: answerScreen })
  )
);

/**
 * @param {Object} options
 * @param {ReturnType<import('./queryEmbedder').createQueryEmbedder>} options.embedder
 * @returns {Object}
 */
const createPastAnswers = ({ embedder }) => {
  /** A message's text for embedding: typed text with its image readings; empty when it holds nothing. */
  const textOf = (row) => (row && !isEmptyRow(row) ? withTranscription(row.content, row.transcription) : '');

  /**
   * Both sides' vectors and the model's name, from one model: the one that serves can change between two embeds. All are
   * null when a side could not be embedded, so a later sync embeds it again.
   */
  const vectorsBy = async (model, question, answer) => {
    const [questionVector, answerVector] = [
      question && model ? await model.embedDocument(question) : null, answer && model ? await model.embedDocument(answer) : null
    ];

    const isWhole = answerVector && (questionVector || !question);

    return isWhole ? { vectorModel: model.name, questionVector, answerVector } : { vectorModel: null, questionVector: null, answerVector: null };
  };

  const vectors = (question, answer) => vectorsBy(embedder.current(), question, answer);

  /** The past answers with text and without vectors of a model. `key` names one with its text, so an edit gives it a new one. */
  const withoutVectorsOf = (model) => [
    ...DiscordPair.all().filter(({ vectorModel }) => vectorModel !== model).map((pair) => ({
      pairId: pair.id,
      question: pair.question === null ? '' : withTranscription(pair.question, pair.questionTranscription),
      answer: withTranscription(pair.answer, pair.answerTranscription)
    })),
    ...DiscordSavedAnswer.notEmbedded(model).map((saved) => ({ saved, question: saved.question, answer: saved.answer }))
    // A saved answer an edit cleared, or a pair whose image reading is blank.
  ].filter(({ answer }) => answer !== '').map((past) => ({ ...past, key: JSON.stringify([past.pairId ?? null, past.saved?.id ?? null, past.question, past.answer]) }));

  /** A player message may be a question: not the user's, not the bot's, and not found explicit (Q16). */
  const isQuestion = (row, userId, selfId) => Boolean(row) && row.authorId !== userId && row.authorId !== selfId
    && !DiscordReply.get(row.messageId) && !isMarkedExplicit(row);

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

    /** The model most stored past answers have vectors of, among those the bot knows; null for none. */
    storedModel: () => DiscordBotData.vectorModels().find((model) => embedder.knows(model)) ?? null,

    /**
     * Embed every past answer that has no vectors of a model, then store them and let the model serve, in one step. Until
     * then the model that serves finds the stored ones. One that cannot be embedded stops a change of model.
     *
     * @param {import('./queryEmbedder').LoadedModel} model
     * @param {Function} [isWanted] - Whether to go on; nothing is stored once it returns false
     * @returns {Promise<number>} How many it embedded
     */
    changeTo: async (model, isWanted = () => true) => {
      const fresh = new Map();
      for (;;) {
        // Read again after each round: a past answer can be new or edited meanwhile.
        const waiting = withoutVectorsOf(model.name);
        const missing = waiting.filter(({ key }) => !fresh.has(key));
        if (missing.length === 0) {
          const embedded = waiting.map((past) => ({ ...past, vectors: fresh.get(past.key) })).filter((past) => past.vectors.vectorModel);
          DiscordBotData.setPastVectors(embedded);
          embedder.serve(model);

          return embedded.length;
        }
        for (const { key, question, answer } of missing) {
          const result = await vectorsBy(model, question, answer);
          if (!isWanted() || (!result.vectorModel && embedder.current() !== model)) return 0;
          fresh.set(key, result);
        }
      }
    },

    /**
     * The pairs and the saved answers in use nearest a query vector, best first. Each matches by its question or its
     * answer. A pair whose question waits for its check is left out.
     *
     * @param {import('./queryEmbedder').QueryVector|null} vector
     * @param {Object} [options]
     * @param {number} [options.limit]
     * @param {Set<number|string>|Map<number|string, Object>} [options.skip] - Ids to leave out
     * @returns {Object[]} In the shape of `DiscordPair.all`; a saved one has `kind` `saved` and its `threadId`
     */
    search: (vector, { limit = PAST_HITS, skip = new Set() } = {}) => {
      if (!vector) return [];
      const score = (other) => (other?.length === vector.values.length ? dot(vector.values, other) : -1);

      return [...DiscordPair.all(), ...savedInUse()]
        .filter((pair) => isSearchable(pair) && pair.vectorModel === vector.model && !skip.has(pair.id))
        .map((pair) => ({ pair, score: Math.max(score(pair.questionVector), score(pair.answerVector)) }))
        .filter(({ score: each }) => each >= vector.pastFloor)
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
 * @param {Function} options.embed - Returns a QueryVector, or null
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
