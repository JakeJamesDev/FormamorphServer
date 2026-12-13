const db = require('../config/db');
const DiscordPair = require('./DiscordPair');
const DiscordHelpLog = require('./DiscordHelpLog');
const DiscordSavedAnswer = require('./DiscordSavedAnswer');
const DiscordThread = require('./DiscordThread');
const { isAfter, newestOf } = require('../discordBot/conversations');
const { ERASED_MENTION } = require('../discordBot/text');

/**
 * What spans the Discord help bot tables: erasure and retention over every one, so a new table has one place to join, and
 * the vectors of both kinds of past answer.
 */

/** Player messages a user pair answers, and the user's answers: kept past retention. */
const USER_PAIR_MESSAGES = `
  SELECT question_id FROM discord_pairs WHERE kind = 'user' AND question_id IS NOT NULL
  UNION SELECT answer_id FROM discord_pairs WHERE kind = 'user'
`;

/** The threads of the saved answers that an SQL condition on `s`, a `discord_saved_answers` row, finds. */
const savedThreads = (condition, ...params) => db.prepare(`SELECT s.thread_id FROM discord_saved_answers s WHERE ${condition}`)
  .all(...params).map((row) => row.thread_id);

/**
 * The newest post of a thread that an erasure of its saved answer covers: the one its last judgment or rejection covered, so
 * a later post of the user still counts as a new one.
 */
const coveredBy = (threadId, userId) => {
  const { judgedId, rejectedId } = DiscordThread.get(threadId) ?? {};
  const readId = rejectedId && isAfter(rejectedId, judgedId) ? rejectedId : judgedId;

  return readId ?? newestOf(DiscordHelpLog.threadSide(threadId, userId));
};

/**
 * Delete saved answers with their vectors, their sources, and the record of which answers used them. Each thread stays
 * without one until a new post of the user or a forced solve. A rejection and a player's edit stay with it (Q18).
 */
const eraseSaved = (threadIds, userId) => {
  for (const threadId of threadIds) {
    const { state, editedId } = DiscordSavedAnswer.get(threadId);
    db.prepare(`
      UPDATE discord_threads SET erased_id = @coveredId, edited_id = @editedId, written_id = NULL, summary_owed = 0, summary_tried_at = NULL, summary_tries = 0,
        screen_tries = 0, rejected_id = CASE WHEN @isRejected THEN @coveredId ELSE rejected_id END
      WHERE thread_id = @threadId
    `).run({
      threadId, editedId, coveredId: coveredBy(threadId, userId), isRejected: state === 'rejected' ? 1 : 0
    });
    db.prepare("DELETE FROM discord_answer_sources WHERE kind = 'saved' AND source_id = ?").run(threadId);
    db.prepare('DELETE FROM discord_saved_answer_posts WHERE thread_id = ?').run(threadId);
    db.prepare('DELETE FROM discord_saved_answers WHERE thread_id = ?').run(threadId);
  }

  return threadIds;
};

