/**
 * The Discord help bot: its setting, its env keys, and where it reads the help pack.
 *
 * The bot runs as its own process (`npm run discord-bot`) and shares the database and the settings table
 * with the API. Everything an admin tunes lives in one admin-only setting. The token and the API key live
 * in the env file. No spend figure lives in this repo, so the ceiling and the prices are empty until set.
 */

const { HOUR_MS } = require('./time');
const { isPlainObject } = require('./hostedAi');

/** The admin-only setting that holds the bot's switches, ids, models, prices and limits. */
const DISCORD_BOT = 'discord_bot';

/** The app repo whose newest stable `v*` tag the help pack is read from. */
const APP_REPO = 'JakeJamesDev/formamorph';

/** The help pack's path in the app repo at a tag. */
const HELP_PACK_PATH = 'src/lib/formaquestion/helpPack.json';

/** The pack shape this server reads. A pack with another `formatVersion` is refused. */
const HELP_PACK_FORMAT = 1;

/** How often the bot looks for a newer tag. */
const SYNC_INTERVAL_MS = HOUR_MS;

/** Env keys the bot cannot start without, in the order a missing-key message names them. */
const REQUIRED_ENV_KEYS = Object.freeze(['DISCORD_BOT_TOKEN', 'ANTHROPIC_API_KEY']);

/** The required env keys that are unset or blank. */
const missingEnvKeys = (env = process.env) => REQUIRED_ENV_KEYS.filter((key) => !env[key] || !env[key].trim());

const SNOWFLAKE = /^\d{17,20}$/;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const GITHUB_TOKEN = /^[A-Za-z0-9_]{1,255}$/;
const PRICE_FIELDS = Object.freeze(['input', 'output', 'cacheWrite', 'cacheRead']);
const MODEL_ROLES = Object.freeze(['answer', 'check']);
const DISCORD_BOT_FIELDS = Object.freeze([
  'enabled', 'paused', 'channelId', 'userId', 'models', 'prices', 'dailyCeiling', 'limits', 'retentionDays', 'githubToken',
  'staffChannelId'
]);
/** Fields that a stored value may lack; the bot reads one as its default. */
const OPTIONAL_FIELDS = Object.freeze(['staffChannelId']);

const isPositiveInteger = (value) => Number.isInteger(value) && value > 0;
const hasOnly = (value, fields) => Object.keys(value).every((key) => fields.includes(key));

/** Off, with no ids, prices or ceiling, so an unconfigured bot answers nothing. */
const DISCORD_BOT_DEFAULT = Object.freeze({
  enabled: false,
  paused: false,
  channelId: null,
  userId: null,
  models: { answer: 'claude-sonnet-5-5', check: 'claude-haiku-5-5' },
  // Dollars per million tokens, by model id: `{ input, output, cacheWrite, cacheRead }`.
  prices: {},
  // Dollars per UTC day.
  dailyCeiling: null,
  limits: { perHour: 5, perDay: 20 },
  retentionDays: 180,
  githubToken: null,
  // The private channel with one post per saved answer.
  staffChannelId: null
});

/** Why a `prices` value cannot be stored, or null. */
const validatePrices = (prices) => {
  if (!isPlainObject(prices)) return 'prices must be an object';
  for (const [model, price] of Object.entries(prices)) {
    if (!MODEL_ID.test(model)) return `"${model}" is not a model id`;
    if (!isPlainObject(price) || !hasOnly(price, PRICE_FIELDS) || Object.keys(price).length !== PRICE_FIELDS.length) {
      return `Prices for "${model}" hold exactly ${PRICE_FIELDS.join(', ')}`;
    }
    if (PRICE_FIELDS.some((field) => typeof price[field] !== 'number' || !(price[field] >= 0))) {
      return `Prices for "${model}" must be numbers of zero or more`;
    }
  }

  return null;
};

/** Why the fields `enabled: true` depends on are not ready, or null. */
const validateEnabled = (value) => {
  if (value.channelId === null) return 'Set channelId before enabling the bot';
  if (value.userId === null) return 'Set userId before enabling the bot';
  if (value.dailyCeiling === null) return 'Set dailyCeiling before enabling the bot';
  const unpriced = MODEL_ROLES.map((role) => value.models[role]).find((model) => !Object.hasOwn(value.prices, model));
  if (unpriced) return `Set prices for "${unpriced}" before enabling the bot`;

  return null;
};

/**
 * Why a `discord_bot` value cannot be stored, or null.
 *
 * Every field but the `OPTIONAL_FIELDS` is required, so a write never leaves one the bot has to guess.
 *
 * @param {*} value - What the admin sent
 * @returns {string|null}
 */
const validateDiscordBot = (value) => {
  if (!isPlainObject(value)) return 'Discord bot settings must be an object';
  const unknown = Object.keys(value).find((key) => !DISCORD_BOT_FIELDS.includes(key));
  if (unknown) return `Discord bot settings have no field "${unknown}"`;
  const missing = DISCORD_BOT_FIELDS.find((key) => !Object.hasOwn(value, key) && !OPTIONAL_FIELDS.includes(key));
  if (missing) return `Discord bot settings need "${missing}"`;

  for (const key of ['enabled', 'paused']) {
    if (typeof value[key] !== 'boolean') return `${key} must be true or false`;
  }
  const staffChannelId = value.staffChannelId ?? null;
  for (const [key, id] of Object.entries({ channelId: value.channelId, userId: value.userId, staffChannelId })) {
    if (id !== null && !(typeof id === 'string' && SNOWFLAKE.test(id))) {
      return `${key} must be a Discord id or null`;
    }
  }
  if (staffChannelId !== null && staffChannelId === value.channelId) return 'staffChannelId must not be the #help channel';
  if (!isPlainObject(value.models) || !hasOnly(value.models, MODEL_ROLES)
    || MODEL_ROLES.some((role) => typeof value.models[role] !== 'string' || !MODEL_ID.test(value.models[role]))) {
    return 'models holds an answer and a check model id';
  }
  const prices = validatePrices(value.prices);
  if (prices) return prices;
  if (value.dailyCeiling !== null && !(typeof value.dailyCeiling === 'number' && value.dailyCeiling > 0)) {
    return 'dailyCeiling must be above zero, or null';
  }
  const { limits } = value;
  if (!isPlainObject(limits) || !hasOnly(limits, ['perHour', 'perDay'])
    || !isPositiveInteger(limits.perHour) || !isPositiveInteger(limits.perDay)) {
    return 'limits holds perHour and perDay, whole numbers above zero';
  }
  if (limits.perHour > limits.perDay) return 'limits.perHour must not be above limits.perDay';
  if (!isPositiveInteger(value.retentionDays)) return 'retentionDays must be a whole number above zero';
  if (value.githubToken !== null && !(typeof value.githubToken === 'string' && GITHUB_TOKEN.test(value.githubToken))) {
    return 'githubToken must be a GitHub token, or null';
  }

  return value.enabled ? validateEnabled(value) : null;
};

module.exports = {
  DISCORD_BOT,
  DISCORD_BOT_DEFAULT,
  APP_REPO,
  HELP_PACK_PATH,
  HELP_PACK_FORMAT,
  MODEL_ROLES,
  SYNC_INTERVAL_MS,
  missingEnvKeys,
  validateDiscordBot
};
