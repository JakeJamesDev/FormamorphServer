const DiscordCeilingPause = require('../models/DiscordCeilingPause');
const DiscordUsage = require('../models/DiscordUsage');
const { utcDay } = require('../config/time');
const { MICROS_PER_DOLLAR } = require('../config/hostedAi');

/**
 * The Discord bot's daily ceiling. When the UTC day's spend reaches it, the day is paused and the admins
 * are alerted once. A resume lifts the pause for the rest of that day; the next day starts unpaused.
 */

const PAUSE_ALERT = Object.freeze({
  subject: 'Morphie on Discord is paused',
  body: [
    "Today's Discord help bot spend reached the daily ceiling. Morphie answers nothing in #help until 00:00 UTC.",
    'An admin can run /morphie resume in Discord to lift the pause for the rest of the day.'
  ].join('\n\n')
});

const dayBounds = (now) => {
  const start = new Date(`${utcDay(now)}T00:00:00.000Z`);
  const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + 1));

  return [start.toISOString(), end.toISOString()];
};

/**
 * Whether the bot's day is paused at `now`. Pauses it, and alerts once, when its spend reached the ceiling.
 *
 * @param {Date} now - The instant
 * @param {number|null} ceilingDollars - The setting's ceiling; null pauses without an alert
 * @param {Function} alert - Receives `{ subject, body }` once per paused day
 * @returns {boolean}
 */
const ceilingPaused = (now, ceilingDollars, alert) => {
  if (ceilingDollars === null) return true;
  const day = utcDay(now);
  const pause = DiscordCeilingPause.forDay(day);
  if (pause) return !pause.lifted_at;
  if (DiscordUsage.totalBetween(...dayBounds(now)) < Math.round(ceilingDollars * MICROS_PER_DOLLAR)) return false;
  if (DiscordCeilingPause.start(day, now.toISOString())) void alert(PAUSE_ALERT);

  return true;
};

/**
 * Lift the day's ceiling pause until 00:00 UTC.
 *
 * @param {Date} now - The instant
 * @param {string} discordUserId - The admin
 * @returns {boolean} Whether there was a pause to lift
 */
const liftCeiling = (now, discordUserId) => DiscordCeilingPause.lift(utcDay(now), now.toISOString(), discordUserId);

module.exports = { PAUSE_ALERT, ceilingPaused, liftCeiling };
