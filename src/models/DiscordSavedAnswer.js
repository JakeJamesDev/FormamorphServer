const db = require('../config/db');
const { fromBlob, toBlob } = require('../utils/vectorBlob');

/**
 * The question and answer the Discord help bot saved from each thread. `schema/tables` says what a row holds.
 *
 * @typedef {'in_use'|'draft'|'rejected'} SavedState
 */

const STATE_COLUMNS = `
  id, thread_id AS threadId, question, answer, state, decided, prior_state AS priorState, prior_decided AS priorDecided,
  decided_post_id AS decidedPostId, reopened_thread AS reopenedThread, rewriting, edited_id AS editedId,
  created_at AS createdAt, updated_at AS updatedAt
`;

/** Replace the messages an answer was written from. */
const setSources = (threadId, posts) => {
  db.prepare('DELETE FROM discord_saved_answer_posts WHERE thread_id = ?').run(threadId);
  const insert = db.prepare(`
    INSERT OR IGNORE INTO discord_saved_answer_posts (thread_id, message_id, channel_id, author_id) VALUES (?, ?, ?, ?)
  `);
  for (const post of posts) insert.run(threadId, post.messageId, post.channelId, post.authorId);
};

const DiscordSavedAnswer = {
  /**
   * @param {string} threadId
   * @returns {{ id: number, threadId: string, question: string, answer: string, state: SavedState, decided: boolean,
   *   priorState: 'in_use'|'draft'|null, priorDecided: boolean, decidedPostId: string|null, reopenedThread: boolean,
   *   rewriting: boolean, editedId: string|null, createdAt: string, updatedAt: string }|undefined} `updatedAt` is when its
   *   text was written
   */
  get: (threadId) => {
    const row = db.prepare(`SELECT ${STATE_COLUMNS} FROM discord_saved_answers WHERE thread_id = ?`).get(threadId);

    return row && {
      ...row, decided: row.decided === 1, priorDecided: row.priorDecided === 1, reopenedThread: row.reopenedThread === 1,
      rewriting: row.rewriting === 1
    };
  },

  /**
   * Store what a summary wrote, in place of the text and the sources from before.
   *
   * @param {Object} saved
   * @param {string} saved.threadId
   * @param {string|null} saved.askerId - Who the thread is for, because the answer outlives the thread's row
   * @param {string|null} saved.editedId - The thread's newest post when a player edited a source of it, or of the answer before it
   * @param {string} saved.question
   * @param {string} saved.answer
   * @param {SavedState} saved.state
   * @param {'in_use'|'draft'|null} saved.priorState - What marking the thread solved again makes it
   * @param {string|null} saved.decidedPostId - The newest post when the user decided, for a decision that stands on the new text too; else null
   * @param {boolean} saved.usedUserPost
   * @param {{ messageId: string, channelId: string, authorId: string }[]} saved.posts - Its sources
   * @param {string|null} saved.vectorModel
   * @param {Float32Array|null} saved.questionVector
   * @param {Float32Array|null} saved.answerVector
   * @param {string} saved.at - ISO instant
   */
  write: ({
    threadId, askerId, editedId, question, answer, state, priorState, decidedPostId, usedUserPost, posts, vectorModel, questionVector, answerVector, at
  }) => (
    db.transaction(() => {
      db.prepare(`
        INSERT INTO discord_saved_answers (thread_id, asker_id, edited_id, question, answer, state, decided, decided_post_id, prior_state, used_user_post, vector_model,
          question_vector, answer_vector, created_at, updated_at)
        VALUES (@threadId, @askerId, @editedId, @question, @answer, @state, @decided, @decidedPostId, @priorState, @usedUserPost, @vectorModel, @questionVector,
          @answerVector, @at, @at)
        ON CONFLICT (thread_id) DO UPDATE SET question = excluded.question, answer = excluded.answer, state = excluded.state,
          decided = excluded.decided, decided_post_id = excluded.decided_post_id, reopened_thread = 0,
          prior_state = excluded.prior_state, prior_decided = NULL, used_user_post = excluded.used_user_post,
          vector_model = excluded.vector_model, question_vector = excluded.question_vector,
          answer_vector = excluded.answer_vector, updated_at = excluded.updated_at, rewriting = 0, left_use_at = NULL,
          edited_id = excluded.edited_id
      `).run({
        threadId, askerId, editedId, question, answer, state, decided: decidedPostId === null ? 0 : 1, decidedPostId, priorState, usedUserPost: usedUserPost ? 1 : 0, vectorModel,
        questionVector: toBlob(questionVector), answerVector: toBlob(answerVector), at
      });
      setSources(threadId, posts);
    })()
  ),

  /**
   * Give an answer an edit cleared its new text and sources, in the state it has now.
   *
   * @param {Object} saved - As `write` takes it, without a state
   */
  rewrite: ({ threadId, question, answer, usedUserPost, posts, vectorModel, questionVector, answerVector, at }) => db.transaction(() => {
    db.prepare(`
      UPDATE discord_saved_answers SET question = ?, answer = ?, used_user_post = ?, vector_model = ?, question_vector = ?,
        answer_vector = ?, updated_at = ?, rewriting = 0 WHERE thread_id = ?
    `).run(question, answer, usedUserPost ? 1 : 0, vectorModel, toBlob(questionVector), toBlob(answerVector), at, threadId);
    setSources(threadId, posts);
  })(),

  /**
   * Drop an answer's text and vectors until the hourly run writes it again. No search finds it then. Its sources stay, so a delete still finds it.
   *
   * @param {string} threadId
   */
  clearText: (threadId) => {
    db.prepare(`
      UPDATE discord_saved_answers SET question = '', answer = '', vector_model = NULL, question_vector = NULL, answer_vector = NULL,
        rewriting = 1 WHERE thread_id = ?
    `).run(threadId);
  },

  /** @returns {string[]} The threads whose answers wait for new text, oldest first */
  rewritingIds: () => db.prepare('SELECT thread_id FROM discord_saved_answers WHERE rewriting = 1 ORDER BY CAST(thread_id AS INTEGER)')
    .all().map((row) => row.thread_id),

  /**
   * @param {string} threadId
   * @param {string} editedId - The thread's newest post when a player edited a source
   */
  setEdited: (threadId, editedId) => {
    db.prepare('UPDATE discord_saved_answers SET edited_id = ? WHERE thread_id = ?').run(editedId, threadId);
  },

  /**
   * The saved answers written from a message, with who wrote it. Its log row can be gone.
   *
   * @param {string} messageId
   * @returns {{ threadId: string, authorId: string, updatedAt: string }[]}
   */
  usingPost: (messageId) => db.prepare(`
    SELECT thread_id AS threadId, p.author_id AS authorId, s.updated_at AS updatedAt
    FROM discord_saved_answer_posts p JOIN discord_saved_answers s USING (thread_id) WHERE p.message_id = ?
  `).all(messageId),

  /** @returns {{ messageId: string, channelId: string }[]} The sources whose log rows are gone */
  unloggedSources: () => db.prepare(`
    SELECT DISTINCT message_id AS messageId, channel_id AS channelId FROM discord_saved_answer_posts
    WHERE message_id NOT IN (SELECT message_id FROM discord_help_log)
  `).all(),

  /**
   * @param {string} threadId
   * @param {Object} next
   * @param {SavedState} next.state
   * @param {string|null} [next.decidedPostId] - The thread's newest post when the user decided it, or null when they did not
   * @param {'in_use'|'draft'|null} [next.priorState] - What marking the thread solved again makes it
   * @param {boolean} [next.priorDecided]
   * @param {string} next.at - ISO instant
   */
  setState: (threadId, { state, decidedPostId = null, priorState = null, priorDecided = false, at }) => {
    db.prepare(`
      UPDATE discord_saved_answers SET decided = @decided, decided_post_id = @decidedPostId, prior_state = @priorState,
        prior_decided = @priorDecided, state = @state,
        left_use_at = CASE WHEN @state = 'in_use' THEN NULL WHEN state = 'in_use' THEN @at ELSE left_use_at END
      WHERE thread_id = @threadId
    `).run({
      threadId, state, decided: decidedPostId === null ? 0 : 1, decidedPostId, priorState,
      priorDecided: priorState === null ? null : Number(priorDecided), at
    });
  },

  /**
   * @param {string} threadId
   * @param {boolean} reopened - Whether the user's ❌ reopened the thread, so that their ✅ marks it solved again
   */
  setReopenedThread: (threadId, reopened) => {
    db.prepare('UPDATE discord_saved_answers SET reopened_thread = ? WHERE thread_id = ?').run(reopened ? 1 : 0, threadId);
  },

  /**
   * Store the vectors of an answer's text, unless another text took its place meanwhile.
   *
   * @param {{ id: number, question: string, answer: string }} saved - As it was embedded
   * @param {{ vectorModel: string|null, questionVector: Float32Array|null, answerVector: Float32Array|null }} vectors
   */
  setVectors: ({ id, question, answer }, { vectorModel, questionVector, answerVector }) => {
    db.prepare('UPDATE discord_saved_answers SET vector_model = ?, question_vector = ?, answer_vector = ? WHERE id = ? AND question = ? AND answer = ?')
      .run(vectorModel, toBlob(questionVector), toBlob(answerVector), id, question, answer);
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
