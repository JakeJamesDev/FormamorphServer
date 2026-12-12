const db = require('../config/db');
const { isEmptyRow } = require('../discordBot/images');

/**
 * The Discord help bot's past answers. `schema/tables` says what a row holds.
 *
 * A pair holds message ids, and its text is read from the #help log, so an edit or a delete reaches it.
 */

const toBlob = (vector) => (vector ? Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength) : null);
const fromBlob = (blob) => (blob ? new Float32Array(new Uint8Array(blob).buffer) : null);

const inList = (ids) => ids.map(() => '?').join(', ');

const DiscordPair = {
  /**
   * Store a pair, unless its answer already makes one.
   *
   * @param {Object} pair
   * @param {'user'|'bot'} pair.kind
   * @param {string} pair.questionId - The player message
   * @param {string} pair.answerId - The user's message, or the bot's first post of its answer
   * @param {string} pair.createdAt - ISO instant of the answer
   * @param {string|null} pair.vectorModel
   * @param {Float32Array|null} pair.questionVector
   * @param {Float32Array|null} pair.answerVector
   * @returns {boolean} Whether it was new
   */
  add: ({ kind, questionId, answerId, createdAt, vectorModel, questionVector, answerVector }) => db.prepare(`
    INSERT OR IGNORE INTO discord_pairs (kind, question_id, answer_id, created_at, vector_model, question_vector, answer_vector)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(kind, questionId, answerId, createdAt, vectorModel, toBlob(questionVector), toBlob(answerVector)).changes > 0,

  /**
   * @param {string} questionId
   * @returns {boolean} Whether the bot's answer to it is a pair
   */
  hasBot: (questionId) => Boolean(db.prepare(`
    SELECT 1 FROM discord_pairs WHERE kind = 'bot' AND question_id = ?
  `).get(questionId)),

  /**
   * @param {string} questionId
   */
  removeBot: (questionId) => {
    db.prepare(`DELETE FROM discord_pairs WHERE kind = 'bot' AND question_id = ?`).run(questionId);
  },

  /**
   * Pairs that hold a message, as question or answer.
   *
   * @param {string} messageId
   * @returns {{ id: number, kind: string, questionId: string|null, answerId: string }[]}
   */
  holding: (messageId) => db.prepare(`
    SELECT id, kind, question_id AS questionId, answer_id AS answerId FROM discord_pairs
    WHERE question_id = ? OR answer_id = ?
  `).all(messageId, messageId),

  /**
   * @param {number} id
   * @param {{ vectorModel: string|null, questionVector: Float32Array|null, answerVector: Float32Array|null }} vectors
   */
  setVectors: (id, { vectorModel, questionVector, answerVector }) => {
    db.prepare(`
      UPDATE discord_pairs SET vector_model = ?, question_vector = CASE WHEN question_id IS NULL THEN NULL ELSE ? END,
        answer_vector = ? WHERE id = ?
    `).run(vectorModel, toBlob(questionVector), toBlob(answerVector), id);
  },

  /**
   * Let go of messages that are gone (Q38): a user pair keeps its answer without the question, a bot pair goes
   * with its question or any of its posts, and a user pair goes with its answer.
   *
   * @param {string[]} messageIds
   */
  dropMessages: (messageIds) => {
    if (messageIds.length === 0) return;
    const list = inList(messageIds);
    db.transaction(() => {
      db.prepare(`DELETE FROM discord_pairs WHERE kind = 'user' AND answer_id IN (${list})`).run(...messageIds);
      db.prepare(`
        DELETE FROM discord_pairs WHERE kind = 'bot' AND (question_id IN (${list})
          OR question_id IN (SELECT player_message_id FROM discord_replies WHERE message_id IN (${list})))
      `).run(...messageIds, ...messageIds);
      DiscordPair.dropQuestions(messageIds);
    })();
  },

  /**
   * Take questions out of the user pairs that hold them; each user's answer stays a pair alone.
   *
   * @param {string[]} messageIds
   */
  dropQuestions: (messageIds) => {
    if (messageIds.length === 0) return;
    db.prepare(`
      UPDATE discord_pairs SET question_id = NULL, question_vector = NULL WHERE kind = 'user' AND question_id IN (${inList(messageIds)})
    `).run(...messageIds);
  },

  /**
   * Questions of user pairs that no check found clean yet, oldest first.
   *
   * @returns {{ messageId: string, authorId: string, screen: string|null }[]}
   */
  unscreenedQuestions: () => db.prepare(`
    SELECT DISTINCT l.message_id AS messageId, l.author_id AS authorId, l.screen, l.created_at
    FROM discord_pairs p JOIN discord_help_log l ON l.message_id = p.question_id
    WHERE p.kind = 'user' AND l.screen IS NOT 'clean'
    ORDER BY l.created_at
  `).all().map(({ messageId, authorId, screen }) => ({ messageId, authorId, screen })),

  /**
   * Every pair with its text, image readings and vectors. A pair whose answer holds nothing is left out, and a
   * question that holds nothing counts as none. `screened` is false while the pair holds a question no check
   * found clean.
   *
   * @returns {{ id: number, kind: 'user'|'bot', answerId: string, question: string|null, questionTranscription: Object|null,
   *   answer: string, answerTranscription: Object|null, screened: boolean, vectorModel: string|null,
   *   questionVector: Float32Array|null, answerVector: Float32Array|null }[]}
   */
  all: () => {
    const parts = db.prepare(`
      SELECT l.content FROM discord_replies r JOIN discord_help_log l ON l.message_id = r.message_id
      WHERE r.player_message_id = ? ORDER BY r.part
    `);
    const parse = (value) => (value ? JSON.parse(value) : null);
    return db.prepare(`
      SELECT p.id, p.kind, p.question_id AS questionId, p.answer_id AS answerId, q.content AS question, q.transcription AS questionTranscription,
        q.screen AS questionScreen, a.content AS userAnswer, a.transcription AS answerTranscription,
        p.vector_model AS vectorModel, p.question_vector AS questionVector, p.answer_vector AS answerVector
      FROM discord_pairs p
      LEFT JOIN discord_help_log q ON q.message_id = p.question_id
      LEFT JOIN discord_help_log a ON a.message_id = p.answer_id AND p.kind = 'user'
      ORDER BY p.id
    `).all().map((row) => {
      const questionTranscription = parse(row.questionTranscription);
      const hasQuestion = row.question !== null && !isEmptyRow({ content: row.question, transcription: questionTranscription });
      return {
        id: row.id,
        kind: row.kind,
        answerId: row.answerId,
        question: hasQuestion ? row.question : null,
        questionTranscription: hasQuestion ? questionTranscription : null,
        answer: row.kind === 'user'
          ? row.userAnswer ?? ''
          : parts.all(row.questionId).map(({ content }) => content).join('\n\n'),
        answerTranscription: row.kind === 'user' ? parse(row.answerTranscription) : null,
        screened: !hasQuestion || row.questionScreen === 'clean',
        vectorModel: row.vectorModel,
        questionVector: hasQuestion ? fromBlob(row.questionVector) : null,
        answerVector: fromBlob(row.answerVector)
      };
    }).filter((pair) => !isEmptyRow({ content: pair.answer, transcription: pair.answerTranscription }));
  }
};

module.exports = DiscordPair;
