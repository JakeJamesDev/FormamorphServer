const db = require('../config/db');
const DiscordPair = require('./DiscordPair');
const DiscordHelpLog = require('./DiscordHelpLog');

/**
 * Erasure and retention over every Discord help bot table, so a new table has one place to join.
 */

/** Player messages a user pair answers, and the user's answers: kept past retention. */
const USER_PAIR_MESSAGES = `
  SELECT question_id FROM discord_pairs WHERE kind = 'user' AND question_id IS NOT NULL
  UNION SELECT answer_id FROM discord_pairs WHERE kind = 'user'
`;

const DiscordBotData = {
  /**
   * Messages deleted in Discord: their log rows, their reactions, and the pairs built on them (Q38).
   *
   * @param {string[]} messageIds
   */
  forgetMessages: (messageIds) => db.transaction(() => {
    // In chunks, under SQLite's bound-parameter limit.
    for (let at = 0; at < messageIds.length; at += 400) {
      const ids = messageIds.slice(at, at + 400);
      const list = ids.map(() => '?').join(', ');
      DiscordPair.dropMessages(ids);
      db.prepare(`DELETE FROM discord_reactions WHERE message_id IN (${list})`).run(...ids);
      db.prepare(`DELETE FROM discord_help_log WHERE message_id IN (${list})`).run(...ids);
    }
  })(),

  /**
   * Messages a history read did not find: every logged message of the span it read, except those it saw.
   *
   * @param {Object} read
   * @param {string} read.channelId
   * @param {string[]} read.seenIds
   * @param {string|null} read.from - ISO instant, inclusive; null from the first row
   * @param {string} read.until - ISO instant, exclusive
   */
  forgetMissing: ({ channelId, seenIds, from, until }) => {
    const seen = new Set(seenIds);
    DiscordBotData.forgetMessages(DiscordHelpLog.idsBetween(channelId, from, until).filter((id) => !seen.has(id)));
  },

  /**
   * `/forget-me` (Q31, Q43, Q44): every row about one player. The user's replies stay, without the question,
   * the player's mention or a reply link to them; usage rows keep their cost with nothing that links them.
   *
   * @param {string} playerId
   * @param {string|null} userId - The user's account id from the setting
   * @returns {{ messages: number, replies: number }} The player's log rows and the bot's posts to them
   */
  forgetPlayer: (playerId, userId) => db.transaction(() => {
    db.prepare(`
      UPDATE discord_help_log SET
        content = replace(replace(content, '<@' || @playerId || '>', '@player'), '<@!' || @playerId || '>', '@player'),
        transcription = replace(replace(transcription, '<@' || @playerId || '>', '@player'), '<@!' || @playerId || '>', '@player'),
        reply_to = CASE
          WHEN reply_to IN (SELECT message_id FROM discord_help_log WHERE author_id = @playerId)
            OR reply_to IN (SELECT message_id FROM discord_replies WHERE player_id = @playerId) THEN NULL
          ELSE reply_to END
      WHERE author_id = @userId
    `).run({ playerId, userId });
    const own = db.prepare('SELECT message_id FROM discord_help_log WHERE author_id = ?').all(playerId).map((row) => row.message_id);
    const posts = db.prepare('SELECT message_id FROM discord_replies WHERE player_id = ?').all(playerId).map((row) => row.message_id);
    DiscordBotData.forgetMessages([...own, ...posts]);
    db.prepare('DELETE FROM discord_reactions WHERE user_id = ?').run(playerId);
    db.prepare('DELETE FROM discord_replies WHERE player_id = ?').run(playerId);
    db.prepare('DELETE FROM discord_notes WHERE player_id = ?').run(playerId);
    db.prepare('DELETE FROM discord_limit_counts WHERE player_id = ?').run(playerId);
    db.prepare('UPDATE discord_usage SET player_id = NULL, message_id = NULL WHERE player_id = ?').run(playerId);

    return { messages: own.length, replies: posts.length };
  })(),

  /**
   * Delete rows older than retention (Q17, Q29). The user's own messages, and the player messages their pairs
   * answer, are kept; bot pairs go with the bot's answer.
   *
   * @param {Object} options
   * @param {string} options.before - ISO instant
   * @param {string|null} options.userId - The user's account id from the setting
   * @returns {number} Rows deleted
   */
  sweep: ({ before, userId }) => db.transaction(() => {
    const run = (sql, ...params) => db.prepare(sql).run(...params).changes;
    // A bot pair goes when its answer's first post does, whenever the 👍 came.
    let deleted = run(`
      DELETE FROM discord_pairs WHERE kind = 'bot'
        AND answer_id IN (SELECT message_id FROM discord_replies WHERE created_at < ?)
    `, before);
    deleted += run(`
      DELETE FROM discord_help_log
      WHERE created_at < ? AND author_id IS NOT ? AND message_id NOT IN (${USER_PAIR_MESSAGES})
    `, before, userId);
    deleted += run('DELETE FROM discord_replies WHERE created_at < ?', before);
    // A late reaction goes with its post.
    deleted += run(`
      DELETE FROM discord_reactions WHERE created_at < ? OR message_id NOT IN (SELECT message_id FROM discord_replies)
    `, before);
    deleted += run('DELETE FROM discord_notes WHERE updated_at < ?', before);
    deleted += run('DELETE FROM discord_usage WHERE created_at < ?', before);
    deleted += run('DELETE FROM discord_limit_counts WHERE created_at < ?', before);
    deleted += run('DELETE FROM discord_ceiling_pause WHERE day < ?', before.slice(0, 10));

    return deleted;
  })()
};

module.exports = DiscordBotData;