/** Every method that can delete a saved answer returns the threads of those it deleted; their staff posts still stand. */
const DiscordBotData = {
  /**
   * Store new vectors of past answers, all or none.
   *
   * @param {{ pairId?: number, saved?: Object, vectors: Object }[]} past - Each a pair by id, or a saved answer as it was embedded
   */
  setPastVectors: (past) => db.transaction(() => {
    for (const { pairId, saved, vectors } of past) {
      if (saved) DiscordSavedAnswer.setVectors(saved, vectors);
      else DiscordPair.setVectors(pairId, vectors);
    }
  })(),

  /** @returns {string[]} The models of the stored past answers' vectors, the most common first */
  vectorModels: () => db.prepare(`
    SELECT vector_model AS model FROM (
      SELECT vector_model FROM discord_pairs UNION ALL SELECT vector_model FROM discord_saved_answers
    ) WHERE vector_model IS NOT NULL GROUP BY vector_model ORDER BY COUNT(*) DESC, vector_model
  `).all().map((row) => row.model),

  /**
   * Messages deleted in Discord: their log rows, their ratings, what they used as answers and which answers used
   * them, the pairs built on them (HB-Q38), and the saved answers written from them (Q18).
   *
   * @param {string[]} messageIds
   * @param {string|null} userId - The user's account id from the setting
   * @returns {string[]}
   */
  forgetMessages: (messageIds, userId) => db.transaction(() => {
    const erased = [];
    // In chunks, under SQLite's bound-parameter limit.
    for (let at = 0; at < messageIds.length; at += 400) {
      const ids = messageIds.slice(at, at + 400);
      const list = ids.map(() => '?').join(', ');
      erased.push(...eraseSaved(savedThreads(
        `s.thread_id IN (SELECT thread_id FROM discord_saved_answer_posts WHERE message_id IN (${list}))`, ...ids
      ), userId));
      DiscordPair.dropMessages(ids);
      db.prepare(`DELETE FROM discord_reactions WHERE message_id IN (${list})`).run(...ids);
      db.prepare(`DELETE FROM discord_answer_sources WHERE answer_id IN (${list})`).run(...ids);
      db.prepare(`DELETE FROM discord_answer_sources WHERE kind = 'pair' AND source_id IN (${list})`).run(...ids);
      db.prepare(`DELETE FROM discord_help_log WHERE message_id IN (${list})`).run(...ids);
    }

    return erased;
  })(),

  /**
   * Delete the saved answers of some threads.
   *
   * @param {string[]} threadIds
   * @param {string|null} userId - The user's account id from the setting
   * @returns {string[]}
   */
  forgetSaved: (threadIds, userId) => db.transaction(() => eraseSaved(threadIds.filter((id) => DiscordSavedAnswer.get(id)), userId))(),

  /**
   * Delete the saved answers past retention (Q19): each one written and out of use since `before`. One in use that a
   * post of the user helped to write has no end date.
   *
   * @param {Object} options
   * @param {string} options.before - ISO instant
   * @param {string|null} options.userId - The user's account id from the setting
   * @returns {string[]}
   */
  expireSaved: ({ before, userId }) => db.transaction(() => eraseSaved(savedThreads(`
    NOT (s.state = 'in_use' AND s.used_user_post = 1) AND s.updated_at < ? AND (s.left_use_at IS NULL OR s.left_use_at < ?)
  `, before, before), userId))(),

  /**
   * Messages a history read did not find: every logged message of the span it read, except those it saw.
   *
   * @param {Object} read
   * @param {string} read.channelId
   * @param {string[]} read.seenIds
   * @param {string|null} read.from - ISO instant, inclusive; null from the first row
   * @param {string} read.until - ISO instant, exclusive
   * @param {string|null} userId - The user's account id from the setting
   * @returns {string[]}
   */
  forgetMissing: ({ channelId, seenIds, from, until }, userId) => {
    const seen = new Set(seenIds);

    return DiscordBotData.forgetMessages(DiscordHelpLog.idsBetween(channelId, from, until).filter((id) => !seen.has(id)), userId);
  },

  /**
   * A thread deleted in Discord: every logged post in it, its saved answer, and its row. Channel messages that belonged to
   * it stay.
   *
   * @param {string} threadId
   * @param {string|null} userId - The user's account id from the setting
   * @returns {string[]}
   */
  forgetThread: (threadId, userId) => db.transaction(() => {
    const posts = db.prepare('SELECT message_id FROM discord_help_log WHERE channel_id = ?').all(threadId);
    const erased = [
      ...DiscordBotData.forgetSaved([threadId], userId), ...DiscordBotData.forgetMessages(posts.map((row) => row.message_id), userId)
    ];
    db.prepare('UPDATE discord_help_log SET thread_id = NULL WHERE thread_id = ?').run(threadId);
    db.prepare('DELETE FROM discord_threads WHERE thread_id = ?').run(threadId);

    return erased;
  })(),

  /**
   * `/forget-me` (HB-Q31, HB-Q43, HB-Q44): every row about one player, except an `/ignore-me` setting, and the saved answers of
   * their threads and those written from their messages (Q18). What others posted stays, without the player's mention, and
   * the user's replies without the question or a reply link to them; usage rows keep their cost with nothing that links them.
   *
   * @param {string} playerId
   * @param {string|null} userId - The user's account id from the setting
   * @param {string} at - ISO instant, kept as `lastForget`
   * @returns {string[]}
   */
  forgetPlayer: (playerId, userId, at) => db.transaction(() => {
    const erased = eraseSaved(savedThreads(`
      s.thread_id IN (SELECT thread_id FROM discord_saved_answer_posts WHERE author_id = @playerId)
        OR s.thread_id IN (SELECT thread_id FROM discord_threads WHERE asker_id = @playerId) OR s.asker_id = @playerId
    `, { playerId }), userId);
    const withoutMention = (column) => `replace(replace(${column}, '<@' || @playerId || '>', '${ERASED_MENTION}'), '<@!' || @playerId || '>', '${ERASED_MENTION}')`;
    db.prepare(`
      UPDATE discord_help_log SET content = ${withoutMention('content')}, transcription = ${withoutMention('transcription')}
      WHERE instr(content, @playerId) > 0 OR instr(transcription, @playerId) > 0
    `).run({ playerId });
    db.prepare(`UPDATE discord_notes SET note = ${withoutMention('note')} WHERE instr(note, @playerId) > 0`).run({ playerId });
    db.prepare(`
      UPDATE discord_help_log SET reply_to = NULL WHERE author_id = @userId AND (
        reply_to IN (SELECT message_id FROM discord_help_log WHERE author_id = @playerId)
        OR reply_to IN (SELECT message_id FROM discord_replies WHERE player_id = @playerId)
      )
    `).run({ playerId, userId });
    const own = db.prepare('SELECT message_id FROM discord_help_log WHERE author_id = ?').all(playerId).map((row) => row.message_id);
    const posts = db.prepare('SELECT message_id FROM discord_replies WHERE player_id = ?').all(playerId).map((row) => row.message_id);
    erased.push(...DiscordBotData.forgetMessages([...own, ...posts], userId));
    db.prepare('DELETE FROM discord_reactions WHERE user_id = ?').run(playerId);
    db.prepare('DELETE FROM discord_replies WHERE player_id = ?').run(playerId);
    db.prepare('DELETE FROM discord_notes WHERE player_id = ?').run(playerId);
    db.prepare('DELETE FROM discord_limit_counts WHERE player_id = ?').run(playerId);
    db.prepare('UPDATE discord_threads SET asker_id = NULL, title = NULL WHERE asker_id = ?').run(playerId);
    db.prepare('UPDATE discord_usage SET player_id = NULL, message_id = NULL WHERE player_id = ?').run(playerId);
    db.prepare('UPDATE discord_ceiling_pause SET lifted_by = NULL WHERE lifted_by = ?').run(playerId);

    db.prepare(`
      INSERT INTO discord_last_forget (id, forgotten_at) VALUES (1, ?)
      ON CONFLICT (id) DO UPDATE SET forgotten_at = excluded.forgotten_at
    `).run(at);

    return erased;
  })(),

  /** @returns {string|null} ISO instant of the newest `/forget-me`, whoever ran it */
  lastForget: () => db.prepare('SELECT forgotten_at FROM discord_last_forget').get()?.forgotten_at ?? null,

  /**
   * Whether a player ran `/forget-me` at `since` or later. The time of the newest one names no player, but it left no
   * logged message of theirs from before it.
   *
   * @param {string} playerId
   * @param {string} since - ISO instant
   * @returns {boolean}
   */
  isForgotten: (playerId, since) => {
    const at = DiscordBotData.lastForget();

    return at !== null && at >= since && !DiscordHelpLog.hasPostUntil(playerId, at);
  },

  /**
   * Delete rows older than retention (Q17, Q29). Saved answers are left to `expireSaved`, because only the bot can delete
   * their staff posts. The user's own messages, and the player messages their pairs answer, are kept; bot pairs go with
   * the bot's answer.
   *
   * @param {Object} options
   * @param {string} options.before - ISO instant
   * @param {string|null} options.userId - The user's account id from the setting
   * @returns {number} Rows deleted
   */
  sweep: ({ before, userId }) => db.transaction(() => {
    const run = (sql, ...params) => db.prepare(sql).run(...params).changes;
    // Before the log rows go, so a thread's last post still dates it.
    let deleted = run(`
      DELETE FROM discord_threads WHERE created_at < @before AND NOT EXISTS (
        SELECT 1 FROM discord_help_log l
        WHERE (l.channel_id = discord_threads.thread_id OR l.thread_id = discord_threads.thread_id) AND l.created_at >= @before
      )
    `, { before });
    // A bot pair goes when its answer's first post does, whenever the 👍 came.
    deleted += run(`
      DELETE FROM discord_pairs WHERE kind = 'bot'
        AND answer_id IN (SELECT message_id FROM discord_replies WHERE created_at < ?)
    `, before);
    deleted += run(`
      DELETE FROM discord_help_log
      WHERE created_at < ? AND author_id IS NOT ? AND message_id NOT IN (${USER_PAIR_MESSAGES})
    `, before, userId);
    deleted += run('DELETE FROM discord_replies WHERE created_at < ?', before);
    // A late rating goes with its post.
    deleted += run(`
      DELETE FROM discord_reactions WHERE created_at < ? OR message_id NOT IN (SELECT message_id FROM discord_replies)
    `, before);
    // What an answer used goes with the answer, or with the past answer it names.
    deleted += run(`
      DELETE FROM discord_answer_sources WHERE answer_id NOT IN (SELECT message_id FROM discord_replies)
        OR (kind = 'pair' AND source_id NOT IN (SELECT message_id FROM discord_help_log))
    `);
    deleted += run('DELETE FROM discord_notes WHERE updated_at < ?', before);
    deleted += run('DELETE FROM discord_usage WHERE created_at < ?', before);
    deleted += run('DELETE FROM discord_limit_counts WHERE created_at < ?', before);
    deleted += run('DELETE FROM discord_ceiling_pause WHERE day < ?', before.slice(0, 10));

    return deleted;
  })()
};

module.exports = DiscordBotData;
