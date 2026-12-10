const DiscordLimit = require('../models/DiscordLimit');
const { DAY_MS, HOUR_MS, MINUTE_MS, utcDay } = require('../config/time');

/**
 * Per-player reply limits, counted per UTC clock hour and per UTC day (Q20, Q41). Every reply counts: answers,
 * handoffs, declines and image requests. Over a limit the bot reacts once per window and stays quiet.
 */

/** The reaction an over-limit player gets. */
const LIMIT_EMOJI = '⏳';

/** An image-only message is not asked about again within this long of the last ask. */
const IMAGE_ASK_GAP_MS = 10 * MINUTE_MS;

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

/** Whether the player was asked for error text too recently to be asked again. */
const askedForImageText = (playerId, now) => {
  const last = DiscordLimit.lastOfKind(playerId, 'image');

  return last !== null && now.getTime() - Date.parse(last) < IMAGE_ASK_GAP_MS;
};

module.exports = { IMAGE_ASK_GAP_MS, LIMIT_EMOJI, askedForImageText, overLimit };
