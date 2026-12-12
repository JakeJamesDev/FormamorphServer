const db = require('../config/db');
const { fromBlob, toBlob } = require('../utils/vectorBlob');

/**
 * The question and answer the Discord help bot saved from each thread. `schema/tables` says what a row holds.
 *
 * @typedef {'in_use'|'draft'|'rejected'} SavedState
 */

const STATE_COLUMNS = `
  id, thread_id AS threadId, question, answer, state, decided, prior_state AS priorState, prior_decided AS priorDecided
`;

const DiscordSavedAnswer = {
  /**
   * @param {string} threadId
   * @returns {{ id: number, threadId: string, question: string, answer: string, state: SavedState, decided: boolean,
   *   priorState: 'in_use'|'draft'|null, priorDecided: boolean }|undefined}
   */
  get: (threadId) => {
    const row = db.prepare(`SELECT ${STATE_COLUMNS} FROM discord_saved_answers WHERE thread_id = ?`).get(threadId);

    return row && { ...row, decided: row.decided === 1, priorDecided: row.priorDecided === 1 };
  },

  /**
   * Store what a summary wrote, in place of the text and the sources from before. No decision of the user's stands on it.
   *
   * @param {Object} saved
   * @param {string} saved.threadId
   * @param {string} saved.question
   * @param {string} saved.answer
   * @param {SavedState} saved.state
   * @param {'in_use'|'draft'|null} saved.priorState - What marking the thread solved again makes it
   * @param {boolean} saved.usedUserPost
   * @param {{ messageId: string, channelId: string, authorId: string }[]} saved.posts - Its sources
   * @param {string|null} saved.vectorModel
   * @param {Float32Array|null} saved.questionVector
   * @param {Float32Array|null} saved.answerVector
   * @param {string} saved.at - ISO instant
   */
  write: ({ threadId, question, answer, state, priorState, usedUserPost, posts, vectorModel, questionVector, answerVector, at }) => (
    db.transaction(() => {
      db.prepare(`
        INSERT INTO discord_saved_answers (thread_id, question, answer, state, prior_state, used_user_post, vector_model,
          question_vector, answer_vector, created_at, updated_at)
        VALUES (@threadId, @question, @answer, @state, @priorState, @usedUserPost, @vectorModel, @questionVector, @answerVector, @at, @at)
        ON CONFLICT (thread_id) DO UPDATE SET question = excluded.question, answer = excluded.answer, state = excluded.state,
          decided = 0, prior_state = excluded.prior_state, prior_decided = NULL, used_user_post = excluded.used_user_post,
          vector_model = excluded.vector_model, question_vector = excluded.question_vector,
          answer_vector = excluded.answer_vector, updated_at = excluded.updated_at
      `).run({
        threadId, question, answer, state, priorState, usedUserPost: usedUserPost ? 1 : 0, vectorModel,
        questionVector: toBlob(questionVector), answerVector: toBlob(answerVector), at
      });
      db.prepare('DELETE FROM discord_saved_answer_posts WHERE thread_id = ?').run(threadId);
      const insert = db.prepare(`
        INSERT OR IGNORE INTO discord_saved_answer_posts (thread_id, message_id, channel_id, author_id) VALUES (?, ?, ?, ?)
      `);
      for (const post of posts) insert.run(threadId, post.messageId, post.channelId, post.authorId);
    })()
  ),

  /**
   * @param {string} threadId
   * @param {Object} next
   * @param {SavedState} next.state
   * @param {boolean} [next.decided] - Whether the user decided it
   * @param {'in_use'|'draft'|null} [next.priorState] - What marking the thread solved again makes it
   * @param {boolean} [next.priorDecided]
   */
  setState: (threadId, { state, decided = false, priorState = null, priorDecided = false }) => {
    db.prepare('UPDATE discord_saved_answers SET state = ?, decided = ?, prior_state = ?, prior_decided = ? WHERE thread_id = ?')
      .run(state, decided ? 1 : 0, priorState, priorState === null ? null : Number(priorDecided), threadId);
  },

  /**
   * @param {number} id
   * @param {{ vectorModel: string|null, questionVector: Float32Array|null, answerVector: Float32Array|null }} vectors
   */
  setVectors: (id, { vectorModel, questionVector, answerVector }) => {
    db.prepare('UPDATE discord_saved_answers SET vector_model = ?, question_vector = ?, answer_vector = ? WHERE id = ?')
      .run(vectorModel, toBlob(questionVector), toBlob(answerVector), id);
  },

  /** @returns {{ id: number, question: string, answer: string }[]} The ones without vectors of this model */
  notEmbedded: (vectorModel) => db.prepare(`
    SELECT id, question, answer FROM discord_saved_answers WHERE vector_model IS NOT ? ORDER BY id
  `).all(vectorModel),

  /**
   * The saved answers the bot may use, with their vectors.
   *
   * @returns {{ id: number, threadId: string, question: string, answer: string, vectorModel: string|null,
   *   questionVector: Float32Array|null, answerVector: Float32Array|null }[]}
   */
  inUse: () => db.prepare(`
    SELECT id, thread_id AS threadId, question, answer, vector_model AS vectorModel, question_vector AS questionVector,
      answer_vector AS answerVector
    FROM discord_saved_answers WHERE state = 'in_use' ORDER BY id
  `).all().map((row) => ({ ...row, questionVector: fromBlob(row.questionVector), answerVector: fromBlob(row.answerVector) }))
};

module.exports = DiscordSavedAnswer;
