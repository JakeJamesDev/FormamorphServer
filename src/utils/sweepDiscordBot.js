const { hourly } = require('./hourly');
const Setting = require('../models/Setting');
const DiscordBotData = require('../models/DiscordBotData');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT } = require('../config/discordBot');
const { DAY_MS } = require('../config/time');

/**
 * The Discord help bot's retention (Q17), run by the API so it holds while the bot is stopped or disabled.
 * Never throws: it runs on a timer nobody watches.
 *
 * @param {string} [now] - ISO instant, for tests
 * @returns {number} Rows deleted
 */
const sweepDiscordBot = (now = undefined) => {
  try {
    const config = Setting.get(DISCORD_BOT) ?? DISCORD_BOT_DEFAULT;
    // A row stored before the field existed reads the default.
    const days = config.retentionDays ?? DISCORD_BOT_DEFAULT.retentionDays;
    const at = now ? Date.parse(now) : Date.now();

    return DiscordBotData.sweep({ before: new Date(at - days * DAY_MS).toISOString(), userId: config.userId ?? null });
  } catch (error) {
    console.error('Discord bot retention sweep failed:', error);
    return 0;
  }
};

const startDiscordBotSweeper = () => hourly(sweepDiscordBot);

module.exports = { sweepDiscordBot, startDiscordBotSweeper };
