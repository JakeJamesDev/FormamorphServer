const db = require('../config/db');

/**
 * @typedef {{ input: number, output: number, cacheWrite: number, cacheRead: number }} TokenCounts
 * Tokens of one call; as prices, dollars per million tokens of each kind.
 */

/** A call's cost in micro-dollars: a price per million tokens is micro-dollars per token. */
const costMicros = (tokens, price) => Math.round(
  tokens.input * price.input + tokens.output * price.output
  + tokens.cacheWrite * price.cacheWrite + tokens.cacheRead * price.cacheRead
);

/**
 * Discord help bot usage: one row per model call. `schema/tables` says what a row holds.
 */
const DiscordUsage = {
  /**
   * Record one model call and its cost.
   *
   * @param {Object} row
   * @param {string} row.createdAt - ISO instant
   * @param {'answer'|'check'|'note'} row.kind - Which call
   * @param {string} row.model - The model id
   * @param {string|null} row.playerId - The Discord user the call was for
   * @param {string|null} row.messageId - The player message the call was for
   * @param {TokenCounts} row.tokens - What the call used
   * @param {TokenCounts} row.price - The setting's price for the model
   * @returns {number} The row id
   */
  record: ({ createdAt, kind, model, playerId, messageId, tokens, price }) => Number(db.prepare(`
    INSERT INTO discord_usage (created_at, kind, model, player_id, message_id,
      input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, cost_micros)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(createdAt, kind, model, playerId, messageId,
    tokens.input, tokens.output, tokens.cacheWrite, tokens.cacheRead, costMicros(tokens, price)).lastInsertRowid),

  /**
   * The bot's cost in a time range.
   *
   * @param {string} from - ISO instant, inclusive
   * @param {string} to - ISO instant, exclusive
   * @returns {number} Micro-dollars
   */
  totalBetween: (from, to) => db
    .prepare('SELECT COALESCE(SUM(cost_micros), 0) AS total FROM discord_usage WHERE created_at >= ? AND created_at < ?')
    .get(from, to).total
};

module.exports = DiscordUsage;
