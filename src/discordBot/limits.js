const DiscordLimit = require('../models/DiscordLimit');
const { DAY_MS, HOUR_MS, utcDay } = require('../config/time');

/**
 * Per-player reply limits, counted per UTC clock hour and per UTC day (Q20, Q41). Every reply counts: answers,
 * handoffs and declines. Over a limit the bot reacts once per window and stays quiet.
 */

/** The reaction an over-limit player gets. */
const LIMIT_EMOJI = '⏳';

const hourStart = (now) => new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS);
const dayStart = (now) => new Date(`${utcDay(now)}T00:00:00.000Z`);

/**
 * The window a player is over at `now`, or null when they may get a reply.
 *
 * @param {string} playerId
 * @param {Date} now
 * @param {{ perHour: number, perDay: number }} limits - From the setting
 * @returns {string|null} The window's key; the day wins over the hour
 */
const overLimit = (playerId, now, { perHour, perDay }) => {
  const day = dayStart(now);
  const nextDay = new Date(day.getTime() + DAY_MS);
  if (DiscordLimit.repliesBetween(playerId, day.toISOString(), nextDay.toISOString()) >= perDay) return `day:${utcDay(now)}`;
  const hour = hourStart(now);
  const nextHour = new Date(hour.getTime() + HOUR_MS);
  if (DiscordLimit.repliesBetween(playerId, hour.toISOString(), nextHour.toISOString()) >= perHour) {
    return `hour:${hour.toISOString().slice(0, 13)}`;
  }

  return null;
};

module.exports = { LIMIT_EMOJI, overLimit };
