const db = require('../config/db');

/**
 * What each of the Discord help bot's answers used. `schema/tables` says what a row holds.
 */
const DiscordAnswerSource = {
  /**
   * Store what an answer used. A past or saved answer deleted while the model ran is left out.
   *
   * @param {string} answerId - The bot's post that carries the answer's buttons
   * @param {Object} sources
   * @param {string[]} sources.answerIds - The answer message of each past answer
   * @param {string[]} sources.threadIds - The thread of each saved answer
   * @param {string|null} sources.sectionId - The guide section it linked
   */
  record: (answerId, { answerIds, threadIds, sectionId }) => db.transaction(() => {
    const insert = db.prepare('INSERT OR IGNORE INTO discord_answer_sources (answer_id, kind, source_id) VALUES (?, ?, ?)');
    const isLogged = db.prepare('SELECT 1 FROM discord_help_log WHERE message_id = ?');
    for (const id of answerIds) if (isLogged.get(id)) insert.run(answerId, 'pair', id);
    const isSaved = db.prepare('SELECT 1 FROM discord_saved_answers WHERE thread_id = ?');
    for (const id of threadIds) if (isSaved.get(id)) insert.run(answerId, 'saved', id);
    if (sectionId !== null) insert.run(answerId, 'section', sectionId);
  })(),

  /**
   * @param {string} answerId
   * @returns {string[]} The thread of each saved answer it used
   */
  savedOf: (answerId) => db.prepare("SELECT source_id FROM discord_answer_sources WHERE answer_id = ? AND kind = 'saved'")
    .all(answerId).map((row) => row.source_id)
};

module.exports = DiscordAnswerSource;
