const db = require('../config/db');

/**
 * Discord help bot ceiling pauses: one row per UTC day whose spend reached the daily ceiling.
 */
const DiscordCeilingPause = {
  /**
   * The day's pause, or null when the day has none.
   *
   * @param {string} day - 'YYYY-MM-DD', UTC
   * @returns {{ day: string, paused_at: string, lifted_at: string|null, lifted_by: string|null }|null}
   */
  forDay: (day) => db.prepare('SELECT * FROM discord_ceiling_pause WHERE day = ?').get(day) || null,

  /**
   * Pause a day, unless it already has a pause.
   *
   * @param {string} day - 'YYYY-MM-DD', UTC
   * @param {string} at - ISO instant
   * @returns {boolean} Whether this call made the pause
   */
  start: (day, at) => db
    .prepare('INSERT OR IGNORE INTO discord_ceiling_pause (day, paused_at) VALUES (?, ?)')
    .run(day, at).changes === 1,

  /**
   * Lift a day's pause for the rest of that day.
   *
   * @param {string} day - 'YYYY-MM-DD', UTC
   * @param {string} at - ISO instant
   * @param {string} discordUserId - The admin who lifted it
   * @returns {boolean} Whether a pause was lifted
   */
  lift: (day, at, discordUserId) => db
    .prepare('UPDATE discord_ceiling_pause SET lifted_at = ?, lifted_by = ? WHERE day = ? AND lifted_at IS NULL')
    .run(at, discordUserId, day).changes === 1
};

module.exports = DiscordCeilingPause;
